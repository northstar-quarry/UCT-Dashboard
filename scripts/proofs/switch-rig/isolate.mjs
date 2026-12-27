// THE SWITCH RIG'S NETWORK HALF: what one run's browser is served, what it may write, and what it is counted doing.
// Three jobs, ONE Fetch interception (CDP's Fetch.enable REPLACES the patterns of the call before it, so they are sent once):
//
//   1. --dist <dir>: THIS BROWSER ONLY runs the front end built in <dir> on the PRODUCTION ORIGIN. The page document and
//      every /assets/ file of the build are answered from memory (read once, before anything is timed); the API, the
//      edge paths and everything else are the real site, so the bench member's HttpOnly cookies stay first-party and
//      nothing is published. (speed-rig/rig.mjs --dist, the same rules: regular single-link files really inside the build.)
//   2. --isolate browser: the account's board state is NEVER written. The sweep puts its own board up through
//      /api/workspace/doc/apply and /api/auth/preferences; here those are answered from a per-run store after the measured
//      origin round trip (speed-rig/rig.mjs --isolate=browser, the same answers), so many browsers on one bench account
//      neither overwrite each other's board nor meet each other's 409. Bars, quotes, lists, search: the real path.
//   3. the load this browser puts on production: requests a minute by family, and every 429 / 503 it was answered.
//
// ⛔ The repo is PUBLIC and so are its logs and artifacts: nothing here reads a cookie or a request header, and of the
// response headers only X-Workspace-Doc (the board revision) and cf-cache-status (did the edge answer from its cache);
// a preference VALUE never leaves this process (only key names and sizes are kept).
import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { extname, join, sep } from 'node:path'

/** the browser's own version (X.Y.Z.W) as its binary says it, or '' (Chrome on Windows prints nothing) */
export function chromeVersionOf(binary) {
  try { return (/(\d+\.\d+\.\d+\.\d+)/.exec(String(execFileSync(binary, ['--version'], { timeout: 20000 }))) || [])[1] || '' } catch { return '' }
}
/** the version of a Chrome binary WITHOUT starting it, or '' (on Windows `chrome.exe --version` prints nothing and may open a
 *  browser, so the file's own version resource is read instead) */
export function chromeFileVersion(binary) {
  if (process.platform !== 'win32') return chromeVersionOf(binary)
  try {
    const v = String(execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Item -LiteralPath '${String(binary).replace(/'/g, "''")}').VersionInfo.ProductVersion`], { timeout: 20000 })).trim()
    return /^\d+\.\d+\.\d+\.\d+$/.test(v) ? v : ''
  } catch { return '' }
}
/** the user agent a member's desktop Chrome of this version sends (the reduced form: Chrome/<major>.0.0.0) */
export function chromeUserAgent(version) {
  const os = process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : 'X11; Linux x86_64'
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${String(version).replace(/\.\d+\.\d+\.\d+$/, '.0.0.0')} Safari/537.36`
}
// The words the site's user-agent readers match (api/open_reads_gate.py ua_class, client_platform / session_guard /
// member_sync / client_errors, app/src perfBeacon / studySound / useDeskUsage): a tag holding one is dropped, so the mark
// can never move this browser into another class.
const UA_WORDS = /bot|crawl|spider|slurp|facebook|preview|monitor|uptime|headless|puppeteer|playwright|phantom|python|httpx|aiohttp|urllib|curl|wget|node|axios|undici|discord|electron|uctapp|appreview|android|iphone|ipad|ipod|macintosh|cros|mobile|tablet/i
/** The rig's mark at the END of the user agent, so production ops can tell this traffic from a member's: ` UCTRig/<rig>-<tag>`.
 *  A user-agent suffix, never a custom header (a custom header can add CORS preflights and change what is timed). */
export function rigToken(rig, tag) {
  const clean = (s) => String(s ?? '').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 48)
  const r = UA_WORDS.test(clean(rig)) ? 'rig' : clean(rig) || 'rig'
  const t = UA_WORDS.test(clean(tag)) ? '' : clean(tag)
  return `UCTRig/${t ? `${r}-${t}` : r}`
}
/** Off-screen Chrome (headless=new draws real frames). Its default user agent says HeadlessChrome, which is neither what a
 *  member's browser sends nor what the site's edge expects, so the real one is named (speed-rig/rig.mjs --headless),
 *  followed by the rig's mark when one is given. */
export function headlessArgs(version, token = '') {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(String(version))) throw new Error('a headless browser needs its version X.Y.Z.W (--chrome-version): the binary did not say its own')
  return ['--headless=new', `--user-agent=${chromeUserAgent(version)}${token ? ` ${token}` : ''}`,
    // a headless browser reports NO mouse (`(hover: hover) and (pointer: fine)` is false: measured on a runner, 2026-12-22), so
    // the app would lay itself out and behave as on a touch device. A member's desktop has one: hover = hover (2), pointer = fine (4).
    '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4']
}

const TOKENISH = /((?:token|access_token|auth|apikey|api_key|signature|secret|password|uct_session|uct_chart_edge|uct_chart_speed)=)[^&"'\s;,]+/gi

/** scrub(text): every secret value of the environment (BENCH_* / PROOF_* / *_SMOKE_* logins) and every token-like
 *  `name=value` replaced by [redacted]. Every line the sweep prints and every file it writes passes through it. */
export function makeScrub(env = process.env) {
  const secrets = Object.entries(env)
    .filter(([k, v]) => /^(?:(?:MEMBER_|FREE_)?(?:BENCH|PROOF|SMOKE))_(?:EMAIL|PASSWORD)(?:_\d+)?$/.test(k) && typeof v === 'string' && v.length >= 4)
    .map(([, v]) => v)
    .sort((a, b) => b.length - a.length)
  const forms = [...new Set(secrets.flatMap((v) => [v, JSON.stringify(v).slice(1, -1), encodeURIComponent(v)]))]
  return (text) => {
    let s = String(text)
    for (const v of forms) s = s.split(v).join('[redacted]')
    return s.replace(TOKENISH, '$1[redacted]')
  }
}

const TYPES = { '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.wasm': 'application/wasm' }

/** the build in memory: {index (base64), entry, assets: Map(path -> {type, b64})}. Hidden .map files are never served. */
export function loadDist(dir) {
  const real = realpathSync(dir)
  const inBuild = (f) => { try { const st = lstatSync(f); if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) return false; return realpathSync(f).startsWith(real + sep) } catch { return false } }
  if (!inBuild(join(dir, 'index.html'))) throw new Error('--dist: index.html is not a regular file inside the build')
  const html = readFileSync(join(dir, 'index.html'))
  const entry = (String(html).match(/\/assets\/index-[\w-]+\.js/) || [''])[0]
  if (!entry) throw new Error('--dist: no /assets/index-*.js in its index.html (is it a vite build?)')
  const assets = new Map()
  const walk = (d) => {
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      const f = join(d, ent.name)
      if (ent.isDirectory()) { walk(f); continue }
      if (!inBuild(f)) throw new Error('--dist: the build holds a symlink, hardlink or special file')
      if (f.endsWith('.map')) continue
      assets.set('/' + f.slice(dir.length).replace(/^[\\/]+/, '').split(sep).join('/'), { type: TYPES[extname(f).toLowerCase()] || 'application/octet-stream', b64: readFileSync(f).toString('base64') })
    }
  }
  walk(join(dir, 'assets'))
  return { index: Buffer.from(html).toString('base64'), entry, assets }
}

// api/services/workspace_doc_store.py WORKSPACE_PREF_KEYS: the keys a write answers with a board revision
const BOARD_KEYS = new Set(['aisearch_settings', 'breadth_widget_settings', 'chart_settings', 'charts_active_template', 'charts_merged', 'charts_theme', 'charts_vol_pane_pct', 'charts_workspace_groups', 'charts_workspace_layout', 'fundamentals_settings', 'theme_tracker_settings', 'watchlist_columns', 'watchlist_settings'])

/** Where a request lands, as far as a sweep meets them. 'edge-r2': the device packs (/api/seed/) and the deep history
 *  (/api/hist/), which the edge Worker answers straight from R2 (edge/bars-edge-router): they never reach the web pod or its
 *  per-member limits. Everything else by production's rate-limit families (api/rate_limit_policy.py). */
export function familyOf(path) {
  if (path.startsWith('/api/seed/') || path.startsWith('/api/hist/')) return 'edge-r2'
  if (/^\/api\/(bars|bars-history|bars-today-pack|barspack|quote|quotes|chart|chart-markers|ticker-search|ticker-universe|ticker-meta|ticker-logo|market-calendar|delisted|single-stock-etfs|adjustment-basis)(\/|$)/.test(path)) return 'market-data'
  if (/^\/api\/(watchlists?|workspace|auth)(\/|$)/.test(path)) return 'member'
  if (path.startsWith('/api/')) return 'other-api'
  return null
}

/**
 * Installs the interception on the page's DevTools session `c` (speed-rig/launch.mjs connect()).
 *   base: the site's origin; dist: a build's directory or null (production's own files);
 *   isolate: 'browser' | 'account'; run(expr): evaluates in the page (signed in, on the origin).
 * Returns {iso, dist, load()}: what was answered here, and the request counts.
 */
// THE ACCOUNT'S STARTING STATE (rig design 4, 2026-12-26). A pair signs slot 1 in as one bench account and slot 2 as another, and
// each browser's board started from ITS account's saved preferences: in c-d3n / c-d3s every slot-1 side wrote back a drawings doc
// (`tracings_doc`, 4 KB) that no slot-2 side held, its board revision was ~194,000 against ~210, and it asked for 13-20% more
// market data a minute (ticker logos +30%) in 16 of 16 pairs. Design 4 answered the read as a NEW member's; review R5 found that
// the lightest board there is (no drawings, no saved layout), and a mix=core run kept the account's. Design 5: `snapshot` (the
// prefs of member-snapshot.json: a SYNTHETIC ordinary member's board, a layout, groups, a drawings doc) answers the preferences
// read on both sides, in every mix: the account's own keys are dropped, the snapshot's laid in, and what this browser wrote since
// on top. Nothing is written to the account: it is the same in-browser answer as the rest of the isolation. isoFacts records the
// dropped keys by name and count (never a value), the snapshot's hash, and the writes passed on as before.
// Round 7 (review R6-2): the snapshot is an ORDINARY member, not a new one. Every first-run offer is marked done or seen (the app
// onboarding, what's new, the indicator tour, the notebook tours, checklist, tips and offers, the journal, terminal and screener
// first-visit cards), so no side boots into a tour or a welcome card. Its chart_settings carries a modest indicator set (EMA 21,
// SMA 50, volume, RSI) instead of the default one. ⚠️ THE TRADE-OFF, ACCEPTED: both sides now start from one LIGHT board, so a
// regression that grows with the size of a member's own prefs (a big layout, many drawings, templates, a long indicator list) is
// INVISIBLE to core and to all. `--account-state account` keeps the account's own board: run it now and then as a lane that is
// never graded. The /charts stages are not changed: the sweep lays its own board over the snapshot each stage.
// ⚠️ WHAT STILL FOLLOWS THE SLOT (round 8, review R7 note): only the preferences are the snapshot's. The account's own server
// objects are not: its board revision (isoFacts `accountVersion`: 195941 on bench account 1 against 2 on account 2 in c-d5s) and
// its watchlists, alerts and the like stay the account's, and the rig's own list is created on and deleted from the account
// (watchlists pass through). The account follows the slot, and the slots alternate by pair, so this cancels over an even k and
// sits inside verdict.py's slot bound (any k); it is a reason to keep k even, not a measured zero.
/** (design 5) the board revision both sides start from under the member snapshot */
export const SNAPSHOT_VERSION = 1000
export async function installNet({ c, run, base, dist = null, isolate = 'browser', snapshot = null, snapshotHash = null, say = () => {} }) {
  const origin = new URL(base).origin
  const info = { dist: null, iso: null }
  const patterns = []
  let build = null
  if (dist) {
    build = loadDist(dist)
    info.dist = { entry: build.entry, files: build.assets.size, documents: 0, served: 0, passedOn: [] }
    await c.send('Network.setCacheDisabled', { cacheDisabled: true })
    await c.send('Network.setBypassServiceWorker', { bypass: true })
    patterns.push({ urlPattern: `${origin}/assets/*` }, { urlPattern: `${origin}/*`, resourceType: 'Document' })
  }
  const distOwns = ({ request, resourceType }) => {
    if (!build) return false
    try { const u = new URL(request.url); return u.origin === origin && (u.pathname.startsWith('/assets/') || (resourceType === 'Document' && !u.pathname.startsWith('/api/'))) } catch { return false }
  }
  let iso = null
  if (isolate === 'browser') {
    // the account's own board revision and the origin's round trip for a board read (three reads, the median)
    const reads = []
    for (let k = 0; k < 3; k++) reads.push(await run(`(async()=>{const t0=performance.now();const r=await fetch('/api/auth/preferences',{credentials:'include',cache:'no-store'});await r.text();return {st:r.status,ms:Math.round((performance.now()-t0)*10)/10,stamp:r.headers.get('X-Workspace-Doc')}})()`))
    const stamp = (reads[reads.length - 1] || {}).stamp || ''
    const vm = /\bv=(\d+)/.exec(stamp)
    const rtt = reads.map((r) => r.ms).sort((a, b) => a - b)[1]
    if (reads.some((r) => r.st !== 200)) throw new Error(`--isolate browser: the account's preferences could not be read (${reads.map((r) => r.st).join(' ')})`)
    iso = info.iso = {
      // (design 5) under the snapshot the board's revision is the snapshot's too (SNAPSHOT_VERSION), never the account's (~194,000 vs ~210)
      mode: 'browser', store: {}, version: snapshot ? SNAPSHOT_VERSION : vm ? Number(vm[1]) : 0, accountVersion: vm ? Number(vm[1]) : null, stamped: !!vm || /reason=absent/.test(stamp),
      rttMs: Math.max(20, Math.min(400, Math.round(rtt || 80))), reads: reads.map((r) => ({ st: r.st, ms: r.ms })),
      answered: { prefsRead: 0, prefsWrite: 0, docRead: 0, docApply: 0, docOther: 0 }, passedWrites: {}, errors: [],
      accountState: snapshot ? 'snapshot' : 'account', snapshotHash: snapshot ? snapshotHash : null, dropped: new Set(),
    }
    if (!iso.stamped) say('   isolation: the account answered no board revision; this browser starts its own at 0')
    patterns.push({ urlPattern: `${origin}/api/auth/preferences*`, requestStage: 'Request' }, { urlPattern: `${origin}/api/auth/preferences*`, requestStage: 'Response' }, { urlPattern: `${origin}/api/workspace/doc*`, requestStage: 'Request' })
  }
  if (patterns.length) await c.send('Fetch.enable', { patterns })

  const fulfil = (requestId, code, body, headers = []) => c.send('Fetch.fulfillRequest', { requestId, responseCode: code, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Cache-Control', value: 'no-store' }, ...headers], body: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)).toString('base64') }).catch(() => {})
  const answer = (requestId, type, b64) => c.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: type }, { name: 'Cache-Control', value: 'no-store' }, { name: 'Access-Control-Allow-Origin', value: '*' }], body: b64 }).catch(() => {})
  const pass = (requestId, atResponse) => c.send(atResponse ? 'Fetch.continueResponse' : 'Fetch.continueRequest', { requestId }).catch(() => {})
  const later = (fn) => setTimeout(fn, iso.rttMs)
  const bodyOf = (request) => { try { const raw = request.postData ?? (request.postDataEntries || []).map((e) => Buffer.from(e.bytes || '', 'base64').toString('utf8')).join(''); return raw ? JSON.parse(raw) : {} } catch { return {} } }
  const stampHeader = () => [{ name: 'X-Workspace-Doc', value: `document; v=${iso.version}` }]
  const asText = (v) => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v))

  c.on(async (m) => {
    if (m.method !== 'Fetch.requestPaused') return
    const { requestId, request, responseStatusCode, responseHeaders } = m.params
    const atResponse = responseStatusCode !== undefined
    try {
      const u = new URL(request.url), path = u.pathname, method = request.method
      if (distOwns(m.params)) {
        if (path.startsWith('/assets/')) {
          const a = build.assets.get(decodeURIComponent(path))
          if (a) { info.dist.served++; answer(requestId, a.type, a.b64); return }
          if (info.dist.passedOn.length < 20) { info.dist.passedOn.push(path.slice(0, 120)); say(`   not in the build: ${path.slice(0, 120)}`) }
          pass(requestId, false); return
        }
        info.dist.documents++; answer(requestId, TYPES['.html'], build.index); return
      }
      if (!iso) { pass(requestId, atResponse); return }
      if (path === '/api/auth/preferences') {
        if (method === 'GET' && !atResponse) { pass(requestId, false); return }   // paused again with its answer
        if (method === 'GET') {
          const { body, base64Encoded } = await c.send('Fetch.getResponseBody', { requestId })
          const txt = base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body
          let prefs = null
          try { prefs = JSON.parse(txt) } catch { prefs = null }
          const hs = (responseHeaders || []).filter((h) => !/^(content-length|content-encoding|transfer-encoding|x-workspace-doc)$/i.test(h.name))
          if (responseStatusCode !== 200 || !prefs || typeof prefs !== 'object' || Array.isArray(prefs)) {
            c.send('Fetch.fulfillRequest', { requestId, responseCode: responseStatusCode, responseHeaders: hs, body: Buffer.from(txt).toString('base64') }).catch(() => {})
            return
          }
          const keysQ = u.searchParams.get('keys')
          const want = keysQ == null ? null : new Set(keysQ.split(',').map((k) => k.trim()).filter(Boolean))
          if (snapshot) {   // (design 5) none of the account's keys: the member snapshot's, the same on both sides
            for (const k of Object.keys(prefs)) { iso.dropped.add(k); delete prefs[k] }
            for (const [k, v] of Object.entries(snapshot)) if (!want || want.has(k)) prefs[k] = v
          }
          for (const [k, v] of Object.entries(iso.store)) if (!want || want.has(k)) prefs[k] = v
          iso.answered.prefsRead++
          c.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [...hs, ...stampHeader()], body: Buffer.from(JSON.stringify(prefs)).toString('base64') }).catch(() => {})
          return
        }
        if (method === 'POST' && !atResponse) {
          const b = bodyOf(request)
          if (typeof b.key !== 'string') { later(() => fulfil(requestId, 422, { detail: 'switch rig: a preference write with no key' })); return }
          iso.store[b.key] = asText(b.value)
          iso.answered.prefsWrite++
          const out = BOARD_KEYS.has(b.key) ? { ok: true, version: ++iso.version } : { ok: true }
          later(() => fulfil(requestId, 200, out))
          return
        }
        pass(requestId, atResponse)
        return
      }
      if (path === '/api/workspace/doc' || path.startsWith('/api/workspace/doc/')) {
        const boardQ = u.searchParams.get('board') || 'charts'
        if (method === 'GET' && path === '/api/workspace/doc' && boardQ === 'charts') {
          iso.answered.docRead++
          const v = iso.version
          later(() => fulfil(requestId, 200, { board: 'charts', version: v, tombstone: false, source: 'document', doc: null, parse_failures: 0 }))
          return
        }
        if (method === 'GET') { pass(requestId, false); return }   // version history, other boards' reads: real, read-only
        if (method === 'POST' && path === '/api/workspace/doc/apply') {
          const b = bodyOf(request)
          iso.answered.docApply++
          if ((b.board || 'charts') === 'charts' && b.base_version !== iso.version) { const hv = iso.version; later(() => fulfil(requestId, 409, { detail: { code: 'workspace_conflict', head_version: hv, message: 'switch rig: a stale base' } })); return }
          for (const [k, v] of Object.entries(b.prefs || {})) iso.store[k] = asText(v)
          const v = ++iso.version, keys = Object.keys(b.prefs || {})
          later(() => fulfil(requestId, 200, { board: b.board || 'charts', version: v, appended: true, prefs_written: keys, prefs_unchanged: [], prefs_failed: [], complete: true }))
          return
        }
        // restore, delete, anything else that would write the account's board: answered here, never sent
        iso.answered.docOther++
        const v = ++iso.version
        later(() => fulfil(requestId, 200, { board: boardQ, version: v, switchRig: 'isolated' }))
        return
      }
      pass(requestId, atResponse)
    } catch (e) {
      if (iso && iso.errors.length < 40) iso.errors.push(String((e && e.message) || e).slice(0, 160))
      pass(requestId, atResponse)
    }
  })

  // ── the load: requests a minute by family (the busiest minute and the mean), 429 / 503 answers, and (isolated) every
  // other WRITE the page sends to the shared account, as `METHOD /path` with ids blanked: never a query, a body or a header
  const t0 = Date.now(), perMin = {}, refused = {}, fam = new Map(), byPath = {}, edge = {}
  // `/api/bars/NVDA?tf=5` counts as /api/bars: the route, never a symbol, an id or a query
  const routeOf = (p) => p.split('/').slice(0, p.startsWith('/api/seed/') ? 4 : 3).join('/').slice(0, 40)
  c.on((m) => {
    if (m.method === 'Network.requestWillBeSent') {
      const rq = m.params.request || {}
      let p = ''
      try { const u = new URL(rq.url); if (u.origin !== origin) return; p = u.pathname } catch { return }
      const f = familyOf(p); if (!f) return
      fam.set(m.params.requestId, f)
      if (fam.size > 5000) for (const k of fam.keys()) { fam.delete(k); if (fam.size <= 2500) break }
      const minute = Math.floor((Date.now() - t0) / 60000);
      ((perMin[f] ||= {})[minute] = (perMin[f][minute] || 0) + 1)
      const route = routeOf(p); if (byPath[route] || Object.keys(byPath).length < 80) byPath[route] = (byPath[route] || 0) + 1
      if (iso && rq.method && !['GET', 'HEAD', 'OPTIONS'].includes(rq.method) && !(p === '/api/auth/preferences' || p.startsWith('/api/workspace/doc'))) {
        const w = `${rq.method} ${p.replace(/\/(?:[0-9a-f-]{16,}|\d+)(?=\/|$)/gi, '/<id>').replace(/\/[A-Z][A-Z0-9.-]{0,9}(?=\/|$)/g, '/<sym>')}`
        if (Object.keys(iso.passedWrites).length < 60 || iso.passedWrites[w]) iso.passedWrites[w] = (iso.passedWrites[w] || 0) + 1
      }
    } else if (m.method === 'Network.responseReceived') {
      const st = m.params.response && m.params.response.status
      const f = fam.get(m.params.requestId)
      if (st === 429 || st === 503) ((refused[f || 'unknown'] ||= {})[st] = (refused[f || 'unknown'][st] || 0) + 1)
      // who answered: the edge's cache (HIT and its kin), or the origin behind it (MISS, DYNAMIC, BYPASS, EXPIRED, none)
      if (f) { const h = m.params.response.headers || {}, cs = String(h['cf-cache-status'] || h['CF-Cache-Status'] || 'none').toLowerCase().slice(0, 12); ((edge[f] ||= {})[cs] = (edge[f][cs] || 0) + 1) }
    }
  })
  const load = () => {
    const minutes = Math.max(1, Math.ceil((Date.now() - t0) / 60000))
    const out = { minutes, families: {}, refused, edgeCache: edge, routes: Object.fromEntries(Object.entries(byPath).sort((a, b) => b[1] - a[1]).slice(0, 25)) }
    for (const [f, by] of Object.entries(perMin)) { const v = Object.values(by), total = v.reduce((a, b) => a + b, 0); out.families[f] = { total, peakPerMin: Math.max(...v), meanPerMin: Math.round(total / minutes) } }
    return out
  }
  /** what a result file may hold of the isolation: counts, key names and sizes, never a value */
  const isoFacts = () => (iso ? { mode: iso.mode, version: iso.version, stamped: iso.stamped, rttMs: iso.rttMs, answered: iso.answered, storeKeys: Object.keys(iso.store).map((k) => `${k}:${String(iso.store[k]).length}`), accountState: iso.accountState, snapshotHash: iso.snapshotHash, accountVersion: iso.accountVersion, dropped: { n: iso.dropped.size, keys: [...iso.dropped].sort().slice(0, 60) }, passedWrites: iso.passedWrites, errors: iso.errors } : { mode: 'account' })
  return { info, load, isoFacts }
}

// node isolate.mjs --self-check: the scrub, the families and the user agent can each be wrong
if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('/switch-rig/isolate.mjs') && process.argv.includes('--self-check')) {
  const fails = []
  const scrub = makeScrub({ PROOF_EMAIL: 'bench.person@example.internal', PROOF_PASSWORD: 'pw-Not/Real+1', PROOF_PASSWORD_2: 'other"secret', HOME: '/home/someone' })
  for (const [text, gone] of [['signed in as bench.person@example.internal', 'bench.person'], ['{"p":"pw-Not/Real+1"}', 'Not/Real'], ['{"p":"other\\"secret"}', 'secret'], ['?p=pw-Not%2FReal%2B1', 'Real'], ['/api/x?token=abc123&tf=5', 'abc123'], ['uct_session=deadbeef; path=/', 'deadbeef']]) {
    if (scrub(text).includes(gone)) fails.push(`not scrubbed: ${text.slice(0, 30)}`)
  }
  if (scrub('/home/someone NVDA 84 ms') !== '/home/someone NVDA 84 ms') fails.push('a plain line was changed')
  for (const [p, f] of [['/api/bars/NVDA', 'market-data'], ['/api/seed/v1/latest.json', 'edge-r2'], ['/api/hist/v1/index/s-NVDA.json', 'edge-r2'], ['/api/watchlists/12', 'member'], ['/api/auth/preferences', 'member'], ['/api/health', 'other-api'], ['/assets/index-x.js', null]]) {
    if (familyOf(p) !== f) fails.push(`familyOf(${p}) = ${familyOf(p)}, not ${f}`)
  }
  const ua = headlessArgs('158.0.8127.36').join(' ')
  if (!ua.includes('--headless=new') || !ua.includes('Chrome/158.0.0.0 ') || !ua.includes('primaryPointerType=4') || /Headless(?!=)/i.test(ua.replace('--headless=new', ''))) fails.push(`the headless arguments: ${ua}`)
  try { headlessArgs(''); fails.push('a headless browser with no version was allowed') } catch { /* refused, as it must be */ }
  // the rig's mark: appended after the member's user agent, sanitised, and never a word the site's readers classify by
  const marked = headlessArgs('158.0.8127.36', rigToken('cloud', 'r123-p1-cand')).find((x) => x.startsWith('--user-agent='))
  if (marked !== `--user-agent=${chromeUserAgent('158.0.8127.36')} UCTRig/cloud-r123-p1-cand`) fails.push(`the marked user agent: ${marked}`)
  if (headlessArgs('158.0.8127.36').join(' ') !== ua) fails.push('the unmarked arguments changed')
  for (const [tag, want] of [['CLEAN1222-s2', 'UCTRig/goal-CLEAN1222-s2'], ['a b;c\"d', 'UCTRig/goal-abcd'], ['robot1', 'UCTRig/goal'], ['Electron/1', 'UCTRig/goal'], ['preview', 'UCTRig/goal'], ['', 'UCTRig/goal']]) {
    if (rigToken('goal', tag) !== want) fails.push(`rigToken(goal, ${tag}) = ${rigToken('goal', tag)}, not ${want}`)
  }
  for (const f of fails) console.log('self-check FAILED:', f)
  console.log(fails.length ? `${fails.length} failure(s)` : 'isolate self-check: 6 secrets scrubbed, a plain line untouched, 7 paths classified, the user agent named and marked (6 tags)')
  process.exit(fails.length ? 1 : 0)
}
