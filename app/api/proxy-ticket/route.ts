import { Sandbox } from "@vercel/sandbox";
import { createHmac } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const RELAY_NAME = "ghostnet-wisp-relay-v1";
const RELAY_ROOT = "/vercel/sandbox/wisp-relay";

const packageSource = JSON.stringify({
  name: "ghostnet-wisp-relay",
  private: true,
  type: "module",
  scripts: { start: "node server.js" },
  dependencies: { "@mercuryworkshop/wisp-js": "0.5.4" }
}, null, 2);

const serverSource = String.raw`import { createServer } from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";
import { server as wisp, logging } from "@mercuryworkshop/wisp-js/server";

const PORT = Number(process.env.PORT || 3000);
const SECRET = process.env.WISP_SIGNING_SECRET;
const ORIGIN_PREFIX = (process.env.ALLOWED_ORIGIN_PREFIX || "darth-web-").replace(/^https:\/\//, "").toLowerCase();
const MAX_ACTIVE_PER_IP = 8;
const activeByIp = new Map();

if (!SECRET || SECRET.length < 32) {
  throw new Error("WISP_SIGNING_SECRET is missing or too short.");
}

logging.set_level(logging.NONE);

Object.assign(wisp.options, {
  allow_tcp_streams: true,
  allow_udp_streams: false,
  allow_direct_ip: true,
  allow_private_ips: false,
  allow_loopback_ips: false,
  stream_limit_per_host: 16,
  stream_limit_total: 128,
  dns_method: "resolve",
  dns_servers: ["1.1.1.1", "1.0.0.1"],
  dns_result_order: "ipv4first",
  port_blacklist: [22, 23, 25, 110, 143, 445, 2375, 2376, 3306, 5432, 6379, 9200],
  hostname_blacklist: [
    /^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i,
    /^metadata\.google\.internal$/i,
    /^169\.254\./,
    /^0\./
  ]
});

function validTicket(url) {
  const expiresText = url.searchParams.get("e") || "";
  const signatureText = url.searchParams.get("s") || "";
  if (!/^\d{10}$/.test(expiresText) || !/^[a-f0-9]{64}$/.test(signatureText)) return false;

  const expires = Number(expiresText);
  const now = Math.floor(Date.now() / 1000);
  if (expires <= now || expires > now + 240) return false;

  const expected = createHmac("sha256", SECRET).update("ghostnet:" + expires).digest("hex");
  const received = Buffer.from(signatureText, "hex");
  const calculated = Buffer.from(expected, "hex");
  return received.length === calculated.length && timingSafeEqual(received, calculated);
}

function allowedOrigin(value) {
  if (!value) return false;
  try {
    const origin = new URL(value);
    if (origin.protocol !== "https:") return false;
    const host = origin.hostname.toLowerCase();
    return host.startsWith(ORIGIN_PREFIX) && host.endsWith(".vercel.app");
  } catch {
    return false;
  }
}

function reject(socket, status, message) {
  if (!socket.destroyed) {
    socket.write("HTTP/1.1 " + status + " " + message +
      "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    socket.destroy();
  }
}

const httpServer = createServer((request, response) => {
  const url = new URL(request.url || "/", "http://localhost");
  if (url.pathname === "/health") {
    response.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    });
    response.end(JSON.stringify({ ok: true, service: "ghostnet-wisp-relay" }));
    return;
  }
  response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
  response.end("Not found");
});

httpServer.on("upgrade", (request, socket, head) => {
  const url = new URL(request.url || "/", "http://localhost");
  if (url.pathname !== "/wisp/") return reject(socket, 404, "Not Found");
  if (!allowedOrigin(request.headers.origin)) return reject(socket, 403, "Forbidden");
  if (!validTicket(url)) return reject(socket, 401, "Unauthorized");

  // Railway/Vercel edge appends the connecting IP to X-Forwarded-For.
  const forwarded = request.headers["x-forwarded-for"];
  const chain = (Array.isArray(forwarded) ? forwarded.join(",") : forwarded || "")
    .split(",").map((item) => item.trim()).filter(Boolean);
  const ip = chain.at(-1) || request.socket.remoteAddress || "unknown";

  const active = activeByIp.get(ip) || 0;
  if (active >= MAX_ACTIVE_PER_IP) return reject(socket, 429, "Too Many Connections");

  activeByIp.set(ip, active + 1);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    const remaining = (activeByIp.get(ip) || 1) - 1;
    if (remaining <= 0) activeByIp.delete(ip);
    else activeByIp.set(ip, remaining);
  };

  socket.once("close", release);
  socket.once("error", release);
  request.url = url.pathname;

  try {
    wisp.routeRequest(request, socket, head);
  } catch {
    release();
    reject(socket, 502, "Bad Gateway");
  }
});

httpServer.listen(PORT, "0.0.0.0", () => {
  console.log("GhostNet Wisp relay listening on port " + PORT);
});
`;

function deny(message: string, status: number) {
  return NextResponse.json({ error: message }, {
    status,
    headers: { "Cache-Control": "no-store, private" }
  });
}

async function startRelay(sandbox: Sandbox) {
  const packageCheck = await sandbox.runCommand({
    cmd: "bash",
    args: ["-lc", "test -f " + RELAY_ROOT + "/node_modules/@mercuryworkshop/wisp-js/package.json"],
    cwd: "/vercel/sandbox"
  });

  if (packageCheck.exitCode !== 0) {
    await sandbox.mkDir("wisp-relay");
    await sandbox.writeFiles([
      { path: "wisp-relay/package.json", content: Buffer.from(packageSource) },
      { path: "wisp-relay/server.js", content: Buffer.from(serverSource) }
    ]);
    const install = await sandbox.runCommand({
      cmd: "npm",
      args: ["install", "--omit=dev", "--no-audit", "--no-fund"],
      cwd: RELAY_ROOT
    });
    if (install.exitCode !== 0) {
      throw new Error("Wisp relay dependency installation failed: " + (await install.stderr()).slice(0, 1200));
    }
  }

  const health = await sandbox.runCommand({
    cmd: "curl",
    args: ["-fsS", "--max-time", "2", "http://127.0.0.1:3000/health"],
    cwd: RELAY_ROOT
  });

  if (health.exitCode !== 0) {
    const started = await sandbox.runCommand({
      cmd: "npm",
      args: ["start"],
      cwd: RELAY_ROOT,
      detached: true
    });
    if (started.exitCode !== 0) throw new Error("Could not start the Wisp relay.");
  }

  let ready = false;
  for (let attempt = 0; attempt < 12; attempt++) {
    const ping = await sandbox.runCommand({
      cmd: "curl",
      args: ["-fsS", "--max-time", "2", "http://127.0.0.1:3000/health"],
      cwd: RELAY_ROOT
    });
    if (ping.exitCode === 0) {
      ready = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  if (!ready) throw new Error("The Wisp relay did not become healthy.");
}

export async function POST(request: NextRequest) {
  if (request.headers.get("origin") !== request.nextUrl.origin) {
    return deny("A same-origin browser request is required.", 403);
  }

  const secret = process.env.WISP_SIGNING_SECRET;
  if (!secret || secret.length < 32) {
    return deny("The private browser relay is not configured.", 503);
  }

  try {
    const sandbox = await Sandbox.getOrCreate({
      name: RELAY_NAME,
      region: "iad1",
      ports: [3000],
      timeout: 45 * 60 * 1000,
      persistent: true,
      keepLastSnapshots: { count: 1 },
      resources: { vcpus: 1 },
      networkPolicy: {
        mode: "custom",
        allowedDomains: ["*"],
        deniedCIDRs: [
          "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8",
          "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.168.0.0/16",
          "224.0.0.0/4", "240.0.0.0/4", "::1/128", "fc00::/7", "fe80::/10"
        ]
      },
      env: {
        PORT: "3000",
        WISP_SIGNING_SECRET: secret,
        ALLOWED_ORIGIN_PREFIX: "darth-web-"
      },
      resume: true,
      onCreate: startRelay,
      onResume: startRelay
    });

    // The service process may have crashed without the VM stopping. Repair it in-place.
    await startRelay(sandbox);

    const relayDomain = sandbox.domain(3000);
    const relayUrl = new URL(relayDomain);
    relayUrl.protocol = "wss:";
    relayUrl.pathname = "/wisp/";
    relayUrl.search = "";

    const expires = Math.floor(Date.now() / 1000) + 240;
    const signature = createHmac("sha256", secret)
      .update("ghostnet:" + expires)
      .digest("hex");
    relayUrl.searchParams.set("e", String(expires));
    relayUrl.searchParams.set("s", signature);

    return NextResponse.json(
      { wispUrl: relayUrl.toString(), expiresAt: expires, relay: "isolated Vercel Sandbox" },
      { headers: { "Cache-Control": "no-store, private", "Pragma": "no-cache" } }
    );
  } catch (error) {
    console.error("GhostNet relay bootstrap error:", error);
    return deny(error instanceof Error ? error.message : "The private relay could not start.", 503);
  }
}
