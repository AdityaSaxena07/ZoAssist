import { Router, type Request, type Response } from "express";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

const router = Router();

/**
 * Worker web app login URL. The worker app has its own origin (:8082 in local dev, served by
 * scripts/worker-web-proxy.mjs) and must never be linked through the customer origin (:8081).
 * WORKER_WEB_URL overrides it for deployed environments, e.g. https://partner.example.com.
 */
export function workerWebLoginUrl(host: string): string {
  const configured = (process.env["WORKER_WEB_URL"] ?? "").trim().replace(/\/$/, "");
  if (configured) return `${configured}/partner/login`;
  const port = (process.env["WORKER_WEB_PORT"] ?? "").trim() || "8082";
  return `http://${host}:${port}/partner/login`;
}

function getLanIp(): string {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const netInfo of interfaces[name] || []) {
      if (netInfo.family === "IPv4" && !netInfo.internal) {
        return netInfo.address;
      }
    }
  }
  return "127.0.0.1";
}

function generateQrSvg(text: string, size = 200): string {
  try {
    const QRCode = require("qrcode-terminal/vendor/QRCode/index.js");
    const QRErrorCorrectLevel = require("qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel.js");

    const qr = new QRCode(-1, QRErrorCorrectLevel.M);
    qr.addData(text);
    qr.make();
    const count = qr.getModuleCount();
    const cellSize = size / count;

    let rects = "";
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.isDark(r, c)) {
          const x = (c * cellSize).toFixed(2);
          const y = (r * cellSize).toFixed(2);
          const w = cellSize.toFixed(2);
          const h = cellSize.toFixed(2);
          rects += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#083e3b"/>`;
        }
      }
    }

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}"><rect width="${size}" height="${size}" fill="#ffffff" rx="8"/>${rects}</svg>`;
  } catch (err) {
    // Fallback simple SVG notice if library is missing
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="200" height="200"><rect width="200" height="200" fill="#f1f5f9" rx="8"/><text x="100" y="100" font-family="sans-serif" font-size="12" text-anchor="middle" fill="#64748b">Scan exp://${text}</text></svg>`;
  }
}

// ─── Direct APK Download ─────────────────────────────────────────────────────
router.get("/worker-app.apk", (_req: Request, res: Response) => {
  const candidatePaths = [
    path.join(__dirname, "../../public/downloads/worker-app.apk"),
    path.join(__dirname, "../public/downloads/worker-app.apk"),
    path.join(__dirname, "../../../downloads/zoassist-worker.apk"),
    path.join(__dirname, "../../../apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk"),
    path.join(__dirname, "../../../reference-apk/extracted/pronto/com.company.pronto.apk"),
  ];

  for (const apkPath of candidatePaths) {
    if (fs.existsSync(apkPath)) {
      res.setHeader("Content-Type", "application/vnd.android.package-archive");
      res.setHeader("Content-Disposition", 'attachment; filename="zoassist-worker.apk"');
      return res.sendFile(apkPath);
    }
  }

  return res.status(404).json({
    error: "Worker APK build not found. Please compile via gradle or run Expo development client.",
  });
});

// ─── Stylesheet ─────────────────────────────────────────────────────────────
router.get("/download.css", (_req: Request, res: Response) => {
  const cssPath = path.join(__dirname, "../../public/downloads/download.css");
  if (fs.existsSync(cssPath)) {
    res.setHeader("Content-Type", "text/css; charset=UTF-8");
    return res.sendFile(cssPath);
  }
  return res.status(404).send("/* CSS not found */");
});

// ─── QR Code Image ──────────────────────────────────────────────────────────
router.get("/qr", (req: Request, res: Response) => {
  const rawHost = req.headers.host || "127.0.0.1:4000";
  const hostname = rawHost.split(":")[0];
  const ip = hostname === "localhost" || hostname === "127.0.0.1" ? getLanIp() : hostname;
  const expoUrl = `exp://${ip}:8081/--/partner/login`;

  const svg = generateQrSvg(expoUrl, 200);
  res.setHeader("Content-Type", "image/svg+xml; charset=UTF-8");
  res.setHeader("Cache-Control", "no-cache");
  return res.send(svg);
});

// ─── Download & Quick-Start Hub ─────────────────────────────────────────────
router.get(["/", "/worker"], (req: Request, res: Response) => {
  const rawHost = req.headers.host || "127.0.0.1:4000";
  const hostname = rawHost.split(":")[0];
  const ip = hostname === "localhost" || hostname === "127.0.0.1" ? getLanIp() : hostname;

  const webUrl = workerWebLoginUrl(ip || "localhost");
  const proxyUrl = webUrl.replace(/\/partner\/login$/, "");
  const expoUrl = `exp://${ip}:8081/--/partner/login`;
  const apkDownloadUrl = `/download/worker-app.apk`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>ZoAssist Specialist — Worker App Download & Quick-Start</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/download/download.css">
</head>
<body>
  <div class="container">
    <header class="header">
      <div class="brand-badge">
        <span class="brand-badge-dot"></span>
        ZoAssist Partner Operations
      </div>
      <h1>Worker App Download & Launch</h1>
      <p>Companion application for verified service specialists. Accept dispatch offers, stream real-time GPS radar, and verify doorstep check-in OTPs.</p>
    </header>

    <div class="cards-grid">
      <!-- 1. Direct APK Download -->
      <div class="card">
        <div class="card-header">
          <div class="icon-box apk">📦</div>
          <div>
            <div class="card-title">Android APK</div>
            <div class="card-subtitle">Direct installation (.apk)</div>
          </div>
        </div>
        <div class="card-body">
          <p>Download the standalone APK package directly to your Android device. Compatible with Android 8.0 and above.</p>
          <div style="margin-top: 12px; font-size: 13px; color: #64748b;">
            Package: <strong>zoassist-worker.apk</strong><br>
            Channel: <strong>Development & Testing</strong>
          </div>
        </div>
        <a href="${apkDownloadUrl}" class="btn btn-primary" download>
          ⬇ Download Worker APK
        </a>
      </div>

      <!-- 2. Expo Go Mobile -->
      <div class="card">
        <div class="card-header">
          <div class="icon-box expo">📱</div>
          <div>
            <div class="card-title">Expo Go (Mobile)</div>
            <div class="card-subtitle">Real device testing (iOS & Android)</div>
          </div>
        </div>
        <div class="card-body">
          <p>Scan with your phone camera or Expo Go to instantly launch the Specialist interface on your physical mobile phone.</p>
          <div class="qr-container">
            <img src="/download/qr" alt="Scan with Expo Go" class="qr-image">
            <span style="font-size: 11px; color: #64748b; margin-top: 6px; font-family: monospace;">${expoUrl}</span>
          </div>
        </div>
        <a href="${expoUrl}" class="btn btn-outline">
          🚀 Open via Expo Go
        </a>
      </div>

      <!-- 3. Web Worker App -->
      <div class="card">
        <div class="card-header">
          <div class="icon-box web">🌐</div>
          <div>
            <div class="card-title">Worker Web App</div>
            <div class="card-subtitle">Browser-based specialist terminal</div>
          </div>
        </div>
        <div class="card-body">
          <p>Run the full Worker experience in your web browser. Perfect for multi-tab testing alongside the Customer App and Admin Console.</p>
          <div style="margin-top: 12px; font-size: 13px; color: #64748b;">
            Endpoint: <strong>${webUrl}</strong><br>
            Dedicated Port: <strong>${proxyUrl}</strong>
          </div>
        </div>
        <a href="${webUrl}" class="btn btn-accent" target="_blank" rel="noopener noreferrer">
          ⚡ Launch Worker Web App
        </a>
      </div>
    </div>

    <!-- Demo Credentials Box -->
    <div class="credentials-box">
      <div class="credentials-header">
        <span style="font-size: 20px;">🔑</span>
        <h3>Specialist Demo Testing Credentials</h3>
      </div>
      <div class="credentials-grid">
        <div class="cred-item">
          <div class="cred-label">Phone Number</div>
          <div class="cred-val">+91 98765 43210</div>
        </div>
        <div class="cred-item">
          <div class="cred-label">Verification OTP</div>
          <div class="cred-val">123456</div>
        </div>
        <div class="cred-item">
          <div class="cred-label">Verification Status</div>
          <div class="cred-val" style="color: #10b981;">APPROVED</div>
        </div>
        <div class="cred-item">
          <div class="cred-label">Assigned Duty</div>
          <div class="cred-val">Cleaning & Home Help</div>
        </div>
      </div>
    </div>

    <!-- Installation & Setup Guide -->
    <div class="guide-box">
      <h3>Installation & Sideloading Instructions</h3>
      <ol class="guide-list">
        <li><strong>For Android Devices:</strong> Download the APK file directly to your phone. When prompted, enable <em>"Install unknown apps"</em> in Android Settings, then open the file to complete installation.</li>
        <li><strong>For Expo Go:</strong> Install <em>Expo Go</em> from the Google Play Store or iOS App Store. Ensure your phone is connected to the same Wi-Fi network (LAN IP: <code>${ip}</code>), then scan the QR code above.</li>
        <li><strong>For Desktop / Web Testing:</strong> Click <em>"Launch Worker Web App"</em> to open the Specialist Dashboard in a separate tab or visit <code>http://localhost:8082</code>.</li>
      </ol>
    </div>

    <footer class="footer">
      ZoAssist Monorepo Environment &bull; Backend: http://${ip}:4000 &bull; Expo Metro: http://${ip}:8081 &bull; Dedicated Worker Port: http://${ip}:8082
    </footer>
  </div>
</body>
</html>`;

  res.setHeader("Content-Type", "text/html; charset=UTF-8");
  return res.send(html);
});

export default router;
