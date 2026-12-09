import { createHmac } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function deny(message: string, status: number) {
  return NextResponse.json({ error: message }, {
    status,
    headers: { "Cache-Control": "no-store, private" }
  });
}

export async function POST(request: NextRequest) {
  if (request.headers.get("origin") !== request.nextUrl.origin) {
    return deny("A same-origin browser request is required.", 403);
  }

  const secret = process.env.WISP_SIGNING_SECRET;
  const endpoint = process.env.WISP_PUBLIC_URL;

  if (!secret || !endpoint) {
    return deny("The private proxy transport is not configured yet.", 503);
  }

  let base: URL;
  try {
    base = new URL(endpoint);
  } catch {
    return deny("The proxy transport endpoint is invalid.", 503);
  }

  if (base.protocol !== "wss:" || base.username || base.password) {
    return deny("The proxy transport endpoint must be a secure WebSocket URL.", 503);
  }

  const expires = Math.floor(Date.now() / 1000) + 240;
  const signature = createHmac("sha256", secret)
    .update(`ghostnet:${expires}`)
    .digest("hex");

  const wisp = new URL("/wisp/", base);
  wisp.searchParams.set("e", String(expires));
  wisp.searchParams.set("s", signature);

  return NextResponse.json(
    { wispUrl: wisp.toString(), expiresAt: expires },
    { headers: { "Cache-Control": "no-store, private", "Pragma": "no-cache" } }
  );
}
