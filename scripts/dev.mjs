#!/usr/bin/env node

import { spawn, execSync } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const backendDir = path.join(rootDir, 'apps', 'backend');
const mobileDir = path.join(rootDir, 'apps', 'mobile');

// Terminal colors
const cyan = '\x1b[36m';
const green = '\x1b[32m';
const yellow = '\x1b[33m';
const magenta = '\x1b[35m';
const bold = '\x1b[1m';
const reset = '\x1b[0m';

// Loopback + RFC 1918 private IPv4 ranges (mirrors isLocalOrPrivateHost in apps/mobile/src/lib/api.ts).
const LOCAL_OR_PRIVATE_HOST =
  /^(?:localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})$/i;
// Virtual adapters (Docker, VPNs, VMs) are unreachable from a phone on the same Wi-Fi.
const VIRTUAL_IFACE = /^(?:docker|br-|veth|virbr|vboxnet|vmnet|utun|tun|tap|llw|awdl|bridge|zt|tailscale|wg)/i;

function isPrivateLanIp(address) {
  return LOCAL_OR_PRIVATE_HOST.test(address) && !address.startsWith('127.') && address !== 'localhost';
}

/** Best private LAN IPv4 of this machine (Wi-Fi/Ethernet first), or null when offline. */
function getLanIp() {
  const interfaces = os.networkInterfaces();
  const candidates = [];
  for (const name of Object.keys(interfaces)) {
    if (VIRTUAL_IFACE.test(name)) continue;
    for (const netInfo of interfaces[name] || []) {
      if (netInfo.family !== 'IPv4' || netInfo.internal) continue;
      if (!isPrivateLanIp(netInfo.address)) continue;
      const preferred = /^(?:en\d|eth\d|wlan\d|wl|Wi-?Fi|Ethernet)/i.test(name);
      candidates.push({ address: netInfo.address, preferred });
    }
  }
  candidates.sort((a, b) => Number(b.preferred) - Number(a.preferred));
  return candidates[0]?.address ?? null;
}

function checkPortOpen(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(1000);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => {
      resolve(false);
    });
    socket.connect(port, host);
  });
}

async function ensureMongoDb() {
  const isUp = await checkPortOpen(27017);
  if (isUp) {
    console.log(`${green}✔${reset} MongoDB is already running on port 27017`);
    return;
  }

  console.log(`${yellow}⚡${reset} Starting MongoDB via Docker...`);
  try {
    const psOut = execSync('docker ps -a --filter name=zoassist-mongo --format "{{.Names}}"', {
      encoding: 'utf-8',
    }).trim();

    if (psOut.includes('zoassist-mongo')) {
      execSync('docker start zoassist-mongo', { stdio: 'inherit' });
    } else {
      execSync('docker run -d --name zoassist-mongo -p 27017:27017 mongo:7.0', { stdio: 'inherit' });
    }

    // Wait for Mongo to become ready
    for (let i = 0; i < 15; i++) {
      if (await checkPortOpen(27017)) {
        console.log(`${green}✔${reset} MongoDB started successfully on port 27017`);
        return;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    console.warn(`${yellow}⚠${reset} MongoDB started but port 27017 is taking time to accept connections.`);
  } catch (err) {
    console.error(`${yellow}⚠ Could not automatically start Docker container 'zoassist-mongo'. Please ensure MongoDB is running.${reset}`);
  }
}

/**
 * Point the mobile app at this machine's backend.
 *
 * - `--local` or ZOASSIST_MOBILE_API_HOST=localhost: http://localhost:4000/v1 (web/simulator only).
 * - ZOASSIST_MOBILE_API_HOST=<host>: that host.
 * - default: the current private LAN IP (so Expo Go on a phone can reach the API), falling back
 *   to localhost when the machine has no LAN.
 *
 * The web app swaps any local/private host for the page's own hostname at runtime, so a LAN
 * value never breaks http://localhost:8081. A non-local URL (e.g. a deployed https API) that
 * someone configured on purpose is never overwritten, and other .env lines are preserved.
 */
function syncMobileEnv(lanIp) {
  const envPath = path.join(mobileDir, '.env');
  const override = (process.env.ZOASSIST_MOBILE_API_HOST || '').trim();
  const forceLocal = process.argv.includes('--local') || override.toLowerCase() === 'localhost';
  const host = forceLocal ? 'localhost' : override || lanIp || 'localhost';
  const apiUrl = `http://${host}:4000/v1`;

  const content = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf-8') : '';
  const lineMatch = /^EXPO_PUBLIC_API_URL=(.*)$/m.exec(content);

  if (lineMatch && !override && !forceLocal) {
    const current = lineMatch[1].trim();
    const currentHost = /^https?:\/\/([^/:]+)/i.exec(current)?.[1];
    if (current && (!currentHost || !LOCAL_OR_PRIVATE_HOST.test(currentHost))) {
      console.log(`${green}✔${reset} Mobile config kept (non-local API): EXPO_PUBLIC_API_URL=${current}`);
      return;
    }
  }

  let next;
  if (lineMatch) {
    next = content.replace(/^EXPO_PUBLIC_API_URL=.*$/m, `EXPO_PUBLIC_API_URL=${apiUrl}`);
  } else {
    next = `${content}${content && !content.endsWith('\n') ? '\n' : ''}EXPO_PUBLIC_API_URL=${apiUrl}\n`;
  }
  if (next !== content) fs.writeFileSync(envPath, next);

  const where = host === 'localhost' ? 'this machine only' : 'LAN devices + web';
  console.log(`${green}✔${reset} Mobile config synced (${where}): EXPO_PUBLIC_API_URL=${apiUrl}`);
}

function waitForHealth(url, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const interval = setInterval(() => {
      http.get(url, (res) => {
        if (res.statusCode === 200) {
          clearInterval(interval);
          resolve(true);
        }
      }).on('error', () => {
        if (Date.now() - start > timeoutMs) {
          clearInterval(interval);
          reject(new Error(`Timed out waiting for backend at ${url}`));
        }
      });
    }, 500);
  });
}

function startWorkerAppServer(lanIp) {
  const lanHost = lanIp || 'localhost';
  const server = http.createServer((req, res) => {
    const hostHeader = req.headers.host || 'localhost:8082';
    const clientHost = hostHeader.split(':')[0];
    const targetHost = (clientHost === 'localhost' || clientHost === '127.0.0.1') ? 'localhost' : lanHost;
    const url = new URL(req.url || '/', `http://${hostHeader}`);

    // Health / probe
    if (url.pathname === '/health' || url.pathname === '/ping') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', service: 'zoassist-worker-app', port: 8082 }));
      return;
    }

    // Direct download links
    if (url.pathname === '/download' || url.pathname === '/download/worker') {
      res.writeHead(302, { Location: `http://${targetHost}:4000/download/worker` });
      res.end();
      return;
    }

    if (url.pathname === '/apk' || url.pathname === '/download/worker-app.apk') {
      res.writeHead(302, { Location: `http://${targetHost}:4000/download/worker-app.apk` });
      res.end();
      return;
    }

    // Default route: route straight to Worker App on Expo Web (/partner/login)
    const targetPath = url.pathname === '/' ? '/partner/login' : url.pathname;
    res.writeHead(302, { Location: `http://${targetHost}:8081${targetPath}${url.search}` });
    res.end();
  });

  server.listen(8082, '0.0.0.0', () => {
    console.log(`${green}✔${reset} Dedicated Worker App service active on port 8082`);
  });

  return server;
}

async function main() {
  const lanIp = getLanIp();
  const lanHost = lanIp || 'localhost';

  console.log(`\n${bold}${cyan}========================================================================${reset}`);
  console.log(`${bold}${cyan}           🚀 INITIALIZING ZOASSIST LOCAL ENVIRONMENT                  ${reset}`);
  console.log(`${bold}${cyan}========================================================================${reset}\n`);

  // 1. Ensure Database
  await ensureMongoDb();

  // 2. Sync Mobile .env with LAN IP for real device testing
  syncMobileEnv(lanIp);

  // 3. Start Backend
  console.log(`${yellow}⚡${reset} Starting backend on port 4000...`);
  // Create the log directory before opening the stream (a fresh clone has no .cache/).
  fs.mkdirSync(path.join(rootDir, '.cache'), { recursive: true });
  const backendLogStream = fs.createWriteStream(path.join(rootDir, '.cache', 'backend.log'), { flags: 'a' });

  const backendProc = spawn('npm', ['run', 'dev', '--workspace=apps/backend'], {
    cwd: rootDir,
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: true,
  });

  backendProc.stdout.pipe(backendLogStream);
  backendProc.stderr.pipe(backendLogStream);

  // Wait for health endpoint
  try {
    await waitForHealth('http://127.0.0.1:4000/v1/health', 15000);
    console.log(`${green}✔${reset} Backend API healthy and ready!\n`);
  } catch (e) {
    console.warn(`${yellow}⚠ Backend took longer than expected to report healthy, continuing...${reset}\n`);
  }

  // 4. Start Dedicated Worker App Server
  const workerServer = startWorkerAppServer(lanIp);

  // 5. Print Dashboard Links Banner
  console.log(`${bold}${green}========================================================================${reset}`);
  console.log(`${bold}${green}                     🌟 ZOASSIST SERVICES READY                         ${reset}`);
  console.log(`${bold}${green}========================================================================${reset}`);
  console.log(`  ${bold}📊 Database:${reset}           mongodb://127.0.0.1:27017/zoassist (Docker: zoassist-mongo)`);
  console.log(`  ${bold}⚙️  Backend API:${reset}        http://localhost:4000/v1 (LAN: http://${lanHost}:4000/v1)`);
  console.log(`  ${bold}🩺 Health Check:${reset}       http://localhost:4000/v1/health`);
  console.log(`  ${bold}🛡️  Admin Portal:${reset}       http://localhost:4000/admin/`);
  console.log(`  ${bold}🛒 Customer Web App:${reset}    http://localhost:8081  (or press 'w' below)`);
  console.log(`  ${bold}👷 Worker Web App:${reset}      http://localhost:8082  (or http://localhost:8081/partner/login)`);
  console.log(`  ${bold}📱 Worker Mobile App:${reset}   exp://${lanHost}:8081/--/partner/login`);
  console.log(`  ${bold}📥 Worker App Download:${reset} http://localhost:4000/download/worker (LAN: http://${lanHost}:4000/download/worker)`);
  console.log(`  ${bold}📦 Direct APK Download:${reset} http://localhost:4000/download/worker-app.apk`);
  console.log(`${bold}${green}========================================================================${reset}\n`);

  // Handle shutdown cleanly
  const cleanup = () => {
    console.log(`\n${yellow}Shutting down ZoAssist development services...${reset}`);
    backendProc.kill('SIGINT');
    try {
      workerServer.close();
    } catch {}
    process.exit(0);
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  // 6. Start Expo Mobile / Web Bundler
  const expoProc = spawn('npx', ['expo', 'start'], {
    cwd: mobileDir,
    stdio: 'inherit',
    shell: true,
  });

  expoProc.on('exit', (code) => {
    cleanup();
  });
}

main().catch((err) => {
  console.error('Error starting dev environment:', err);
  process.exit(1);
});
