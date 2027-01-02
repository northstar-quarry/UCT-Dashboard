// stay_reload.mjs <out.jsonl> --until=<UTC ISO> | --minutes=<n> [--sym=NVDA | --typed=NVDA] [--every=20] [--port=9431]
// A PAGE LEFT ALONE WHILE A RELEASE GOES LIVE (2027-01-02): one browser, one board (1m and 5m, and a list), nothing touched after its first click.
// Does the page load the new version by itself (lib/quietReload.js), how long after the release, and does it come back with the same charts?
// Every --every seconds: when this page was loaded (performance.timeOrigin), its entry file, each chart's ticker, newest candle and how many
// candles are in view, and whether the note "A new version of UCT is ready" stands; and the build the site serves (/build.json).
// ⛔ It has to be open for over two hours when the release lands (MIN_OPEN_MS), and after the close (rule 4), or it rightly stays.
// The account's board is never written: its reads get this board put in, and what the page saves is kept here and given back (the page asks,
// right before it goes, whether the stored board is the one on the screen). Signs out at the end.
import { appendFileSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { startApp, sleep, BASE } from './launch.mjs'
const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d }
const DIST = arg('dist', '')
const OUT = process.argv[2], EVERY = Number(arg('every', '20')) * 1000, SYM = (arg('sym', '') || arg('typed', '').split(',')[0] || 'NVDA').toUpperCase()
const UNTIL = arg('minutes', '') ? Date.now() + Number(arg('minutes', '')) * 60000 : Date.parse(arg('until', ''))
if (!OUT || !(UNTIL > Date.now())) { console.error('usage: stay_open.mjs <out.jsonl> --until=<UTC ISO in the future> | --minutes=<n>'); process.exit(2) }
const say = (o) => appendFileSync(OUT, JSON.stringify({ at: Date.now(), ...o }) + '\n')
writeFileSync(OUT, '')

const chart = (id, tf, x) => ({ id, type: 'chart', color: 'A', x, y: 0, w: 9, h: 20, opts: { tf, settings: { indicatorInstances: [], extendedHoursShading: true } } })
const LIST = arg('watch', 'Dow 30')
const store = {
  charts_workspace_layout: '',
  charts_workspace_groups: JSON.stringify({ A: SYM, B: null, C: null, D: null }), charts_active_template: '',
}

const TYPES = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', html: 'text/html; charset=utf-8', json: 'application/json', svg: 'image/svg+xml', woff2: 'font/woff2', wasm: 'application/wasm', png: 'image/png', webp: 'image/webp' }
const ASSETS = new Map()
if (DIST) { for (const f of readdirSync(`${DIST}/assets`, { recursive: true, withFileTypes: true })) if (f.isFile()) { const full = `${f.parentPath}/${f.name}`.replace(/\\/g, '/'); ASSETS.set(full.slice(full.indexOf('/assets/')), full) } }

const app = await startApp('chrome', Number(arg('port', '9431')), ['--headless=new', '--mute-audio'])
let stop = false
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { stop = true })
try {
  const { c, run } = app
  let version = 1
  const origin = new URL(BASE).origin
  const fulfil = (requestId, body, headers = []) => c.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Cache-Control', value: 'no-store' }, ...headers], body: Buffer.from(JSON.stringify(body)).toString('base64') }).catch(() => {})
  await c.send('Fetch.enable', { patterns: [
    { urlPattern: `${origin}/api/auth/preferences*`, requestStage: 'Request' }, { urlPattern: `${origin}/api/auth/preferences*`, requestStage: 'Response' },
    { urlPattern: `${origin}/api/workspace/doc*`, requestStage: 'Request' },
    ...(DIST ? [{ urlPattern: `${origin}/assets/*`, requestStage: 'Request' }, { urlPattern: `${origin}/*`, resourceType: 'Document', requestStage: 'Request' }] : []),
  ] })
  const file = (requestId, path, type) => c.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: type }, { name: 'Cache-Control', value: 'no-store' }], body: readFileSync(path).toString('base64') }).catch(() => {})
  c.on(async (m) => {
    if (m.method !== 'Fetch.requestPaused') return
    const { requestId, request, responseStatusCode, responseHeaders, resourceType } = m.params, atResponse = responseStatusCode !== undefined
    const path = new URL(request.url).pathname
    const pass = () => c.send(atResponse ? 'Fetch.continueResponse' : 'Fetch.continueRequest', { requestId }).catch(() => {})
    try {
      if (DIST && !atResponse && !path.startsWith('/api/')) {
        const f = ASSETS.get(decodeURIComponent(path))
        if (f) file(requestId, f, TYPES[f.split('.').pop()] || 'application/octet-stream')
        else if (resourceType === 'Document') file(requestId, `${DIST}/index.html`, TYPES.html)
        else pass()
        return
      }
      if (path === '/api/auth/preferences' && request.method === 'GET') {
        if (!atResponse) { pass(); return }
        const { body, base64Encoded } = await c.send('Fetch.getResponseBody', { requestId })
        const prefs = JSON.parse(base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body)
        if (responseStatusCode !== 200 || !prefs || typeof prefs !== 'object') { pass(); return }
        const keys = new URL(request.url).searchParams.get('keys')
        for (const [k, v] of Object.entries(store)) if (keys == null || keys.split(',').includes(k)) prefs[k] = v
        fulfil(requestId, prefs, [...(responseHeaders || []).filter((h) => /^(etag|vary)$/i.test(h.name)), { name: 'X-Workspace-Doc', value: `document; v=${version}` }])
        return
      }
      if (request.method === 'GET' && path === '/api/workspace/doc') { fulfil(requestId, { board: 'charts', version, tombstone: false, source: 'document', doc: null, parse_failures: 0 }); return }
      if (request.method === 'GET') { pass(); return }
      version++                                                         // any write of the board or a setting: answered here, never sent
      try { const w = JSON.parse(request.postData || '{}'); if (path === '/api/auth/preferences' && typeof w.key === 'string') { store[w.key] = w.value; say({ saved: w.key }) } } catch { /* not one of these */ }
      fulfil(requestId, path.endsWith('/apply') ? { board: 'charts', version, appended: true, prefs_written: [], prefs_unchanged: [], prefs_failed: [], complete: true } : { ok: true, version })
    } catch (e) { say({ err: String(e?.message || e).slice(0, 120) }); pass() }
  })
  let pageErrors = 0
  c.on((m) => { if (m.method === 'Runtime.exceptionThrown' && pageErrors++ < 20) say({ pageError: String(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text).slice(0, 200) }) })
  if (DIST) { await c.send('Network.enable'); await c.send('Network.setBypassServiceWorker', { bypass: true }); await c.send('Network.setCacheDisabled', { cacheDisabled: true }) }
  await run(`localStorage.setItem('uct.signedIn.v1','1')`)
  const wl = await run(`fetch('/api/watchlists/prebuilt?include_items=0',{credentials:'include'}).then(r=>r.json()).then(j=>{const L=Array.isArray(j)?j:(j.watchlists||j.lists||j.items||[]);const l=L.find(x=>String(x.name)===${JSON.stringify(LIST)});return l?JSON.stringify({id:l.id,name:l.name}):null}).catch(()=>null)`).then((t) => (t ? JSON.parse(t) : null))
  store.charts_workspace_layout = JSON.stringify({ cols: 24, version: 1, widgets: [chart('flip-chart', '1', 0), chart('flip-chart-2', '5', 9),
    ...(wl ? [{ id: 'flip-wl', type: 'watchlist', color: 'A', x: 18, y: 0, w: 6, h: 20, opts: { watchKey: `community:${wl.id}`, watchName: wl.name } }] : [])] })
  await c.send('Page.navigate', { url: `${BASE}/charts` })
  const has = `!!(window.__uctChartDebug&&window.__uctChartDebug['flip-chart']&&window.__uctChartDebug['flip-chart'].newestBar()&&window.__uctChartDebug['flip-chart-2']&&window.__uctChartDebug['flip-chart-2'].newestBar())`
  for (let t = Date.now(); !(await run(has).catch(() => false));) { if (Date.now() - t > 120000) throw new Error('the charts did not come up'); await sleep(500) }
  say({ opened: SYM, page: DIST ? `built in ${DIST}` : await run(`fetch('/build.json',{cache:'no-store'}).then(r=>r.json()).then(j=>j.commit).catch(()=>null)`), entry: await run(`[...document.scripts].map(s=>s.src).find(s=>/index-/.test(s))||null`) })
  // the ticker's row is clicked as a member would: from there the page prepares the rows beside it on hidden layers
  const row = wl ? await run(`(async()=>{for(let i=0;i<40;i++){const r=document.querySelector('[data-watch-sym="${SYM}"]');if(r){r.scrollIntoView({block:'center'});await new Promise(f=>setTimeout(f,300));const b=r.getBoundingClientRect();return JSON.stringify({x:Math.round(b.x+30),y:Math.round(b.y+b.height/2)})}await new Promise(f=>setTimeout(f,250))}return null})()`).then((t) => (t ? JSON.parse(t) : null)) : null
  if (row) {
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: row.x, y: row.y })
    await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: row.x, y: row.y, button: 'left', clickCount: 1 })
    await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: row.x, y: row.y, button: 'left', clickCount: 1 })
  }
  say({ list: wl?.name ?? null, row })
  console.log(`${new Date().toISOString()} open on ${SYM}, until ${new Date(UNTIL).toISOString()}${row ? `, its row in ${wl.name} chosen` : ', NO LIST ROW'}`)
  const READ = `(()=>{const D=window.__uctChartDebug||{},q=(id)=>{try{const b=D[id].newestBar(),s=D[id].drawnSeries()||{};const r=D[id].visibleRange?.()||null;return{sym:s.sym??null,tf:s.tf??null,bar:b&&b.time,view:r}}catch(e){return null}};
    return JSON.stringify({wall:Date.now(),loaded:Math.round(performance.timeOrigin),entry:([...document.scripts].map(s=>s.src).find(s=>/assets.index-/.test(s))||'').split('/').pop(),hidden:document.hidden,c1:q('flip-chart'),c5:q('flip-chart-2'),
      note:/new version of UCT/i.test(document.body?.innerText||''),path:location.pathname,own:(()=>{try{return localStorage.getItem('uct.quietReload.last')||sessionStorage.getItem('uct.quietReload.last')}catch(e){return null}})()})})()`
  const BUILD = `fetch('/build.json',{cache:'no-store'}).then(r=>r.json()).then(j=>j.commit).catch(()=>null)`
  let first = null, page = null, site = null, n = 0
  while (!stop && Date.now() < UNTIL) {
    await sleep(EVERY)
    try {
      const x = JSON.parse(await run(READ))
      if (n++ % 3 === 0) x.site = await run(BUILD).catch(() => null)
      say(x)
      if (!x.c1?.sym || !x.c5?.sym) continue                                 // (the page is on its way up)
      first ||= x; page ||= x
      if (x.site && x.site !== site) { site = x.site; console.log(`${new Date(x.wall).toISOString()} the site serves ${String(site).slice(0, 10)}`) }
      if (x.note && !page.note) console.log(`${new Date(x.wall).toISOString()} the note "A new version of UCT is ready" stands`)
      if (x.loaded !== page.loaded) {
        const same = (a, b) => a.c1.sym === b.c1.sym && a.c5.sym === b.c5.sym && a.c1.tf === b.c1.tf && a.c5.tf === b.c5.tf
        console.log(`${new Date(x.wall).toISOString()} THE PAGE LOADED ITSELF AGAIN at ${new Date(x.loaded).toISOString()}, open for ${((x.loaded - page.loaded) / 3600000).toFixed(2)} h before; entry ${page.entry} -> ${x.entry}; same charts: ${same(x, first)} (${x.c1.sym} ${x.c1.tf}, ${x.c5.sym} ${x.c5.tf})`)
      }
      page = x
    } catch (e) { say({ err: String(e?.message || e).slice(0, 120) }) }
  }
  console.log(`${new Date().toISOString()} done, page errors ${pageErrors}`)
} catch (e) { say({ fatal: String(e?.message || e).slice(0, 300) }); console.log(`failed: ${String(e?.message || e).slice(0, 300)}`); process.exitCode = 1 } finally { await app.close() }
