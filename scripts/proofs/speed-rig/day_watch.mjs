// day_watch.mjs <out.jsonl> --until=<UTC ISO> | --minutes=<n> [--show=stand|grid|away] [--ls=uct.dayLive=1,...] [--port=9441] [--dist=<vite build>] [--first=<UTC ISO>] [--gone=2,5,20]
// day_watch.mjs --read <out.jsonl> [YYYY-MM-DD]
// THE NEW DAY'S CANDLE ON A CHART THAT STOOD OPEN SINCE BEFORE 9:30 (2027-01-01). One browser of its own, nobody's board touched (the account's reads get this board put in, its
// writes are answered here), nothing pressed in `stand` and `grid`:
//   stand   four charts: NVDA daily, TSLA weekly, AAPL monthly, SPY daily
//   grid    the Multi Chart view, 3 x 3: seven daily charts, one weekly, one monthly
//   away    one daily chart and a list: from --first on, every 45 s another row and back again after 2, 5 or 20 s: does the candle go with the next trade?
//   quiet   (2027-01-02) names that do not trade every second (--names=A,B,...,REST), one chart of --tf=D|W|M and a list of just those: each is opened, left for --gone=600 s and opened
//           again, at moments that go by the clock, so that two browsers (with a switch and without it) leave and come back together and neither keeps a name warm on the server for
//           the other. --slow=<ms>: the first answer after a return is held back so long. Is the price the newest one, or the last visit's?
// Ten looks a second at every chart's newest candle (each change is written down with the moment), once a minute the chart's last candles with their volume beside the server's own
// answer of that moment. --read: seconds from the open to today's candle, the longest time a candle stood still, the volume against the server's, and after each return how long the candle
// stood. Signs in with BENCH_* (PROOF_* wins), signs out at the end.
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const HERE = dirname(fileURLToPath(import.meta.url)).replace(/\\/g, '/')
const RIG = existsSync(`${HERE}/launch.mjs`) ? HERE : 'C:/uct-worktrees/first-read-lab/scripts/proofs/speed-rig'
const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d }
const sec = (ms) => (ms / 1000).toFixed(1)
const ymd = (t) => new Date(t * 1000).toISOString().slice(0, 10)
const q = (v, x) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * x))] : null }
/** The label today's candle carries: a day its date, a week its Friday, a month its first. */
const label = (tf, day) => {
  const d = new Date(`${day}T00:00:00Z`)
  if (tf === 'W') { d.setUTCDate(d.getUTCDate() + ((5 - d.getUTCDay() + 7) % 7)); return d.toISOString().slice(0, 10) }
  return tf === 'M' ? `${day.slice(0, 7)}-01` : day
}

if (process.argv[2] === '--read') {
  const rows = readFileSync(process.argv[3], 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)), day = process.argv[4] || new Date().toISOString().slice(0, 10)
  const open = Date.parse(`${day}T14:30:00Z`), head = rows.find((r) => r.opened), log = rows.flatMap((r) => r.log || []), end = rows.at(-1).at
  console.log(`${process.argv[3]}: ${head.show}, page ${head.page}, up ${new Date(head.at).toISOString()}, switches ${head.ls || 'none'}`)
  for (const { id, sym, tf } of head.opened) {
    const mine = log.filter((x) => x[1] === id && x[2] === sym), want = label(tf, day), first = mine.find((x) => ymd(x[3]) === want)
    const from = first ? Math.max(first[0], open) : open
    const moves = mine.filter((x) => x[0] >= from).map((x) => x[0]), gaps = moves.slice(1).map((t, i) => t - moves[i])
    const vol = rows.filter((r) => r.beside?.[id]).map((r) => { const b = r.beside[id], c = b.chart?.at(-1), s = b.server?.at(-1); return c && s && ymd(c[0]) === ymd(s[0]) && s[5] > 0 && r.at > open + 60000 ? [Math.round((r.at - open) / 1000), (c[5] / s[5] - 1) * 100, c[4], s[4]] : null }).filter(Boolean)
    console.log(`  ${sym.padEnd(5)} ${tf}  ${first ? `today's candle ${sec(first[0] - open)} s after the open` : `NO candle of ${want} until ${sec(end - open)} s after the open`} | ${head.show === 'away' ? 'looked at in between (see below)' : `changes since ${moves.length}, longest stand-still ${gaps.length ? sec(Math.max(...gaps)) : '-'} s, 9 in 10 under ${gaps.length ? sec(q(gaps, 0.9)) : '-'} s`}`)
    if (vol.length) console.log(`          volume against the server's answer: ${vol.map(([t, v]) => `${t}s ${v >= 0 ? '+' : ''}${v.toFixed(1)}%`).join('  ')}`)
  }
  const waits = new Map()
  for (const r of rows.filter((x) => x.back)) {
    // the chart's rows from the return on, until it shows another ticker: the first one that is not the candle it came back with
    const all = log.filter((x) => x[1] === r.back.id && x[0] > r.back.at), end2 = all.findIndex((x) => x[2] !== r.back.sym && x[0] > r.back.shown + 150), mine = (end2 < 0 ? all : all.slice(0, end2)).filter((x) => x[2] === r.back.sym)
    const moved = mine.find((x) => x[3] !== mine[0][3] || x[4] !== mine[0][4]), until = end2 < 0 ? end : all[end2][0], wait = moved ? moved[0] - r.back.shown : null
    if (!waits.has(r.back.gone)) waits.set(r.back.gone, []); waits.get(r.back.gone).push(wait ?? Infinity)
    console.log(`  back on ${r.back.sym} after ${r.back.gone} s at ${new Date(r.back.at).toISOString().slice(11, 19)}: ${moved ? `its candle moved ${sec(wait)} s after the picture` : `its candle stood still for the ${sec(until - r.back.shown)} s it was looked at`}`)
  }
  for (const [g, v] of waits) { const w = [...v].sort((x, y) => x - y), t = (x) => (Number.isFinite(x) ? `${sec(x)} s` : 'never'); console.log(`  away ${g} s, ${w.length} times: until the candle moved middle ${t(w[w.length >> 1])}, longest ${t(w.at(-1))}`) }
  const quiet = rows.filter((x) => x.quiet).map((x) => x.quiet), sum = { back: 0, over: 0, can: 0, old: 0, srv: 0, off: 0 }, last = new Map()
  for (const r of quiet) {
    const mine = log.filter((x) => x[1] === 'day-a' && x[2] === r.sym && x[0] >= r.at), at = (s) => mine.filter((x) => x[0] <= r.at + s * 1000).at(-1)?.[4] ?? null
    const seen = [1, 2, 5, 10, 30].map(at), m = r.early.at(-1), n = r.late.at(-1), day = r.day.at(-1), over = !!m && (m[0] + 60) * 1000 <= r.at   // (`over`: no trade in the minute it came back in)
    // a return can show the fault only if something traded since the last visit (another newest minute, or more in the same one) and the newest price is another one (`can`). What the
    // server's own day, week or month says is no fault of the page (`srv`): after the bell that is the official close, which is no minute's price
    const was = last.get(r.sym)?.late.at(-1), since = !was || !m || m[0] !== was[0] || m[5] !== was[5], can = r.k > 0 && since && !!m && r.left != null && m[4] !== r.left && n[4] !== r.left
    last.set(r.sym, r)
    const stays = can && seen[2] === r.left, srv = stays && day?.[4] === r.left, old = stays && !srv
    const far = m && seen[2] != null ? Math.min(...[m[4], n[4], day?.[4]].filter(Number.isFinite).map((p) => Math.abs(seen[2] - p))) / m[4] * 100 : null
    if (r.k > 0) { sum.back++; if (over) sum.over++; if (can) sum.can++; if (srv) sum.srv++; if (old) sum.old++; else if (far > 0.3) sum.off++ }
    console.log(`  ${new Date(r.at).toISOString().slice(11, 19)} ${r.sym.padEnd(5)} ${r.tf} ${r.k ? `back, left at ${r.left}` : 'first look'}${over ? ', its last minute over' : ''}${r.k && !since ? ', NO trade since the last visit' : ''}: after 1, 2, 5, 10, 30 s ${seen.join(' ')} | last trade ${m?.[4]} then ${n?.[4]} | the server's candle ${day?.slice(2, 6).join(' ')}${old ? '   <- THE LAST VISIT\'S PRICE' : srv ? '   <- the last visit\'s price, and the server\'s own candle says the same' : r.k && far > 0.3 ? `   <- ${far.toFixed(2)}% off` : ''}`)
  }
  if (quiet.length) console.log(`  opened again ${sum.back} times, ${sum.over} of them with the last minute over, ${sum.can} with another price than it was left at: the last visit's price ${sum.old} of ${sum.can}, the server's own candle saying the same ${sum.srv}, otherwise more than 0.3% off ${sum.off}`)
  for (const r of rows.filter((x) => x.err || x.fatal || x.pageError).slice(0, 8)) console.log('  !', r.err || r.fatal || r.pageError)
  process.exit(0)
}

const { startApp, sleep, BASE } = await import(pathToFileURL(`${RIG}/launch.mjs`).href)
const OUT = process.argv[2], SHOW = arg('show', 'stand'), DIST = arg('dist', ''), LS = arg('ls', ''), LIST = arg('watch', 'Dow 30')
const UNTIL = arg('minutes', '') ? Date.now() + Number(arg('minutes', '')) * 60000 : Date.parse(arg('until', ''))
if (!OUT || !(UNTIL > Date.now()) || !['stand', 'grid', 'away', 'quiet'].includes(SHOW)) { console.error('usage: day_watch.mjs <out.jsonl> --until=<UTC ISO in the future> | --minutes=<n> [--show=stand|grid|away|quiet]'); process.exit(2) }
const QUIET = SHOW === 'quiet', NAMES = arg('names', '').split(',').filter(Boolean), TF = arg('tf', 'D'), SLOW = Number(arg('slow', '0'))
if (QUIET && NAMES.length < 2) { console.error('--show=quiet needs --names=A,B,...,REST'); process.exit(2) }
const say = (o) => appendFileSync(OUT, JSON.stringify({ at: Date.now(), ...o }) + '\n')
writeFileSync(OUT, '')
const BOARD = SHOW === 'stand' ? [['day-a', 'NVDA', 'D', 'A', 0], ['day-b', 'TSLA', 'W', 'B', 6], ['day-c', 'AAPL', 'M', 'C', 12], ['day-d', 'SPY', 'D', 'D', 18]]
  : SHOW === 'away' ? [['day-a', 'NVDA', 'D', 'A', 0]] : QUIET ? [['day-a', NAMES.at(-1), TF, 'A', 0]]
    : [['g1', 'NVDA', 'D'], ['g2', 'TSLA', 'D'], ['g3', 'AAPL', 'D'], ['g4', 'SPY', 'D'], ['g5', 'QQQ', 'D'], ['g6', 'AMD', 'D'], ['g7', 'META', 'D'], ['g8', 'MSFT', 'W'], ['g9', 'AMZN', 'M']]
const chart = (id, tf, color, x, w) => ({ id, type: 'chart', color, x, y: 0, w, h: 20, opts: { tf, settings: { indicatorInstances: [] } } })
const store = {
  charts_workspace_layout: '', charts_active_template: '',
  charts_workspace_groups: JSON.stringify(Object.assign({ A: null, B: null, C: null, D: null }, SHOW === 'grid' ? { A: 'KO' } : Object.fromEntries(BOARD.map(([, sym, , color]) => [color, sym])))),
  ...(SHOW === 'grid' ? { multichart_state: JSON.stringify({ mode: 'grid', layout: '3x3', cells: BOARD.map(([id, sym, tf]) => ({ id, sym, tf })) }) } : {}),
}
const LOG_JS = `(()=>{const L=window.__dayLog=[],last={},n=(t)=>typeof t==='number'?t:typeof t==='string'?Date.parse(t)/1000:Date.UTC(t.year,t.month-1,t.day)/1000;setInterval(()=>{const D=window.__uctChartDebug;if(!D)return;for(const id of ${JSON.stringify(BOARD.map((b) => b[0]))}){try{
  const b=D[id]&&D[id].newestBar();if(!b)continue;const s=(D[id].drawnSeries&&D[id].drawnSeries()||{}).sym||null,k=s+n(b.time)+'|'+b.close;if(last[id]!==k){last[id]=k;L.push([Date.now(),id,s,n(b.time),b.close])}}catch(e){}}},100)})()`
// a chart's last candles with the volume it draws (stay_open.mjs, TAIL_JS: the volume series is found beside the debug handle)
const TAIL_JS = /const TAIL_JS = `([\s\S]*?)`\r?\n/.exec(readFileSync(`${RIG}/stay_open.mjs`, 'utf8'))[1].replace("n=(t)=>typeof t==='number'?t:", "n=(t)=>typeof t==='number'?t:typeof t==='string'?Date.parse(t)/1000:")   // (a daily chart's times are texts)
  .replace("document.querySelectorAll('[data-bar-tail]')", "document.querySelectorAll('[data-bar-tail],[data-bar-currentness],[data-live-badge],div[class*=wrapper]')")   // (and it carries no data-bar-tail)
if (!TAIL_JS.includes("typeof t==='string'") || !TAIL_JS.includes('data-live-badge')) throw new Error('stay_open.mjs reads the times another way now')
const TYPES = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', html: 'text/html; charset=utf-8', json: 'application/json', svg: 'image/svg+xml', woff2: 'font/woff2', wasm: 'application/wasm', png: 'image/png' }
const ASSETS = new Map()
if (DIST) for (const f of readdirSync(`${DIST}/assets`, { recursive: true, withFileTypes: true })) if (f.isFile()) { const full = `${f.parentPath}/${f.name}`.replace(/\\/g, '/'); ASSETS.set(full.slice(full.indexOf('/assets/')), full) }

const app = await startApp('chrome', Number(arg('port', '9441')), ['--headless=new', '--mute-audio'])
let stop = false
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { stop = true })
try {
  const { c, run } = app
  let version = 1, pageErrors = 0, listId = null, hold = null, held = 0   // (`hold`: the name whose next answer waits)
  const origin = new URL(BASE).origin
  const fulfil = (requestId, body, headers = []) => c.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Cache-Control', value: 'no-store' }, ...headers], body: Buffer.from(JSON.stringify(body)).toString('base64') })
  const file = (requestId, path, type) => c.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: type }, { name: 'Cache-Control', value: 'no-store' }], body: readFileSync(path).toString('base64') })
  await c.send('Fetch.enable', { patterns: [
    { urlPattern: `${origin}/api/auth/preferences*`, requestStage: 'Request' }, { urlPattern: `${origin}/api/auth/preferences*`, requestStage: 'Response' }, { urlPattern: `${origin}/api/workspace/doc*`, requestStage: 'Request' },
    ...(QUIET ? [{ urlPattern: `${origin}/api/watchlists/*`, requestStage: 'Response' }, ...(SLOW ? [{ urlPattern: `${origin}/api/bars/*`, requestStage: 'Request' }] : [])] : []),
    ...(DIST ? [{ urlPattern: `${origin}/assets/*`, requestStage: 'Request' }, { urlPattern: `${origin}/*`, resourceType: 'Document', requestStage: 'Request' }] : []),
  ] })
  c.on(async (m) => {
    if (m.method === 'Runtime.exceptionThrown') { if (pageErrors++ < 20) say({ pageError: String(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text).slice(0, 200) }); return }
    if (m.method !== 'Fetch.requestPaused') return
    const { requestId, request, responseStatusCode, responseHeaders, resourceType } = m.params, atResponse = responseStatusCode !== undefined, path = new URL(request.url).pathname
    const pass = () => c.send(atResponse ? 'Fetch.continueResponse' : 'Fetch.continueRequest', { requestId }).catch(() => {})
    try {
      if (DIST && !atResponse && !path.startsWith('/api/')) {
        const f = ASSETS.get(decodeURIComponent(path))
        if (f) file(requestId, f, TYPES[f.split('.').pop()] || 'application/octet-stream'); else if (resourceType === 'Document') file(requestId, `${DIST}/index.html`, TYPES.html); else pass()
        return
      }
      if (SLOW && !atResponse && path === `/api/bars/${hold}` && new RegExp(`[?&]tf=${TF}(&|$)`).test(request.url) && !request.url.includes('rig=1')) { hold = null; held++; setTimeout(pass, SLOW); return }
      if (path.startsWith('/api/bars/')) { pass(); return }
      if (atResponse && listId != null && path === `/api/watchlists/${listId}`) {   // (the list shows just our names, in this browser only)
        const { body, base64Encoded } = await c.send('Fetch.getResponseBody', { requestId }), wl = JSON.parse(base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body)
        fulfil(requestId, { ...wl, items: NAMES.map((sym, i) => ({ ...(wl.items?.[0] || {}), id: `rig-${i}`, sym, notes: '' })) }); return
      }
      if (path.startsWith('/api/watchlists/')) { pass(); return }
      if (path === '/api/auth/preferences' && request.method === 'GET') {
        if (!atResponse) { pass(); return }
        const { body, base64Encoded } = await c.send('Fetch.getResponseBody', { requestId }), prefs = JSON.parse(base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body)
        if (responseStatusCode !== 200 || !prefs || typeof prefs !== 'object') { pass(); return }
        const keys = new URL(request.url).searchParams.get('keys')
        for (const [k, v] of Object.entries(store)) if (keys == null || keys.split(',').includes(k)) prefs[k] = v
        fulfil(requestId, prefs, [...(responseHeaders || []).filter((h) => /^(etag|vary)$/i.test(h.name)), { name: 'X-Workspace-Doc', value: `document; v=${version}` }]); return
      }
      if (request.method === 'GET' && path === '/api/workspace/doc') { fulfil(requestId, { board: 'charts', version, tombstone: false, source: 'document', doc: null, parse_failures: 0 }); return }
      if (request.method === 'GET') { pass(); return }
      version++                                                         // any write of the board or a setting: answered here, never sent
      fulfil(requestId, path.endsWith('/apply') ? { board: 'charts', version, appended: true, prefs_written: [], prefs_unchanged: [], prefs_failed: [], complete: true } : { ok: true, version })
    } catch (e) { say({ err: String(e?.message || e).slice(0, 120) }); pass() }
  })
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: LOG_JS })
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: TAIL_JS })
  if (DIST) { await c.send('Network.enable'); await c.send('Network.setBypassServiceWorker', { bypass: true }); await c.send('Network.setCacheDisabled', { cacheDisabled: true }) }
  await run(`localStorage.setItem('uct.signedIn.v1','1')`)
  for (const kv of LS.split(',').filter(Boolean)) { const i = kv.indexOf('='); await run(`localStorage.setItem(${JSON.stringify(kv.slice(0, i))},${JSON.stringify(kv.slice(i + 1))})`) }
  const me = await run(`fetch('/api/auth/me',{credentials:'include'}).then(r=>r.json()).then(j=>String((j.user||j).id??'')).catch(()=>'')`)
  for (const u of new Set([me, 'anon'])) if (u) await run(`for(const s of [sessionStorage,localStorage])s.setItem('uct.charts.lastMode.${u}.desktop','${SHOW === 'grid' ? 'grid' : 'workspace'}')`)
  const wl = SHOW === 'away' || QUIET ? await run(`fetch('/api/watchlists/prebuilt?include_items=0',{credentials:'include'}).then(r=>r.json()).then(j=>{const L=Array.isArray(j)?j:(j.watchlists||j.lists||j.items||[]);const l=L.find(x=>String(x.name)===${JSON.stringify(LIST)});return l?{id:l.id,name:l.name}:null}).catch(()=>null)`) : null
  if (QUIET) { if (!wl) throw new Error(`no list ${LIST}`); listId = wl.id }
  store.charts_workspace_layout = JSON.stringify({ cols: 24, version: 1, widgets: SHOW === 'grid' ? [chart('ws-one', 'D', 'A', 0, 24)]
    : [...BOARD.map(([id, , tf, color, x]) => chart(id, tf, color, x, SHOW === 'away' || QUIET ? 18 : 6)), ...(wl ? [{ id: 'day-wl', type: 'watchlist', color: 'A', x: 18, y: 0, w: 6, h: 20, opts: { watchKey: `community:${wl.id}`, watchName: wl.name } }] : [])] })
  await c.send('Page.navigate', { url: `${BASE}/charts` })
  const up = `JSON.stringify(${JSON.stringify(BOARD.map((b) => b[0]))}.filter(id=>{try{return !!window.__uctChartDebug[id].newestBar()}catch(e){return false}}))`
  let there = []
  for (let t = Date.now(); Date.now() - t < 120000 && there.length < BOARD.length; await sleep(500)) there = JSON.parse(await run(up).catch(() => '[]') || '[]')
  if (!there.length) throw new Error('no chart came up')
  const page = DIST ? `built in ${DIST}` : await run(`fetch('/build.json',{cache:'no-store'}).then(r=>r.json()).then(j=>j.commit).catch(()=>null)`)
  say({ opened: BOARD.filter((b) => there.includes(b[0])).map(([id, sym, tf]) => ({ id, sym, tf })), missing: BOARD.filter((b) => !there.includes(b[0])).map((b) => b[0]), show: SHOW, page, ls: LS, list: wl?.name ?? null })
  console.log(`${new Date().toISOString()} ${SHOW}: ${there.length} of ${BOARD.length} charts up, page ${page}, until ${new Date(UNTIL).toISOString()}`)
  const drain = async () => { const log = JSON.parse(await run(`JSON.stringify(window.__dayLog.splice(0))`)); if (log.length) say({ log }) }
  const beside = async () => {
    const o = {}
    for (const [id, sym, tf] of BOARD) o[id] = JSON.parse(await run(`(async()=>{const r=await fetch('/api/bars/${encodeURIComponent(sym)}?tf=${tf}&bars=3',{credentials:'include',cache:'no-store'});const j=await r.json().catch(()=>null);const at=(t)=>typeof t==='number'?t:Date.parse(t+'T00:00:00Z')/1000
      return JSON.stringify({chart:window.__stayTail('${id}',2),server:((j&&(j.bars||j))||[]).slice(-2).map(b=>[at(b.t??b.time),b.o??b.open,b.h??b.high,b.l??b.low,b.c??b.close,b.v??b.volume]),st:r.status})})()`))
    say({ beside: o })
  }
  const press = async (sym) => {
    const row = await run(`(async()=>{for(let i=0;i<20;i++){const r=document.querySelector('[data-watch-sym="${sym}"]');if(r){r.scrollIntoView({block:'center'});await new Promise(f=>setTimeout(f,100));const b=r.getBoundingClientRect();return {x:Math.round(b.x+30),y:Math.round(b.y+b.height/2)}}await new Promise(f=>setTimeout(f,100))}return null})()`)
    if (!row) return false
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: row.x, y: row.y })
    await sleep(200)
    for (const type of ['mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x: row.x, y: row.y, button: 'left', clickCount: 1 })
    return true
  }
  const shownAs = async (id, sym) => { for (const t = Date.now(); Date.now() - t < 8000; await sleep(20)) if (await run(`((window.__uctChartDebug['${id}']&&window.__uctChartDebug['${id}'].drawnSeries()||{}).sym||null)==='${sym}'`).catch(() => false)) return Date.now(); return null }
  const gone = arg('gone', '2,5,20').split(',').map(Number)
  let next = Date.now(), turn = 0, nextAway = SHOW === 'away' ? Math.max(Date.now() + 5000, Date.parse(arg('first', '')) || 0) : Infinity
  if (SHOW === 'away') { await press('NVDA'); await shownAs('day-a', 'NVDA') }
  if (QUIET) {
    const ask = async (sym, tf, n) => JSON.parse(await run(`(async()=>{const r=await fetch('/api/bars/${encodeURIComponent(sym)}?tf=${tf}&bars=${n}&rig=1',{credentials:'include',cache:'no-store'});const j=await r.json().catch(()=>null);const at=(t)=>typeof t==='number'?t:Date.parse(t+'T00:00:00Z')/1000
      return JSON.stringify(((j&&(j.bars||j))||[]).slice(-${n}).map(b=>[at(b.t??b.time),b.o??b.open,b.h??b.high,b.l??b.low,b.c??b.close,b.v??b.volume]))})()`))
    const names = NAMES.slice(0, -1), rest = NAMES.at(-1), from = Date.parse(arg('first', '')) || Date.now() + 4000, round = (gone[0] >= 60 ? gone[0] : 600) * 1000, left = {}
    turns: for (let k = 0; ; k++) for (let i = 0; i < names.length; i++) {
      // its turn in the round, at a second that differs from round to round and is the same in every browser of the lane
      const sym = names[i], turn = from + k * round + i * round / names.length + ((k * 7919 + i * 104729) % 23) * 1000
      while (!stop && Date.now() < Math.min(turn, UNTIL)) await sleep(Math.min(500, Math.max(10, turn - Date.now())))
      if (stop || Date.now() >= UNTIL) break turns
      try {
        await drain()
        if (SLOW && k > 0) hold = sym
        const at = Date.now()
        if (!await press(sym)) { say({ err: `no row ${sym}` }); continue }
        const shown = await shownAs('day-a', sym)
        await sleep(at + 3000 - Date.now())
        const early = await ask(sym, '1', 2), day = await ask(sym, TF, 1)
        await sleep(at + 31000 - Date.now())
        const late = await ask(sym, '1', 2), was = await run(`(()=>{try{return window.__uctChartDebug['day-a'].newestBar().close}catch(e){return null}})()`)
        await drain()
        say({ quiet: { sym, tf: TF, k, at, shown, left: left[sym] ?? null, early, late, day, held } })
        left[sym] = was
        await press(rest)
      } catch (e) { say({ err: String(e?.message || e).slice(0, 120) }) }
    }
  }
  while (!stop && Date.now() < UNTIL) {
    await sleep(1000)
    try {
      await drain()
      if (Date.now() >= nextAway) {
        const g = gone[turn++ % gone.length]
        if (!await press('AAPL')) { say({ err: 'no row AAPL' }); nextAway = Infinity; continue }
        await sleep(g * 1000)
        const at = Date.now(); await press('NVDA')
        const shown = await shownAs('day-a', 'NVDA')
        if (shown) say({ back: { id: 'day-a', sym: 'NVDA', gone: g, at, shown } })
        nextAway = Date.now() + 45000
      }
      if (Date.now() >= next) { next = Date.now() + 60000; await beside() }
    } catch (e) { say({ err: String(e?.message || e).slice(0, 120) }) }
  }
  await drain(); await beside()
  console.log(`${new Date().toISOString()} done, page errors ${pageErrors}`)
} catch (e) { say({ fatal: String(e?.message || e).slice(0, 300) }); console.log(`failed: ${String(e?.message || e).slice(0, 300)}`); process.exitCode = 1 } finally { await app.close() }
