import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import http from "node:http";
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
    it("redirects /worker to the worker app login screen on port 8081", async () => {
      const res = await request(app).get("/worker").set("host", "localhost:4000");
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe("http://localhost:8081/partner/login");
    });
  });

  describe("5. Port 8082 Dedicated Worker Proxy Server Contract", () => {
    it("redirects root / to /partner/login on Expo Web", async () => {
      // Simulate dev.mjs worker server
      const workerHandler = (req: http.IncomingMessage, res: http.ServerResponse) => {
        const url = new URL(req.url || "/", "http://localhost:8082");
        if (url.pathname === "/download") {
          res.writeHead(302, { Location: "http://localhost:4000/download/worker" });
          res.end();
          return;
        }
        res.writeHead(302, { Location: "http://localhost:8081/partner/login" });
        res.end();
      };

      const server = http.createServer(workerHandler);
      await new Promise<void>((resolve) => server.listen(0, resolve));
      const port = (server.address() as any).port;

      const res = await request(`http://127.0.0.1:${port}`).get("/");
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe("http://localhost:8081/partner/login");

      const downloadRes = await request(`http://127.0.0.1:${port}`).get("/download");
      expect(downloadRes.status).toBe(302);
      expect(downloadRes.headers.location).toBe("http://localhost:4000/download/worker");

      server.close();
    });
  });
});
