// @vitest-environment node
// MORNING FIRST (2026-12-29; workerCore.js header): a returning browser's held copies are all expired on its first
// visit of a trading day, and the files that bring them back were taken in the engine's fixed order, D (the longest
// rebuild) first. With the asking page's switch on (`morning` on the ask) they go one file a turn in SCREEN order, the
// extended-hours copy of a chart on screen ahead of them when one is held and expired. ONLY THE ORDER: the same files,
// through the same engine calls. Each scenario takes the module under test, so one run can also be made on a changed copy.
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import * as workerCore from './workerCore'
import { memoryIO } from './io'
import { SPLITS_FILE } from './engine'
import { seedPackOf, synthBars } from './testing/fixtures'
import { createMinuteRollup } from '../../lib/minuteFrames/rollup'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const BASE = 'https://x.test/seed/'
const MANIFEST = `${BASE}latest.json`
const ETH_MANIFEST = `${BASE}eth/latest.json`
const settle = async (n = 250) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }
/** The ingest in flight has ended (use only where nothing waits: no jitter, no retry, no held file). */
const finished = async (T) => { await settle(20); await T.core.ingesting(); await settle(20) }
/** ...the same where a wait may stand in the way (a jitter): each is let through as it appears. */
const through = async (T) => {
  for (let i = 0; i < 200; i++) {
    await settle(40)
    for (const w of T.waits.splice(0)) w.resolve()
    const p = T.core.ingesting()
    if (!p) break
    if (await Promise.race([p.then(() => true), settle(40).then(() => false)])) break
  }
  await settle(20)
}
const STEP = { 1: 60, 5: 300, 15: 900, 30: 1800, 60: 3600, D: 86400 }
const rowsThrough = (tf, day, n, seed) => {
  const [y, m, d] = day.split('-').map(Number)
  const last = tf === 'D' ? Date.UTC(y, m - 1, d) / 1000 : Date.UTC(y, m - 1, d, 21, 0) / 1000 - STEP[tf]
  return synthBars(n, { step: STEP[tf], seed, t0: last - (n - 1) * STEP[tf] })
}
// the as-of session's 04:00 .. 20:00 ET at `tf` (an extended-hours copy; 192 bars at 5m)
const ethRows = (day, seed, tf = '5') => { const [y, m, d] = day.split('-').map(Number); return synthBars(57600 / STEP[tf], { step: STEP[tf], seed, t0: Date.UTC(y, m - 1, d, 9, 0) / 1000 }) }

const TFS = ['D', '5', '15', '1']
const EXT = ['5', '15']
/** A site publishing main packs (AAA), ext packs (SMALL) and, with `eth`, an extended-hours manifest of `eth` timeframes
 *  (`ethExt`: and their ext packs of those timeframes). */
function siteOf(build, asof, { tfs = TFS, ext = EXT, session, eth = null, ethExt = [], ethBuild = `h-${build}` } = {}) {
  const site = { docs: {}, packs: {} }
  const manifest = { v: 1, kind: 'ffseed', build, tfs: {}, splits: { session, symbols: {} } }
  for (const tf of tfs) {
    const pack = seedPackOf({ AAA: rowsThrough(tf, asof, 300, 3) }, { tf, build, asof })
    site.packs[`${build}/${tf}.ffs`] = pack
    manifest.tfs[tf] = { url: `${build}/${tf}.ffs`, bytes: pack.length, sha256: sha(pack) }
  }
  for (const tf of ext) {
    const pack = seedPackOf({ SMALL: rowsThrough(tf, asof, 300, 7) }, { tf, build, asof })
    site.packs[`${build}/ext/${tf}.ffs`] = pack
    manifest.ext = { ...(manifest.ext || {}), [tf]: { url: `${build}/ext/${tf}.ffs`, bytes: pack.length, sha256: sha(pack) } }
  }
  site.docs[MANIFEST] = manifest
  if (eth) withEth(site, asof, eth, ethBuild, ethExt)
  return site
}
/** ...and its extended-hours manifest of `tfs` (build `ethBuild`), beside the main one; `ext`: their ext packs (SMALL). */
function withEth(site, asof, tfs, ethBuild, ext = []) {
  const m = { v: 1, kind: 'ffseed', session: 'eth', build: ethBuild, tfs: {} }
  for (const tf of tfs) {
    const pack = seedPackOf({ AAA: ethRows(asof, 3, tf) }, { tf, build: ethBuild, asof })
    site.packs[`eth/${ethBuild}/${tf}.ffs`] = pack
    m.tfs[tf] = { url: `${ethBuild}/${tf}.ffs`, bytes: pack.length, sha256: sha(pack), complete: { proven: true } }
  }
  for (const tf of ext) {
    const pack = seedPackOf({ SMALL: ethRows(asof, 7, tf) }, { tf, build: ethBuild, asof })
    site.packs[`eth/${ethBuild}/ext/${tf}.ffs`] = pack
    m.ext = { ...(m.ext || {}), [tf]: { url: `${ethBuild}/ext/${tf}.ffs`, bytes: pack.length, sha256: sha(pack), complete: { proven: true }, build: ethBuild } }
  }
  site.docs[ETH_MANIFEST] = m
  return site
}
/** The edge over `site`. `fails`: pack paths that answer 404 once. `holds`: pack paths whose answer waits for `release`.
 *  `onFile`: told each pack path as it is asked for. */
function edgeOf(site, { fails = [], holds = [], onFile = null } = {}) {
  const failing = new Set(fails)
  const gates = new Map(holds.map((name) => { let open; const p = new Promise((r) => { open = r }); return [name, { p, open }] }))
  const fetchFn = vi.fn(async (url) => {
    const u = String(url)
    if (gates.has(u)) await gates.get(u).p                            // (a manifest held: its whole address)
    if (site.docs[u]) return new Response(JSON.stringify(site.docs[u]))
    const name = u.slice(BASE.length)
    onFile?.(name)
    if (gates.has(name)) await gates.get(name).p
    if (failing.delete(name)) return new Response('nope', { status: 404 })
    return site.packs[name] ? new Response(site.packs[name]) : new Response('nope', { status: 404 })
  })
  /** The FILES asked so far, in order, without their build: '5', 'ext/5', 'eth/5', 'D' (a delta file: its own name).
   *  Manifests are not files. */
  fetchFn.files = () => fetchFn.mock.calls.map((c) => String(c[0])).filter((u) => !site.docs[u]).map((u) => {
    const p = u.slice(BASE.length).split('/')
    if (p.length === 1) return p[0]
    return (p[0] === 'eth' ? ['eth', ...p.slice(2)] : p.slice(1)).join('/').replace(/\.ffs$/, '')
  })
  fetchFn.manifests = () => fetchFn.mock.calls.filter((c) => String(c[0]) === MANIFEST).length
  fetchFn.release = (name) => gates.get(name).open()
  return fetchFn
}
function tab(mod, disk, fetchFn, clock, extra = {}) {
  const posted = []
  const waits = []
  const core = mod.createWorkerCore({
    tabId: 'A', makeIO: async () => memoryIO(disk), fetchFn,
    post: (m) => posted.push(m), now: () => clock.t, engineOpts: { now: () => clock.t },
    jitterMs: 600_000, random: () => 0.5,
    wait: (ms) => new Promise((resolve) => { waits.push({ ms, resolve }) }),
    ...extra,
  })
  let n = 0
  const ask = async (msg) => {
    const id = `A${++n}`
    await core.onMessage({ ...msg, id })
    return posted.find((m) => m.id === id)?.res
  }
  return { core, ask, waits }
}
const B1 = '20261127T0131Z'      // as of 11-26, its split list for Friday 11-27: what a member on the site that Friday holds
const B2 = '20261130T0131Z'      // as of Friday 11-27, its split list for Monday 11-30: the build of Monday morning
const FRIDAY = Date.UTC(2026, 10, 27, 14, 25)                    // 09:25 ET: the held copy answers (its next session)
const MONDAY = Date.UTC(2026, 10, 30, 14, 25)                    // 09:25 ET: past its sessions, it answers nothing

/** A browser that took B1 on Friday 11-27 (`eth`: and the extended-hours copies of those timeframes; `site`: the
 *  timeframes it publishes, when not the usual four). */
async function friday(mod, { eth = null, site: shape = {} } = {}) {
  const clock = { t: FRIDAY }
  const disk = new Map()
  const site = siteOf(B1, '2026-11-26', { ...shape, session: '2026-11-27', eth, ethBuild: 'h1' })
  const A = tab(mod, disk, edgeOf(site), clock)
  await A.ask({ op: 'ingest', manifestUrl: MANIFEST, ...(eth ? { eth: true } : {}) })
  await through(A)                      // (a first download of the extended copies waits out its spread: let through)
  A.core.close()
  return { clock, disk, site }
}
/**
 * ...back on Monday 11-30: every held copy is past its sessions. The site now publishes B2 with a delta from B1 for
 * every file (the delta entries are not usable, so each file is taken as its full pack: the ORDER of the asks is read).
 */
async function returning(mod, { eth = null, site: shape = {}, edge: edgeOpts = {}, change = () => {}, tabOpts = {} } = {}) {
  const { clock, disk } = await friday(mod, { eth, site: shape })
  const site = siteOf(B2, '2026-11-27', { ...shape, session: '2026-11-30', eth, ethBuild: 'h2' })
  const m = site.docs[MANIFEST]
  for (const tf of Object.keys(m.tfs)) m.tfs[tf].delta = { base: B1, url: `nope-${tf}.delta`, bytes: 10, sha256: '00' }
  for (const tf of Object.keys(m.ext || {})) m.ext[tf].delta = { base: B1, url: `nope-x${tf}.delta`, bytes: 10, sha256: '00' }
  change(site)
  const edge = edgeOf(site, edgeOpts)
  clock.t = MONDAY
  return { edge, B: tab(mod, disk, edge, clock, tabOpts), clock, site, disk }
}
/** The files of the new build asked so far (the missing delta files left out). */
const asked = (edge) => edge.files().filter((f) => !f.includes('nope'))

// -- the minute feed, stood in for (the page's `live` report creates it; the leader starts it once a seed serves) ----------
const DAY = '2026-11-30'
const DAY0 = Date.UTC(2026, 10, 30) / 1000
/** The unix minute of hh:mm New York time on Monday 11-30 (EST). */
const at = (h, m) => Date.UTC(2026, 10, 30, h + 5, m) / 60000
const hhmm = (t) => new Date((t - 5 * 3600) * 1000).toISOString().slice(11, 16)
/**
 * The minute files, stood in for: the REAL rollup (lib/minuteFrames/rollup, with the leader's own `accept`) into the
 * leader's real overlay. `through(until, syms)`: the newest consumer holds every minute from the 09:30 open (`from`:
 * from another minute, 04:00 for both sessions) through `until`, one bar a minute per ticker of `syms` (a consumer made
 * later, by a replay, is given the whole day again: the day file). `tabOpts`: what createWorkerCore takes to use it,
 * with a page that is always quiet.
 */
function feedOf() {
  const made = []
  const load = () => ({ createMinuteFrameConsumer: (opts) => {
    const c = { opts, rollup: createMinuteRollup({ sink: opts.sink, ...opts.rollup }), next: null, start() {}, stop() {}, syncNow: async () => {}, status: () => ({ catchUps: [] }) }
    made.push(c)
    return c
  } })
  const through = (until, syms, from = at(9, 30)) => {
    const c = made.at(-1)
    if (c.next == null) { c.next = from; c.opts.sink.reset?.({ day: DAY }) }
    for (let m = c.next; m <= until; m++) {
      for (const s of syms) c.rollup.applyMinute(s, m, 10, 11, 9, 10.5, 100)
      c.rollup.advanceTo((m + 1) * 60)
      c.opts.sink.frameDone?.({ day: DAY, minute: m, withAv: false, dailyOk: false })
    }
    c.next = Math.max(c.next, until + 1)
  }
  const quiet = { t: 0 }
  return { made, through, tabOpts: { liveOpts: { load }, quietClock: () => (quiet.t += 5000), quietWait: () => new Promise((r) => setTimeout(r, 0)) } }
}
/** Today's bars of (sym, tf) as the leader reads them now: their New York times. */
const todayOf = async (T, sym, tf) => [...(await T.ask({ op: 'read', sym, tf })).t].filter((t) => t >= DAY0).map(hhmm)

export const scenarios = {
  'the order is a pure rank: on screen first, D after the intraday packs unless a daily chart is on screen, W / M and a failed slot last': async (mod) => {
    const all = ['D', '5', '60', '15', '30', '1', 'W', 'M', 'x5', 'x60', 'x15', 'x30', 'x1', 'xD']
    const on = (...tfs) => new Set(tfs)
    expect(mod.screenOrder(all, on())).toEqual(['5', '60', '15', '30', '1', 'D', 'x5', 'x60', 'x15', 'x30', 'x1', 'xD', 'W', 'M'])
    expect(mod.screenOrder(all, on('15'))).toEqual(['15', 'x15', '5', '60', '30', '1', 'D', 'x5', 'x60', 'x30', 'x1', 'xD', 'W', 'M'])
    expect(mod.screenOrder(all, on('5', 'D'))).toEqual(['5', 'D', 'x5', '60', '15', '30', '1', 'x60', 'x15', 'x30', 'x1', 'xD', 'W', 'M'])
    expect(mod.screenOrder(all, on('60', 'D', 'W'))).toEqual(['60', 'D', 'W', 'x60', '5', '15', '30', '1', 'x5', 'x15', 'x30', 'x1', 'xD', 'M'])
    expect(mod.screenOrder(all, on('15'), new Set(['15']))).toEqual(['x15', '5', '60', '30', '1', 'D', 'x5', 'x60', 'x30', 'x1', 'xD', 'W', 'M', '15'])
    // it orders and nothing else: the same slots, each once
    expect([...mod.screenOrder(all, on('1', 'M'))].sort()).toEqual([...all].sort())
    expect(mod.screenOrder([], on('5'))).toEqual([])
    // (review of #6720, 5) WHAT CAN PAINT. An extended view: D and xD ahead of every intraday pack (none can paint there)...
    const none = new Set()
    expect(mod.screenOrder(all, on(), none, { ext: true })).toEqual(['D', 'xD', '5', '60', '15', '30', '1', 'x5', 'x60', 'x15', 'x30', 'x1', 'W', 'M'])
    expect(mod.screenOrder(all, on('W'), none, { ext: true })).toEqual(['D', 'W', 'xD', '5', '60', '15', '30', '1', 'x5', 'x60', 'x15', 'x30', 'x1', 'M'])
    // ...the extended copy a chart reads first of all, the other extended copies after D and before the regular packs
    const withE = [...all, 'e5', 'e60', 'e15']
    expect(mod.screenOrder(withE, on(), none, { eth: on('15'), ext: true })).toEqual(
      ['e15', 'D', 'xD', 'e5', 'e60', '5', '60', '15', '30', '1', 'x5', 'x60', 'x15', 'x30', 'x1', 'W', 'M'])
    // a regular view with one chart on an extended copy and one on a regular 5-minute pack: both before everything else
    expect(mod.screenOrder([...all, 'e15'], on('5'), none, { eth: on('15') }).slice(0, 4)).toEqual(['e15', '5', 'x5', '60'])
    expect(mod.screenOrder(withE, on('5'), new Set(['e15', '5']), { eth: on('15'), ext: true }).slice(-2)).toEqual(['5', 'e15'])
    expect([...mod.screenOrder(withE, on('1'), none, { eth: on('5'), ext: true })].sort()).toEqual([...withE].sort())
  },

  'the switch OFF (an ask with no morning): the fixed order of the engine, D first, as before': async (mod) => {
    const { edge, B } = await returning(mod)
    expect(await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'] })).toEqual({ status: 'started' })
    await finished(B)
    expect(asked(edge)).toEqual(['D', '5', '15', '1', 'ext/5', 'ext/15'])
    expect(B.waits).toHaveLength(0)                                   // every file had a delta from the build held: nothing waits
  },

  'the switch ON: the timeframe on screen, its ext pack, the other intraday packs, then D, then the other ext packs': async (mod) => {
    const { edge, B } = await returning(mod)
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'], morning: 'order' })
    const out = await B.core.ingesting()                              // (asked for while it runs: null once it has ended)
    expect(asked(edge)).toEqual(['15', 'ext/15', '5', '1', 'D', 'ext/5'])
    // the same files as with the switch off, each taken once, each at the new build
    expect(out.map((r) => `${r.ext ? 'x' : ''}${r.tf}:${r.status}`).sort()).toEqual(['15:ingested', '1:ingested', '5:ingested', 'D:ingested', 'x15:ingested', 'x5:ingested'].sort())
    const info = await B.ask({ op: 'info' })
    expect([...Object.values(info.tfs), ...Object.values(info.ext)].map((f) => f.build)).toEqual(Array(6).fill(B2))
    expect(B.waits).toHaveLength(0)
  },

  'a daily chart on screen beside a 5-minute one: 5, then D, then the 5-minute ext pack, then the rest': async (mod) => {
    const { edge, B } = await returning(mod)
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['D', '5'], morning: 'start' })
    await finished(B)
    expect(asked(edge)).toEqual(['5', 'D', 'ext/5', '15', '1', 'ext/15'])
  },

  'a timeframe named while a file is landing moves up for the next turn': async (mod) => {
    const { edge, B } = await returning(mod, { edge: { holds: [`${B2}/5.ffs`] } })
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST, morning: 'order' })           // the early ask: nothing on screen yet
    await settle()
    expect(asked(edge)).toEqual(['5'])                               // no chart named: the intraday packs first, D after them
    expect(await B.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true, inView: ['1'], morning: 'order' })).toEqual({ status: 'running' })
    edge.release(`${B2}/5.ffs`)
    await finished(B)
    expect(asked(edge)).toEqual(['5', '1', '15', 'D', 'ext/5', 'ext/15'])
    expect(edge.manifests()).toBe(1)                                 // one ingest: the second ask only told it
  },

  'a file that fails is asked once more AFTER the others, not before them; its ext pack waits for it': async (mod) => {
    const { edge, B } = await returning(mod, { edge: { fails: [`${B2}/15.ffs`] } })
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'], morning: 'order' })
    await settle()
    // 15 failed; its ext pack is not taken ahead of it (a pack of another build beside it: 'waits-main'), the rest go on
    expect(asked(edge)).toEqual(['15', '5', '1', 'D', 'ext/5'])
    expect(B.waits.map((w) => w.ms)).toEqual([mod.FIRST_SEED_RETRY_MS])
    B.waits[0].resolve()
    await settle()
    expect(asked(edge).slice(5)).toEqual(['15'])
    expect((await B.ask({ op: 'info' })).tfs['15'].build).toBe(B2)
  },

  'the extended-hours copy of the chart on screen is the first file, when one is held and expired; and it ANSWERS at once': async (mod) => {
    const { edge, B } = await returning(mod, { eth: ['5'], edge: { holds: [`${B2}/5.ffs`] } })
    expect(await B.ask({ op: 'read', sym: 'AAA', tf: 'e5' }), 'the held copy is past its sessions').toBeNull()
    // (the chart reads the extended copy: `inViewEth`; a regular 5-minute chart beside it: `inView`; this browser keeps them: `eth`)
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['5'], inViewEth: ['5'], morning: 'order', eth: true })
    await settle()
    expect(asked(edge)).toEqual(['eth/5', '5'])                      // e5 landed; the regular 5 is still downloading
    expect((await B.ask({ op: 'info' })).eth.e5.build).toBe('h2')
    const now = await B.ask({ op: 'read', sym: 'AAA', tf: 'e5' })
    expect([now?.build, now?.t.length], 'judged by the split list of THIS manifest: the opening call').toEqual(['h2', 192])
    edge.release(`${B2}/5.ffs`)
    await finished(B)
    expect(asked(edge)).toEqual(['eth/5', '5', 'ext/5', '15', '1', 'D', 'ext/15'])
  },

  'the main pass OPENS before the extended copy goes ahead: when that copy is downloaded, the split list kept on the device is already the one of this manifest': async (mod) => {
    // (engine.ingestAll's opening: the room re-check, the disk floor, then this manifest's lists. No download of this
    // ingest comes before it, with the switch on as with it off.)
    let disk = null
    const kept = () => { const f = disk?.get(SPLITS_FILE); return f ? JSON.parse(new TextDecoder().decode(f.buf.subarray(0, f.size)))?.session ?? null : null }
    const seen = []
    const back = await returning(mod, { eth: ['5'], edge: { onFile: (name) => { seen.push([name, kept()]) } } })
    disk = back.disk
    expect(kept(), 'the list kept since Friday').toBe('2026-11-27')
    await back.B.ask({ op: 'ingest', manifestUrl: MANIFEST, inViewEth: ['5'], morning: 'order', eth: true })
    await finished(back.B)
    expect(seen[0]).toEqual(['eth/h2/5.ffs', '2026-11-30'])
    expect(seen.map((s) => s[1]).every((session) => session === '2026-11-30')).toBe(true)
  },

  // (review of #6720, finding 2) A PAGE LEFT OPEN OVERNIGHT: the leader starts the morning's ingest ITSELF, at the page's
  // visible report, before the page's own ask. It went with no timeframe and no order.
  ...Object.fromEntries([
    ['the page asked in screen order when it loaded', { morning: 'order' }, null],
    ['the page loaded with the switch off, and an ask DURING its ingest said the order', {}, { morning: 'order' }],
  ].map(([how, atLoad, during]) => [`a page left open since Friday (${how}): on Monday the leader looks for the night's build itself, and takes it in screen order by the timeframes named`, async (mod) => {
    const feed = feedOf()
    const clock = { t: FRIDAY }
    const site = siteOf(B1, '2026-11-26', { session: '2026-11-27' })
    const edge = edgeOf(site, { holds: [`${B1}/15.ffs`] })
    const T = tab(mod, new Map(), edge, clock, feed.tabOpts)
    await T.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'], ...atLoad })
    await settle(60)
    if (during) expect(await T.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true, inView: ['1'], ...during })).toEqual({ status: 'running' })
    edge.release(`${B1}/15.ffs`)
    await through(T)
    await T.ask({ op: 'live', visible: true, atOpen: true })
    const friday = asked(edge).length
    // the weekend passes, the page stays open; Monday's build is out, with a delta from Friday's for every file
    const next = siteOf(B2, '2026-11-27', { session: '2026-11-30' })
    const m = next.docs[MANIFEST]
    for (const tf of Object.keys(m.tfs)) m.tfs[tf].delta = { base: B1, url: `nope-${tf}.delta`, bytes: 10, sha256: '00' }
    for (const tf of Object.keys(m.ext)) m.ext[tf].delta = { base: B1, url: `nope-x${tf}.delta`, bytes: 10, sha256: '00' }
    Object.assign(site.docs, next.docs)
    Object.assign(site.packs, next.packs)
    clock.t = MONDAY
    await T.ask({ op: 'live', visible: true })                        // the member looks at the page again: its report, no ask yet
    await through(T)
    const order = during ? ['15', '1', 'ext/15', '5', 'D', 'ext/5'] : ['15', 'ext/15', '5', '1', 'D', 'ext/5']
    expect(asked(edge).slice(friday)).toEqual(order)
  }])),

  // ⛔ (review of #6720, finding 1) WHICH BARS A MEMBER SEES. The ordered pass starts the minute feed after the FIRST file,
  // so the rest land while it runs; a ticker that is new in a later file has lost its bars until then.
  'a ticker NEW in tonight files, read after the first file landed: nothing of today is handed out for it until the day is replayed; the old tickers answer at once': async (mod) => {
    const feed = feedOf()
    const { edge, B, clock } = await returning(mod, {
      // tonight's 15-minute ext pack also holds NEWT, which no pack of the build held from Friday names
      change: (site) => {
        const pack = seedPackOf({ SMALL: rowsThrough('15', '2026-11-27', 300, 7), NEWT: rowsThrough('15', '2026-11-27', 300, 9) }, { tf: '15', build: B2, asof: '2026-11-27' })
        site.packs[`${B2}/ext/15.ffs`] = pack
        Object.assign(site.docs[MANIFEST].ext['15'], { bytes: pack.length, sha256: sha(pack) })
      },
      edge: { holds: [`${B2}/ext/15.ffs`, `${B2}/D.ffs`] },
      tabOpts: feed.tabOpts,
    })
    clock.t = Date.UTC(2026, 10, 30, 15, 30)                          // 10:30 ET: in the session
    await B.ask({ op: 'live', visible: true, atOpen: true })          // the page's report at its open: the feed waits for a seed
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['15'], morning: 'order' })
    await settle()
    expect(asked(edge)).toEqual(['15', 'ext/15'])                     // the first file landed; the one that brings NEWT has not
    expect(feed.made, 'the feed runs from the first file on: that is the gain').toHaveLength(1)
    feed.through(at(10, 30), ['AAA', 'SMALL', 'NEWT'])                // the day so far: no pack names NEWT, its bars are dropped
    edge.release(`${B2}/ext/15.ffs`)
    await settle()
    expect(asked(edge)).toEqual(['15', 'ext/15', '5', '1', 'D'])      // ...now one does; the ingest goes on (D is still landing)
    feed.through(at(10, 46), ['AAA', 'SMALL', 'NEWT'])
    clock.t = Date.UTC(2026, 10, 30, 15, 47)
    const whole = ['09:30', '09:45', '10:00', '10:15', '10:30', '10:45']
    expect(await todayOf(B, 'AAA', '15')).toEqual(whole)
    expect(await todayOf(B, 'SMALL', '15')).toEqual(whole)
    // ⛔ NEWT held bars from 10:30 only, and they were handed out as a day complete through now
    expect(await todayOf(B, 'NEWT', '15'), 'nothing of today: the seed alone, behind, so the chart reads the server').toEqual([])
    expect(await B.ask({ op: 'why', sym: 'NEWT', tf: '15' })).toBe('ext:seed-only:late')
    // the ingest ends: the leader replays the day into every pack now held, and NEWT is whole like the others
    edge.release(`${B2}/D.ffs`)
    await through(B)
    expect(feed.made, 'the replay: a new consumer, the day from its start').toHaveLength(2)
    feed.through(at(10, 46), ['AAA', 'SMALL', 'NEWT'])
    expect(await todayOf(B, 'NEWT', '15')).toEqual(whole)
    expect(await B.ask({ op: 'why', sym: 'NEWT', tf: '15' })).toBe('ext:ok')
  },

  // ⛔ THE NAMES (2026-12-28: a lookup by the bare timeframe found nothing, and no copy went ahead). One scenario per
  // extended-hours timeframe, tfs.ETH_TFS spelled out: this is the pin for all five `e` packs and for their `y` packs
  ...Object.fromEntries(['5', '60', '15', '30', '1'].map((tf) => [`the NAMES (a ${tf} chart): the leader lists an extended copy under its slot e${tf} and its ext pack under y${tf}; that copy goes ahead alone, no other e copy and no y pack`, async (mod) => {
    const MAIN = ['D', '5', '60', '15', '30', '1']
    const ETH = ['5', '60', '15', '30', '1']
    const { edge, B } = await returning(mod, { eth: ETH, site: { tfs: MAIN, ext: [], ethExt: ETH }, edge: { holds: [`${B2}/${tf}.ffs`] } })
    // what `info` calls them (engine.info: tfs.tfOfSlot strips an ext pack's 'x' and nothing else): an ext pack is listed
    // under the BARE timeframe, these two kinds under their own slot names
    const held = await B.ask({ op: 'info' })
    expect(Object.keys(held.eth).sort()).toEqual(['e1', 'e15', 'e30', 'e5', 'e60'])
    expect(Object.keys(held.ethExt).sort()).toEqual(['y1', 'y15', 'y30', 'y5', 'y60'])
    expect(Object.keys(held.tfs).sort()).toEqual([...MAIN].sort())
    expect(await B.ask({ op: 'read', sym: 'AAA', tf: `e${tf}` }), 'the held copy is past its sessions').toBeNull()
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: [tf], inViewEth: [tf], morning: 'order', eth: true })
    await settle()
    // its own e copy, ALONE, then its regular pack (held at the edge here): no other e copy and no y pack went ahead
    expect(asked(edge)).toEqual([`eth/${tf}`, tf])
    expect((await B.ask({ op: 'info' })).eth[`e${tf}`].build).toBe('h2')
    expect((await B.ask({ op: 'read', sym: 'AAA', tf: `e${tf}` }))?.build, 'it answers at once').toBe('h2')
    edge.release(`${B2}/${tf}.ffs`)
    await through(B)
    const rest = ETH.filter((x) => x !== tf)
    // then the main pass, and only after ALL of it their own pass: the other four e copies, then the five y packs
    expect(asked(edge)).toEqual([`eth/${tf}`, tf, ...rest, 'D', ...rest.map((x) => `eth/${x}`), ...ETH.map((x) => `eth/ext/${x}`)])
    const after = await B.ask({ op: 'info' })
    expect(Object.values(after.eth).map((e) => e.build)).toEqual(['h2', 'h2', 'h2', 'h2', 'h2'])
    expect(Object.values(after.ethExt).map((e) => e.build)).toEqual(['h2', 'h2', 'h2', 'h2', 'h2'])
  }])),

  'the NAMES, the expiry asked: with the regular packs already of the day, an expired e1 still goes first of theirs (it is e1 that is asked, not 1)': async (mod) => {
    const MAIN = ['D', '5', '60', '15', '30', '1']
    const ETH = ['5', '60', '15', '30', '1']
    const { edge, B } = await returning(mod, { eth: ETH, site: { tfs: MAIN, ext: [], ethExt: ETH } })
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['1'] })         // a page that keeps no extended copies, switch off
    await through(B)
    expect(asked(edge)).toEqual(MAIN)                                           // the regular 1-minute pack is the day's now
    expect((await B.ask({ op: 'read', sym: 'AAA', tf: '1' }))?.build).toBe(B2)
    expect(await B.ask({ op: 'read', sym: 'AAA', tf: 'e1' }), 'e1 is still past its sessions').toBeNull()
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inViewEth: ['1'], morning: 'order', eth: true })
    await through(B)
    expect(asked(edge).slice(MAIN.length)).toEqual(['eth/1', 'eth/5', 'eth/60', 'eth/15', 'eth/30', ...ETH.map((x) => `eth/ext/${x}`)])
    expect((await B.ask({ op: 'read', sym: 'AAA', tf: 'e1' }))?.build).toBe('h2')
  },

  'no extended-hours copy goes ahead when none is held, with data saver, or with the switch off': async (mod) => {
    // none held (a first download of them keeps its own spread, ethFirst.js): the regular packs first, theirs in their pass
    const none = await returning(mod, { change: (site) => withEth(site, '2026-11-27', ['5'], 'h2') })
    await none.B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['5'], inViewEth: ['5'], morning: 'order', eth: true })
    await finished(none.B)
    expect(asked(none.edge)).toEqual(['5', 'ext/5', '15', '1', 'D', 'ext/15', 'eth/5'])

    const saver = await returning(mod, { eth: ['5'], tabOpts: { connection: () => ({ saveData: true }) } })
    await saver.B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['5'], inViewEth: ['5'], morning: 'order', eth: true })
    await finished(saver.B)
    expect(asked(saver.edge)).toEqual(['5', '15', '1', 'D'])         // (data saver: no ext pack and no e copy at all, as before)

    const off = await returning(mod, { eth: ['5'] })
    await off.B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['5'], inViewEth: ['5'], eth: true })
    await finished(off.B)
    expect(asked(off.edge)).toEqual(['D', '5', '15', '1', 'ext/5', 'ext/15', 'eth/5'])   // theirs last, in their own pass
  },

  // (review of #6720, finding 5) WHAT CAN PAINT FOR THIS MEMBER FIRST. Under an extended view a regular intraday copy
  // cannot paint, yet the 5-minute pack went ahead of D for today's default member.
  'an extended view on a browser that keeps NO extended copies (the default member): D first, then the rest, and nothing of theirs even if a file is still held': async (mod) => {
    const plain = await returning(mod)
    await plain.B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: [], extView: true, morning: 'order' })
    await finished(plain.B)
    expect(asked(plain.edge)).toEqual(['D', '5', '15', '1', 'ext/5', 'ext/15'])
    const holds = await returning(mod, { eth: ['5'] })                // put out of the extended copies, one still on the disk
    await holds.B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: [], extView: true, morning: 'order' })
    await finished(holds.B)
    expect(asked(holds.edge)).toEqual(['D', '5', '15', '1', 'ext/5', 'ext/15'])
  },

  'an extended view on a browser that keeps the extended copies: the copy the chart reads, then D, then the other extended copies, then the regular packs; a y pack stays last': async (mod) => {
    const { edge, B } = await returning(mod, { eth: ['5', '15'], site: { ethExt: ['5'] } })
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: [], inViewEth: ['15'], extView: true, morning: 'order', eth: true })
    await through(B)
    expect(asked(edge)).toEqual(['eth/15', 'D', 'eth/5', '5', '15', '1', 'ext/5', 'ext/15', 'eth/ext/5'])
    const now = await B.ask({ op: 'read', sym: 'AAA', tf: 'e15' })
    expect(now?.build).toBe('h2')
    // (finding 6) their manifest: read ONCE for the two copies that went ahead, and once by their own pass, as ever
    expect(edge.mock.calls.map((c) => String(c[0])).filter((u) => u === ETH_MANIFEST)).toHaveLength(2)
  },

  // (re-check of #6720, point 3) only with `order` AND the extended copies on: after an extended copy landed the
  // ordered pass went straight on, without starting the minute feed as it does after every other file
  'in the SESSION the extended copy taken first answers as soon as it has landed, D still landing: the feed starts after it': async (mod) => {
    const feed = feedOf()
    const { edge, B, clock } = await returning(mod, { eth: ['5'], edge: { holds: [`${B2}/D.ffs`] }, tabOpts: feed.tabOpts })
    clock.t = Date.UTC(2026, 10, 30, 15, 30)                          // 10:30 ET
    await B.ask({ op: 'live', visible: true, atOpen: true, eth: true })
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: [], inViewEth: ['5'], extView: true, morning: 'order', eth: true })
    await settle()
    expect(asked(edge)).toEqual(['eth/5', 'D'])                       // the copy has landed; D's rebuild is still on its way
    expect(feed.made, 'the feed, started by the copy that landed').toHaveLength(1)
    feed.through(at(10, 46), ['AAA'], at(4, 0))                       // the day's minutes from 04:00: both sessions
    clock.t = Date.UTC(2026, 10, 30, 15, 47)
    // ⛔ the copy taken first was refused here until D had landed: it helped nobody for the length of D's rebuild
    expect(await B.ask({ op: 'why', sym: 'AAA', tf: 'e5' })).toBe('ok')
    const today = await todayOf(B, 'AAA', 'e5')
    expect([today[0], today.at(-1)], 'today, pre-market included, through the bucket in progress').toEqual(['04:00', '10:45'])
    edge.release(`${B2}/D.ffs`)
    await through(B)
  },

  // (review of #6720, finding 6) their manifest stood behind the main pass; ahead of it, an answer that never comes
  // would hold the whole morning
  'their manifest never answers: the copy does not go ahead, and after the manifest time limit the main pass goes on': async (mod) => {
    const { edge, B } = await returning(mod, { eth: ['5'], edge: { holds: [ETH_MANIFEST] }, tabOpts: { manifestTimeoutMs: 40 } })
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['5'], inViewEth: ['5'], morning: 'order', eth: true })
    await new Promise((r) => setTimeout(r, 200))
    await settle()
    // (the main packs are all in; what still waits is their own pass, on the same answer, where it always waited)
    expect(asked(edge)).toEqual(['5', 'ext/5', '15', '1', 'D', 'ext/15'])
    expect((await B.ask({ op: 'read', sym: 'AAA', tf: '5' }))?.build).toBe(B2)
    edge.release(ETH_MANIFEST)
    await finished(B)
    expect(asked(edge)).toEqual(['5', 'ext/5', '15', '1', 'D', 'ext/15', 'eth/5'])
  },

  'the view is told DURING the ingest (an early ask goes before any chart has mounted): D moves ahead from the next turn': async (mod) => {
    const { edge, B } = await returning(mod, { edge: { holds: [`${B2}/5.ffs`] } })
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: [], morning: 'start' })      // no view said yet: the intraday packs first
    await settle()
    expect(asked(edge)).toEqual(['5'])
    expect(await B.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true, inView: [], extView: true, morning: 'start' })).toEqual({ status: 'running' })
    edge.release(`${B2}/5.ffs`)
    await finished(B)
    expect(asked(edge)).toEqual(['5', 'D', '15', '1', 'ext/5', 'ext/15'])
  },

  // (review of #6720, finding 3) THE ASK DECIDES, NOT WHAT THE DEVICE HOLDS. The worker's own `ethOn` turns true at the
  // page's first report because an `e` file is HELD, before any page has asked for one.
  'a browser put OUT of the extended copies that still holds one: with the page-open report sent, nothing of theirs is downloaded, first or later': async (mod) => {
    const feed = feedOf()
    const { edge, B } = await returning(mod, { eth: ['5'], tabOpts: feed.tabOpts })
    expect(Object.keys((await B.ask({ op: 'info' })).eth), 'NON-VACUITY: an extended copy on the disk').toEqual(['e5'])
    await B.ask({ op: 'live', visible: true, atOpen: true })          // every page sends it: the worker now "keeps" extended bars
    // its switch is off: no `eth`, and no chart of it reads an extended copy; its view is the default one, extended
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: [], extView: true, morning: 'order' })
    await through(B)
    expect(asked(edge)).toEqual(['D', '5', '15', '1', 'ext/5', 'ext/15'])
  },

  'a browser that keeps the extended copies but whose chart shows REGULAR hours: the regular pack first, theirs in their own pass': async (mod) => {
    const feed = feedOf()
    const { edge, B } = await returning(mod, { eth: ['5'], tabOpts: feed.tabOpts })
    await B.ask({ op: 'live', visible: true, atOpen: true, eth: true })
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['5'], morning: 'order', eth: true })   // no `inViewEth`: no chart reads one
    await through(B)
    expect(asked(edge)).toEqual(['5', 'ext/5', '15', '1', 'D', 'ext/15', 'eth/5'])
  },

  'the extended copy a chart reads is named DURING the ingest: it goes ahead from the next turn, taken by the ingest in flight': async (mod) => {
    const { edge, B } = await returning(mod, { eth: ['5'], edge: { holds: [`${B2}/5.ffs`] } })
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['5'], morning: 'order', eth: true })
    await settle()
    expect(asked(edge)).toEqual(['5'])                                // no chart reads an extended copy yet: nothing of theirs ahead
    expect(await B.ask({ op: 'ingest', manifestUrl: MANIFEST, recheck: true, inView: [], inViewEth: ['5'], morning: 'order', eth: true })).toEqual({ status: 'running' })
    edge.release(`${B2}/5.ffs`)
    await finished(B)
    expect(asked(edge)).toEqual(['5', 'eth/5', 'ext/5', '15', '1', 'D', 'ext/15'])
  },

  'an extended-hours copy that still SERVES is left to its own pass: its manifest is read once, there, and not ahead': async (mod) => {
    const { clock, disk, site } = await friday(mod, { eth: ['5'] })
    const edge = edgeOf(site)                                         // the same Friday: every copy held is current and serves
    const B = tab(mod, disk, edge, clock)
    await B.ask({ op: 'ingest', manifestUrl: MANIFEST, inView: ['5'], inViewEth: ['5'], morning: 'order', eth: true })
    await finished(B)
    expect(edge.files()).toEqual([])
    expect(edge.mock.calls.map((c) => String(c[0])).filter((u) => u === ETH_MANIFEST)).toHaveLength(1)
  },

  'the early ask (ifExpired): a copy that still serves is answered serves and nothing begins; an expired one starts': async (mod) => {
    const { clock, disk, site } = await friday(mod)
    // the same Friday, a second page load: the copy is in its next session and its list vouches for it
    const edge = edgeOf(site)
    const B = tab(mod, disk, edge, clock)
    expect(await B.ask({ op: 'ingest', manifestUrl: MANIFEST, morning: 'start', ifExpired: true })).toEqual({ status: 'serves' })
    await settle(30)
    expect([edge.manifests(), edge.files()]).toEqual([0, []])
    expect(await B.ask({ op: 'ingest', manifestUrl: MANIFEST, morning: 'start' }), 'the ask after the first paint goes as ever').toEqual({ status: 'started' })
    await finished(B)
    expect([edge.manifests(), edge.files()]).toEqual([1, []])       // the manifest names the build held: nothing to take
    // Monday: past its sessions
    const back = await returning(mod)
    expect(await back.B.ask({ op: 'ingest', manifestUrl: MANIFEST, morning: 'start', ifExpired: true })).toEqual({ status: 'started' })
    await finished(back.B)
    expect(asked(back.edge)).toEqual(['5', '15', '1', 'D', 'ext/5', 'ext/15'])
  },
}

describe('morning first: the files a returning browser takes at once, in screen order', () => {
  for (const [name, run] of Object.entries(scenarios)) it(name, () => run(workerCore), 20_000)
})
