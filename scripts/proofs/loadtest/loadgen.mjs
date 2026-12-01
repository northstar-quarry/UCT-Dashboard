// THE 500-MEMBER LOAD TEST: one shard of a protocol-level (HTTP, no browser) load generator against production.
// (2026-11-30, the lead; the owner delegated) READ ONLY: a fixed allowlist of GETs and the two SSE streams, nothing that
// writes (no preferences, track, beacon, client-errors, sync). Each simulated member is a session of a bench account (the
// account's cookies, shared by the shard's members on that account) doing what a member's chart board does, at a member's
// pace:
//   * a board of two charts (tf mix 1m 40% / 5m 25% / 15m 15% / D 20%; the second chart another intraday tf) and a
//     30-name watchlist from the cap universe
//   * BROWSING bursts (a symbol flip every 3-6 s for 30-90 s) and WATCHING spells (60-180 s with no flip)
//   * each flip, per chart: /api/bars first window, then the deep since= read, the history lake index + its newest pieces
//     (intraday), bars-history D on a first visit; the per-symbol page reads (research snapshot, ticker meta, markers,
//     single-stock ETFs, IPO); the bars stream re-subscribed
//   * every 60 s per chart a since= tail poll; every 5 s live-prices for the watchlist
//   * the page bundles at entry (bars-today-pack, breadthpack manifest, watchlists, alerts, auth/me)
//   * held open: /api/stream/bars (lat=1: server sent_ms) and /api/stream/prices (the watchlist, <= 50)
// RAMP: --start=<ISO UTC> --steps=50,150,300,500 --step-s=300 --shards=N --shard=k: this shard runs ceil(target/N) members
// per step (added over 30 s at each step's start), all ending at start + steps x step.
// ABORT (this shard's own traffic, every 10 s; the threshold held for 60 s): 5xx > 1% or p95 > 2 s, over everything but a
// stream refused at capacity (a FINDING, recorded, never an abort); and AT ONCE on any Cloudflare block (403 / 1010 / 1015
// / a challenge page): exit 3 (the workflow cancels the whole run).
// OUTPUT (--out=dir): requests.jsonl (one line per request), streams.jsonl (connects, refusals, event ages), windows.jsonl
// (10 s windows), abort.json when it aborted.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { AsyncLocalStorage } from 'node:async_hooks'
import { dirname, join } from 'node:path'

const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d }
const BASE = arg('base', 'https://uctintelligence.com')
const START = Date.parse(arg('start', new Date(Date.now() + 15000).toISOString()))
const STEPS = arg('steps', '50,150,300,500').split(',').map(Number)
const STEP_MS = Number(arg('step-s', '300')) * 1000
const SHARDS = Number(arg('shards', '1')), SHARD = Number(arg('shard', '0'))
const OUT = arg('out', 'out'); mkdirSync(OUT, { recursive: true })
const BROAD = JSON.parse(readFileSync(arg('universe', 'cap_universe.json'), 'utf8')).filter((s) => /^[A-Z][A-Z.\-]{0,5}$/.test(s))
// --names=broad (each member's 30-name watchlist from the whole cap universe, 3,639 names: mostly cache misses) or popular
// (the lead, 2026-12-01: real members cluster) the top ~200: the leader universe, then the prebuilt ETFs, then the prebuilt
// lists, in order, deduplicated (api/data beside the universe file)
const NAMES = arg('names', 'broad')
function popularNames() {
  const dir = dirname(arg('universe', 'cap_universe.json'))
  const walk = (o, acc) => { if (typeof o === 'string') { if (/^[A-Z][A-Z.]{0,5}$/.test(o)) acc.push(o) } else if (Array.isArray(o)) o.forEach((v) => walk(v, acc)); else if (o && typeof o === 'object') Object.values(o).forEach((v) => walk(v, acc)); return acc }
  const lead = JSON.parse(readFileSync(join(dir, 'leader_universe.json'), 'utf8')).tickers || []
  const etf = walk(JSON.parse(readFileSync(join(dir, 'prebuilt_etfs.json'), 'utf8')), [])
  const lists = walk(JSON.parse(readFileSync(join(dir, 'prebuilt_lists.json'), 'utf8')), [])
  return [...new Set([...lead, ...etf, ...lists])].slice(0, 200)
}
const UNIVERSE = NAMES === 'popular' ? popularNames() : BROAD
// --join-s (120): a step's new members join spread over its first N s (not all at once); every request carries `j` = 1 while
// its member is in its first 30 s (the join burst: boot reads + the first flip), so the report splits join from steady state
const JOIN_S = Number(arg('join-s', '120'))
const als = new AsyncLocalStorage()
const SEED = Number(arg('seed', '1')) * 7919 + SHARD * 104729
const DRY = arg('dry', '') === '1'
// --profile: 'member' (bursts of a flip every 3-6 s for 30-90 s, watching 60-180 s: ~1.5 req/s a member, dry run
// 46503265994) or 'open' (the lead, 2026-11-30: the case we must survive, the runbook's floor of ~3 req/s a member, as at
// the open: a flip every 3-5 s for 60-120 s, watching 20-60 s)
const PROFILE = arg('profile', 'member')
const PACE = PROFILE === 'open' ? { flip: [3000, 5000], burst: [60000, 120000], watch: [20000, 60000] } : { flip: [3000, 6000], burst: [30000, 90000], watch: [60000, 180000] }
// a browser's User-Agent (Cloudflare's Browser Integrity Check 1010-blocks curl / python agents); the same string a
// Chrome 158 on Linux sends
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'
const END = START + STEPS.length * STEP_MS
const perShard = (target) => Math.ceil(target / SHARDS)

// ---- deterministic randomness per shard
let rs = SEED >>> 0
const rnd = () => { rs = (rs * 1664525 + 1013904223) >>> 0; return rs / 4294967296 }
const pick = (a) => a[Math.floor(rnd() * a.length)]
const between = (a, b) => a + rnd() * (b - a)

// ---- accounts: BENCH_EMAIL/BENCH_PASSWORD[, _2]; a cookie jar per account (path-aware: the chart-edge cookie is per path)
const accounts = []
for (const n of ['', '_2', '_3', '_4']) { const e = process.env['BENCH_EMAIL' + n], p = process.env['BENCH_PASSWORD' + n]; if (e && p) accounts.push({ email: e, password: p, jar: [] }) }
if (!accounts.length) { console.error('no BENCH_EMAIL / BENCH_PASSWORD'); process.exit(2) }
const SECRETS = accounts.flatMap((a) => [a.email, a.password])
const scrub = (s) => { let t = String(s); for (const x of SECRETS) if (x) t = t.split(x).join('***'); return t }
function setCookies(jar, res) {
  const raw = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []
  for (const line of raw) {
    const [nv, ...attrs] = line.split(';'); const i = nv.indexOf('='); if (i < 0) continue
    const name = nv.slice(0, i).trim(), value = nv.slice(i + 1).trim()
    let path = '/'; for (const a of attrs) { const [k, v] = a.split('='); if (k.trim().toLowerCase() === 'path') path = (v || '/').trim() }
    const j = jar.findIndex((c) => c.name === name && c.path === path)
    if (j >= 0) jar.splice(j, 1)
    if (value) jar.push({ name, path, value })
  }
}
const cookieFor = (jar, path) => jar.filter((c) => path.startsWith(c.path)).sort((a, b) => b.path.length - a.path.length).map((c) => `${c.name}=${c.value}`).join('; ')

// ---- recording
const reqLog = [], streamLog = []
let curStep = -1
const flushLogs = () => {
  if (reqLog.length) { appendFileSync(`${OUT}/requests.jsonl`, reqLog.map((x) => JSON.stringify(x)).join('\n') + '\n'); reqLog.length = 0 }
  if (streamLog.length) { appendFileSync(`${OUT}/streams.jsonl`, streamLog.map((x) => JSON.stringify(x)).join('\n') + '\n'); streamLog.length = 0 }
}
let aborting = null
const win = { n: 0, e5: 0, e429: 0, data: [], web: [] }
const isData = (ep) => /^(bars|hist|stream|poll:bars-tail)/.test(String(ep || ''))   // the data path the p95 abort judges
const cfBlock = (status, ctype, text) => status === 403 || status === 1010 || status === 1015 || status === 429 && /cloudflare/i.test(text || '') || (/text\/html/.test(ctype || '') && /cf-chl|challenge-platform|Attention Required|Just a moment/i.test(text || ''))

// one GET: the endpoint class (for the tables), timing to headers and to the end, the server's own timing and edge route
async function get(acct, path, ep, { stream = false, signal } = {}) {
  const t0 = performance.now(), wall = Date.now()
  const me = als.getStore()
  const rec = { t: wall, step: curStep, ep, st: null, ttfb: null, ms: null, srv: null, edge: null, err: null, j: me && me.joined && wall - me.joined < 30000 ? 1 : 0 }
  try {
    const go = () => fetch(BASE + path, { headers: { 'user-agent': UA, accept: stream ? 'text/event-stream' : 'application/json, */*', cookie: cookieFor(acct.jar, path.split('?')[0]) }, signal, redirect: 'manual' })
    let res
    try { res = await go() } catch (e) {
      // (dry run 46507078176: 5 'fetch failed' at ~25 ms) a pooled keep-alive socket the far side had already closed: a
      // browser retries an idempotent GET once on a fresh connection, so this does too, and records that it did
      const code = (e && e.cause && (e.cause.code || e.cause.name)) || ''
      if (e && e.name === 'AbortError') throw e
      rec.retry = String(code || (e && e.message) || 'fetch failed').slice(0, 40)
      res = await go()
    }
    rec.st = res.status; rec.ttfb = Math.round(performance.now() - t0)
    rec.srv = res.headers.get('server-timing'); rec.edge = res.headers.get('x-bars-edge') || res.headers.get('x-bars-served-by')
    const ctype = res.headers.get('content-type') || ''
    if (stream) return { res, rec }   // the stream's caller reads (and records) it
    const body = await res.arrayBuffer()
    rec.ms = Math.round(performance.now() - t0); rec.bytes = body.byteLength
    let text = null
    if (res.status >= 400 || /text\/html/.test(ctype)) text = Buffer.from(body).toString('utf8', 0, Math.min(body.byteLength, 4000))
    if (cfBlock(res.status, ctype, text) && !(res.status === 403 && /application\/json/.test(ctype))) abort(`CLOUDFLARE: ${res.status} ${ctype} on ${ep}: ${(text || '').slice(0, 120).replace(/\s+/g, ' ')}`)
    if (res.status === 403 && /application\/json/.test(ctype)) rec.note = (text || '').slice(0, 80)
    record(rec)
    return { res, rec, body, json: /json/.test(ctype) && res.ok ? (() => { try { return JSON.parse(Buffer.from(body).toString('utf8')) } catch { return null } })() : null }
  } catch (e) {
    rec.ms = Math.round(performance.now() - t0); rec.err = String(e && e.name === 'AbortError' ? 'aborted' : `${(e && e.message) || e}${e && e.cause ? ' (' + (e.cause.code || e.cause.message || '') + ')' : ''}`).slice(0, 100)
    if (rec.err !== 'aborted') record(rec)
    return { rec }
  }
}
function record(rec) {
  reqLog.push(rec)
  win.n++; if (rec.st >= 500 || rec.err) win.e5++; if (rec.st === 429) win.e429++; if (rec.ms != null) (isData(rec.ep) ? win.data : win.web).push(rec.ms)
}

// ---- sign in: one login per account per shard (login is 5/min per IP)
async function login(acct) {
  const res = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'user-agent': UA, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ email: acct.email, password: acct.password }), redirect: 'manual' })
  setCookies(acct.jar, res)
  const ctype = res.headers.get('content-type') || ''
  const text = await res.text()
  if (cfBlock(res.status, ctype, text)) abort(`CLOUDFLARE on login: ${res.status}`)
  if (!res.ok || !acct.jar.some((c) => c.name === 'uct_session')) throw new Error(scrub(`login refused: ${res.status} ${text.slice(0, 120)}`))
}

// ---- the SSE streams: held open; each event's age (receive - server sent_ms, receive - ingest_ms)
async function holdStream(m, kind, path, ctl) {
  const acct = m.acct
  const { res, rec } = await get(acct, path, `stream:${kind}`, { stream: true, signal: ctl.signal })
  const s = { t: Date.now(), step: curStep, m: m.id, kind, ev: 'connect', st: rec.st, ttfb: rec.ttfb, err: rec.err }
  if (!res || !res.ok) {
    let reason = rec.err
    if (res) { try { const b = await res.text(); reason = b.slice(0, 120); if (cfBlock(res.status, res.headers.get('content-type') || '', b) && !(res.status === 403 && /json/.test(res.headers.get('content-type') || ''))) abort(`CLOUDFLARE: ${res.status} on stream:${kind}`) } catch { /* none */ } }
    s.ev = res && res.status === 503 ? 'refused' : 'failed'; s.reason = reason
    streamLog.push(s)
    // a refusal at capacity is the FINDING: recorded, not an error the abort counts; anything else counts
    if (!(res && res.status === 503 && /capacity/i.test(reason || ''))) record({ ...rec, ms: rec.ttfb })
    return false
  }
  record({ ...rec, ms: rec.ttfb })
  streamLog.push(s)
  const dec = new TextDecoder(); let buf = ''; let n = 0
  try {
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true })
      let i
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, i); buf = buf.slice(i + 2)
        const data = frame.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('')
        if (!data) continue
        const now = Date.now(); n++
        let j = null; try { j = JSON.parse(data) } catch { continue }
        const arr = Array.isArray(j) ? j : [j]
        for (const x of arr) {
          const sent = x && (x.sent_ms ?? (x.lat && x.lat.sent_ms)), ing = x && (x.ingest_ms ?? (x.lat && x.lat.ingest_ms))
          const ts = x && (x.ts ?? x.t ?? null)
          if (sent || ing || (kind === 'prices' && ts)) streamLog.push({ t: now, step: curStep, m: m.id, kind, ev: 'event', ageSent: sent ? now - sent : null, ageIngest: ing ? now - ing : null, ageTs: !sent && ts && ts > 1e12 ? now - ts : null })
        }
      }
    }
  } catch { /* aborted on a re-subscribe or the end */ }
  streamLog.push({ t: Date.now(), step: curStep, m: m.id, kind, ev: 'closed', events: n })
  return true
}

// ---- one simulated member
const TF_FIRST = { 1: 960, 5: 1152, 15: 1152, 30: 1152, 60: 1138, D: 600 }
const TF_DEEP = { 1: 20000, 5: 30000, 15: 30000, 30: 32000, 60: 8000 }
const indexCache = new Map()
async function lakeReads(m, sym, tf) {
  if (tf === 'D') return
  const series = String(tf)
  let idx = indexCache.get(sym)
  if (!idx) { const r = await get(m.acct, `/api/hist/v1/index/s-${encodeURIComponent(sym)}.json`, 'hist:index'); idx = r.json || null; if (idx) indexCache.set(sym, idx); if (indexCache.size > 400) indexCache.delete(indexCache.keys().next().value) }
  const per = idx && idx.series && idx.series[series]
  if (!per) return
  const ents = Object.entries(per).filter(([, e]) => e && Number.isFinite(e.crc) || (e && e.crc != null)).slice(-Math.floor(between(2, 5)))
  await Promise.all(ents.map(([period, e]) => get(m.acct, `/api/hist/v1/${series}/s-${encodeURIComponent(e.sym || sym)}/${e.period || period}.ubh?c=${e.crc}&o=${e.off}&n=${e.bytes}`, 'hist:piece')))
}
async function chartFlip(m, ch, sym) {
  const tf = ch.tf
  const first = await get(m.acct, `/api/bars/${encodeURIComponent(sym)}?tf=${tf}&bars=${TF_FIRST[tf]}&session=rth`, `bars:${tf}:first`)
  if (TF_DEEP[tf]) await get(m.acct, `/api/bars/${encodeURIComponent(sym)}?tf=${tf}&bars=${TF_DEEP[tf]}&session=rth&since=${Math.floor(Date.now() / 1000) - 6 * 3600}`, `bars:${tf}:deep`)
  await lakeReads(m, sym, tf)
  if (tf === 'D' && !m.seenD.has(sym)) { m.seenD.add(sym); const d = new Date(Date.now() - 86400000).toISOString().slice(0, 10); await get(m.acct, `/api/bars-history/${encodeURIComponent(sym)}?tf=D&bars=12500&d=${d}&r=2`, 'bars-history:D') }
  return first
}
async function flip(m, sym) {
  m.sym = sym
  const page = Promise.all([
    get(m.acct, `/api/research/snapshot/${sym}`, 'page:research-snapshot'),
    get(m.acct, `/api/ticker-meta/${sym}`, 'page:ticker-meta'),
    get(m.acct, `/api/chart/markers/${sym}?days=36500`, 'page:markers'),
    get(m.acct, `/api/single-stock-etfs/${sym}`, 'page:single-stock-etfs'),
    get(m.acct, `/api/ticker-ipo/${sym}`, 'page:ticker-ipo'),
  ])
  await Promise.all(m.charts.map((ch) => chartFlip(m, ch, sym)))
  await page
  resubscribeBars(m)
}
function resubscribeBars(m) {
  if (m.barsCtl) m.barsCtl.abort()
  const ctl = new AbortController(); m.barsCtl = ctl
  const pairs = [...new Set([...m.charts.filter((c) => c.tf !== 'D').map((c) => `${m.sym}:${c.tf}`), 'SPY:1'])].join(',')
  const run = async () => { while (!ctl.signal.aborted && !aborting && Date.now() < END) { const ok = await holdStream(m, 'bars', `/api/stream/bars?bars=${encodeURIComponent(pairs)}&session=rth&v=2&lat=1`, ctl); if (ctl.signal.aborted) return; await sleep(ok ? 1000 : 15000) } }
  run()
}
async function member(id, acct, startAt) {
  await sleep(Math.max(0, startAt - Date.now()))
  const store = als.getStore(); if (store) store.joined = Date.now()
  if (aborting || Date.now() >= END) return
  const tfA = pick(['1', '1', '1', '1', '5', '5', '5', '15', '15', 'D', 'D']) // ~40/25/15/20 by weight with D x2 of 11
  const tfB = pick(['5', '15', '60'].filter((x) => x !== tfA))
  const m = { id, acct, charts: [{ tf: tfA === 'D' ? 'D' : tfA }, { tf: tfB }], wl: Array.from({ length: 30 }, () => pick(UNIVERSE)), seenD: new Set(), sym: null, barsCtl: null }
  // the page bundles at entry
  await Promise.all([get(acct, '/api/auth/me', 'boot:auth-me'), get(acct, '/api/bars-today-pack', 'boot:bars-today-pack'), get(acct, '/api/breadthpack/manifest', 'boot:breadthpack'),
    get(acct, '/api/watchlists?include_prebuilt=0', 'boot:watchlists'), get(acct, '/api/watchlists/flagged', 'boot:flagged'), get(acct, '/api/alerts?limit=20', 'boot:alerts')])
  const pctl = new AbortController()
  ;(async () => { while (!pctl.signal.aborted && !aborting && Date.now() < END) { const ok = await holdStream(m, 'prices', `/api/stream/prices?tickers=${m.wl.slice(0, 50).join(',')}`, pctl); if (pctl.signal.aborted) return; await sleep(ok ? 1000 : 15000) } })()
  ;(async () => { while (!aborting && Date.now() < END) { await sleep(between(4500, 5500)); await get(acct, `/api/live-prices?tickers=${m.wl.slice(0, 30).join(',')}`, 'poll:live-prices') } })()
  ;(async () => { await sleep(between(0, 60000)); while (!aborting && Date.now() < END) { if (m.sym) for (const ch of m.charts) { if (ch.tf === 'D') continue; await get(acct, `/api/bars/${encodeURIComponent(m.sym)}?tf=${ch.tf}&bars=${TF_FIRST[ch.tf]}&session=rth&since=${Math.floor(Date.now() / 1000) - 2 * 60 * Number(ch.tf)}`, `poll:bars-tail:${ch.tf}`) } await sleep(60000) } })()
  await flip(m, pick(m.wl))
  while (!aborting && Date.now() < END) {
    const burstEnd = Date.now() + between(...PACE.burst)
    // OPEN LOOP (dry run 46507078176: awaiting each flip let a slow web set the pace, 2.2 req/s a member, not 3): a member
    // presses the next key on their own clock, whether or not the last chart's reads have finished; at most 3 flips of one
    // member in flight (a member does not out-type a frozen screen forever), and the waits are recorded as 'flip-skipped'
    while (!aborting && Date.now() < Math.min(burstEnd, END)) {
      await sleep(between(...PACE.flip))
      if ((m.inflight || 0) >= 3) { streamLog.push({ t: Date.now(), step: curStep, m: m.id, kind: 'member', ev: 'flip-skipped' }); continue }
      m.inflight = (m.inflight || 0) + 1
      flip(m, rnd() < 0.8 ? pick(m.wl) : pick(UNIVERSE)).finally(() => { m.inflight-- })
    }
    await sleep(between(...PACE.watch))
  }
  pctl.abort(); if (m.barsCtl) m.barsCtl.abort()
}

function abort(reason) {
  if (aborting) return
  aborting = reason
  writeFileSync(`${OUT}/abort.json`, JSON.stringify({ at: new Date().toISOString(), step: curStep, reason: scrub(reason) }))
  console.error(`ABORT: ${scrub(reason)}`)
}

// ---- the 10 s windows: the abort rule
const breaches = []
function windowTick() {
  const p95of = (a) => { a.sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(0.95 * a.length))] : null }
  const p95 = p95of(win.data), p95web = p95of(win.web)
  const w = { t: Date.now(), step: curStep, n: win.n, e5: win.e5, e429: win.e429, p95, p95web, nData: win.data.length, nWeb: win.web.length, rate5: win.n ? win.e5 / win.n : 0 }
  appendFileSync(`${OUT}/windows.jsonl`, JSON.stringify(w) + '\n')
  // (the lead's ruling b, 2026-11-30) 5xx > 1% over EVERYTHING; the p95 > 2 s abort judges the DATA PATH only (bars,
  // bars-history, hist, the stream connects; web's page reads are reported, not judged); a SAFETY STOP when web's own
  // p95 is over 10 s (no load piled onto a sick web). Each held 60 s.
  const why = []
  if (w.n >= 20 && w.rate5 > 0.01) why.push(`5xx ${(w.rate5 * 100).toFixed(2)}%`)
  if (w.nData >= 10 && p95 != null && p95 > 2000) why.push(`data-path p95 ${p95} ms`)
  if (w.nWeb >= 10 && p95web != null && p95web > 10000) why.push(`SAFETY STOP: web p95 ${p95web} ms`)
  breaches.push(why.length ? why.join(', ') : null)
  if (breaches.length > 6) breaches.shift()
  if (breaches.length === 6 && breaches.every(Boolean)) abort(`threshold held 60 s at step ${curStep} (${STEPS[curStep]} members): ${why.join(', ')}`)
  win.n = 0; win.e5 = 0; win.e429 = 0; win.data = []; win.web = []
  flushLogs()
}

async function main() {
  console.log(`shard ${SHARD}/${SHARDS}: ${accounts.length} account(s), start ${new Date(START).toISOString()}, steps ${STEPS.join('>')} x ${STEP_MS / 1000}s, profile ${PROFILE}, names ${NAMES} (${UNIVERSE.length}), join over ${JOIN_S}s, base ${BASE}${DRY ? ' (dry)' : ''}`)
  await sleep(Math.max(0, START - 60000 - Date.now()))
  for (const a of accounts) await login(a)
  console.log('signed in')
  const timer = setInterval(windowTick, 10000)
  const members = []
  let made = 0
  for (let s = 0; s < STEPS.length; s++) {
    const at = START + s * STEP_MS
    // (ramp 46562319215: the shards aborted at 02:56:31 but slept on to the next step at 03:00) wake on an abort
    while (!aborting && Date.now() < at) await sleep(Math.min(1000, Math.max(0, at - Date.now())))
    if (aborting) break
    curStep = s
    const want = perShard(STEPS[s])
    for (; made < want; made++) { const id = `${SHARD}.${made}`, ac = accounts[made % accounts.length], at2 = at + between(0, JOIN_S * 1000); members.push(als.run({ id, joined: null }, () => member(id, ac, at2))) }
    console.log(`${new Date().toISOString()} step ${s}: ${want} members on this shard (${STEPS[s]} in all)`)
  }
  while (!aborting && Date.now() < END) await sleep(1000)
  await Promise.race([Promise.allSettled(members), sleep(20000)])
  clearInterval(timer); windowTick()
  console.log(aborting ? `aborted: ${scrub(aborting)}` : 'done')
  process.exit(aborting ? 3 : 0)
}
main().catch((e) => { console.error(scrub(e && e.stack || e)); try { flushLogs() } catch { /* none */ } process.exit(1) })
