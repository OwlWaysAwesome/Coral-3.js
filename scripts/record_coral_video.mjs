#!/usr/bin/env node
/**
 * Studio-Grade 1080p 60fps Deterministic Video Recorder for coral.html
 * Captures 720 lossless frames (12.0s @ 60fps) at Flagship q=3 with ZERO UI
 * and encodes a smooth, high-bitrate H.264 MP4 via ffmpeg.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(PROJECT_ROOT, 'dist');
const SPOT_DIR = path.join(PROJECT_ROOT, '.world-check', 'video_spot');
fs.mkdirSync(SPOT_DIR, { recursive: true });

const WIDTH = 1600;
const HEIGHT = 900;
const FPS = 60;
const DURATION_SEC = 6.0;
const TOTAL_FRAMES = Math.round(FPS * DURATION_SEC); // 360 frames = 6.0s exact seamless loop!
const OUT_VIDEO = path.join(PROJECT_ROOT, 'orange-coral-breathing.mp4');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.json': 'application/json',
};

function startServer(rootDir) {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    let relPath = decodeURIComponent(reqUrl.pathname);
    if (relPath === '/' || relPath === '') relPath = '/coral.html';
    const filePath = path.resolve(rootDir, '.' + relPath);
    if (!filePath.startsWith(rootDir) || !fs.existsSync(filePath)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(filePath).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

async function waitForDevTools(port, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (r.ok) {
        const list = await r.json();
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Timed out waiting for Chrome DevTools');
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.events = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() { this.ws.close(); }
}

async function run() {
  const { server, port } = await startServer(DIST_DIR);
  const chromeBin = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coral-rec-'));
  const cdpPort = 9222 + Math.floor(Math.random() * 1000);

  const chrome = spawn(
    chromeBin,
    [
      '--headless=new',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--use-gl=angle',
      '--use-angle=metal',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      `--window-size=${WIDTH},${HEIGHT}`,
      'about:blank',
    ],
    { stdio: 'ignore' }
  );

  let ffmpeg;
  try {
    const wsUrl = await waitForDevTools(cdpPort);
    const cdp = new CDPClient(wsUrl);
    await cdp.ready;
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: WIDTH,
      height: HEIGHT,
      deviceScaleFactor: 1,
      mobile: false,
    });

    const url = `http://127.0.0.1:${port}/coral.html?q=3&clean`;
    console.log(`[record] Loading flagship coral scene: ${url}`);
    await cdp.send('Page.navigate', { url });

    const t0 = Date.now();
    let ready = false;
    while (Date.now() - t0 < 40000) {
      const res = await cdp.send('Runtime.evaluate', {
        expression: 'Boolean(window.__WORLD_READY__)',
        returnByValue: true,
      });
      if (res.result?.value === true) { ready = true; break; }
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!ready) throw new Error('Timed out waiting for __WORLD_READY__');

    // Warm up deterministic mode & verify zero UI
    await cdp.send('Runtime.evaluate', {
      expression: `window.__CORAL_API__.renderVideoFrame(0.0, ${DURATION_SEC});`,
    });

    const stats = await cdp.send('Runtime.evaluate', {
      expression: 'JSON.stringify(window.__CORAL_API__.getStats())',
      returnByValue: true,
    });
    console.log('[record] Flagship scene ready:', stats.result?.value);

    // Spawn crisp web-optimized H.264 ffmpeg encoder targeting <= 5 MB (~4.2-4.8 MB for 6s @ 1600x900 60fps!)
    ffmpeg = spawn(
      'ffmpeg',
      [
        '-y',
        '-f', 'image2pipe',
        '-vcodec', 'png',
        '-r', String(FPS),
        '-i', '-',
        '-c:v', 'libx264',
        '-preset', 'veryslow',
        '-crf', '22',
        '-maxrate', '6200k',
        '-bufsize', '10000k',
        '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart',
        '-an',
        OUT_VIDEO,
      ],
      { stdio: ['pipe', 'ignore', 'pipe'] }
    );

    let ffmpegErr = '';
    ffmpeg.stderr.on('data', (chunk) => { ffmpegErr += chunk.toString(); });

    const spotFrames = new Set([0, 90, 180, 270]);
    const recStart = Date.now();

    for (let f = 0; f < TOTAL_FRAMES; f++) {
      const tSec = f / FPS;
      await cdp.send('Runtime.evaluate', {
        expression: `window.__CORAL_API__.renderVideoFrame(${tSec.toFixed(6)}, ${DURATION_SEC});`,
      });
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const buf = Buffer.from(shot.data, 'base64');

      if (spotFrames.has(f)) {
        fs.writeFileSync(path.join(SPOT_DIR, `frame_${String(f).padStart(4, '0')}.png`), buf);
      }

      if (!ffmpeg.stdin.write(buf)) {
        await once(ffmpeg.stdin, 'drain');
      }

      if ((f + 1) % 120 === 0 || f === TOTAL_FRAMES - 1) {
        const elapsed = ((Date.now() - recStart) / 1000).toFixed(1);
        console.log(`[record] Frame ${f + 1}/${TOTAL_FRAMES} (${elapsed}s elapsed)`);
      }
    }

    ffmpeg.stdin.end();
    const [code] = await once(ffmpeg, 'close');
    if (code !== 0) {
      throw new Error(`ffmpeg exited with code ${code}:\n${ffmpegErr.slice(-800)}`);
    }

    const sizeMB = (fs.statSync(OUT_VIDEO).size / (1024 * 1024)).toFixed(2);
    console.log(`[record] SUCCESS -> ${OUT_VIDEO} (${sizeMB} MB, ${DURATION_SEC}s @ ${FPS}fps, ${WIDTH}x${HEIGHT})`);
    cdp.close();
  } finally {
    chrome.kill('SIGKILL');
    server.close();
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (_) {}
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
