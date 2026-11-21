import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import http from "node:http";
import net from "node:net";
import { createApp } from "../app.js";

describe("Worker App & Download Endpoints", () => {
  const originalEnv = { ...process.env };
  const app = createApp();

  beforeAll(async () => {
    const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/zoassist_test";
    const dbName = process.env["MONGODB_DB_NAME"] || "zoassist_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri, { dbName });
    }
  });

  afterAll(async () => {
    process.env = { ...originalEnv };
  });

  describe("1. Worker App Download Hub UI (/download and /download/worker)", () => {
    it("renders the worker download page with HTTP 200 and UTF-8 HTML", async () => {
      const res = await request(app).get("/download/worker");
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toContain("text/html");
      expect(res.text).toContain("Worker App Download & Launch");
      expect(res.text).toContain("zoassist-worker.apk");
      expect(res.text).toContain("/download/qr");
      expect(res.text).toContain("/partner/login");
      expect(res.text).toContain("+91 98765 43210");
    });

    it("serves root /download as the worker download hub", async () => {
      const res = await request(app).get("/download");
      expect(res.status).toBe(200);
      expect(res.text).toContain("Worker App Download & Launch");
    });
  });

  describe("2. Assets and QR Code Endpoint", () => {
    it("serves stylesheet with text/css content-type", async () => {
      const res = await request(app).get("/download/download.css");
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toContain("text/css");
      expect(res.text).toContain("--primary");
    });

    it("generates an SVG QR code with image/svg+xml content-type", async () => {
      const res = await request(app).get("/download/qr");
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toContain("image/svg+xml");
      const text = res.text || res.body?.toString("utf-8");
      expect(text).toContain("<svg");
      expect(text).toContain("</svg>");
    });
  });

  describe("3. APK Download Endpoint (/download/worker-app.apk & /v1/download/worker-app.apk)", () => {
    it("downloads APK with application/vnd.android.package-archive headers", async () => {
      const res = await request(app).get("/download/worker-app.apk");
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toBe("application/vnd.android.package-archive");
      expect(res.headers["content-disposition"]).toContain('attachment; filename="zoassist-worker.apk"');
      expect(res.body).toBeDefined();
    });

    it("v1 download alias also serves the APK", async () => {
      const res = await request(app).get("/v1/download/worker-app.apk");
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toBe("application/vnd.android.package-archive");
    });
  });

  describe("4. Worker Web Launcher Redirect (/worker)", () => {
    // TSK-PAYMENT-WORKER-UX-001 P1: the worker app has its own origin (:8082); it must never be
    // reached through the customer origin (:8081).
    it("redirects /worker to the worker app's own origin, never the customer app port", async () => {
      const res = await request(app).get("/worker").set("host", "localhost:4000");
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe("http://localhost:8082/partner/login");
      expect(res.headers.location).not.toContain(":8081");
    });

    it("honours WORKER_WEB_URL for deployed worker origins", async () => {
      const prev = process.env["WORKER_WEB_URL"];
      process.env["WORKER_WEB_URL"] = "https://partner.zoassist.example/";
      try {
        const res = await request(app).get("/worker").set("host", "api.zoassist.example");
        expect(res.headers.location).toBe("https://partner.zoassist.example/partner/login");
      } finally {
        if (prev === undefined) delete process.env["WORKER_WEB_URL"];
        else process.env["WORKER_WEB_URL"] = prev;
      }
    });
  });

  describe("5. Port 8082 worker origin (scripts/worker-web-proxy.mjs)", () => {
    it("is a same-origin proxy to Metro, not a redirect to :8081", async () => {
      // @ts-expect-error untyped dev script (plain ESM)
      const { createWorkerWebProxy } = await import("../../../../scripts/worker-web-proxy.mjs");

      // Fake Metro: HTML shell, a JS asset, an absolute redirect, and a WebSocket echo.
      const metro = http.createServer((req, res) => {
        if (req.url === "/asset.js") {
          res.writeHead(200, { "content-type": "application/javascript" });
          res.end("console.log('bundle')");
          return;
        }
        if (req.url === "/old") {
          res.writeHead(302, { location: `http://127.0.0.1:${metroPort}/partner/dashboard` });
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<!doctype html><html><head><title>x</title></head><body>${req.url}|host=${req.headers.host}</body></html>`);
      });
      metro.on("upgrade", (_req, socket) => {
        socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
        socket.on("data", (d: Buffer) => socket.write(d));
      });
      await new Promise<void>((r) => metro.listen(0, "127.0.0.1", r));
      const metroPort = (metro.address() as any).port;

      const proxy = createWorkerWebProxy({ metroPort, backendPort: 4000 });
      await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
      const port = (proxy.address() as any).port;
      const base = `http://127.0.0.1:${port}`;

      try {
        // Entry: relative redirect, so the browser stays on the worker origin.
        const root = await request(base).get("/");
        expect(root.status).toBe(302);
        expect(root.headers.location).toBe("/partner/login");

        // Deep link / refresh: served in place (200), never bounced to another port.
        const page = await request(base).get("/partner/dashboard").set("accept", "text/html");
        expect(page.status).toBe(200);
        expect(page.text).toContain("/partner/dashboard|host=127.0.0.1:" + metroPort);
        expect(page.text).toContain('window.__ZOASSIST_APP_ROLE__="worker"');
        expect(page.text).toContain('window.__ZOASSIST_CUSTOMER_WEB_URL__="http://127.0.0.1:' + metroPort + '"');

        // Assets pass through untouched.
        const asset = await request(base).get("/asset.js");
        expect(asset.text).toBe("console.log('bundle')");
        expect(asset.text).not.toContain("__ZOASSIST_APP_ROLE__");

        // Absolute redirects from Metro are rewritten back onto this origin.
        const old = await request(base).get("/old");
        expect(old.headers.location).toBe("/partner/dashboard");

        // Downloads are explicit cross-app links to the backend.
        const dl = await request(base).get("/download").set("host", "localhost:8082");
        expect(dl.headers.location).toBe("http://localhost:4000/download/worker");

        // A crafted Host can neither break out of the injected <script> nor crash the proxy.
        const evil = await new Promise<string>((resolve) => {
          const sock = net.connect(port, "127.0.0.1", () =>
            sock.write("GET /partner/login HTTP/1.1\r\nHost: evil.com/</script><script>alert(1)</script>\r\nAccept: text/html\r\nConnection: close\r\n\r\n"),
          );
          let buf = "";
          sock.on("data", (d) => (buf += d.toString()));
          sock.on("end", () => resolve(buf));
        });
        expect(evil.split("\r\n")[0]).toContain("400");
        expect(evil).not.toContain("<script>alert(1)");
        expect(proxy.listening).toBe(true);

        // HMR WebSocket upgrade is tunnelled to Metro.
        const echoed = await new Promise<string>((resolve, reject) => {
          const sock = net.connect(port, "127.0.0.1", () => {
            sock.write("GET /hot HTTP/1.1\r\nHost: localhost:8082\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
          });
          let buf = "";
          sock.on("data", (d) => {
            buf += d.toString();
            if (buf.includes("101 Switching Protocols") && !buf.includes("ping")) sock.write("ping");
            if (buf.includes("ping")) {
              sock.destroy();
              resolve(buf);
            }
          });
          sock.on("error", reject);
          setTimeout(() => reject(new Error("ws tunnel timeout")), 3000);
        });
        expect(echoed).toContain("101 Switching Protocols");
        expect(echoed).toContain("ping");
      } finally {
        proxy.close();
        metro.close();
      }
    });
  });
});
