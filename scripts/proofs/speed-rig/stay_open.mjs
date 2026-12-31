// stay_open.mjs <out.jsonl> --until=<UTC ISO> | --minutes=<n> [--sym=NVDA | --typed=NVDA] [--every=2] [--port=9431] [--dist=<vite build>]
// A PAGE LEFT OPEN (2026-12-31): one browser, one board (1m and 5m, extended hours on, and a list with the ticker's row chosen), nothing touched. The servers' host ends every
// connection at 15 minutes, a live stream too, and a release ends them all: what does a chart nobody touches show then? Every --every
// seconds: each chart's last candles with their volume (read from the chart itself), every live frame its connections brought meanwhile and
// every change of the newest candle (ten looks a second). At the end: the charts' candles beside the server's own answer, then one press of the
// arrow key: the next row's charts, prepared on a hidden layer all the while, as they come forward and beside the server's answer. The LIVE-stay
// pass (plan.py, lane.py) opens both sides of an A/B at once, so they see the same trades. Read one with stay_read.mjs, two with stay_ab.mjs.
// The account's board is never written (its reads get this board put in, its writes are answered here). Signs out at the end.
// --dist: this browser alone runs that front end, against the site's own servers (as rig.mjs --dist).
import { appendFileSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { startApp, sleep, BASE } from './launch.mjs'
import { STREAM_LOG_JS } from './live_after_switch.mjs'
const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d }
const DIST = arg('dist', '')
const OUT = process.argv[2], EVERY = Number(arg('every', '2')) * 1000, SYM = (arg('sym', '') || arg('typed', '').split(',')[0] || 'NVDA').toUpperCase()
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

// every change of a chart's newest candle, looked for ten times a second: what the member sees, whatever moved it
const CLOSE_LOG_JS = `(()=>{const L=window.__closeLog=[],last={};setInterval(()=>{const D=window.__uctChartDebug;if(!D)return;for(const [id,tf] of [['flip-chart',1],['flip-chart-2',5]]){try{const b=D[id].newestBar();if(!b)continue;const v=JSON.stringify(b.time)+'|'+b.close+'|'+b.high+'|'+b.low;if(v!==last[id]){last[id]=v;L.push([Math.round(performance.now()),tf,b.close])}}catch(e){}}},100)})()`
// a chart's last `n` candles with the volume it draws: [time, open, high, low, close, volume]. The chart's debug handle knows no volume, so it is
// read from the chart's own volume series: the component that holds this very handle in a ref holds that series in another one
const TAIL_JS = `(()=>{const S=new Map();const find=(id)=>{const D=(window.__uctChartDebug||{})[id];if(!D)return null;const had=S.get(id);if(had&&had.D===D)return had.s;
  for(const el of document.querySelectorAll('[data-bar-tail]')){const k=Object.keys(el).find(x=>x.startsWith('__reactFiber$'));let f=k&&el[k];
    for(let up=0;f&&up<10;f=f.return,up++){const refs=[];let mine=false;
      for(let h=f.memoizedState,n=0;h&&typeof h==='object'&&'next' in h&&n<5000;h=h.next,n++){const m=h.memoizedState,c=m&&typeof m==='object'?m.current:null;if(!c||typeof c!=='object')continue;if(c===D)mine=true;else if(typeof c.seriesType==='function'&&typeof c.data==='function')refs.push(c)}
      if(!mine)continue;
      for(const s of refs){try{const d=s.data(),z=d&&d[d.length-1];if(z&&z.value!==undefined&&z.close===undefined){S.set(id,{D,s});return s}}catch(e){}}}}
  return null};
  const n=(t)=>typeof t==='number'?t:Date.UTC(t.year,t.month-1,t.day)/1000;
  window.__stayTail=(id,k)=>{try{const D=window.__uctChartDebug[id],s=find(id);let V=null;if(s){V=new Map();const d=s.data();for(const x of d.slice(-k-5))V.set(n(x.time),x.value)}
    return (D.renderedTail(k)||[]).map(b=>[n(b.time),b.open,b.high,b.low,b.close,V?V.get(n(b.time))??null:null])}catch(e){return null}}})()`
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
      fulfil(requestId, path.endsWith('/apply') ? { board: 'charts', version, appended: true, prefs_written: [], prefs_unchanged: [], prefs_failed: [], complete: true } : { ok: true, version })
    } catch (e) { say({ err: String(e?.message || e).slice(0, 120) }); pass() }
  })
  let pageErrors = 0
  c.on((m) => { if (m.method === 'Runtime.exceptionThrown' && pageErrors++ < 20) say({ pageError: String(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text).slice(0, 200) }) })
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: STREAM_LOG_JS })
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: CLOSE_LOG_JS })
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: TAIL_JS })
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
  const READ = `(()=>{const D=window.__uctChartDebug||{};const n=(t)=>typeof t==='number'?t:Date.UTC(t.year,t.month-1,t.day)/1000;const q=(id)=>{try{const b=D[id].newestBar();return b?[n(b.time),b.close]:null}catch(e){return null}};
    return JSON.stringify({wall:Date.now(),perf:Math.round(performance.now()),c1:q('flip-chart'),c5:q('flip-chart-2'),t1:__stayTail('flip-chart',4),t5:__stayTail('flip-chart-2',3),heap:performance.memory?Math.round(performance.memory.usedJSHeapSize/1e6):null,log:(window.__streamLog||[]).splice(0),clog:(window.__closeLog||[]).splice(0)})})()`
  while (!stop && Date.now() < UNTIL) {
    await sleep(EVERY)
    try { say(JSON.parse(await run(READ))) } catch (e) { say({ err: String(e?.message || e).slice(0, 120) }) }
  }
  // the charts' own candles beside the server's answer, asked now
  const beside = (sym) => run(`(async()=>{const o={};for(const [id,tf] of [['flip-chart','1'],['flip-chart-2','5']]){const r=await fetch('/api/bars/'+encodeURIComponent('${sym}')+'?tf='+tf+'&bars=400',{credentials:'include',cache:'no-store'});const j=await r.json().catch(()=>null);
      o[tf]={chart:__stayTail(id,140),server:((j&&(j.bars||j))||[]).slice(-160).map(b=>[b.t??b.time,b.o??b.open,b.h??b.high,b.l??b.low,b.c??b.close,b.v??b.volume]),st:r.status}}
    return JSON.stringify(o)})()`).then(JSON.parse).catch((e) => ({ err: String(e).slice(0, 200) }))
  say({ end: await beside(SYM) })
  // the row below, prepared on a hidden layer: as it comes forward (`first`, 120 ms after the key), then beside the server's answer
  if (row) {
    for (const type of ['rawKeyDown', 'keyUp']) await c.send('Input.dispatchKeyEvent', { type, key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 })
    await sleep(120)
    const first = await run(`JSON.stringify({sym:(window.__uctChartDebug['flip-chart'].drawnSeries()||{}).sym??null,1:__stayTail('flip-chart',60),5:__stayTail('flip-chart-2',30)})`).then(JSON.parse).catch((e) => ({ err: String(e).slice(0, 200) }))
    await sleep(2500)
    const sym = await run(`(window.__uctChartDebug['flip-chart'].drawnSeries()||{}).sym??null`).catch(() => null)
    say({ next: { sym, first, ...(sym && sym !== SYM ? await beside(sym) : {}) } })
  }
  console.log(`${new Date().toISOString()} done, page errors ${pageErrors}`)
} catch (e) { say({ fatal: String(e?.message || e).slice(0, 300) }); console.log(`failed: ${String(e?.message || e).slice(0, 300)}`); process.exitCode = 1 } finally { await app.close() }
