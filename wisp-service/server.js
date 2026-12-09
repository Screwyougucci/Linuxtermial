import { createServer } from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";
import { server as wisp, logging } from "@mercuryworkshop/wisp-js/server";

const PORT = Number(process.env.PORT || 3000);
const SIGNING_SECRET = process.env.WISP_SIGNING_SECRET;
const ORIGIN_PREFIX = (process.env.ALLOWED_ORIGIN_PREFIX || "https://darth-web-").replace(/^https:\/\//, "").toLowerCase();
const MAX_ACTIVE_PER_IP = 8;
const activeByIp = new Map();

if (!SIGNING_SECRET || SIGNING_SECRET.length < 32) {
  throw new Error("WISP_SIGNING_SECRET must be configured with at least 32 characters.");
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
  const receivedText = url.searchParams.get("s") || "";
  if (!/^\d{10}$/.test(expiresText) || !/^[a-f0-9]{64}$/.test(receivedText)) return false;
  const expires = Number(expiresText);
  const now = Math.floor(Date.now() / 1000);
  if (expires <= now || expires > now + 240) return false;
  const expected = createHmac("sha256", SIGNING_SECRET).update("ghostnet:" + expires).digest("hex");
  const received = Buffer.from(receivedText, "hex");
  const calculated = Buffer.from(expected, "hex");
  return received.length === calculated.length && timingSafeEqual(received, calculated);
}

function allowedOrigin(value) {
  if (!value) return false;
  try {
    const origin = new URL(value);
    const host = origin.hostname.toLowerCase();
    return origin.protocol === "https:" && host.startsWith(ORIGIN_PREFIX) && host.endsWith(".vercel.app");
  } catch {
    return false;
  }
}

function reject(socket, status, message) {
  if (!socket.destroyed) {
    socket.write("HTTP/1.1 " + status + " " + message + "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    socket.destroy();
  }
}

const server = createServer((request, response) => {
  const url = new URL(request.url || "/", "http://localhost");
  if (url.pathname === "/health") {
    response.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    response.end(JSON.stringify({ ok: true, service: "linuxtermial-wisp" }));
    return;
  }
  response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
  response.end("Not found");
});

server.on("upgrade", (request, socket, head) => {
  const url = new URL(request.url || "/", "http://localhost");
  if (url.pathname !== "/wisp/") return reject(socket, 404, "Not Found");
  if (!allowedOrigin(request.headers.origin)) return reject(socket, 403, "Forbidden");
  if (!validTicket(url)) return reject(socket, 401, "Unauthorized");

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

server.listen(PORT, "0.0.0.0", () => console.log("Linuxtermial Wisp transport listening on port " + PORT));
