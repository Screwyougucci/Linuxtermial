# Linuxtermial Wisp transport

This service hosts only the WebSocket transport used by the Scramjet browser client. The application and Bash API remain on the protected Vercel project.

## Required Railway variables

- `WISP_SIGNING_SECRET`: same random secret configured in Vercel.
- `ALLOWED_ORIGIN_PREFIX`: `https://darth-web-` (allows this Vercel project’s deployment origins only).
- `PORT`: Railway supplies this automatically; the server defaults to 3000 locally.

The service rejects unsigned/expired tickets, rejects origins outside the Vercel deployment namespace, disables UDP streams, limits concurrent WebSocket connections per client IP, and blocks common localhost/private-network hostnames. It does not log proxy traffic.

The browser receives a four-minute HMAC-signed ticket from the Vercel API. The ticket is used only to establish the Wisp WebSocket.

## Run locally

```sh
npm install
WISP_SIGNING_SECRET='replace-with-a-long-random-secret' ALLOWED_ORIGIN_PREFIX='https://darth-web-' npm start
```
