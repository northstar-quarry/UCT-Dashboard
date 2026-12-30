// THROWAWAY (frame builder, 2026-12-29): never on a branch. Real Chrome on the runner, no sign-in, no member data.
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import zlib from 'node:zlib'

const OUT = join(process.cwd(), '..', 'remote-out', 'frame'); mkdirSync(OUT, { recursive: true })
const lines = []; const say = (s) => { lines.push(String(s)); console.log(s); writeFileSync(join(OUT, `log-${process.env.VITEST_POOL_ID || process.pid}.txt`), lines.join('\n') + '\n') }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const J = JSON.stringify

// ── PNG
const T = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = T[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]), c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]) }
const png = (w, h, px) => { const h0 = Buffer.alloc(13); h0.writeUInt32BE(w, 0); h0.writeUInt32BE(h, 4); h0[8] = 8; h0[9] = 6; const raw = Buffer.alloc(h * (1 + w * 4)); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const p = px(x, y); for (let k = 0; k < 4; k++) raw[y * (1 + w * 4) + 1 + x * 4 + k] = p[k] } return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', h0), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]) }
const ONE = png(1, 1, () => [0, 0, 0, 0])
const logoOf = (sym) => { const a = sym.charCodeAt(0) * 9 % 200, b = sym.charCodeAt(1) * 7 % 200, clear = sym.endsWith('T'); return png(64, 64, (x, y) => { const r = Math.hypot(x - 32, y - 32); if (clear && r > 20) return [0, 0, 0, r > 24 ? 0 : 120]; return r < 14 ? [250, 250, 250, 255] : [a + 40, b + 30, 140, 255] }) }
function decode(buf) {
  let i = 8, w = 0, h = 0, ct = 6; const id = []
  while (i < buf.length) { const n = buf.readUInt32BE(i), t = buf.toString('latin1', i + 4, i + 8), d = buf.subarray(i + 8, i + 8 + n); if (t === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); ct = d[9] } else if (t === 'IDAT') id.push(d); i += 12 + n }
  const bpp = ct === 6 ? 4 : 3, raw = zlib.inflateSync(Buffer.concat(id)), st = w * bpp, out = Buffer.alloc(h * st)
  for (let y = 0; y < h; y++) { const f = raw[y * (st + 1)]; for (let x = 0; x < st; x++) { const v = raw[y * (st + 1) + 1 + x], a = x >= bpp ? out[y * st + x - bpp] : 0, b = y ? out[(y - 1) * st + x] : 0, c = x >= bpp && y ? out[(y - 1) * st + x - bpp] : 0; let p = 0; if (f === 1) p = a; else if (f === 2) p = b; else if (f === 3) p = (a + b) >> 1; else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c } out[y * st + x] = (v + p) & 255 } }
  return { w, h, bpp, px: out }
}
function diff(A, B) {
  if (A.equals(B)) return { same: true, bytes: true, n: 0 }
  const a = decode(A), b = decode(B); if (a.w !== b.w || a.h !== b.h) return { same: false, why: 'size' }
  const by = {}; let n = 0, max = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1
  for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) { let d = 0; for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(a.px[(y * a.w + x) * a.bpp + k] - b.px[(y * b.w + x) * b.bpp + k])); if (d) { n++; by[d] = (by[d] || 0) + 1; max = Math.max(max, d); x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y) } }
  return { same: n === 0, bytes: false, n, max, by, box: n ? [x0, y0, x1, y1] : null }
}

// ── the two sides: the working tree's logo (after) and master's (before)
const BEFORE = { '/src/components/CompanyLogo.jsx': 'src/lab/frame/before/CompanyLogo.jsx.txt', '/src/components/CompanyLogo.module.css': 'src/lab/frame/before/CompanyLogo.module.css.txt' }
const beforePlugin = { name: 'lab-before', enforce: 'pre', load(id) { const p = id.split('?')[0].replace(/\\/g, '/'); for (const k of Object.keys(BEFORE)) if (p.endsWith(k)) return readFileSync(BEFORE[k], 'utf8'); return null } }
const logos = { name: 'lab-logos', configureServer(s) { s.middlewares.use((req, res, next) => { const u = new URL(req.url, 'http://x'), m = /^\/api\/ticker-logo\/([A-Z]+)$/.exec(u.pathname); if (m) { const k = m[1].slice(-1); if (k === 'F') { res.statusCode = 500; res.end('no'); return } res.setHeader('Content-Type', 'image/png'); res.setHeader('Cache-Control', 'public, max-age=300'); res.end(k === 'M' ? ONE : logoOf(m[1])); return } if (u.pathname.startsWith('/api/')) { res.statusCode = 404; res.setHeader('Content-Type', 'application/json'); res.end('{}'); return } next() }) } }
const serve = async (side, port) => { const s = await createServer({ configFile: false, root: process.cwd(), logLevel: 'error', cacheDir: join(tmpdir(), `vite-lab-${side}`), plugins: [react(), logos, ...(side === 'before' ? [beforePlugin] : [])], optimizeDeps: { exclude: ['quickjs-emscripten-core', '@jitl/quickjs-wasmfile-release-sync'], include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-dev-runtime', 'lightweight-charts', 'swr'] }, server: { host: '127.0.0.1', port, strictPort: true, hmr: false, watch: null, fs: { strict: false } } }); await s.listen(); return s }

// ── Chrome over its pipe
async function chrome(extra = [], dsf = 1) {
  let bin = null; for (const b of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) { try { bin = execFileSync('which', [b]).toString().trim(); break } catch { /* next */ } }
  if (!bin) throw new Error('no Chrome on this runner')
  const args = ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--remote-debugging-pipe', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'lab-chrome-'))}`, '--window-size=1500,1000', `--force-device-scale-factor=${dsf}`, '--no-first-run', '--no-default-browser-check', '--hide-scrollbars=false', ...extra, 'about:blank']
  const p = spawn(bin, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  let buf = [], id = 0; const wait = new Map(), subs = new Set()
  p.stdio[4].on('data', (d) => { let from = 0, i; while ((i = d.indexOf(0, from)) >= 0) { buf.push(d.subarray(from, i)); const m = JSON.parse(Buffer.concat(buf).toString()); buf = []; from = i + 1; if (m.id && wait.has(m.id)) { const [ok, no] = wait.get(m.id); wait.delete(m.id); m.error ? no(new Error(m.error.message)) : ok(m.result) } else for (const f of subs) f(m) } if (from < d.length) buf.push(d.subarray(from)) })
  const send = (method, params = {}, sessionId) => new Promise((ok, no) => { const n = ++id; wait.set(n, [ok, no]); p.stdio[3].write(J({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0') })
  const { product } = await send('Browser.getVersion')
  return { bin, product, send, on: (f) => subs.add(f), kill: () => p.kill('SIGKILL') }
}
async function tab(b, url, dsf = 1) {
  const { targetId } = await b.send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await b.send('Target.attachToTarget', { targetId, flatten: true })
  const send = (m, p) => b.send(m, p, sessionId); const errs = []; let LT = null, tr = [], trDone = null
  b.on((m) => { if (m.method === 'Tracing.dataCollected') tr.push(...m.params.value); if (m.method === 'Tracing.tracingComplete' && trDone) trDone(); if (m.sessionId !== sessionId) return; if (m.method === 'Runtime.exceptionThrown') errs.push(String(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0, 300)); if (m.method === 'LayerTree.layerTreeDidChange' && m.params.layers) LT = m.params.layers })
  await send('Page.enable'); await send('Runtime.enable'); await send('DOM.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1484, height: 911, deviceScaleFactor: dsf, mobile: false })
  const ask = async (e) => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(String(r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 300)); return r.result.value }
  const T0 = { send, ask, errs, close: () => b.send('Target.closeTarget', { targetId }) }
  T0.go = async (u) => { await send('Page.navigate', { url: u }); const t = Date.now(); while (Date.now() - t < 150000) { await sleep(300); let s = null; try { s = await ask('window.__lab&&document.querySelector("[data-company-logo]")?__lab.state():null') } catch { s = null } if (s && s.n) return s } throw new Error(`the lab page did not come up: ${errs.slice(0, 3).join(' | ')}`) }
  T0.settled = async () => { const t = Date.now(); let s = null; while (Date.now() - t < 60000) { s = await ask('__lab.state()'); if (s.covered + s.done === s.n && s.anims === 0 && s.fonts === 'loaded') break; await sleep(200) } await sleep(400); return ask('__lab.state()') }
  T0.shot = async (clip) => Buffer.from((await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, ...(clip ? { clip: { ...clip, scale: 1 } } : {}) })).data, 'base64')
  T0.style = (css) => ask(`(()=>{let s=document.getElementById('lab-style');if(!s){s=document.createElement('style');s.id='lab-style';document.head.appendChild(s)}s.textContent=${J(css)};return new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(()=>r(1),80))))})()`)
  T0.layers = async () => {
    await send('LayerTree.enable'); LT = null
    await ask(`new Promise(r=>{const c=document.querySelector('[data-card="list"]')||document.body;c.style.outline='1px solid transparent';requestAnimationFrame(()=>{c.style.outline='';requestAnimationFrame(()=>setTimeout(()=>r(1),250))})})`)
    const out = []; for (const L of LT || []) { let why = []; try { const r = await send('LayerTree.compositingReasons', { layerId: L.layerId }); why = r.compositingReasonIds?.length ? r.compositingReasonIds : r.compositingReasons } catch { why = ['?'] } let who = 'no node'; if (L.backendNodeId) try { const { object } = await send('DOM.resolveNode', { backendNodeId: L.backendNodeId }); const v = await send('Runtime.callFunctionOn', { objectId: object.objectId, returnByValue: true, functionDeclaration: 'function(){const e=this.nodeType===1?this:null;if(!e)return this.nodeName;const c=e.closest("[data-card]");return (c?c.dataset.card:"page")+" "+e.tagName.toLowerCase()+"."+String(e.className&&e.className.baseVal===undefined?e.className:"").split(/\\s+/)[0]}' }); who = v.result.value } catch { who = '?' } out.push({ who, why: (why || []).join('+'), draws: L.drawsContent, w: Math.round(L.width), h: Math.round(L.height) }) }
    await send('LayerTree.disable'); return out
  }
  T0.trace = async (fn, cats = null) => { tr = []; const done = new Promise((r) => { trDone = r }); await b.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { recordMode: 'recordUntilFull', includedCategories: cats || ['devtools.timeline', 'disabled-by-default-devtools.timeline'], excludedCategories: ['*'] } }); await fn(); await b.send('Tracing.end'); await done; trDone = null; return tr }
  if (url) await T0.go(url)
  return T0
}
const sum = (ls) => { const by = {}; for (const l of ls) { const k = `${l.who} | ${l.why || 'none'}${l.draws ? '' : ' (draws nothing)'}`; by[k] = (by[k] || 0) + 1 } return by }
const FIX2 = 'canvas:not([style*="absolute"]){position:relative;z-index:1}'
const q = (v, p) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null }


export { OUT, say, sleep, J, diff, decode, serve, chrome, tab, sum, FIX2, q }
