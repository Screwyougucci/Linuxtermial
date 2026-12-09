import { Sandbox } from "@vercel/sandbox";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const maxDuration = 60;

const COOKIE = "linuxtermial_session";
const MAX_AGE = 60 * 60 * 24 * 30;
const WORKSPACE = "/vercel/sandbox";
const MAX_COMMAND_LENGTH = 4000;
const MAX_OUTPUT_LENGTH = 20000;

function secret() {
  const value = process.env.TERMINAL_SESSION_SECRET;
  if (!value) throw new Error("TERMINAL_SESSION_SECRET is not configured.");
  return value;
}

function signature(id: string) {
  return createHmac("sha256", secret()).update(id).digest("hex");
}

function readSession(value?: string): string | null {
  if (!value) return null;
  const [id, sig] = value.split(".");
  if (!id || !sig || !/^[0-9a-f-]{36}$/.test(id) || !/^[0-9a-f]{64}$/.test(sig)) return null;
  const expected = Buffer.from(signature(id), "hex");
  const received = Buffer.from(sig, "hex");
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) return null;
  return id;
}

const PUBLIC_EGRESS_POLICY = {
  mode: "custom" as const,
  allowedDomains: ["*"],
  deniedCIDRs: [
    "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8",
    "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.168.0.0/16",
    "224.0.0.0/4", "240.0.0.0/4", "::1/128", "fc00::/7", "fe80::/10"
  ]
};

async function sandboxFor(id: string) {
  const name = "lt-" + id;
  let sandbox: Sandbox;

  try {
    sandbox = await Sandbox.get({ name });
  } catch {
    sandbox = await Sandbox.create({
      name,
      timeout: 45 * 60 * 1000,
      persistent: true,
      resources: { vcpus: 1 },
      networkPolicy: PUBLIC_EGRESS_POLICY
    });
  }

  await sandbox.update({ networkPolicy: PUBLIC_EGRESS_POLICY });
  return sandbox;
}

function withSessionCookie(response: NextResponse, id: string, isNew: boolean) {
  if (isNew) {
    response.cookies.set(COOKIE, id + "." + signature(id), {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "strict",
      path: "/",
      maxAge: MAX_AGE
    });
  }
  return response;
}

function error(message: string, status: number) {
  return NextResponse.json({ error: message }, {
    status,
    headers: { "Cache-Control": "no-store, private" }
  });
}

export async function GET() {
  return NextResponse.json(
    { status: "ready", provider: "Vercel Sandbox", shell: "Bash", network: "enabled" },
    { headers: { "Cache-Control": "no-store, private" } }
  );
}

export async function POST(request: NextRequest) {
  if (request.headers.get("origin") !== request.nextUrl.origin) {
    return error("A same-origin browser request is required.", 403);
  }

  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return error("Content-Type must be application/json.", 415);
  }

  let body: { command?: unknown };
  try {
    body = await request.json();
  } catch {
    return error("Invalid JSON request.", 400);
  }

  if (
    typeof body.command !== "string" ||
    !body.command.trim() ||
    body.command.length > MAX_COMMAND_LENGTH
  ) {
    return error(`Enter a Bash command under ${MAX_COMMAND_LENGTH} characters.`, 400);
  }

  try {
    const jar = await cookies();
    let id = readSession(jar.get(COOKIE)?.value);
    const isNew = !id;
    if (!id) id = randomUUID();

    const sandbox = await sandboxFor(id);

    // A fresh Bash process runs inside the user's persistent, isolated microVM for
    // each request. The working directory is saved between commands; files and
    // installed packages remain in the sandbox. The timeout prevents stuck jobs.
    const command = [
      'if [ -r "$HOME/.linuxtermial-cwd" ]; then',
      '  _lt_cwd="$(cat "$HOME/.linuxtermial-cwd" 2>/dev/null)"',
      '  if [ -n "$_lt_cwd" ] && [ -d "$_lt_cwd" ]; then cd -- "$_lt_cwd"; fi',
      "fi",
      body.command,
      "_lt_status=$?",
      'printf "\\n__LINUXTERMIAL_CWD__%s\\n" "$PWD"',
      'printf "%s" "$PWD" > "$HOME/.linuxtermial-cwd"',
      'exit "$_lt_status"'
    ].join("\n");

    const result = await sandbox.runCommand({
      cmd: "/usr/bin/timeout",
      args: ["45s", "/bin/bash", "-lc", command],
      cwd: WORKSPACE
    });

    const stdout = await result.stdout();
    const stderr = await result.stderr();
    let combined = [stdout, stderr].filter(Boolean).join("\n");
    let cwd = WORKSPACE;

    const marker = "__LINUXTERMIAL_CWD__";
    const markerIndex = combined.lastIndexOf(marker);
    if (markerIndex >= 0) {
      const markerLine = combined.slice(markerIndex).split(/\r?\n/, 1)[0];
      cwd = markerLine.slice(marker.length).trim() || WORKSPACE;
      combined = combined.slice(0, markerIndex).trimEnd();
    }

    if (result.exitCode === 124) {
      combined += (combined ? "\n" : "") + "Command stopped after the 45-second execution limit.";
    }

    if (combined.length > MAX_OUTPUT_LENGTH) {
      combined = combined.slice(0, MAX_OUTPUT_LENGTH) + "\n… output truncated …";
    }

    const response = NextResponse.json({
      output: combined || "(no output)",
      exitCode: result.exitCode,
      shell: "bash",
      sandbox: "isolated",
      workspace: WORKSPACE,
      cwd
    }, {
      headers: { "Cache-Control": "no-store, private" }
    });

    return withSessionCookie(response, id, isNew);
  } catch (err) {
    console.error("Linuxtermial sandbox error:", err);
    return error(err instanceof Error ? err.message : "Sandbox unavailable.", 503);
  }
}
