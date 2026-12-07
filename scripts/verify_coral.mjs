#!/usr/bin/env node
/**
 * Headless Chrome CDP Visual Verification & Labeled Contact Sheet Builder for coral.html
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(PROJECT_ROOT, 'dist');
const OUT_DIR = path.join(PROJECT_ROOT, '.world-check');
fs.mkdirSync(OUT_DIR, { recursive: true });

const WIDTH = 1280;
const HEIGHT = 720;
const CAMS = ['hero', 'wide', 'closeup', 'seam', 'top', 'back'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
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
  close() {
    this.ws.close();
  }
}

async function run() {
  const qArg = process.argv.find((a) => a.startsWith('--q='));
  const qVal = qArg ? qArg.slice(4) : '2';

  const { server, port } = await startServer(DIST_DIR);
  const chromeBin = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coral-cdp-'));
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

    const baseUrl = `http://127.0.0.1:${port}/coral.html?cam=hero&q=${qVal}&debug`;
    await cdp.send('Page.navigate', { url: baseUrl });

    const t0 = Date.now();
    let ready = false;
    while (Date.now() - t0 < 25000) {
      const res = await cdp.send('Runtime.evaluate', {
        expression: 'Boolean(window.__WORLD_READY__)',
        returnByValue: true,
      });
      if (res.result?.value === true) {
        ready = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    const errors = cdp.events
      .filter((e) => e.method === 'Runtime.exceptionThrown' || (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error'))
      .map((e) => JSON.stringify(e.params));

    if (!ready) {
      console.error('TIMEOUT waiting for __WORLD_READY__! Errors:', errors);
      process.exit(1);
    }

    const statsRes = await cdp.send('Runtime.evaluate', {
      expression: `(async () => {
        // Measure live frame time over 24 animated frames
        window.__CORAL_API__?.setFreeze(false);
        const times = [];
        let prev = performance.now();
        for (let i = 0; i < 24; i++) {
          await new Promise(r => requestAnimationFrame(r));
          const now = performance.now();
          times.push(now - prev);
          prev = now;
        }
        window.__CORAL_API__?.setFreeze(true);
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const avgMs = times.reduce((a, b) => a + b, 0) / times.length;
        return JSON.stringify({
          stats: window.__CORAL_API__?.getStats(),
          perf: { avgFrameMs: Number(avgMs.toFixed(2)), fps: Number((1000 / avgMs).toFixed(1)) },
          bgCheck: (() => {
            const c = document.getElementById('coral-canvas');
            const gl = c.getContext('webgl2') || c.getContext('webgl');
            const px = new Uint8Array(4);
            gl.readPixels(12, 12, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
            return Array.from(px);
          })()
        });
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    console.log('METRICS:', statsRes.result?.value);
    console.log('CONSOLE ERRORS:', errors.length, errors.length ? errors : '');

    const shotsB64 = {};
    for (const cam of CAMS) {
      await cdp.send('Runtime.evaluate', {
        expression: `window.__CORAL_API__.setCamera('${cam}');`,
      });
      await cdp.send('Runtime.evaluate', {
        expression: `new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))))`,
        awaitPromise: true,
      });
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      shotsB64[cam] = shot.data;
      const outPath = path.join(OUT_DIR, `coral-${cam}.png`);
      fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'));
      console.log(`Saved ${outPath}`);
    }

    // Stitch crisp labeled 3x2 contact sheet using Chrome's 2D Canvas!
    const sheetDataUrl = await cdp.send('Runtime.evaluate', {
      expression: `(async () => {
        const shots = ${JSON.stringify(shotsB64)};
        const cams = ${JSON.stringify(CAMS)};
        const cw = 640, ch = 360;
        const canvas = document.createElement('canvas');
        canvas.width = cw * 3;
        canvas.height = ch * 2;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        for (let i = 0; i < cams.length; i++) {
          const name = cams[i];
          const img = new Image();
          img.src = 'data:image/png;base64,' + shots[name];
          await img.decode();
          const gx = (i % 3) * cw;
          const gy = Math.floor(i / 3) * ch;
          ctx.drawImage(img, gx, gy, cw, ch);
          ctx.strokeStyle = 'rgba(0,0,0,0.12)';
          ctx.lineWidth = 1;
          ctx.strokeRect(gx + 0.5, gy + 0.5, cw - 1, ch - 1);
          ctx.fillStyle = 'rgba(20,16,20,0.72)';
          ctx.fillRect(gx + 10, gy + 10, 118, 26);
          ctx.fillStyle = '#ffffff';
          ctx.font = '600 13px -apple-system, sans-serif';
          ctx.fillText(name.toUpperCase(), gx + 20, gy + 28);
        }
        return canvas.toDataURL('image/png').split(',')[1];
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });

    const sheetPath = path.join(OUT_DIR, 'coral-contact-sheet.png');
    fs.writeFileSync(sheetPath, Buffer.from(sheetDataUrl.result.value, 'base64'));
    console.log(`Contact sheet written: ${sheetPath}`);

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
