// Worker (specialist) web app origin for local development (TSK-PAYMENT-WORKER-UX-001, P1).
//
// Before: :8082 answered every request with a 302 to http://<host>:8081<path>, so the worker app
// always ran on the CUSTOMER origin; after login, refresh or deep links it was on :8081.
//
// Now :8082 is a same-origin reverse proxy to the one Metro/Expo web bundler (HTTP + WebSocket
// for HMR). The worker app stays on http://<host>:8082 for login, refresh, deep links and logout.
// The proxy also tells the app which surface it is serving (window.__ZOASSIST_APP_ROLE__ =
// "worker") and where the customer app lives, so the app never hard-codes ports.
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROLE_MARKER = "<!--zoassist-app-role-->";
// Host header: hostname or IPv4 (optionally :port). Anything else is refused, so a crafted Host
// can neither break out of the injected <script> nor crash the dev server (review #8).
const HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\d{1,3}(?:\.\d{1,3}){3})(?::\d{1,5})?$/i;

/** JSON that is safe inside an inline <script> (no "</script>", "<!--", U+2028/9 breakouts). */
function scriptJson(value) {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/**
 * @param {{ port?: number, metroPort?: number, metroHost?: string, backendPort?: number,
 *           customerWebUrl?: (clientHost: string) => string }} [opts]
 */
export function createWorkerWebProxy(opts = {}) {
  const metroPort = opts.metroPort ?? 8081;
  const metroHost = opts.metroHost ?? "127.0.0.1";
  const backendPort = opts.backendPort ?? 4000;
  const customerWebUrl = opts.customerWebUrl ?? ((clientHost) => `http://${clientHost}:${metroPort}`);

  const roleScript = (clientHost) =>
    `${ROLE_MARKER}<script>window.__ZOASSIST_APP_ROLE__="worker";window.__ZOASSIST_CUSTOMER_WEB_URL__=${scriptJson(
      customerWebUrl(clientHost),
    )};</script>`;

  const server = http.createServer((req, res) => {
    try {
      handle(req, res);
    } catch (err) {
      if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain" });
      res.end("Worker app proxy error.");
    }
  });

  function handle(req, res) {
    const hostHeader = req.headers.host || "localhost";
    if (!HOST_RE.test(hostHeader)) {
      res.writeHead(400, { "content-type": "text/plain" });
      res.end("Bad Host header.");
      return;
    }
    const clientHost = hostHeader.replace(/:\d+$/, "");
    const url = new URL(req.url || "/", `http://${hostHeader}`);

    if (url.pathname === "/health" || url.pathname === "/ping") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", service: "zoassist-worker-app", port: server.address()?.port ?? null }));
      return;
    }
    // Downloads live on the backend: a deliberate cross-app link, derived from config.
    if (url.pathname === "/download" || url.pathname === "/download/worker") {
      res.writeHead(302, { location: `http://${clientHost}:${backendPort}/download/worker` });
      res.end();
      return;
    }
    if (url.pathname === "/apk" || url.pathname === "/download/worker-app.apk") {
      res.writeHead(302, { location: `http://${clientHost}:${backendPort}/download/worker-app.apk` });
      res.end();
      return;
    }
    // Entry point: a RELATIVE redirect, so the browser stays on this origin.
    if (url.pathname === "/" || url.pathname === "") {
      res.writeHead(302, { location: `/partner/login${url.search}` });
      res.end();
      return;
    }

    const wantsHtml = req.method === "GET" && /text\/html/.test(String(req.headers.accept || ""));
    const headers = { ...req.headers, host: `${metroHost}:${metroPort}` };
    // HTML is rewritten (role marker), so ask Metro for an uncompressed body.
    if (wantsHtml) delete headers["accept-encoding"];

    const upstream = http.request(
      { host: metroHost, port: metroPort, method: req.method, path: req.url, headers },
      (up) => {
        const type = String(up.headers["content-type"] || "");
        // Rewrite absolute Location headers that point at Metro back onto this origin.
        const outHeaders = { ...up.headers };
        if (typeof outHeaders.location === "string") {
          outHeaders.location = outHeaders.location.replace(/^https?:\/\/[^/]+:(\d+)(?=\/|$)/, (m, p) =>
            Number(p) === metroPort ? "" : m,
          ) || "/";
        }
        if (wantsHtml && type.includes("text/html") && !up.headers["content-encoding"]) {
          const chunks = [];
          up.on("data", (c) => chunks.push(c));
          up.on("end", () => {
            let html = Buffer.concat(chunks).toString("utf8");
            if (!html.includes(ROLE_MARKER)) {
              html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (h) => `${h}${roleScript(clientHost)}`) : roleScript(clientHost) + html;
            }
            delete outHeaders["content-length"];
            outHeaders["cache-control"] = "no-store";
            res.writeHead(up.statusCode || 200, outHeaders);
            res.end(html);
          });
          return;
        }
        res.writeHead(up.statusCode || 502, outHeaders);
        up.pipe(res);
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
      res.end(`Worker app bundler (Metro on :${metroPort}) is not reachable yet. Start Expo, then refresh.`);
    });
    req.pipe(upstream);
  }

  // WebSocket upgrade (Metro HMR / dev client messages): raw TCP tunnel to Metro.
  server.on("upgrade", (req, socket, head) => {
    const upstream = net.connect(metroPort, metroHost, () => {
      const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        const value = /^host$/i.test(name) ? `${metroHost}:${metroPort}` : req.rawHeaders[i + 1];
        lines.push(`${name}: ${value}`);
      }
      upstream.write(lines.join("\r\n") + "\r\n\r\n");
      if (head?.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    const close = () => {
      socket.destroy();
      upstream.destroy();
    };
    upstream.on("error", close);
    socket.on("error", close);
  });

  return server;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const port = Number(process.env.PORT || 8082);
  const server = createWorkerWebProxy({ metroPort: 8081, backendPort: 4000 });
  server.listen(port, "0.0.0.0", () => {
    console.log(`Worker App proxy listening on http://localhost:${port}`);
  });
}
