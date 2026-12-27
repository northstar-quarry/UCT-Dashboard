// THE SWITCH RIG'S DRIVER (cloud copy, 2026-12-21): the owner PC's ticker sweep, cut down to the ONE surface its A/Bs time
// (/charts: two linked charts, 5m + 60m, beside a list; tickers clicked, arrowed and typed) so the same A/B can run on
// GitHub's runners, many pairs at once, instead of one pair at a time behind the PC's heavy lock.
// .github/workflows/rig-ab.yml runs it (pair.py: both sides of a pair at the same moment on one runner); verdict.py reads it.
//
// WHAT IS THE SAME AS THE PC RIG, line for line: the walk (click, arrow, arrow, typed, tf, ...), the draw (--popular: the
// main device packs' tickers, most traded first; one --seed = the same tickers on every device), the trusted DevTools
// input, the in-page probe (page-probe.js: `ms` = the first frame whose FRONT chart shows the target symbol and timeframe
// with rows, minus the input event's own timeStamp, plus one refresh), the candle / staged / hang verdict (lib.mjs), the
// device tier (--cpu-throttle, --device-memory, --cores), and results.jsonl's rows.
// WHAT IS NOT (so cloud numbers are never PC numbers; only A against B of one run is read):
//   * another machine: a 4-core Linux VM, software GL, headless Chrome for Testing, GitHub's network and Cloudflare colo;
//   * a NEW browser profile every run: the device packs are downloaded first (--require-packs waits; the wait is
//     reported and is not part of --minutes), and the per-ticker saved copies a long-lived profile holds do not exist;
//   * --isolate browser (default): the sweep's board never reaches the account (isolate.mjs), so many browsers share one
//     bench account. Its watchlist IS made on the account (named `bench cloudab <stamp> <tag>`, deleted at the end; a
//     run only ever sweeps away lists of that prefix older than 3 hours, never another running job's, never the PC rig's);
//   * no screenshot, no CPU profile and no trace is ever taken, and no cookie or header is ever read. The one response body
//     read is a chart's own /api/bars answer when its bars moved after the paint, and only its counts are kept (lib answerFacts).
//
//   node sweep.mjs --full|--smoke N --out DIR --dist <app/dist>|live [--minutes N] [--popular|--wide] [--seed N]
//     --dist P        serve this build in this browser only, on the production origin ("live" = production's own files)
//     --minutes N     stop cleanly after N minutes (the app is closed, the list deleted, the session SIGNED OUT)
//     --ledger P      tickers already used (default <out>/state/ledger.jsonl: a new one per run); --fresh starts a new one
//     --list N        tickers per list (240)   --observe MS  watch after the paint (900; 2500 on every 5th switch)   --hang MS (5000)
//     --popular       only tickers of the main device packs, most traded first   --wide  only tickers they do not hold
//     --pace P        stress (35 ms after each key, 120 ms more before Enter) | person (a key every 180 ms, Enter 200 ms after)
//     --settle-grace-min N  (default 5) a closed bar that closed at most N minutes before the switch is SETTLING: counted apart
//     --cpu-throttle N --device-memory N --cores N   the device tier (CDP emulation; the throttle is proven by a timed loop)
//     --cpu-target-ms N   the throttle chosen so the timed loop takes ~N ms HERE (a tier that is a speed, whatever the CPU)
//     --require-packs L   before timing, wait (--main-wait min, default 25) until the device HOLDS every slot of L
//     --no-wait-main  --packs-from F  --pack-timeline  --typed-only  --ls K=V  --ls-unset K  --info-every   (as the PC rig)
//     --slot N        1-8: the DevTools port 9340+N (two sweeps on one machine)   --tag T  names this run's list
//     --isolate M     browser (default) | account (the PC rig's way: the board is written to the account and restored)
//     --profile DIR   the browser's user-data-dir (kept; default: a throwaway one, removed at the end)
//     --headless 0|1  (default 1 off Windows) off-screen Chrome; --chrome-version X.Y.Z.W names it in the user agent
//     --surfaces L    charts (default) and/or range: the PC rig's range board (2026-12-24, rig-ab.yml `mix: all`): a list
//                     click, two range presets (trigger `range`), then a date typed into the go-to-date box (trigger `date`)
//                     and every pane SEEN back at the present before the next click (`click-wide`); every other one a
//                     timeframe press. Its code is the PC rig's (rig-coverage sweep.mjs STAGE.range), its draws keyed by step;
//                     every row it writes carries `board: 'range'` (verdict.py keeps its clicks and tf presses off the core).
//     --share K=N[,K=N]  tickers a surface takes per round (default charts 320, range 10): the surfaces take turns
//     --timebox S --box-share K=F[,K=F]  (2026-12-25, rig-ab.yml `mix: all`) the surfaces share each round of S seconds of WALL
//                     time instead: K its fraction F of it, in --surfaces order, the last surface the rest (lib boxPlan). A
//                     stage ends at its window's end; one with under 45 s of its window left is not started.
//     --sync DIR      (with --timebox) the two sides of a pair meet in DIR before the box starts and take one epoch (lib
//                     meetPeers), so they switch boards at the same moments; --timed minutes then count from that epoch
//   A file named STOP in --out, or SIGTERM / Ctrl-C, stops it cleanly.
// Sign-in: BENCH_EMAIL / BENCH_PASSWORD from the environment (speed-rig/launch.mjs: never printed, the session signed out
// by close()). ⛔ The repo is PUBLIC: every line printed and every file written passes scrub() (isolate.mjs), and only
// export_rows.py's checked copy of the rows is ever uploaded.
import { appendFileSync as appendRaw, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync as writeRaw } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import { BASE, browserVersion, chromeBinary, sleep, startApp } from '../speed-rig/launch.mjs'
import { chromeFileVersion, chromeUserAgent, chromeVersionOf, headlessArgs, installNet, makeScrub, rigToken } from './isolate.mjs'
import { paceLine, paceOf, typeAt } from './pace.mjs'
import { probeLine, probeStretches, bodyLine, bodyTimes, clockError, clockLine, answerFacts, answersOf, markUnreliable, tickersLine, unreliableWhy, packsFile, LONG_WATCH_MS, STAGED_RULES, asksThePast, deepLine, drawPlan, atDate, atPresent, boxPlan, boxWindow, meetPeers, goneFromSync, dateTurn, typedGap, skipTurn, turnSteps, leaveTurns, rejoinTurns, TURN_DESIGN, RANGE_BLOCK, bootRows, rangePlan, planBlock, planAt, planKey, planHash, planSeed, failLines, freshLedger, invisibleLines, judge, loadLedger, netOf, noteLedger, packOf, rng, roundingLines, shuffle, splitLines, summaryText, wantsNet, lostOrShifted, serverLacks, serverLacksWhy, packReopen, packStallFacts, packGrew } from './lib.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
// ── THE SCRUB: every line printed and every file written passes through it
const scrub = makeScrub(process.env)
const appendFileSync = (file, data) => appendRaw(file, typeof data === 'string' ? scrub(data) : data)
const writeFileSync = (file, data) => writeRaw(file, typeof data === 'string' ? scrub(data) : data)
{ const log0 = console.log.bind(console); console.log = (...a) => log0(scrub(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '))) }
// --key value, --key=value or --key
const opt = {}
for (let i = 2, v = process.argv; i < v.length; i++) {
  const m = /^--([a-z-]+)(?:=(.*))?$/.exec(v[i]); if (!m) { console.log(`unknown argument ${v[i]}`); process.exit(2) }
  opt[m[1]] = m[2] !== undefined ? m[2] : v[i + 1] !== undefined && !v[i + 1].startsWith('--') ? v[++i] : true
}
const KNOWN = new Set(['smoke', 'pair', 'account-state', 'full', 'minutes', 'dist', 'ledger', 'fresh', 'list', 'observe', 'hang', 'strict', 'seed', 'out', 'settle', 'type-gap', 'enter-gap', 'pace', 'wide', 'surfaces', 'popular', 'settle-grace-min',
  'profile', 'cpu-throttle', 'device-memory', 'cores', 'no-wait-main', 'require-packs', 'main-wait', 'packs-from', 'pack-timeline', 'typed-only', 'ls', 'ls-unset', 'ls-keep', 'info-every', 'slot', 'tag', 'isolate', 'headless', 'chrome-version', 'fps-floor', 'cpu-target-ms', 'chrome-flag', 'share', 'timebox', 'box-share', 'sync', 'sync-wait'])
for (const k of Object.keys(opt)) if (!KNOWN.has(k)) { console.log(`unknown option --${k}`); process.exit(2) }
const num = (k, d) => {
  if (opt[k] === undefined || opt[k] === true) return d
  const n = Number(opt[k]); if (!Number.isFinite(n)) { console.log(`--${k} needs a number, not ${opt[k]}`); process.exit(2) }
  return n
}
const path = (k, d) => (opt[k] && opt[k] !== true ? resolve(String(opt[k])) : d)
const SLOT = num('slot', Number(process.env.RIG_SLOT) || 1)
if (!Number.isInteger(SLOT) || SLOT < 1 || SLOT > 8) { console.log(`--slot must be 1-8, not ${SLOT}`); process.exit(2) }
const TAG = String(opt.tag && opt.tag !== true ? opt.tag : `s${SLOT}`).replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40) || `s${SLOT}`
const ISOLATE = opt.isolate === undefined || opt.isolate === true ? 'browser' : String(opt.isolate)
if (!['browser', 'account'].includes(ISOLATE)) { console.log(`--isolate browser|account, not ${ISOLATE}`); process.exit(2) }
const INJECT = null   // (the PC rig's --inject runs are not part of this copy)
const SMOKE = opt.smoke === undefined ? null : num('smoke', 200)
if (SMOKE == null && !opt.full) { console.log('say --smoke N or --full'); process.exit(2) }
const ALL_SURFACES = ['charts', 'range']   // (range: the range board, --surfaces range; never by default)
const SURFACES = opt.surfaces && opt.surfaces !== true ? String(opt.surfaces).split(',').filter(Boolean) : ['charts']
for (const s of SURFACES) if (!ALL_SURFACES.includes(s)) { console.log(`unknown surface ${s}: this copy times ${ALL_SURFACES.join(' and ')} only`); process.exit(2) }
const SHARE = Object.fromEntries((opt.share && opt.share !== true ? String(opt.share).split(',').filter(Boolean) : []).map((x) => {
  const m = /^([a-z]+)=(\d{1,4})$/.exec(x); if (!m || !ALL_SURFACES.includes(m[1]) || Number(m[2]) < 1) { console.log(`--share K=N (K one of ${ALL_SURFACES.join(', ')}, N >= 1), not ${x}`); process.exit(2) }
  return [m[1], Number(m[2])]
}))
const MINUTES = num('minutes', opt.full ? 600 : 60)
// the time box (lib boxPlan): rounds of BOX_SEC seconds of the clock, each surface its fraction
const BOX_SEC = opt.timebox === undefined ? null : num('timebox', 600)
let BOX = null
if (BOX_SEC != null) {
  const sh = {}
  for (const x of (opt['box-share'] && opt['box-share'] !== true ? String(opt['box-share']).split(',').filter(Boolean) : [])) {
    const m = /^([a-z]+)=(0?\.\d{1,3})$/.exec(x); if (!m) { console.log(`--box-share K=F (F a fraction, 0.6), not ${x}`); process.exit(2) }
    sh[m[1]] = Number(m[2])
  }
  if (!(BOX_SEC >= 120 && BOX_SEC <= 3600) || opt.share !== undefined || opt.smoke !== undefined) { console.log('--timebox S: 120-3600 seconds, with --full, and not with --share'); process.exit(2) }
  try { BOX = boxPlan(SURFACES, sh) } catch (e) { console.log(e.message); process.exit(2) }
}
const SYNC = opt.sync && opt.sync !== true ? resolve(String(opt.sync)) : null
if (SYNC && !BOX) { console.log('--sync DIR goes with --timebox'); process.exit(2) }
// a side that ends before the box starts says so, so the other side does not wait for it (after both were ready it is never read)
if (SYNC) { mkdirSync(SYNC, { recursive: true }); process.on('exit', () => goneFromSync(SYNC, SLOT)) }
let PACE
try { PACE = paceOf({ pace: opt.pace === undefined ? 'stress' : String(opt.pace), typeGap: num('type-gap', null), enterGap: num('enter-gap', null) }) } catch (e) { console.log(e.message); process.exit(2) }
if (!opt.dist || opt.dist === true) { console.log('say --dist <app/dist> or --dist live'); process.exit(2) }
const DIST = opt.dist === 'live' ? 'live' : path('dist', '').replace(/\\/g, '/')
if (DIST !== 'live' && !existsSync(join(DIST, 'index.html'))) { console.log(`VOID: ${DIST} has no index.html`); process.exit(3) }
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const OUT = path('out', null)
if (!OUT) { console.log('say --out DIR'); process.exit(2) }
mkdirSync(OUT, { recursive: true })
const STATE = join(OUT, 'state'); mkdirSync(STATE, { recursive: true })
const LEDGER = path('ledger', join(STATE, 'ledger.jsonl'))
if (opt.popular && opt.wide) { console.log('--popular or --wide, not both'); process.exit(2) }
const PROFILE = path('profile', null)
let CPU = num('cpu-throttle', 1)
const DEVMEM = num('device-memory', null), CORES = num('cores', null)
// --cpu-target-ms N: the throttle is CHOSEN so the calibration loop takes about N ms on this machine (the PC rig's slow tier,
// 3x on its CPU, is ~470 ms). GitHub's runners are not one CPU: the same loop took 157 ms on one and 326 ms on another
// (2026-12-22), so a fixed 3x made the second a 6x-slow device with nothing at 60 ms left to measure.
const CPU_TARGET = num('cpu-target-ms', null)
if (CPU_TARGET != null && (CPU !== 1 || CPU_TARGET < 50 || CPU_TARGET > 5000)) { console.log('--cpu-target-ms 50-5000, and not with --cpu-throttle'); process.exit(2) }
const kv = (s) => (s && s !== true ? String(s).split(',').filter(Boolean) : [])
const LS_SET = Object.fromEntries(kv(opt.ls).map((x) => { const i = x.indexOf('='); if (i < 1) { console.log(`--ls K=V, not ${x}`); process.exit(2) } return [x.slice(0, i), x.slice(i + 1)] }))
const LS_UNSET = kv(opt['ls-unset'])
const REQUIRE = kv(opt['require-packs'])
const PACKS_FROM = opt['packs-from'] && opt['packs-from'] !== true ? resolve(String(opt['packs-from'])) : null
if (PACKS_FROM && !existsSync(PACKS_FROM)) { console.log(`--packs-from: ${PACKS_FROM} not found`); process.exit(2) }
const PENDING = join(STATE, 'pending.json')      // what a killed run still owes: the board version and the list
const STOPFILE = join(OUT, 'STOP')
const OBSERVE = num('observe', 900), HANG = num('hang', 5000), LIST_N = Math.max(10, num('list', 240)), SETTLE = num('settle', 20000)
// a closed bar this young at the switch is still SETTLING (lib isSettling, page-probe settlingAt): its change after the
// paint or its difference from the server reference is counted apart, never a failure. --settle-grace-min, env SETTLE_GRACE_MIN, default 5
const GRACE_MIN = num('settle-grace-min', process.env.SETTLE_GRACE_MIN != null && process.env.SETTLE_GRACE_MIN !== '' && Number.isFinite(Number(process.env.SETTLE_GRACE_MIN)) ? Number(process.env.SETTLE_GRACE_MIN) : 5)
if (GRACE_MIN < 0 || GRACE_MIN > 60) { console.log(`--settle-grace-min must be 0-60, not ${GRACE_MIN}`); process.exit(2) }
const GRACE_SEC = Math.round(GRACE_MIN * 60), RULES = [...STAGED_RULES, `settling-${GRACE_MIN}m`, 'ref-at-end-overlap']
const SEED = num('seed', Math.floor(Math.random() * 4294967296)) >>> 0, rnd = rng(SEED)
// the range board's draws, KEYED by what they are for and the step (as the PC rig's stepRng): one seed = the same row pick and the
// same date at the same step on both sides, whatever else either side did before it
const tagHash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0 }
const keyedRnd = (tag, i) => rng((SEED ^ tagHash(tag) ^ Math.imul(i + 1, 0x9e3779b1)) >>> 0)
// (design 5) the pair this side belongs to (pair.py --pair): the range plan and its dates are keyed by (seed, pair), so the two sides
// of a pair drive one plan and the pairs of a run different ones
const PAIR_N = num('pair', 0) >>> 0
const RIG_DIR = dirname(fileURLToPath(import.meta.url))
/** (design 5) THE RANGE UNIVERSE and THE MEMBER SNAPSHOT: files of the rig, the same for every build (lib.mjs, isolate.mjs) */
const RANGE_UNIVERSE = JSON.parse(readFileSync(join(RIG_DIR, 'range-universe.json'), 'utf8')).tickers
const SNAPSHOT_TEXT = readFileSync(join(RIG_DIR, 'member-snapshot.json'), 'utf8')
const MEMBER_SNAPSHOT = JSON.parse(SNAPSHOT_TEXT).prefs, SNAPSHOT_HASH = tagHash(JSON.stringify(MEMBER_SNAPSHOT)).toString(16)
const PORT = 9340 + SLOT                         // slot N: its own DevTools port, so two sweeps run on one machine
const PREF_KEYS = ['multichart_state', 'breadth_drill_board', 'terminal_layout', 'chart_settings']
const A = 'sw-chart-a', B = 'sw-chart-b', W = 'sw-watch'
const LIQUID = ['SPY', 'QQQ', 'NVDA', 'TSLA', 'AAPL', 'AMD', 'MSFT', 'META', 'AMZN', 'PLTR', 'GOOGL', 'IWM']
const TF_LABEL = { 1: '1m', 5: '5m', 15: '15m', 30: '30m', 60: '1h', D: '1D', W: '1W', M: '1M' }
const TF_CYCLE = ['15', 'D', '1', 'W', '60', 'M', '5']
const PATTERN = ['click', 'arrow', 'arrow', 'typed', 'tf', 'click', 'click', 'arrow', 'typed', 'tf']
const RANGES = ['3M', '1Y', 'Origin', '6M', '5Y', 'YTD']   // the range board's presets, in the PC rig's order
const LIST_PREFIX = 'bench cloudab '             // this rig's lists; the PC rig's are 'bench stress ...' and are never touched here
const HEADLESS = opt.headless === undefined || opt.headless === true ? process.platform !== 'win32' : String(opt.headless) !== '0'
const CHROME_VERSION = HEADLESS ? (opt['chrome-version'] && opt['chrome-version'] !== true ? String(opt['chrome-version']) : chromeVersionOf(chromeBinary())) : ''
let LAUNCH_ARGS = ['--disable-features=CalculateNativeWinOcclusion']
// production ops can tell this rig's browser from a member's: ` UCTRig/cloud-<tag>` at the END of the user agent (isolate.mjs
// rigToken; never a custom header). A window's browser gets the user agent it sends anyway, plus the mark; when its version
// cannot be read without starting it, it is sent unmarked (said below), never with a guessed version.
const RIG_TOKEN = rigToken('cloud', TAG)
if (HEADLESS) { try { LAUNCH_ARGS = headlessArgs(CHROME_VERSION, RIG_TOKEN) } catch (e) { console.log(e.message); process.exit(2) } }
const WINDOW_VERSION = HEADLESS || !['win32', 'linux'].includes(process.platform) ? '' : (opt['chrome-version'] && opt['chrome-version'] !== true ? String(opt['chrome-version']) : chromeFileVersion(chromeBinary()))
if (/^\d+\.\d+\.\d+\.\d+$/.test(WINDOW_VERSION)) LAUNCH_ARGS.push(`--user-agent=${chromeUserAgent(WINDOW_VERSION)} ${RIG_TOKEN}`)
const UA_MARKED = HEADLESS || /^\d+\.\d+\.\d+\.\d+$/.test(WINDOW_VERSION)
// --chrome-flag=F[,F]: a browser switch for a measurement of the rig itself, from this list only
const CHROME_FLAGS = (opt['chrome-flag'] && opt['chrome-flag'] !== true ? String(opt['chrome-flag']).split(',').filter(Boolean) : [])
for (const f of CHROME_FLAGS) if (!['--disable-gpu', '--disable-gpu-compositing', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'].includes(f)) { console.log(`--chrome-flag: ${f} is not one this rig passes on`); process.exit(2) }
LAUNCH_ARGS.push(...CHROME_FLAGS)
const meta = { packsWaitSec: null, mainWaitSec: null, turns: null }
let net = null                                   // isolate.mjs: the build served, the board held here, the request counts

const logFile = join(OUT, 'log.txt')
const say = (s) => { console.log(s); try { appendFileSync(logFile, s + '\n') } catch { /* the console has it */ } }

// whole-PC load, one sample a second (a late switch on a busy PC is not the chart)
let load = null, _lc = os.cpus()
setInterval(() => { const n = os.cpus(); let idle = 0, tot = 0; for (let i = 0; i < n.length; i++) { const x = _lc[i].times, y = n[i].times; const t = (y.user - x.user) + (y.nice - x.nice) + (y.sys - x.sys) + (y.irq - x.irq) + (y.idle - x.idle); tot += t; idle += y.idle - x.idle } _lc = n; if (tot > 0) load = Math.round(100 * (1 - idle / tot)) }, 1000).unref()

let stopWhy = null
const T0 = Date.now()
let T_END = T0 + MINUTES * 60000   // (moved on by the wait for the extended-hours packs)
const stopping = () => { if (stopWhy) return true; if (Date.now() >= T_END) stopWhy = `the ${MINUTES} minute limit`; else if (existsSync(STOPFILE)) stopWhy = 'the STOP file'; return !!stopWhy }
// (--timebox) the end of the window a stage runs in: its walk stops there, the run goes on (Infinity: no box)
let STAGE_END = Infinity
const ending = () => stopping() || Date.now() >= STAGE_END
for (const s of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) { try { process.on(s, () => { stopWhy = stopWhy || s; say(`stopping (${s}) after this switch`) }) } catch { /* not on this platform */ } }


const recs = []; const resFile = join(OUT, 'results.jsonl'), failFile = join(OUT, 'fails.txt'), deepFile = join(OUT, 'deep.txt'), roundingFile = join(OUT, 'rounding.txt'), invisibleFile = join(OUT, 'invisible.txt')
let cacheOff = null   // the browser's cache, as this run left it: true (a local build), false (production's own files), null (not known)
const cacheLine = () => cacheOff === true ? 'BROWSER CACHE OFF (local build): every request goes to the network, so the "rest" rows and all request timings are NOT a member\'s' : cacheOff === false ? 'browser cache on' : 'BROWSER CACHE: NOT KNOWN, read no "rest" timing as a member\'s'
const packReads = []   // what the packs held, at the start and at the end (packs.json)
const notePacks = (p, final) => { packReads.push(p); const x = packsFile(packReads, { at: new Date().toISOString(), final }); if (x) { const f = join(OUT, 'packs.json'); writeFileSync(f + '.new', J(x)); renameSync(f + '.new', f) } }
const notRun = new Map(), heldSet = new Set(), packBuilds = new Map(), packSlots = new Map()   // pack slot -> its tickers
let splitList = {}
let recovered = 0, listFails = 0
let injTotal = 0, injCaught = 0, injApplied = 0, liveOk = 0, liveN = 0, exitCode = 0
// (pre- or post-market bars in the drawn view, of the intraday charts shown, per surface)
const extSeen = () => { const g = {}; for (const r of recs) for (const c of r.charts || []) if (/^\d+$/.test(c.tf) && c.mism) { const o = (g[r.surface] ||= [0, 0]); o[1]++; if (c.eth) o[0]++ } return Object.entries(g).map(([k, v]) => `${k} ${v[0]}/${v[1]}`).join(', ') || 'no intraday chart yet' }
const head = () => [`TICKER SWEEP ${stamp} | ${DIST} | seed ${SEED} | ${Math.round((Date.now() - T0) / 60000)} min | ${stopWhy ? `stopped: ${stopWhy}` : 'running'}${INJECT ? ` | INJECT ${INJECT}` : ''}${opt.strict ? ' | strict' : ''} | settle grace ${GRACE_MIN} min${opt.ext ? ' | EXTENDED HOURS' : ''}${opt.eth ? ' | EXTENDED-HOURS DEVICE PACKS ON (this browser only)' : opt['no-eth'] ? ' | EXTENDED-HOURS DEVICE PACKS OFF (this browser only)' : ''}${opt.popular ? ' | POPULAR (main packs, most traded first)' : ''}${opt.wide ? ' | WIDER LIST (no popular ticker, but the W/M first presses)' : ''}`,
  ...[tickersLine(tickersNow())].filter(Boolean),
  cacheLine(),
  clockLine(clock),
  ...[bodyLine(bodyTimes(recs))].filter(Boolean), ...[probeLine(probeStretches(probeLines('probe.jsonl'), probeLines('page-bytes.jsonl')), existsSync(join(OUT, 'probe.jsonl')))].filter(Boolean),
  paceLine(PACE, recs),
  `extended hours seen on screen: ${extSeen()}`,
  `device packs: ${[...packBuilds].map(([b, slots]) => { const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)Z$/.exec(b); return `build ${b}${m ? ` (${Math.round((Date.now() - Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5])) / 3600000)} h old)` : ''}: ${slots.join(' ')}` }).join('; ') || 'not read'} | no-data recoveries ${recovered}, list failures ${listFails}`]
// a run's own facts (run.json, which sumsweep.py reads): the tickers left, the stages that went short, the returns from a date
const ethRecs = []   // the failed switches of an --eth run, with their traces
const clock = {}, readClock = async (when) => { let x = null; try { x = clockError(JSON.parse(await ask('__sweep.clock()', 30000))) } catch { x = null } clock[when] = x }
const back = { tried: 0, confirmed: 0, stuck: 0, unseen: 0 }, shortOf = []
let universe = null, stageNow = null, roundNow = 0, windowNow = null   // windowNow: the box window's start (one epoch: the same on both sides)
// (design 5) isolate.mjs THE ACCOUNT'S STARTING STATE: every browser-isolated run, in every mix, starts from the member snapshot
// (`--account-state account` keeps the account's own board, for a run on a PC that wants it)
const SNAPSHOT_ON = ISOLATE === 'browser' && opt['account-state'] !== 'account'
/** (design 5) clickNext's answer for a planned ticker this side cannot click: the step's turn is skipped, the stage goes on */
const PLAN_MISS = Symbol('plan miss')
let RANGE_PLAN = null   // (rig design 4, --sync) THE RANGE PLAN (lib.mjs): the range board's tickers, the same on both sides
const ranOut = () => !INJECT && /^(the tickers are done|every ticker has been used)/.test(stopWhy || '') && (SMOKE == null || !universe || universe.length < SMOKE)
const tickersNow = () => (universe ? { left: universe.filter((x) => !used.has(x)).length, start: universe.length, ranOut: ranOut(), minutes: Math.round((Date.now() - T0) / 60000), asked: MINUTES, list: opt.popular ? 'popular' : opt.wide ? 'wide' : 'all', ledger: LEDGER, stages: shortOf } : null)
const probeLines = (f) => { try { return readFileSync(join(OUT, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] } }
const writeSummary = () => {
  const why = unreliableWhy(recs, back)
  try { const f = join(OUT, 'run.json'); writeFileSync(f + '.new', J({ run: stamp, eth: opt.eth ? 'on' : opt['no-eth'] ? 'off' : 'default', tickers: tickersNow(), back, unreliable: why, clock, clockLine: clockLine(clock), bodyLine: bodyLine(bodyTimes(recs)), probeLine: probeLine(probeStretches(probeLines('probe.jsonl'), probeLines('page-bytes.jsonl')), existsSync(join(OUT, 'probe.jsonl'))) })); renameSync(f + '.new', f) } catch (e) { say(`   run.json not written: ${e.message}`) }
  const dateLine = why ? `*** range, date, click-wide and click-dated rows are UNRELIABLE (and the totals hold them): ${why} ***` : recs.some((r) => r.trigger === 'date') ? `back at the present after a date: ${back.confirmed} of ${back.tried} charts seen there${back.unseen ? `, ${back.unseen} on a fresh board` : ''}` : null
  const t = markUnreliable(summaryText(recs, [...head(), ...(dateLine ? [dateLine] : [])]), why) + (liveN ? `\nLIVE (--rth): the last bar moved within 10 s on ${liveOk}/${liveN} charts` : '') +
    (INJECT ? `\nINJECT ${INJECT}: broken ${injApplied} of ${injTotal} switches, caught ${injCaught}/${injApplied}: ${injApplied > 0 && injCaught === injApplied ? 'CHECK PROVEN ABLE TO FAIL' : 'CHECK NOT PROVEN'}` : '')
  const nr = notRun.size ? `\nSURFACES NOT RUN: ${[...notRun].map(([k, w]) => `${k} (${w})`).join('; ')}` : ''
  const sl = splitLines(recs, splitList); if (sl.length) writeFileSync(join(OUT, 'splits.txt'), sl.join('\n') + '\n')
  const sp = `\nPOSSIBLE UNAPPLIED SPLITS (never a failure; splits.txt): ${sl.length}${sl.map((l) => `\n   ${l}`).slice(0, 15).join('')}`
  writeFileSync(join(OUT, 'summary.txt'), t + nr + sp + '\n'); return t + nr + sp
}

let app = null, run = null, boardVersion = null, listId = null, origPrefs = {}
const touched = new Set()
const savePending = () => { try { if (boardVersion == null && !listId && !touched.size) rmSync(PENDING, { force: true }); else writeFileSync(PENDING, JSON.stringify({ boardVersion, listId, prefs: origPrefs, touched: [...touched], at: stamp })) } catch { /* best effort */ } }
const J = JSON.stringify
const writeResult = (o) => appendFileSync(resFile, J({ ...o, pace: PACE.name, rules: RULES }) + '\n')
// (a date turn) the rows of a jump are HELD until the turn is over, then written with its stamp (THE QUIET DATE TURN: after the fact)
let rowHold = null
const emitRow = (o) => { if (rowHold) rowHold.push(o); else writeResult(o) }
const ask = (expr, ms = 30000) => {
  let timer
  return Promise.race([run(expr), new Promise((_, no) => { timer = setTimeout(() => no(new Error(`the page did not answer in ${ms} ms: ${String(expr).slice(0, 60)}`)), ms) })]).finally(() => clearTimeout(timer))
}
const post = (p, body, method = 'POST') => ask(`fetch(${J(p)},{method:${J(method)},credentials:'include',headers:{'Content-Type':'application/json'}${body === undefined ? '' : `,body:${J(J(body))}`}}).then(async r=>{const t=await r.text();let b=null;try{b=JSON.parse(t)}catch{}return JSON.stringify({status:r.status,body:b,text:r.ok?'':t.slice(0,300)})})`).then(JSON.parse)
const headVersion = () => ask(`fetch('/api/workspace/doc?board=charts',{credentials:'include'}).then(r=>r.json()).then(j=>j.version)`)
const dropList = async (id) => { const r = await post(`/api/watchlists/${id}`, undefined, 'DELETE'); if (![200, 204, 404].includes(r.status)) say(`LIST ${id} NOT DELETED: ${r.status} (a later run sweeps this rig's lists once they are 3 hours old)`) }
/** puts one preference back as it was. One the account never had cannot be unset: the grid then goes back to the workspace mode */
const restorePref = async (k) => {
  if (!touched.has(k)) return
  const v = typeof origPrefs[k] === 'string' ? origPrefs[k] : origPrefs[k] && typeof origPrefs[k] === 'object' ? J(origPrefs[k]) : k === 'multichart_state' ? J({ mode: 'workspace', presentation: { desktop: { mode: 'workspace' } } }) : null
  if (v == null) { say(`   preference ${k}: the account had none before; left as the sweep set it`); touched.delete(k); savePending(); return }
  const r = k === 'chart_settings' ? await post('/api/workspace/doc/apply', { base_version: await headVersion(), board: 'charts', prefs: { chart_settings: v } }) : await post('/api/auth/preferences', { key: k, value: v })
  if (r.status !== 200) throw new Error(`${k} refused: ${r.status}`)
  touched.delete(k); savePending()
}

// ── the rig's own input (trusted DevTools events)
const mouse = (type, x, y, more = {}) => app.c.send('Input.dispatchMouseEvent', { type, x, y, ...more })
const CLICK_REST = Number(process.env.CLICK_REST_MS) || 60   // (2026-12-14) a person rests 150-300 ms; the rig's default stays 60
const clickAt = async (x, y, rest = CLICK_REST, hold = 70) => { await mouse('mouseMoved', x, y); await sleep(rest); await mouse('mousePressed', x, y, { button: 'left', clickCount: 1 }); await sleep(hold); await mouse('mouseReleased', x, y, { button: 'left', clickCount: 1 }) }
const key = async (k, code, vk, text) => { await app.c.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) }); await app.c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }) }

const pageErrors = []
const barReqs = new Map()    // the page's /api/bars requests since the last switch: request id -> {id, url, sentWall, doneWall, status}
let pageBytes = 0
const failedReqs = []        // ...and those that failed since the last switch: {url, wallMs, endWallMs, error}
let barsActiveAt = 0   // the last moment a bars / hist request of the page began or ended (the settle of a date turn)
const inFlight = new Map()   // the page's /api/bars and /api/hist requests not answered yet: request id -> {url, wallMs}
let lastInput = 0, seq = 0
const pace = async () => { const w = lastInput + 500 - Date.now(); if (w > 0) await sleep(w); lastInput = Date.now() }   // at most 2 switches a second
const extendedHours = () => { const ny = new Date(Date.now() - 5 * 3600000); const d = ny.getUTCDay(), h = ny.getUTCHours(); return d > 0 && d < 6 && h >= 3 && h < 21 }

/** one switch, checked and written. fire(): sends the input. Returns the record. */
async function doSwitch({ ctx, sym, held, trigger, kind, charts, fire, view = null, extra = {}, watchMs = null }) {
  if (['click', 'arrow', 'typed'].includes(kind) && charts.every((c) => c.sym === sym)) return null   // already on the charts: not a switch
  pageErrors.length = 0
  seq++
  const ids = charts.map(({ id, tf }) => ({ id, tf }))
  const watch = watchMs ? Math.max(watchMs, OBSERVE) : !INJECT && seq % 5 === 0 ? Math.max(OBSERVE, LONG_WATCH_MS) : OBSERVE   // a lake join lands late: every 5th switch is watched longer
  if (INJECT) await ask(`__sweep.inject=${J(INJECT)};__sweep.blankTurn=${seq % 2 === 0};1`)
  for (const [k, q] of barReqs) if (q.doneWall != null) barReqs.delete(k)
  failedReqs.length = 0
  await ask(`__sweep.arm(${J({ sym, kind, charts: ids, observe: watch, hang: HANG, view, grace: GRACE_SEC })})`)
  await pace()
  const prof = null, trace = null   // (no CPU profile, no trace in this copy)
  const switchSec = Date.now() / 1000   // (the settling rule's switch time)
  await fire()
  await ask('__sweep.painted()', HANG + 15000)
  // the accuracy answer and (every few switches) a screenshot, while the chart is being watched. An injected candle is
  // planted in the task after the first paint, so an inject run gives it a moment
  if (INJECT) await sleep(120)
  const checkOf = (s) => ask(`__sweep.check(${J(ids)},${J(s)})`, 25000).then(JSON.parse, () => [])
  const raw = JSON.parse(await ask('__sweep.finished()', HANG + watch + 15000)), endWall = Date.now()
  // (2026-12-15) the server reference (and the drawn bars beside it) is read at the END of the watch window: one read during the watch
  // could be older than what the chart drew by then. (A click lands on the row under the pointer: a list that moved scores the
  // ticker really clicked.)
  let checks = await checkOf(raw.sym || sym)
  const pixel = {}
  // (a pane the rig has at no date is at the present: "no bars at this date" there is checked against today, so it hides nothing)
  // a chart that never drew, at a date or on a range press: what the server has back there decides between a blank chart and nothing
  // to show (lib nothingAt)
  const lost = raw.charts.filter((c) => asksThePast(c, view))
  let past = null
  if (lost.length) { try { past = JSON.parse(await ask(`__sweep.past(${J(lost.map((c) => ({ id: c.id, tf: c.tf, ms: view?.kind === 'date' ? view.ms : paneDate.get(c.id) ?? Date.now() })))},${J(raw.sym)})`, 30000)) } catch { past = null } }
  const withPast = (cs) => (past && Array.isArray(cs) ? lost.reduce((o, c) => (o.some((x) => x.id === c.id) ? o.map((x) => (x.id === c.id ? { ...x, past } : x)) : [...o, { id: c.id, tf: c.tf, status: 0, past }]), cs) : cs)
  checks = withPast(checks)
  const opts = { errors: pageErrors.slice(), pixel, strict: !!opt.strict, view, sessions: ctx.sessions || null, switchSec, graceSec: GRACE_SEC }
  let v = judge(raw, checks, opts), accRetry = null
  // in trading hours a bar that has just closed can be a second behind on either side: asked once more, and the first
  // answer is kept in the record
  if (v.checks.c === false && !INJECT && extendedHours()) {
    await sleep(1500)
    const v2 = judge(raw, withPast(await checkOf(raw.sym)), opts)
    if (v2.checks.c !== false) { accRetry = v.why.filter((w) => w.includes('CANDLES')); v = v2 }
  }
  // the requests of a switch over a second, or of a chart that never showed: read now, the switch long timed
  let net = null
  if (wantsNet(v)) {
    try { net = netOf(JSON.parse(await ask('__sweep.net()', 8000)), [...inFlight.values()], failedReqs) } catch (e) { net = { error: String(e.message).slice(0, 160) } }
    if (net.bufferFull) say(`   ${raw.sym}: the browser's request record FILLED UP during this switch: its list is not complete`)
  }
  // a chart whose bars left or slid after the paint: every /api/bars answer the page took for it since the press. The bodies are
  // asked of the browser now, the switch watched and scored: nothing of it is in the page or in what was timed
  if (!INJECT) for (const c of v.charts.filter(lostOrShifted)) {
    try {
      const page = JSON.parse(await ask('__sweep.net()', 8000))
      c.answers = []
      for (const { id, ...x } of answersOf([...barReqs.values()], { sym: raw.sym, tf: c.tf, page, endWall })) {
        let f; try { const b = await Promise.race([app.c.send('Network.getResponseBody', { requestId: id }), sleep(5000).then(() => null)]); f = b ? answerFacts(b.base64Encoded ? Buffer.from(b.body, 'base64').toString('utf8') : b.body) : { unread: 'the browser did not answer in 5 s' } } catch (e) { f = { unread: String(e.message).slice(0, 100) } }
        c.answers.push({ ...x, ...f })
      }
    } catch (e) { c.answers = { error: String(e.message).slice(0, 160) } }
  }
  const rec = { run: stamp, i: seq, at: new Date().toISOString(), switchAt: Math.round(switchSec * 1000) / 1000, graceMin: GRACE_MIN, surface: ctx.surface, board: ctx.board || undefined, trigger, watch, sym: raw.sym, asked: raw.asked || undefined, dbx: raw.dbx || undefined, dateWindow: raw.dateWindow || undefined, held, pack: packSlots.size ? packOf(raw.sym, charts.map((c) => c.tf), packSlots) : null, ...v, accRetry: accRetry || undefined, dec: raw.dec, ...(v.checks.a === false ? { long: raw.long, input: raw.input } : {}), load, visible: raw.visible, probeErr: raw.probeErr || undefined, ...(prof ? { prof, long: raw.long, input: raw.input } : {}), ...(trace ? { trace: { ...trace, t0: raw.t0 }, long: raw.long, input: raw.input } : {}), sinceOpen: APP_T0 ? Math.round((Date.now() - APP_T0) / 1000) : undefined, ...extra }
  recs.push({ ...rec, charts: rec.charts.slice(), ...(net?.requests ? { net: { requests: net.requests } } : {}) })
  const full = v.pass ? rec : { ...rec, charts: rec.charts.map((c) => { const rc = raw.charts.find((x) => x.id === c.id); return rc ? { ...c, trace: { first: rc.first, log: rc.log, snaps: rc.snaps, passes: rc.passes } } : c }) }
  emitRow(net ? { ...full, net } : full)
  if (opt.eth && !v.pass) ethRecs.push(full)
  if (!v.pass) {
    appendFileSync(failFile, failLines(rec) + '\n')
    say(`  ${v.status === 'void' ? 'VOID' : 'FAIL'} ${ctx.surface} ${raw.sym} ${trigger}: ${v.why.join(' ; ').slice(0, 260)}`)
  }
  for (const l of invisibleLines(rec)) appendFileSync(invisibleFile, l + '\n')
  for (const l of roundingLines(rec)) appendFileSync(roundingFile, l + '\n')
  if (v.charts.some((c) => c.deep)) appendFileSync(deepFile, deepLine(rec) + '\n')
  if (v.status === 'no-change' || v.charts.some((c) => c.noData && c.note)) say(`  ${v.status === 'no-change' ? 'NO CHANGE' : 'NO DATA'} ${ctx.surface} ${raw.sym} ${trigger}: ${v.charts.filter((c) => c.noData && c.note).map((c) => `${c.tf}: ${c.note}`).join(' ; ') || v.why.join(' ; ')}`.slice(0, 260))
  if (!INJECT && v.status !== 'void' && !extra.noLedger) noteLedger(LEDGER, { sym: raw.sym, run: stamp, at: rec.at, trigger, pass: v.pass })
  if (recs.length % 100 === 0) say(writeSummary())
  else if (recs.length % 10 === 0) writeSummary()
  // what the panes are on now, for the next switch
  if (raw.t0 != null && kind === 'tf') for (const c of ids) paneTf.set(c.id, c.tf)
  for (const c of v.charts) if (c.ms != null) paneTf.delete(c.id)
  if (v.status === 'shown' && kind !== 'range' && kind !== 'date' && !v.charts.some((c) => c.noData)) { goodSyms.push(raw.sym); if (goodSyms.length > 400) goodSyms.shift() }
  if (opt['pack-timeline'] && Date.now() - lastPT > 15000) await notePT(`after switch ${seq}`)
  if (opt['info-every']) { try { const s = await ask(`(async()=>{try{const i=window.__uctDeviceInfo?await window.__uctDeviceInfo():null;return JSON.stringify(i?{pieces:i.pieces??null}:{none:1})}catch(e){return JSON.stringify({err:String(e&&e.message)})}})()`, 15000); appendFileSync(join(OUT, 'info.jsonl'), J({ seq, sym: raw.sym, at: rec.at, ...JSON.parse(s) }) + String.fromCharCode(10)) } catch (e) { /* the next one */ } }
  if (!INJECT && kind !== 'range' && kind !== 'date' && v.charts.some((c) => c.noData || c.ms == null)) { try { await recover(ctx, ids.map((c) => c.id), `${raw.sym} (${v.status})`) } catch (e) { say(`   recovery failed: ${e.message}`) } }
  return rec
}

// ── the surfaces' drivers: one context per board on screen
//   {surface, ids: every chart the trigger moves, sel(id): a chart's element, list: the list's element, rows: its row selector,
//    typeAt: the chart a ticker is typed into ('terminal': the command line), tfAt: the chart a timeframe is pressed on}
const wsel = (id) => `[data-widget-id="${id}"]`
const ctxOf = (o) => ({ sel: wsel, list: wsel(W), rows: '[data-watch-sym]', targets: {}, ...o })
// the list's rows in the order they are shown; `in`: the pointer can really hit it
/** (design 4) scroll the list's row of `sym` into view, by name: false when the list holds no such row on the page */
const revealRow = async (ctx, sym) => { try { return !!JSON.parse(await ask(`(()=>{const w=document.querySelector(${J(ctx.list)});if(!w)return 'false';for(const el of w.querySelectorAll(${J(ctx.rows)})){const s=String(el.getAttribute('data-watch-sym')||String(el.getAttribute('data-testid')||'').replace(/^(panel-symbol-|terminal-movers-row-)/,'')).toUpperCase();if(s===${J(sym)}){el.scrollIntoView({block:'center'});return 'true'}}return 'false'})()`)) } catch { return false } }
const rowsNow = async (ctx) => JSON.parse(await ask(`(()=>{const w=document.querySelector(${J(ctx.list)});if(!w)return '[]';const out=[],seen=new Set();for(const el of w.querySelectorAll(${J(ctx.rows)})){const s=String(el.getAttribute('data-watch-sym')||String(el.getAttribute('data-testid')||'').replace(/^(panel-symbol-|terminal-movers-row-)/,'')).toUpperCase();const r=el.getBoundingClientRect();if(!s||seen.has(s)||r.width<20||r.height<8)continue;seen.add(s);const x=r.left+Math.min(40,r.width/2),y=r.top+r.height/2;const hit=document.elementFromPoint(x,y);out.push({sym:s,x,y,in:!!(hit&&(hit===el||el.contains(hit)))})}return JSON.stringify(out)})()`))
// WHAT EACH PANE IS ON. A pane with nothing to draw keeps its last DRAWN symbol and timeframe, so after a no-data ticker the
// drawn state is the old chart's: the timeframe pressed on a pane is remembered here until the pane draws again.
const paneDate = new Map()   // chart id -> the past date (ms) its pane is at
const paneTf = new Map()     // chart id -> the timeframe pressed on it and not drawn yet
const goodSyms = []          // tickers that were shown in this run, newest last
const drawnNow = async (ids) => { const s = JSON.parse(await ask(`__sweep.state(${J(ids)})`)); return ids.map((id, i) => ({ id, sym: s[i] && s[i][0], tf: s[i] && s[i][1] })) }
const chartsNow = async (ctx, ids = ctx.ids) => (await drawnNow(ids)).map((c) => ({ id: c.id, sym: c.sym, tf: paneTf.get(c.id) || c.tf || ctx.tfs?.[c.id] || 'D' }))
/** after a ticker with nothing to show: a known-good one first (not scored), so the next switch starts from a drawn pane */
async function recover(ctx, ids, why) {
  for (let t = 0; t < 3 && !stopping(); t++) {
    const old = new Set((await drawnNow(ids)).map((c) => c.sym))
    let sym = null
    if (ctx.list) { const row = (await rowsNow(ctx)).filter((r) => r.in && goodSyms.includes(r.sym) && !old.has(r.sym)).pop(); if (row) { sym = row.sym; await clickAt(row.x, row.y) } }
    if (!sym && ctx.typeAt) {
      sym = LIQUID.filter((x) => !old.has(x))[t]
      const box = ctx.typeAt === 'terminal' ? await centre('[data-testid="terminal-command"]') : await centre(ctx.sel(ids.length === 1 ? ids[0] : ctx.typeAt))
      if (box) { await clickAt(box.x, box.y, 120, 60); await sleep(250); await typeOut(ctx.typeAt === 'terminal' ? `${sym} GP` : sym) } else sym = null
    }
    if (!sym) { sayOnce(`${ctx.surface}-recover`, `   ${ctx.surface}: no known-good ticker to go back to`); return }
    for (let w = 0; w < 30; w++) { await sleep(200); if ((await drawnNow(ids)).every((c) => c.sym === sym)) { recovered++; for (const id of ids) paneTf.delete(id); await sleep(400); return } }
  }
  say(`   ${ctx.surface}: the panes did not come back after ${why}`)
}
// a button of a chart, by its text (or any button of `scope`), only where the pointer can hit it: {x, y} or null
const findButton = async (scope, { text = null, inMenu = false } = {}) => {
  const p = await ask(`(()=>{const ok=(b)=>{const r=b.getBoundingClientRect();if(r.width<6||r.height<6)return null;const x=r.left+Math.min(30,r.width/2),y=r.top+r.height/2;const h=document.elementFromPoint(x,y);return h&&(h===b||b.contains(h))?{x,y}:null};for(const b of document.querySelectorAll(${J(scope)})){${text == null ? '' : `if(b.textContent.trim()!==${J(text)})continue;`}${inMenu ? `b.scrollIntoView({block:'center'});` : ''}const p=ok(b);if(p)return JSON.stringify(p)}return null})()`)
  return p ? JSON.parse(p) : null
}
const centre = async (sel) => JSON.parse(await ask(`(()=>{const w=document.querySelector(${J(sel)});if(!w)return 'null';const r=w.getBoundingClientRect();return JSON.stringify({x:r.left+r.width/2,y:r.top+r.height*0.45})})()`))
const sendKey = (ch) => key(ch, ch === ' ' ? 'Space' : (/\d/.test(ch) ? 'Digit' : 'Key') + ch, ch.charCodeAt(0), ch)
// types it and presses Enter; what it answers (the delays really sent) goes into the switch's record as `typing`
const typeOut = (text, pace = PACE) => typeAt(text, pace, { send: sendKey, enter, sleep })
const enter = () => key('Enter', 'Enter', 13, String.fromCharCode(13))

const typedSwitch = async (ctx, sym, held, { extra, at = ctx.typeAt, ids = ctx.ids } = {}) => {
  // (design 6) THE TYPED GAP (lib.mjs typedGap): in a pair on one clock (--sync, the time box), a ticker the peer stamped first is
  // typed TYPED_GAP_MS after the peer's stamp at the soonest, so the server's answer to the peer never warms this side's switch. The
  // wait is before anything is armed: never timed. A stage that ends during it types nothing more.
  let gap = null
  if (SYNC && BOX) { gap = await typedGap({ dir: SYNC, slot: SLOT, sym, now: Date.now, sleep, stop: ending }); if (ending()) return null }
  const charts = await chartsNow(ctx, ids)
  const box = at === 'terminal' ? await centre('[data-testid="terminal-command"]') : await centre(ctx.sel(at))
  if (!box) throw new Error('nothing to type into')
  await clickAt(box.x, box.y, 120, 60); await sleep(250)
  const x = { ...extra, ...(gap ? { typedGap: gap } : {}) }
  return doSwitch({ ctx, sym, held, trigger: 'typed', kind: 'typed', charts, extra: x, fire: async () => { x.typing = await typeOut(at === 'terminal' ? `${sym} GP` : sym) } })
}
let tfAt = 0
const said = new Set(); const sayOnce = (k, s) => { if (!said.has(k)) { said.add(k); say(s) } }
/** the timeframe's button of a chart, the menu opened for it when it is not on the bar; null where there is none */
const tfButton = async (ctx, id, tf) => {
  let p = await findButton(`${ctx.sel(id)} [data-guide="chart.timeframe"] button`, { text: TF_LABEL[tf] })
  if (!p) {
    const m = await findButton(`${ctx.sel(id)} [data-guide="chart.timeframeMore"]`)
    if (!m) { sayOnce(`${ctx.surface}-tf-${tf}`, `   ${ctx.surface}: no ${TF_LABEL[tf]} button and no timeframe menu`); return null }
    await clickAt(m.x, m.y, 150, 80); await sleep(350)
    p = await findButton('[data-guide="chart.timeframeMenu"] button', { text: TF_LABEL[tf], inMenu: true })
    if (!p) { await key('Escape', 'Escape', 27); sayOnce(`${ctx.surface}-tf-${tf}`, `   ${ctx.surface}: no ${TF_LABEL[tf]} in the timeframe menu`); return null }
  }
  await mouse('mouseMoved', p.x, p.y); await sleep(200)   // a hand rests on the button before it presses
  return p
}
const pressTf = async (ctx, me, tf, held, extra = {}, watchMs = null) => {
  const p = await tfButton(ctx, me.id, tf); if (!p) return null
  return doSwitch({ ctx, sym: me.sym, held, trigger: 'tf', kind: 'tf', charts: [{ id: me.id, tf }], extra: { noLedger: true, fromTf: me.tf, ...extra }, watchMs, fire: () => clickAt(p.x, p.y, 20, 90) })
}
const tfSwitch = async (ctx, held, id = ctx.tfAt) => {
  const [me] = await chartsNow(ctx, [id]); if (!me.sym) return null
  let tf = TF_CYCLE[tfAt++ % TF_CYCLE.length]; if (tf === me.tf) tf = TF_CYCLE[tfAt++ % TF_CYCLE.length]
  return pressTf(ctx, me, tf, held)
}

// ── the range board's presses (the PC rig's rangePress / dateJump / toPresent, 2026-12-24; its device-diag stamps left out)
const rangePress = async (ctx, id, label) => {
  const [me] = await chartsNow(ctx, [id]); if (!me.sym) return null
  const p = await findButton(`${ctx.sel(id)} button`, { text: label })
  if (!p) { sayOnce(`${ctx.surface}-${label}`, `   ${ctx.surface}: no ${label} button that can be clicked`); return null }
  await mouse('mouseMoved', p.x, p.y); await sleep(200)
  return doSwitch({ ctx, sym: me.sym, held: null, trigger: 'range', kind: 'range', view: { kind: 'range' }, charts: [me], extra: { noLedger: true, range: label }, fire: () => clickAt(p.x, p.y, 20, 80) })
}
// (a date's eight digits have always been typed at 40 ms a key and 150 before Enter under the stress pace)
const DATE_STRESS = { name: 'stress', keyMs: 40, afterLastMs: 150, clock: false }
const dateJump = async (ctx, id, [y, m, d], more = null) => {
  const [me] = await chartsNow(ctx, [id]); if (!me.sym) return null
  const p = await findButton(`${ctx.sel(id)} [data-guide="chart.goToDate"]`)
  if (!p) { sayOnce(`${ctx.surface}-date`, `   ${ctx.surface}: no date box that can be clicked`); return null }
  await clickAt(p.x, p.y, 150, 60); await sleep(250)
  await app.c.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2, commands: ['selectAll'] }); await app.c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 })
  const two = (n) => String(n).padStart(2, '0'), x = { noLedger: true, date: `${y}-${two(m)}-${two(d)}`, ...(more || {}) }
  paneDate.set(id, Date.UTC(y, m - 1, d))
  return doSwitch({ ctx, sym: me.sym, held: null, trigger: 'date', kind: 'date', view: { kind: 'date', ms: Date.UTC(y, m - 1, d) }, charts: [me], extra: x, fire: async () => { x.typing = await typeOut(`${two(m)}${two(d)}${y}`, PACE.name === 'stress' ? DATE_STRESS : PACE) } })
}
/** Every pane back at the present after a date jump: its Latest button, or a range button where the narrow chart has no room for
 *  Latest (both end the date), then SEEN back there by its right edge; a pane that will not go gets a fresh board. */
const latestShown = async (ctx) => { const r = JSON.parse(await ask(`JSON.stringify(${J(ctx.ids.map((id) => [id, ctx.sel(id)]))}.filter(([,s])=>[...document.querySelectorAll(s+' button')].some(b=>b.textContent.trim()==='Latest'&&!b.closest('[aria-hidden="true"]'))).map(([id])=>id))`)); return Array.isArray(r) ? r : [] }
const edgesOf = async (ids) => new Map(JSON.parse(await ask(`__sweep.edges(${J(ids)})`)).map(([id, ms, tf]) => [id, { ms, tf }]))
async function toPresent(ctx) {
  const jumped = new Map(paneDate), ids = [...new Set([...jumped.keys(), ...await latestShown(ctx)])]
  if (!ids.length) return
  const here = (x) => !!x && atPresent(x.ms, x.tf, Date.now())
  const seen = async (tries) => { let left = ids; for (let w = 0; ; w++) { const e = await edgesOf(ids), lit = await latestShown(ctx); left = ids.filter((id) => !here(e.get(id)) || lit.includes(id)); if (!left.length || w >= tries) return { left, e, lit }; await sleep(200) } }
  let left = ids, st = null
  for (let t = 0; t < 2 && left.length; t++) {
    for (const id of left) {
      let b = await findButton(`${ctx.sel(id)} button`, { text: 'Latest' })
      if (b) sayOnce('back-latest', '   back to the present: by the Latest button')
      else { for (const r of ['1Y', '3M', '6M', 'YTD']) { b = await findButton(`${ctx.sel(id)} button`, { text: r }); if (b) break } if (b) sayOnce('back-range', `   back to the present: ${id} shows no Latest button, by a range button`) }
      if (b) { await clickAt(b.x, b.y, 150, 70); await sleep(700) }
    }
    st = await seen(15); left = st.left
  }
  back.tried += ids.length; back.confirmed += ids.length - left.length
  if (left.length) {
    say(`   ${ctx.surface}: ${left.join(' ')} not seen back at the present: a fresh board`)
    await ctx.reload(); await settleBoard(ctx, 'back at the present', 8000)
    st = await seen(10)
    const stuck = left.filter((id) => st.lit.includes(id) || atDate(st.e.get(id)?.ms, jumped.get(id), st.e.get(id)?.tf, Date.now()))
    back.stuck += stuck.length; back.unseen += left.length - stuck.length
    if (stuck.length) throw new Error(`${stuck.join(' ')} still at a past date`)
  }
  paneDate.clear()
}

// ── pages and boards
const goBlank = async () => {   // a same-origin page with no app in it: nothing saves a board behind a restore
  await app.c.send('Page.navigate', { url: `${BASE}/api/auth/me` })
  await app.waitFor(`location.pathname==='/api/auth/me'&&document.readyState==='complete'&&!!window.__sweep`, 60000)
}
const setPref = async (k, value) => { const r = await post('/api/auth/preferences', { key: k, value }); if (r.status !== 200) throw new Error(`preference ${k} refused: ${r.status}`); touched.add(k); savePending() }
const upExpr = (ctx) => `!!(window.__sweep&&__sweep.targets(${J(ctx.targets)})&&__sweep.up(${J(ctx.ids)}))`
async function settleBoard(ctx, name, ms) {
  paneTf.clear(); paneDate.clear()
  await app.waitFor(upExpr(ctx), 90000)
  await sleep(ms)
  const pr = await ask(`__sweep.prime(${J(ctx.ids)})`)
  if (/no/.test(pr)) say(`   the drawn series were not found through the page (${pr}): candles are then read from the debug handle and volume is not compared`)
  // (a board just up can draw slowly for a while: it is given a minute, as the rig gives it)
  const floor = num('fps-floor', ctx.ids.length > 2 ? 20 : 40); let raf = 0
  for (let k = 0; k < 12 && raf < floor && !stopping(); k++) { if (k) await sleep(5000); raf = await ask(`new Promise(r=>{let f=0;const t0=performance.now();const s=()=>{f++;if(performance.now()-t0<2000)requestAnimationFrame(s);else r(f/2)};requestAnimationFrame(s);setTimeout(()=>r(f/2),4000)})`) }
  say(`   ${ctx.surface} up: ${name}, ${ctx.ids.length} chart(s), ${raf} frames/s, load ${load}%`)
  if (raf < floor && !stopping()) throw new Error(`the window draws ${raf} frames/s: not measured`)
}
/** what the account holds as the board and what the list shows, when the list put up shows no rows (the log's evidence) */
async function boardFacts(ctx, widgets) {
  const ours = (widgets.find((w) => w.type === 'watchlist') || {}).opts?.watchKey ?? null
  try {
    const f = JSON.parse(await ask(`(async()=>{let key=null,ids=null;try{const p=await (await fetch('/api/auth/preferences?keys=charts_workspace_layout',{credentials:'include',cache:'no-store'})).json();const l=typeof p.charts_workspace_layout==='string'?JSON.parse(p.charts_workspace_layout):p.charts_workspace_layout;const w=((l&&l.widgets)||[]);key=(w.find(x=>x.type==='watchlist')||{}).opts?.watchKey??null;ids=w.map(x=>x.id+'@'+x.x+','+x.y).join(' ')}catch(e){key='unread: '+String(e&&e.message).slice(0,60)}const el=document.querySelector(${J(ctx.list || '[data-widget-id="sw-watch"]')});return JSON.stringify({key,ids,list:!!el,text:el?(el.innerText||'').replace(/\\s+/g,' ').slice(0,100):null})})()`, 15000))
    return `the account's board ${f.key === ours ? 'IS the one put up' : `is NOT the one put up (its list ${J(f.key)}, ours ${J(ours)}; its widgets ${f.ids})`}; the list ${f.list ? `shows "${f.text}"` : 'is not on the page'}`
  } catch (e) { return `not read: ${String(e.message).slice(0, 80)}` }
}
async function loadBoard(ctx, widgets, name, ms, groups = { A: 'SPY', B: null, C: null, D: null }) {
  for (let t = 0; ; t++) {
    // (2026-12-25) the app is LEFT before the board is put up: a page still on a board can write that board after the apply
    // (ChartsWorkspace saves a layout change up to 3.5 s later), and the next page then opens the LAST stage's board, its
    // list deleted. In the first mix=all A/A every /charts stage after a range stage (32 of 32) found no list rows in 60 s,
    // and each stage after a failed one (a page left idle) loaded. The first board is put up from the blank page already.
    if (await ask(`location.pathname`).catch(() => '') !== '/api/auth/me') { await goBlank(); await sleep(1500) }
    const r = await post('/api/workspace/doc/apply', { base_version: await headVersion(), board: 'charts', prefs: { charts_workspace_layout: J({ cols: 24, version: 1, widgets }), charts_workspace_groups: J(groups) } })
    if (r.status !== 200) throw new Error(`the board was refused: ${r.status}`)
    await ask(`(()=>{const ks=[];for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k&&k.indexOf('uct.charts.viewLock')===0&&k.indexOf('Heal')<0)ks.push(k)}ks.forEach(k=>localStorage.removeItem(k));return ks.length})()`)
    await app.charts()
    await app.waitFor(upExpr(ctx), 90000)
    if (ctx.list) {
      try { await app.waitFor(`document.querySelectorAll(${J(`${ctx.list} ${ctx.rows}`)}).length>0`, 60000) } catch (e) {
        // once more from the blank page; the second time it is the stage's failure
        say(`   ${ctx.surface}: the list shows no rows after 60 s: ${await boardFacts(ctx, widgets)}${t ? '' : '; the board is put up again'}`)
        if (t || ending()) throw e
        await goBlank(); await sleep(1500); continue
      }
    }
    await settleBoard(ctx, name, ms)
    return
  }
}
class NoList extends Error {}
/** (2026-12-12) The device must hold the server's CURRENT main build (every main / ext slot it holds) before anything is timed:
 *  a run on an older build measures the old packs against the server (a forced rebuild of the same as-of left the rig on
 *  0319Z while the server named 1752Z). Reopens the page when nothing moves in 4 min; gives up (the run is void) after --main-wait min. */
async function waitForMain() {
  const t0 = Date.now(), want = JSON.parse(await ask('__sweep.manifests()', 60000)).main
  if (want.status !== 200 || !want.build) throw new Error(`the server's main manifest could not be read (${want.error || want.status})`)
  const MAIN = ['1', '5', '15', '30', '60', 'D', 'x1', 'x5', 'x15', 'x30', 'x60', 'xD']
  const stale = (b) => MAIN.filter((k) => k in b && b[k] !== want.build)
  let left = stale(JSON.parse(await ask('__sweep.packBuilds()', 30000))), moved = Date.now()
  if (!left.length) { say(`   main packs: the device holds the server's build ${want.build}`); return }
  say(`   main packs: the server's build is ${want.build}; the device still holds an older one for ${left.join(' ')}: waiting`)
  const nr = JSON.parse(await ask('__sweep.clearNoRoom()', 30000))
  if (nr.cleared) say(`   main packs: RIG ONLY: removed the device's 'no room' record (${J(nr.was).slice(0, 200)}), the page is opened again`)
  await app.charts()
  for (;;) {
    const was = left.length
    left = stale(JSON.parse(await ask('__sweep.packBuilds()', 30000)))
    if (left.length !== was) moved = Date.now()
    else if (left.length && Date.now() - moved > 12 * 60000) { say('   main packs: nothing new in 12 minutes (the app jitters a download start by up to 10), the page is opened again'); await app.charts(); moved = Date.now() }
    if (!left.length || existsSync(STOPFILE) || Date.now() - t0 > num('main-wait', 25) * 60000) break
    await sleep(5000)
  }
  const waited = Math.round((Date.now() - t0) / 1000); T_END += Date.now() - t0
  if (left.length) throw new Error(`after ${waited} s the device still holds an older main build than the server's ${want.build}: ${left.join(' ')}`)
  meta.mainWaitSec = waited
  say(`   main packs: the device holds the server's build ${want.build} after ${waited} s`)
}
const makeList = async (syms) => {
  if (listId) { await dropList(listId); listId = null }
  const name = `${LIST_PREFIX}${stamp} ${TAG} ${recs.length}`
  for (let t = 0; ; t++) {
    let said = ''
    try {
      const mk = await post('/api/watchlists', { name, description: 'made and deleted by a speed test', is_public: false })
      said = `making the list: ${mk.status} ${mk.text || J(mk.body)}`
      if (mk.body?.id) {
        listId = mk.body.id; savePending()
        const bulk = await post(`/api/watchlists/${listId}/items/bulk`, { symbols: syms })
        said = `filling the list: ${bulk.status} ${bulk.text || ''}`
        if (bulk.status === 200) break
        await dropList(listId).catch(() => {}); listId = null; savePending()
      }
    } catch (e) { said = e.message }
    listFails++; say(`   ${said.slice(0, 400)} (try ${t + 1} of 3)`)
    if (t >= 2) throw new NoList(said.slice(0, 120))
    await sleep([3000, 10000][t])
  }
  return { watchKey: `user:${listId}`, watchName: name }
}
const chartW = (id, color, x, y, w, h, tf) => ({ id, type: 'chart', color, x, y, w, h, opts: { tf } })
const listW = (id, color, x, y, w, h, opts) => ({ id, type: 'watchlist', color, x, y, w, h, opts })

// ── the queue of tickers: each used once in a run, whatever the surface
let queue = [], used = new Set(), first = true
const mainSet = new Set()   // the popular tickers: the main device packs'
const inList = (x) => (opt.popular ? mainSet.has(x) : !opt.wide || !mainSet.has(x))   // which of a list that is not ours (breadth, movers) are clicked
const okSym = (s) => /^[A-Z][A-Z0-9-]{0,9}$/.test(s), typable = (s) => /^[A-Z]{1,5}$/.test(s)
const take = (n, pred = () => true) => {
  const out = [], rest = []; for (const p of queue) (out.length < n && !used.has(p.sym) && pred(p) ? out : rest).push(p)
  queue = rest
  if (out.length < n && SMOKE == null && !INJECT) { const o = shortOf.find((x) => x.stage === stageNow && x.round === roundNow); if (o) { o.wanted += n; o.got += out.length } else shortOf.push({ stage: stageNow, round: roundNow, wanted: n, got: out.length }) }
  return out
}
// (a ticker handed back 4 times, never reached, is dropped: the run must end)
const giveBack = (ps) => { queue = queue.concat(ps.filter((p) => !used.has(p.sym) && (p.tries = (p.tries || 0) + 1) < 4)) }

/**
 * The walk: list clicks, arrow presses, typed tickers and timeframe presses on the board on screen. `listed`: the tickers of
 * the list that are ours (a Map), or null: any ticker of the list not used in this run. Stops at `limit` switches of a ticker.
 */
async function walk(ctx, { listed = null, held = new Map(), typed = [], limit = Infinity, pattern = PATTERN, typedAt = null }) {
  let k = 0, n = 0, errs = 0, last = null, listOver = !ctx.list, wheels = 0, sinceTyped = 0
  const typedQ = typed.slice(), fresh = (r) => !!r && !used.has(r.sym) && (listed ? listed.has(r.sym) : okSym(r.sym) && inList(r.sym))
  const heldIs = (s) => held.get(s) ?? (heldSet.size ? heldSet.has(s) : null)
  while (!ending() && errs < 5 && n < limit) {
    while (typedQ.length && used.has(typedQ[0])) typedQ.shift()
    if (listOver && !typedQ.length) break
    let trig = pattern[k++ % pattern.length], target = null
    if (trig === 'typed' && !typedQ.length) trig = 'click'
    if ((trig === 'click' || trig === 'arrow') && listOver) trig = 'typed'
    try {
      if (trig === 'tf') { if (n) await tfSwitch(ctx, null, typedAt ? typedAt(sinceTyped - 1) : undefined); last = null; errs = 0; continue }
      if (trig === 'typed') {
        target = typedQ.shift(); used.add(target); n++
        const at = typedAt ? typedAt(sinceTyped++) : undefined
        await typedSwitch(ctx, target, heldIs(target), at ? { at, ids: [at] } : {}); last = null; errs = 0; continue
      }
      const rows = await rowsNow(ctx)
      if (trig === 'arrow' && last) {
        const at = rows.findIndex((r) => r.sym === last)
        if (at >= 0 && fresh(rows[at + 1])) {
          target = rows[at + 1].sym; used.add(target); n++
          const ar = await doSwitch({ ctx, sym: target, held: heldIs(target), trigger: 'arrow', kind: 'arrow', charts: await chartsNow(ctx), fire: () => key('ArrowDown', 'ArrowDown', 40) })
          last = ar && ar.status === 'shown' ? target : null; errs = 0; continue
        }
      }
      const pool = rows.filter((r) => r.in && fresh(r))
      if (!pool.length) {
        // the list is wheeled towards the next ticker not visited yet
        const vis = rows.filter((r) => r.in), next = rows.find(fresh)
        if (!next || !vis.length || wheels > 120) { listOver = true; continue }
        await mouse('mouseWheel', vis[0].x, vis[vis.length >> 1].y, { deltaX: 0, deltaY: (next.y < vis[0].y ? -1 : 1) * Math.max(60, (vis[vis.length - 1].y - vis[0].y) * 0.6) })
        wheels++; k--; await sleep(220); continue
      }
      wheels = 0
      const pick = pool[Math.floor(rnd() * pool.length)]; target = pick.sym; used.add(target); n++
      const rec = await doSwitch({ ctx, sym: target, held: heldIs(target), trigger: 'click', kind: 'click', charts: await chartsNow(ctx), fire: () => clickAt(pick.x, pick.y) })
      last = rec && rec.status === 'shown' ? rec.sym : null; used.add(rec ? rec.sym : target); errs = 0   // (the row really clicked)
    } catch (e) {
      // one bad ticker never ends the run
      errs++; last = null; rigError(ctx, target, trig, e)
      await sleep(1500)
      const alive = await ask(`!!window.__sweep&&__sweep.up(${J(ctx.ids)})`, 8000).catch(() => false)
      if (!alive) { say(`   ${ctx.surface}: the board is gone (a reload?): loading it again`); await ctx.reload(); await settleBoard(ctx, 'again', 8000) }
    }
  }
  if (errs >= 5) throw new Error('5 errors in a row')
  return n
}
function rigError(ctx, sym, trig, e) {
  const rec = { run: stamp, i: seq, at: new Date().toISOString(), surface: ctx.surface, board: ctx.board || undefined, trigger: trig, sym: sym || '?', status: 'rig-error', charts: [], checks: {}, why: [String(e.message).slice(0, 200)], pass: false, load }
  recs.push(rec); writeResult(rec); appendFileSync(failFile, failLines(rec) + '\n'); say(`  RIG ERROR ${rec.surface} ${rec.sym} ${trig}: ${rec.why[0]}`)
  if (app.exited()) { stopWhy = stopWhy || 'the browser is gone'; throw new Error('the browser is gone') }
}
const chartsReload = async () => { await app.charts() }
const splitTake = (ps, share) => { const typed = [], listed = []; for (const p of ps) (typable(p.sym) && typed.length < Math.floor((listed.length + typed.length + (INJECT ? 1 : 0)) * share) ? typed : listed).push(p); return { typed, listed } }
/** a list of `listed`, a board around it, the walk */
async function walkBoard(ctx, ps, widgetsOf, { share = 0.25, pattern, ms = 12000, groups, after } = {}) {
  if (!ps.length) return
  const { typed, listed } = splitTake(ps, share)
  let noList = false
  try {
    let opts
    try { opts = await makeList((listed.length ? listed : ps).map((p) => p.sym)) } catch (e) {
      if (!(e instanceof NoList) || after) throw e
      // no list of our own: the same board with its usual list, and every ticker that can be typed is typed
      noList = true; opts = {}; ctx = { ...ctx, list: null }; typed.push(...listed.splice(0).filter((p) => typable(p.sym)))
      say(`   ${ctx.surface}: no list, ${typed.length} tickers typed instead`)
    }
    await loadBoard(ctx, widgetsOf(opts), `${listed.length} listed, ${typed.length} typed`, first ? SETTLE : Math.min(SETTLE, ms), groups)
  } catch (e) { giveBack(ps); throw e }
  if (first) {
    first = false
    // (design 5, review R5-2) THE BOOT CHECK: after the first board, is anything over the page (a first-run dialog, a tour, a modal)?
    // Open dialogs, and the list rows a hit test does not reach with what covers them: tag, test id and class only, never text
    // (round 8, review B2) the rows are lib.mjs bootRows': clipped to the list's scroll viewport first (off it = not shown, `hidden`),
    // hit at the clipped centre, and only something outside the list covers one (the list's own subtree, or nothing, never does)
    try {
      meta.bootCheck = { surface: ctx.surface, ...JSON.parse(await ask(`(()=>{const vis=(e)=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(e).visibility!=='hidden'};const dialogs=[...document.querySelectorAll('[role="dialog"],[role="alertdialog"],[aria-modal="true"],dialog[open]')].filter(vis);const name=(e)=>e?(e.tagName.toLowerCase()+(e.getAttribute('data-testid')?'[testid='+e.getAttribute('data-testid')+']':'')+(typeof e.className==='string'&&e.className?'.'+e.className.trim().split(/\\s+/).slice(0,3).join('.'):'')).slice(0,120):null;const w=${J(ctx.list)}?document.querySelector(${J(ctx.list)}):null;let got={rows:0,covered:0,coveredBy:{},hidden:0};if(w){const els=[...w.querySelectorAll(${J(ctx.rows)})];const sc=(e)=>{for(let x=e&&e.parentElement;x&&x!==document.body;x=x.parentElement){const o=getComputedStyle(x).overflowY;if((o==='auto'||o==='scroll')&&x.scrollHeight>x.clientHeight)return x}return w};const vr=(els.length?sc(els[0]):w).getBoundingClientRect();const view={left:Math.max(0,vr.left),top:Math.max(0,vr.top),right:Math.min(innerWidth,vr.right),bottom:Math.min(innerHeight,vr.bottom)};got=(${bootRows})(els.map((e)=>e.getBoundingClientRect()),view,(i,x,y)=>{const h=document.elementFromPoint(x,y);return !h?null:els[i].contains(h)?'self':w.contains(h)?'list':name(h)})}return JSON.stringify({dialogs:dialogs.length,dialogNames:dialogs.slice(0,5).map(name),...got})})()`)) }
      say(`   boot check: ${meta.bootCheck.dialogs} dialog(s) open, ${meta.bootCheck.covered} of ${meta.bootCheck.rows} list rows covered${meta.bootCheck.covered ? ' by ' + J(meta.bootCheck.coveredBy) : ''}`)
    } catch (e) { meta.bootCheck = { err: String(e.message).slice(0, 120) } }
    say(`   device store: ${await ask(`JSON.stringify({choice:localStorage.getItem('uct.deviceStore'),mouse:matchMedia('(hover: hover) and (pointer: fine)').matches,size:innerWidth+'x'+innerHeight,deviceMemory:navigator.deviceMemory??null,cores:navigator.hardwareConcurrency??null,keys:Object.fromEntries(${J([...Object.keys(LS_SET), ...LS_UNSET, 'uct.deviceStore.ext', 'uct.deviceStore.piece'])}.map(k=>[k,localStorage.getItem(k)]))})`)}`)
  }
  const held = new Map(ps.map((p) => [p.sym, p.held]))
  try { if (after) await after(ctx, { listed, held }); else await walk(ctx, { listed: new Map(listed.map((p) => [p.sym, 1])), held, typed: typed.map((p) => p.sym), pattern: noList ? ['typed', 'typed', 'tf'] : pattern }) } finally { giveBack(ps) }
}

const pairCtx = (surface) => ctxOf({ surface, ids: [A, B], tfs: { [A]: '5', [B]: '60' }, typeAt: A, tfAt: A, reload: chartsReload })
const pairWidgets = (o) => [chartW(B, 'A', 0, 0, 10, 15, '60'), chartW(A, 'A', 10, 0, 9, 15, '5'), listW(W, 'A', 19, 0, 5, 15, o),
  { id: 'sw-themes', type: 'themes', color: 'A', x: 0, y: 15, w: 6, h: 5, opts: {} }, { id: 'sw-news', type: 'tradeExchangeNews', color: 'A', x: 6, y: 15, w: 6, h: 5, opts: {} },
  { id: 'sw-notebook', type: 'notebook', color: 'A', x: 12, y: 15, w: 6, h: 5, opts: {} }, { id: 'sw-flow', type: 'optionsflow', color: 'A', x: 18, y: 15, w: 6, h: 5, opts: {} }]


// THE QUIET DATE TURN (lib.mjs dateTurn): this run's turns (rig-meta.json `turns`), the steps per box window, the settle
const STEPS = turnSteps()
const TURN_WAIT_MS = 45000                       // the longest a side waits for the other's arrival or jump (a date jump and its way back: 2-8 s)
const SETTLE_QUIET_MS = 1000, SETTLE_CAP_MS = 8000
/** this side's page quiet before it hands over: no long frame and no bars request begun or ended for SETTLE_QUIET_MS, at most SETTLE_CAP_MS (ms waited) */
async function settlePage() {
  const t0 = Date.now()
  for (;;) {
    const now = Date.now()
    let q = 0; try { q = Number(await ask('window.__sweep&&__sweep.quietMs?__sweep.quietMs():1e9', 5000)) } catch { q = 1e9 }
    if ((!inFlight.size && now - barsActiveAt >= SETTLE_QUIET_MS && q >= SETTLE_QUIET_MS) || now - t0 >= SETTLE_CAP_MS) return now - t0
    await sleep(100)
  }
}
const turnStamp = (t) => t ? { design: TURN_DESIGN, first: t.first, quiet: t.quiet, alone: t.alone, overlapMs: t.overlapMs, settleMs: t.settleMs, waitedMs: t.waitedMs, ...(t.windows ? { windows: t.windows } : {}), ...(t.why ? { why: t.why } : {}) }
  : { design: TURN_DESIGN, quiet: false, why: 'the turn did not finish' }
/** (design 4) the date windows a turn's rows fetched from `start` (lake or origin: the server answered, not the device) */
const windowsAsked = (rows, start) => rows.filter((r) => r.trigger === 'date').flatMap((r) => (r.dateWindow || []).filter((e) => e && e.key && e.key !== 'frame' && e.kind !== 'frame' && (e.source === 'lake' || e.source === 'origin') && (e.at == null || e.at >= start)).map((e) => e.key))
/** (design 4) a date row with the windows the peer had asked the server for first marked `peerFirst` */
const markPeerFirst = (row, t) => { if (!t || !t.peerAsked || !Array.isArray(row.dateWindow)) return row; const pf = new Set(t.peerAsked); return { ...row, dateWindow: row.dateWindow.map((e) => (e && pf.has(e.key) ? { ...e, peerFirst: true } : e)) } }
function noteTurn(t) {
  const m = meta.turns || (meta.turns = { design: TURN_DESIGN, taken: 0, quiet: 0, notQuiet: 0, alone: 0, stopped: 0, skipped: 0, first: 0, waitSec: 0, settleSec: 0, settleCapped: 0, why: {} })
  if (!t) { m.skipped++; return }
  if (t.stopped) { m.stopped++; return }
  m.taken++; m.first += t.first ? 1 : 0; m.quiet += t.quiet ? 1 : 0; m.notQuiet += t.quiet ? 0 : 1; m.alone += t.alone ? 1 : 0
  m.waitSec = Math.round(m.waitSec + t.waitedMs / 1000); m.settleSec = Math.round(m.settleSec + (t.settleMs.arrive + t.settleMs.done) / 1000)
  m.settleCapped += [t.settleMs.arrive, t.settleMs.done].filter((x) => x >= SETTLE_CAP_MS).length
  if (t.why) m.why[t.why] = (m.why[t.why] || 0) + 1
}
const STAGE = {
  // /charts: two linked charts, the list, typed, timeframes
  async charts(n) { if (opt['typed-only']) await walkBoard(pairCtx('charts'), take(n, (p) => typable(p.sym)), pairWidgets, { share: 1, pattern: ['typed'] }); else await walkBoard(pairCtx('charts'), take(n), pairWidgets) },
  // range presets and go-to-date, on the same board (its views are left wide, so it is a board of its own): the PC rig's
  // STAGE.range, its draws keyed by step (keyedRnd). Every row it writes says `board: 'range'` (verdict.py never times its clicks
  // and timeframe presses with the /charts board's)
  async range(n) {
    // (design 4) the plan's block of this box round, the whole of it, on both sides; without a plan the queue's next tickers
    const ps = RANGE_PLAN ? planBlock(RANGE_PLAN, roundNow).map((sym) => ({ sym, held: heldSet.size ? heldSet.has(sym) : null })) : take(n)
    await walkBoard({ ...pairCtx('charts'), board: 'range' }, ps, (o) => [chartW(A, 'A', 0, 0, 13, 14, '5'), chartW(B, 'A', 13, 0, 11, 14, '60'), listW(W, 'A', 0, 14, 9, 6, o)], { share: 0, after: async (ctx, { listed }) => {
      const mine = new Set(listed.map((p) => p.sym)), scope = `w${windowNow ?? roundNow}`, turnState = {}   // (the turns' scope: the box window)
      let i = 0, step = 0
      if (SYNC) rejoinTurns(SYNC, SLOT, scope)   // (a stage entered again in its window takes its turns again)
      const planUsed = new Set()   // (design 5) the plan's tickers clicked in THIS run: the ledger is never read in plan mode
      let scrolled = false          // (design 5) this step's row had to be scrolled to (stamped on its rows)
      const miss = (why) => { meta.rangePlan.miss++; meta.rangePlan.missWhy[why] = (meta.rangePlan.missWhy[why] || 0) + 1; return PLAN_MISS }
      const clickNext = async (trigger, k) => {
        if (RANGE_PLAN) {
          // (design 5) the plan's ticker of this turn step, found in the list BY NAME (scrolled to), never by its place on screen. A
          // ticker this side cannot click is a MISS by reason (PLAN_MISS: the step's turn is skipped, the stage goes on); past the
          // block the plan is over (null)
          const want = k == null ? null : planAt(RANGE_PLAN, roundNow, k)
          scrolled = false
          if (!want) return null
          if (!mine.has(want)) return miss('not in the list')
          if (planUsed.has(want)) return miss('clicked already')
          let seen = false   // (the row was on the page but never hit-testable: something covers it)
          for (let w = 0; w < 30; w++) {
            const rows = await rowsNow(ctx), p = rows.find((r) => r.sym === want)
            if (p) seen = true
            if (p && p.in) {
              planUsed.add(want); used.add(want)
              if (scrolled) meta.rangePlan.scrolled++
              return doSwitch({ ctx, sym: want, held: heldSet.size ? heldSet.has(want) : null, trigger, kind: 'click', charts: await chartsNow(ctx), fire: () => clickAt(p.x, p.y), extra: { plan: planKey(roundNow, k), scrolled } })
            }
            scrolled = true
            if (!(await revealRow(ctx, want))) {
              const vis = rows.filter((r) => r.in); if (!vis.length) return miss('no list rows')
              await mouse('mouseWheel', vis[0].x, vis[0].y, { deltaX: 0, deltaY: (w < 15 ? 1 : -1) * (vis[vis.length - 1].y - vis[0].y) * 0.6 })
            }
            await sleep(220)
          }
          return miss(seen ? 'covered' : 'not hittable')
        }
        for (let w = 0; w < 30; w++) {
          const rows = await rowsNow(ctx), pool = rows.filter((r) => r.in && mine.has(r.sym) && !used.has(r.sym))
          if (pool.length) { const p = pool[Math.floor(keyedRnd('range-row', step++)() * pool.length)]; used.add(p.sym); return doSwitch({ ctx, sym: p.sym, held: heldSet.size ? heldSet.has(p.sym) : null, trigger, kind: 'click', charts: await chartsNow(ctx), fire: () => clickAt(p.x, p.y) }) }
          const vis = rows.filter((r) => r.in); if (!vis.length || !rows.some((r) => mine.has(r.sym) && !used.has(r.sym))) return null
          await mouse('mouseWheel', vis[0].x, vis[0].y, { deltaX: 0, deltaY: (vis[vis.length - 1].y - vis[0].y) * 0.6 }); await sleep(220)
        }
        return null
      }
      let errs = 0
      try {
        while (!ending() && errs < 5) {
          // (--sync) every loop takes a turn step, a loop that fails before its jump too (skipTurn): the two sides' steps stay together
          const turnStep = SYNC ? STEPS.take(scope) : null
          let took = false
          try {
            // (design 4) the click, the pane, the presses and the date of this step keyed by the plan's (round, step): one sequence
            const kk = RANGE_PLAN && turnStep != null ? planKey(roundNow, turnStep) : i
            const got = await clickNext(i === 0 ? 'click' : 'click-wide', turnStep)
            if (got === PLAN_MISS) { i++; continue }   // (design 5) a miss: this step's turn is skipped (finally), never the stage's end
            if (!got) break
            // (round 8, review B1) the pane and the timeframe press on the step's SECOND bit, never its first: lib.mjs turnFirst is
            // (round + step) % 2, so on `kk % 2` every odd step was pane B AND base-first, and a stratum of the paired estimator was
            // a pane. The DATE is always jumped on pane A: pane B (11 of 24 columns, the 60m pane) folds its Time Navigator away
            // (ChartPane's one-row header ladder, rowHideDateNav), so its date box was never there to click and every step that
            // drew B lost its date on both sides ("no date box that can be clicked")
            const bit = (kk >> 1) % 2
            if (bit) await tfSwitch(ctx, null)
            const at = bit ? B : A
            for (const r of [RANGES[kk % RANGES.length], RANGES[(kk + 3) % RANGES.length]]) { if (ending()) return; await rangePress(ctx, at, r); await sleep(300) }
            if (ending()) return
            const dr = keyedRnd(RANGE_PLAN ? `range-date-p${PAIR_N}` : 'range-date', kk), ymd = [2016 + Math.floor(dr() * 10), 1 + Math.floor(dr() * 12), 1 + Math.floor(dr() * 28)]
            const jump = async () => { if (await dateJump(ctx, A, ymd)) await toPresent(ctx) }   // (pane A: see `bit`) both panes back, before the next scored switch
            if (SYNC) {
              // THE QUIET DATE TURN (lib.mjs): settled, in turns, the row written after the turn with what really happened during it
              took = true
              const held = []
              let t = null
              rowHold = held
              try { t = await dateTurn({ dir: SYNC, slot: SLOT, scope, step: turnStep, round: roundNow, state: turnState, waitMs: TURN_WAIT_MS, now: Date.now, sleep, stop: ending, settle: settlePage, jump, asked: RANGE_PLAN ? (start) => windowsAsked(held, start) : null }) } finally {
                rowHold = null
                for (const row of held) writeResult(row.trigger === 'date' ? { ...markPeerFirst(row, t), turn: turnStamp(t), ...(RANGE_PLAN ? { plan: kk, scrolled } : {}) } : row)
                noteTurn(t || { first: false, quiet: false, alone: true, overlapMs: 0, settleMs: { arrive: 0, done: 0 }, waitedMs: 0, why: 'the turn did not finish' })
              }
              if (t.stopped) return
            } else await jump()
            i++; errs = 0
          } catch (e) { errs++; i++; rigError(ctx, null, 'range', e); await sleep(1500); if (paneDate.size) await toPresent(ctx) } finally {
            if (SYNC && !took) { skipTurn({ dir: SYNC, slot: SLOT, scope, step: turnStep }); noteTurn(null) }
          }
        }
      } finally { if (SYNC) leaveTurns(SYNC, SLOT, scope) }   // (the peer's turns of this stage go on alone, never wait for this side)
    } })
  },
}

// ── (rig-coverage) helpers
let APP_T0 = null, lastPT = 0, lsWas = null
const calib = {}
/** a fixed loop on the page's main thread, best of 3 (ms): what the CPU throttle does to it */
const calibrate = async () => { let best = Infinity; for (let i = 0; i < 3; i++) best = Math.min(best, await ask('(()=>{const t=performance.now();let x=0;for(let i=0;i<2e7;i++)x+=Math.sqrt(i)%3;return Math.round(performance.now()-t+(x<0?1:0))})()', 60000)); return best }
async function notePT(label) { lastPT = Date.now(); try { appendFileSync(join(OUT, 'packs-timeline.jsonl'), J({ at: new Date().toISOString(), sinceOpen: APP_T0 ? Math.round((Date.now() - APP_T0) / 1000) : null, seq, label, held: JSON.parse(await ask('__sweep.packBuilds()', 30000)) }) + '\n') } catch (e) { say(`   pack timeline: ${e.message}`) } }
async function noteInfo(file) { try { const s = await ask(`(async()=>{try{return JSON.stringify(window.__uctDeviceInfo?await window.__uctDeviceInfo():{none:'no __uctDeviceInfo on this page'})}catch(e){return JSON.stringify({err:String(e&&e.message)})}})()`, 20000); writeFileSync(join(OUT, file), s); const j = JSON.parse(s); if (j && j.pieces) say(`   ${file}: pieces ${J(j.pieces).slice(0, 400)}`) } catch (e) { say(`   ${file} not written: ${e.message}`) } }
/** --require-packs: every slot named held, the main ones on the server's main build */
/** A NEW DEVICE downloads at once only the packs of timeframes a chart ON SCREEN shows (the app's first-seed rule,
 *  deviceStore/workerCore.js; every other first pack waits a random 0-10 minutes, and so does xD always). So for the wait a
 *  board of eight charts, one per stored timeframe, is put up: held in this browser like every board of the run. With
 *  --isolate account nothing is written for it: the page is only opened, and the packs come when the app sends them. */
async function seedBoard() {
  if (ISOLATE !== 'browser') { await app.charts(); return }
  const widgets = ['5', '60', '1', '15', '30', 'W', 'M', 'D'].map((tf, i) => chartW(`sw-seed-${i}`, 'A', (i % 4) * 6, Math.floor(i / 4) * 10, 6, 10, tf))
  const r = await post('/api/workspace/doc/apply', { base_version: await headVersion(), board: 'charts', prefs: { charts_workspace_layout: J({ cols: 24, version: 1, widgets }), charts_workspace_groups: J({ A: 'SPY', B: null, C: null, D: null }) } })
  if (r.status !== 200) throw new Error(`the packs' board was refused: ${r.status}`)
  await app.charts()
  say('   required packs: a board with every timeframe on screen is up (a new device first-seeds only what is on screen)')
}
/** the device's own diagnostics (client.js `window.__uctDeviceInfo()`: the worker's `info`), or null */
async function deviceInfo() { try { return JSON.parse(await ask(`(async()=>{try{return JSON.stringify(window.__uctDeviceInfo?await window.__uctDeviceInfo():{none:'no __uctDeviceInfo on this page'})}catch(e){return JSON.stringify({err:String(e&&e.message)})}})()`, 20000)) } catch { return null } }
/** the downloads in progress (page-probe packProgress), or {} */
async function packProgress() { try { return JSON.parse(await ask('__sweep.packProgress()', 30000)) || {} } catch { return {} } }
async function waitForPacks() {
  const t0 = Date.now(), want = JSON.parse(await ask('__sweep.manifests()', 60000)).main
  // (2026-12-25) W / M the server's manifest does not name can never be held: stop now, and say it is the server's
  const lacks = serverLacks(want, REQUIRE)
  if (lacks.length) { meta.packsWaitSec = 0; meta.serverLacks = { tfs: lacks, build: want.build ?? null }; say(`   required packs: ${serverLacksWhy(lacks, want)}`); throw new Error(serverLacksWhy(lacks, want)) }
  const MAIN = new Set(['1', '5', '15', '30', '60', 'D', 'x1', 'x5', 'x15', 'x30', 'x60', 'xD'])
  const miss = (b) => REQUIRE.filter((k) => !b[k] || (MAIN.has(k) && want.build && b[k] !== want.build))
  let left = miss(JSON.parse(await ask('__sweep.packBuilds()', 30000))), moved = Date.now(), quietSaid = false, prog = {}
  if (!left.length) { meta.packsWaitSec = 0; meta.packsMissing = []; say(`   required packs: all held (${REQUIRE.join(' ')}; main build ${want.build})`); return }
  say(`   required packs: waiting for ${left.join(' ')} (the server's main build ${want.build})`)
  await seedBoard()
  for (;;) {
    const was = left.length
    left = miss(JSON.parse(await ask('__sweep.packBuilds()', 30000)))
    // (2026-12-26) bytes still arriving are not a quiet wait (a slow D is never reopened: a reopen would only resume it)
    const pg = await packProgress()
    if (left.length === was && packGrew(prog, pg)) moved = Date.now()
    prog = pg
    if (left.length !== was) { moved = Date.now(); say(`   required packs: ${left.length ? `still ${left.join(' ')}` : 'all held'} after ${Math.round((Date.now() - t0) / 1000)} s`) }
    // (a first seed that stalls: 1 browser of 56 never got D in 15 minutes, 2026-12-22. A page opened again resumes the
    // download from the bytes on disk and names the timeframes on screen again.) ⭐ (2026-12-26, lib packReopen) but never while
    // the device waits out its start jitter: a reopen draws it again (c-d5t: 60 / x60, named by no chart under extended hours)
    else if (left.length && Date.now() - moved >= 3 * 60000) {
      const info = await deviceInfo(), rule = packReopen(info, Date.now() - moved), facts = packStallFacts(info, prog)
      if (rule.reopen) { say(`   required packs: ${rule.why} (still ${left.join(' ')}; ${facts}), the page is opened again`); meta.packReopens = (meta.packReopens || 0) + 1; await app.charts(); moved = Date.now(); quietSaid = false }
      else if (rule.why && !quietSaid) { say(`   required packs: still ${left.join(' ')}; ${rule.why} (${facts})`); quietSaid = true }
    }
    if (!left.length || existsSync(STOPFILE) || Date.now() - t0 > num('main-wait', 25) * 60000) break
    await sleep(5000)
  }
  const waited = Math.round((Date.now() - t0) / 1000); T_END += Date.now() - t0
  meta.packsMissing = left
  if (left.length) { meta.packsWaitSec = waited; const facts = packStallFacts(await deviceInfo(), prog); say(`   required packs: the device's own record at the stop: ${facts}`); meta.packStall = facts.slice(0, 400); throw new Error(`after ${waited} s the device still lacks the required packs ${left.join(' ')}`) }
  meta.packsWaitSec = waited
  say(`   required packs: all held after ${waited} s`)
}

async function main() {
  say(`SWEEP ${stamp}\n   out ${OUT}\n   dist ${DIST}, seed ${SEED}, limit ${MINUTES} min, surfaces ${SURFACES.join(' ')}`)
  say(`   slot ${SLOT}: port ${PORT}, tag ${TAG}, isolation ${ISOLATE}, ${HEADLESS ? `headless Chrome ${CHROME_VERSION}` : 'a window'}${CHROME_FLAGS.length ? ` (${CHROME_FLAGS.join(' ')})` : ''}, ${process.env.GITHUB_ACTIONS ? 'a GitHub runner' : 'a local machine'} (${os.cpus().length} cores, ${Math.round(os.totalmem() / 1e9)} GB, load ${os.loadavg()[0].toFixed(1)})`)
  say(`   user agent: ${UA_MARKED ? `marked ${RIG_TOKEN}` : 'NOT marked (the browser did not say its version)'}`)
  say(`   profile: ${PROFILE ? 'the one given (kept: its owner removes it)' : 'a throwaway (removed at the end)'}${CPU !== 1 ? `, CPU throttled ${CPU}x` : ''}${DEVMEM != null ? `, deviceMemory ${DEVMEM}` : ''}${CORES != null ? `, cores ${CORES}` : ''}`)
  // (a deploy restarts production several times a day: a sign-in answered 502 / 503 in that minute is asked again)
  for (let attempt = 1; ; attempt++) {
    try { app = await startApp('chrome', PORT, LAUNCH_ARGS, PROFILE ? { profile: PROFILE } : {}); break } catch (e) {
      if (attempt >= 6 || !/sign-in refused \((5\d\d|threw)\)|app page did not appear|timed out waiting for location\.origin/.test(String(e.message))) throw e
      say(`   ${String(e.message).split('\n')[0].slice(0, 120)}: production restarting? asked again in 40 s (try ${attempt} of 6)`); await sleep(40000)
    }
  }
  APP_T0 = Date.now()
  meta.chrome = (await browserVersion(PORT)).product
  run = app.run
  // the bytes the page itself takes in
  setInterval(() => { try { appendFileSync(join(OUT, 'page-bytes.jsonl'), J({ t: Date.now(), bytes: pageBytes }) + '\n') } catch { /* the next one */ } }, 30000).unref()
  app.c.on((m) => {
    if (m.method === 'Runtime.exceptionThrown') { const x = m.params.exceptionDetails; const t = String(x.exception?.description || x.text || '').split('\n').slice(0, 2).join(' '); if (!/ResizeObserver loop/.test(t)) pageErrors.push(t) }
    if (m.method === 'Network.loadingFinished') pageBytes += m.params.encodedDataLength || 0
    if (m.method === 'Network.requestWillBeSent' && /\/api\/bars\//.test(m.params.request.url)) barReqs.set(m.params.requestId, { id: m.params.requestId, url: m.params.request.url, sentWall: m.params.wallTime * 1000, sent: m.params.timestamp, doneWall: null, status: null })
    else if (m.method === 'Network.responseReceived') { const q = barReqs.get(m.params.requestId); if (q) q.status = m.params.response.status }
    else if (m.method === 'Network.loadingFinished') { const q = barReqs.get(m.params.requestId); if (q) q.doneWall = q.sentWall + (m.params.timestamp - q.sent) * 1000 }
    else if (m.method === 'Network.loadingFailed') barReqs.delete(m.params.requestId)
    if (m.method === 'Network.requestWillBeSent') { if (/\/api\/(bars|hist)/.test(m.params.request.url)) { inFlight.set(m.params.requestId, { url: m.params.request.url, wallMs: m.params.wallTime * 1000 }); barsActiveAt = Date.now() } }
    else if (m.method === 'Network.loadingFinished' || m.method === 'Network.loadingFailed') {
      const q = inFlight.get(m.params.requestId); inFlight.delete(m.params.requestId); if (q) barsActiveAt = Date.now()
      if (q && m.method === 'Network.loadingFailed' && failedReqs.length < 200) failedReqs.push({ ...q, endWallMs: Date.now(), error: `${m.params.errorText || 'failed'}${m.params.canceled ? ' (cancelled by the page)' : ''}` })
    }
    if (m.method === 'Inspector.targetCrashed') { pageErrors.push('the page crashed'); stopWhy = stopWhy || 'the page crashed' }
  })
  await app.c.send('Inspector.enable').catch(() => {})
  // the rig's own page keys: the device store's per-switch record, the store on, no measurement key left over
  await app.c.send('Page.addScriptToEvaluateOnNewDocument', { source: `try{if(location.hostname.includes('uctintelligence')){localStorage.setItem('uct.deviceStore.diag','1');localStorage.setItem('uct.deviceStore','1');localStorage.removeItem('uct.hiddenQuiet.measure');${opt.eth ? `localStorage.setItem('uct.deviceStore.eth','1')` : opt['no-eth'] ? `localStorage.setItem('uct.deviceStore.eth','0')` : `localStorage.removeItem('uct.deviceStore.eth')`}}}catch{}` })
  await app.c.send('Page.addScriptToEvaluateOnNewDocument', { source: readFileSync(join(HERE, 'page-probe.js'), 'utf8') })
  // (rig-coverage) page keys, the device tier
  if (Object.keys(LS_SET).length || LS_UNSET.length) {
    lsWas = JSON.parse(await ask(`JSON.stringify(Object.fromEntries(${J([...Object.keys(LS_SET), ...LS_UNSET])}.map(k=>[k,localStorage.getItem(k)])))`))
    await app.c.send('Page.addScriptToEvaluateOnNewDocument', { source: `try{if(location.hostname.includes('uctintelligence')){${Object.entries(LS_SET).map(([k, v]) => `localStorage.setItem(${J(k)},${J(v)});`).join('')}${LS_UNSET.map((k) => `localStorage.removeItem(${J(k)});`).join('')}}}catch{}` })
    say(`   page keys: set ${J(LS_SET)}, unset ${J(LS_UNSET)} (they were ${J(lsWas)})`)
  }
  if (DEVMEM != null) await app.c.send('Page.addScriptToEvaluateOnNewDocument', { source: `try{Object.defineProperty(Navigator.prototype,'deviceMemory',{get(){return ${Number(DEVMEM)}},configurable:true})}catch{}` })
  if (CORES != null) await app.c.send('Emulation.setHardwareConcurrencyOverride', { hardwareConcurrency: CORES }).then(() => say(`   cores: ${CORES} (emulated)`), (e) => say(`   CORES NOT EMULATED: ${e.message}`))
  if (CPU_TARGET != null) {
    calib.before = await calibrate(); calib.target = CPU_TARGET
    // never more than the PC tier's own 3x: a CPU whose loop is quick is not thereby quick at the app's work (measured
    // 2026-12-22: a 122 ms loop throttled 3.85x was slower at every switch than a 160 ms loop throttled 2.94x)
    CPU = Math.max(1, Math.min(3, Math.round(100 * CPU_TARGET / calib.before) / 100))
    say(`   CPU: the fixed loop takes ${calib.before} ms on this machine; throttled ${CPU}x (3x at most) towards ~${CPU_TARGET} ms`)
  }
  if (CPU !== 1) {
    calib.before = calib.before ?? await calibrate(); calib.rate = CPU
    await app.c.send('Emulation.setCPUThrottlingRate', { rate: CPU })
    calib.after = await calibrate()
    say(`   CPU throttle ${CPU}x: a fixed loop took ${calib.before} ms, ${calib.after} ms throttled (x${(calib.after / calib.before).toFixed(2)})`)
    writeFileSync(join(OUT, 'calib.json'), J(calib))
  }
  // the build this browser runs, the board it holds for itself, and the count of what it asks of production (isolate.mjs)
  // (design 5) both accounts start from ONE state, the member snapshot (isolate.mjs THE ACCOUNT'S STARTING STATE)
  net = await installNet({ c: app.c, run, base: BASE, dist: DIST === 'live' ? null : DIST, isolate: ISOLATE, snapshot: SNAPSHOT_ON ? MEMBER_SNAPSHOT : null, snapshotHash: SNAPSHOT_ON ? SNAPSHOT_HASH : null, say })
  cacheOff = DIST !== 'live'
  if (net.info.dist) say(`   build: ${net.info.dist.files} files held in memory, entry ${net.info.dist.entry}`)
  if (net.info.iso) say(`   isolation: this browser holds its own board (${net.info.iso.accountState === 'snapshot' ? `the member snapshot ${net.info.iso.snapshotHash}, revision ${net.info.iso.version}` : `the account's revision ${net.info.iso.version}`}, never written; origin round trip ${net.info.iso.rttMs} ms)`)
  // what an earlier killed run still owes, then lists left behind (the rig's own name prefix)
  let owed = null; try { owed = JSON.parse(readFileSync(PENDING, 'utf8')) } catch { owed = null }
  if (owed) await goBlank()
  if (owed?.listId) await dropList(owed.listId)
  if (owed?.prefs) for (const k of owed.touched || []) { try { touched.add(k); origPrefs[k] = owed.prefs[k]; await restorePref(k) } catch (e) { say(`   preference ${k} of the killed run not restored: ${e.message}`) } }
  // (only THIS rig's lists, and only ones 3 hours old: another job's list on this account is in use right now)
  const swept = await ask(`(async()=>{const r=await fetch('/api/watchlists?include_items=0',{credentials:'include'});const j=await r.json();const old=(n)=>{const m=/^${LIST_PREFIX}(\\d{4}-\\d\\d-\\d\\d)T(\\d\\d)-(\\d\\d)-(\\d\\d)/.exec(String(n||''));return !!m&&Date.now()-Date.parse(m[1]+'T'+m[2]+':'+m[3]+':'+m[4]+'Z')>3*3600000};const L=(Array.isArray(j)?j:(j.watchlists||j.lists||j.items||[])).filter(w=>old(w.name));for(const w of L)await fetch('/api/watchlists/'+w.id,{method:'DELETE',credentials:'include'});return L.length})()`)
  if (swept) say(`   leftover lists deleted: ${swept}`)
  boardVersion = owed?.boardVersion ?? await headVersion()
  if (owed?.boardVersion != null) say(`   an earlier run was killed before it put the board back: this one restores version ${boardVersion}`)
  origPrefs = JSON.parse(await ask(`fetch('/api/auth/preferences?keys=${PREF_KEYS.join(',')}',{credentials:'include'}).then(r=>r.json()).then(j=>JSON.stringify(j))`))
  // (2026-12-14) a grid of the rig's OWN cells (swg*) is a leftover of an earlier run that never put it back, not the account's own
  // state: restoring it would leave every later run's board hidden behind Multi Chart. Its original is then the plain workspace.
  try { const mc = typeof origPrefs.multichart_state === 'string' ? JSON.parse(origPrefs.multichart_state) : origPrefs.multichart_state; if (mc && mc.mode === 'grid' && Array.isArray(mc.cells) && mc.cells.length && mc.cells.every((c) => /^swg\d+$/.test(String(c.id)))) { origPrefs.multichart_state = J({ mode: 'workspace', presentation: { desktop: { mode: 'workspace' } } }); say('   multichart_state held the rig own grid (a run that never put it back): restored to the workspace'); await setPref('multichart_state', origPrefs.multichart_state) } } catch { /* read as it is */ }
  // (isolated) the board mode this browser shows is its own too: whatever another job or the PC rig leaves on the account
  // (a Multi-Chart grid) never hides this run's board
  if (ISOLATE === 'browser') await setPref('multichart_state', J({ mode: 'workspace', presentation: { desktop: { mode: 'workspace' } } }))
  savePending()

  if (!(await ask('!!window.__sweep').catch(() => false))) { say('   the page has no probe yet (the first page predates it): opened again'); await goBlank() }
  if (!opt['no-wait-main']) { holding = true; try { await waitForMain() } finally { holding = false } }   // (12-12) never time against a device that still holds an older main build than the server's
  else say('   main packs: NOT WAITED FOR (--no-wait-main): the device is timed as it is')
  if (REQUIRE.length) { holding = true; try { await waitForPacks() } finally { holding = false } }
  if (opt['pack-timeline']) await notePT('before the first switch')
  await noteInfo('device-info-start.json')

  // ── the tickers: every symbol the device packs hold, and a sample of the search's that they do not
  await goBlank()
  await readClock('start'); say(`   ${clockLine(clock)}`)
  let packs = JSON.parse(await ask('__sweep.packSymbols()', 120000))
  if (PACKS_FROM) { const dev = Object.entries(packs).filter(([, p]) => p && p.syms).map(([k, p]) => `${k} ${p.syms.length}`).join(', ') || 'none'; packs = JSON.parse(readFileSync(PACKS_FROM, 'utf8')).slots; say(`   PACKS FROM ${PACKS_FROM} (the device itself holds: ${dev}): "held" below = held by a device that has them`) }
  try { notePacks(packs, false) } catch (e) { say(`   packs.json not written: ${e.message}`) }
  for (const [slot, p] of Object.entries(packs)) { if (p && p.syms) { say(`   pack ${slot}: ${p.syms.length} tickers (build ${p.build})`); packSlots.set(slot, new Set(p.syms.map((x) => x.toUpperCase().replace(/\./g, '-')))); packBuilds.set(p.build, [...(packBuilds.get(p.build) || []), slot]); for (const s of p.syms) heldSet.add(s.toUpperCase().replace(/\./g, '-')) } else say(`   pack ${slot} NOT READ: ${J(p).slice(0, 100)}`) }
  const heldL = [...heldSet].filter(okSym).sort()   // (rig-coverage) sorted: the same --seed draws the same tickers on ANY profile (the OPFS listing order differs per profile)
  const search = INJECT || opt.popular ? [] /* (a --popular draw never uses the search: 160 requests saved, and the draw is the seed's alone) */ : JSON.parse(await ask(`(async()=>{const L='ABCDEFGHIJKLMNOPQRSTUVWXYZ';const out=new Set();for(let k=0;k<160;k++){const q=L[Math.floor(Math.random()*26)]+L[Math.floor(Math.random()*26)];try{const j=await (await fetch('/api/ticker-search?q='+q+'&limit=20',{credentials:'include'})).json();for(const x of (j.results||[]))out.add(String(x.ticker||'').toUpperCase())}catch{}}return JSON.stringify([...out])})()`, 120000))
  if (opt.fresh && !INJECT) freshLedger(LEDGER, stamp)
  used = INJECT ? new Set() : loadLedger(LEDGER)
  const usedBefore = used.size, packsRead = heldL.length > 0
  if (!packsRead) say('   THE PACK FILES COULD NOT BE READ: every ticker is from the search, and "held" means nothing in this run')
  queue = drawPlan({ held: packsRead ? heldL : INJECT ? LIQUID : search.filter(okSym), notHeld: packsRead ? search.filter((s) => okSym(s) && !heldSet.has(s)) : [], used, n: INJECT ? 14 : SMOKE, rnd })
  splitList = JSON.parse(await ask(`(async()=>{try{const d=await (await navigator.storage.getDirectory()).getDirectoryHandle('uct-device-store');return JSON.stringify(JSON.parse(await (await (await d.getFileHandle('splits.json')).getFile()).text())||{})}catch{return '{}'}})()`))
  for (const [slot, set] of packSlots) if (/^(D|\d+)$/.test(slot)) for (const x of set) if (okSym(x)) mainSet.add(x)   // (W and M hold the wider list too)
  const main = mainSet
  if (opt.wide) {
    if (!main.size) throw new Error('--wide: the main device packs could not be read')
    queue = shuffle(heldL.filter((x) => !main.has(x) && !used.has(x)), rng(SEED))   /* (rig-coverage) its own draw of the seed: the same tickers on any profile, whatever the page's random search took */.slice(0, SMOKE ?? undefined).map((sym) => ({ sym, held: true }))
    say(`   wider list: ${heldL.filter((x) => !main.has(x)).length} tickers the main packs do not hold`)
  }
  if (opt.popular) {
    if (!main.size) throw new Error('--popular: the main device packs could not be read')
    // the app's own ranking: the Watchlist's "dollar volume, 30 days" column (the nightly snapshot; it holds no funds, so the
    // most traded of those go first by name)
    const rank = new Map(), all = [...main]
    for (let i = 0; i < all.length; i += 1000) { const r = await post('/api/watchlists/column-facts', { tickers: all.slice(i, i + 1000), fields: ['dollar_vol_30d'] }); for (const [k, v] of Object.entries(r.body?.results || {})) if (Number(v?.dollar_vol_30d) > 0) rank.set(k, Number(v.dollar_vol_30d)) }
    const funds = ['SPY', 'QQQ', 'IWM', 'TQQQ', 'SQQQ', 'SOXL', 'SOXS', 'TLT', 'GLD', 'SLV', 'DIA', 'SMH', 'XLF', 'XLE', 'XLK', 'HYG', 'ARKK', 'IBIT', 'VOO', 'EEM'].filter((x) => main.has(x))
    const ranked = all.filter((x) => rank.has(x) && !funds.includes(x)).sort((x, y) => rank.get(y) - rank.get(x))
    const rest = all.filter((x) => !rank.has(x) && !funds.includes(x)).sort()
    queue = [...funds, ...ranked, ...rest].filter((x) => !used.has(x)).slice(0, INJECT ? 14 : SMOKE ?? undefined).map((sym) => ({ sym, held: true }))
    say(`   popular: ${main.size} in the main packs; ${ranked.length} ranked by dollar volume (first ${ranked.slice(0, 8).join(' ')}), ${funds.length} funds before them, ${rest.length} unranked after`)
    if (!ranked.length) say('   THE RANKING COULD NOT BE READ: the order after the funds is alphabetical')
  }
  say(`tickers: the device packs hold ${heldL.length}; ${usedBefore} used already; this run ${queue.length} (${queue.filter((p) => !p.held).length} the packs do not hold)`)
  if (opt['typed-only']) { const was = queue.length; queue = queue.filter((p) => typable(p.sym)); say(`   typed only: ${queue.length} of ${was} tickers can be typed`) }
  if (SYNC && SURFACES.includes('range') && BOX) {
    // THE RANGE PLAN (rig design 5): drawn once, before anything is timed, from THE RANGE UNIVERSE (a file of the rig) shuffled by
    // (seed, pair) alone; never from the build's packs, the ledger, this account's list as shown or this run's clock
    const src = shuffle([...RANGE_UNIVERSE], rng(planSeed(SEED, PAIR_N)))
    RANGE_PLAN = rangePlan(src, Math.ceil(MINUTES * 60 / BOX_SEC) + 1)
    const planned = new Set(RANGE_PLAN)
    queue = queue.filter((p) => !planned.has(p.sym))   // (the /charts stage never times a planned ticker)
    meta.rangePlan = { design: TURN_DESIGN, pair: PAIR_N, n: RANGE_PLAN.length, block: RANGE_BLOCK, hash: planHash(RANGE_PLAN), first: RANGE_PLAN.slice(0, 6), miss: 0, missWhy: {}, scrolled: 0 }
    say(`   range plan (design ${TURN_DESIGN}): ${RANGE_PLAN.length} tickers, ${RANGE_BLOCK} a box round, hash ${meta.rangePlan.hash} (first ${RANGE_PLAN.slice(0, 6).join(' ')})`)
  }
  universe = queue.map((p) => p.sym)
  if (!queue.length) { stopWhy = 'every ticker has been used (--fresh starts over)'; return }

  if (BOX) { await boxedRounds(); return }
  // ── round after round: each surface in turn. A smoke run gives each its share once, and /charts what is left
  const share = { ...(SMOKE == null ? { charts: Math.ceil(LIST_N * 4 / 3), range: 10, linked: 45, grid: 24, breadth: 40, terminal: 24, session: 60 }
    : Object.fromEntries(Object.entries({ charts: 0.45, range: 0.08, linked: 0.17, grid: 0.1, breadth: 0.12, terminal: 0.08, session: 1 }).map(([k, w]) => [k, Math.max(4, Math.min(Math.ceil(SMOKE * w), Math.ceil(LIST_N * 4 / 3)))]))), ...SHARE }
  if (Object.keys(SHARE).length) say(`   tickers per round: ${SURFACES.map((x) => `${x} ${share[x]}`).join(', ')}`)
  const failed = {}
  for (let round = 0; !stopping(); round++) {
    queue = queue.filter((p) => !used.has(p.sym))
    if (!queue.length) break
    let ran = 0
    const todo = (SMOKE != null && round > 0 ? [...new Set([...SURFACES.filter((x) => failed[x] > 0 && failed[x] < 3), SURFACES.includes('charts') ? 'charts' : SURFACES[0]])] : SURFACES)
    if (!todo.length) { stopWhy = 'the surfaces asked for are done'; break }
    for (const s of todo) {
      if (stopping() || (failed[s] || 0) >= 3) continue
      const before = recs.length
      try { say(`── ${s} (round ${round + 1}, ${queue.length} tickers left)`); stageNow = s; roundNow = round + 1; await STAGE[s](INJECT ? queue.length : share[s]); failed[s] = 0; notRun.delete(s) } catch (e) {
        failed[s] = (failed[s] || 0) + 1; say(`   SURFACE ${s} stopped: ${e.message}`); notRun.set(s, e.message)
      }
      ran += recs.length - before
      await ask('window.__sweep?__sweep.cleanup():0').catch(() => {})
      if (listId) { await dropList(listId).catch((e) => say(`   list not deleted: ${e.message}`)); listId = null; savePending() }
      if (app.exited()) throw new Error('the browser is gone')
    }
    if (INJECT) break
    if (!ran && todo.every((s) => (failed[s] || 0) >= 3)) throw new Error(`no surface ran: ${J(Object.fromEntries(notRun))}`)
    if (!ran) await sleep(20000)
  }
  if (!stopWhy) stopWhy = INJECT ? 'the injections are done' : 'the tickers are done'
}

// ── (--timebox) the boards by the clock: rounds of BOX_SEC s from one epoch (both sides of a pair hold it, --sync), each surface
// its window of each round. A stage takes about as many tickers as its window can use (BOX_TICKER_SEC: the fastest seen, a
// range-board ticker every ~10 s, a /charts switch every ~2.4 s) and gives back the rest; its walk stops at its window's end.
// (design 6) Counted on the WINDOW's length (to the run's end at most), never the time left when the stage began: two sides that
// both run the stage take the same tickers (design 5 took ceil(left / 2), and a stage begun a second later on one side took one
// fewer, so every later round of the pair drove different tickers on its two sides). Not a guarantee of one sequence: a side that
// skips a stage (under BOX_MIN_WINDOW_MS left, or 3 failures) reads another part of the queue from then on, the follower's
// unused tickers go back to the queue's tail, and its clicks draw rnd() out of step. verdict.py prints the matched typed share.
const BOX_TICKER_SEC = { charts: 2, range: 6 }, BOX_MIN_WINDOW_MS = 45000
async function boxedRounds() {
  holding = true   // (the wait for the other side is a wait for its packs: the hard stop gives it --main-wait)
  let met
  try {
    met = SYNC ? await meetPeers({ dir: SYNC, slot: SLOT, waitMs: num('sync-wait', num('main-wait', 25) + 5) * 60000, sleep, stop: () => stopping() })
      : { epoch: Date.now() + 5000, alone: true, why: 'no --sync', waitedMs: 0 }
  } finally { holding = false }
  T_END = met.epoch + MINUTES * 60000   // the timed minutes count from the epoch: both sides end together too
  meta.box = { roundSec: BOX_SEC, windows: BOX.map((p) => ({ s: p.s, sec: Math.round((p.to - p.from) * BOX_SEC) })), epoch: new Date(met.epoch).toISOString(), alone: met.alone, why: met.why ?? null, waitedSec: Math.round(met.waitedMs / 1000), stages: [] }
  say(`   time box: rounds of ${BOX_SEC} s (${meta.box.windows.map((w) => `${w.s} ${w.sec} s`).join(', ')}) from ${meta.box.epoch}${met.alone ? `, ALONE (${met.why})` : `, the other side's epoch too (waited ${meta.box.waitedSec} s for it)`}; the run ends ${new Date(T_END).toISOString()}`)
  const failed = {}
  const waitTill = async (t) => { while (!stopping() && Date.now() < t) await sleep(Math.min(1000, t - Date.now())) }
  await waitTill(met.epoch)
  while (!stopping()) {
    queue = queue.filter((p) => !used.has(p.sym))
    if (!queue.length) break
    if (BOX.every((p) => (failed[p.s] || 0) >= 3)) throw new Error(`no surface ran: ${J(Object.fromEntries(notRun))}`)
    const now = Date.now(), w = boxWindow(BOX, met.epoch, BOX_SEC * 1000, now), end = Math.min(w.end, T_END), left = end - now
    if (left < BOX_MIN_WINDOW_MS || (failed[w.s] || 0) >= 3) { await waitTill(end); continue }
    const before = recs.length
    STAGE_END = end
    try { say(`── ${w.s} (box round ${w.k + 1}, ${Math.round(left / 1000)} s of its window left, ${queue.length} tickers left)`); stageNow = w.s; roundNow = w.k + 1; windowNow = w.start; await STAGE[w.s](Math.min(320, Math.ceil((end - w.start) / 1000 / BOX_TICKER_SEC[w.s]))); failed[w.s] = 0; notRun.delete(w.s) } catch (e) {
      failed[w.s] = (failed[w.s] || 0) + 1; say(`   SURFACE ${w.s} stopped: ${e.message}`); notRun.set(w.s, e.message)
    } finally { STAGE_END = Infinity }
    meta.box.stages.push({ s: w.s, round: w.k + 1, from: Math.round((now - met.epoch) / 1000), to: Math.round((Date.now() - met.epoch) / 1000), rows: recs.length - before, failed: !!failed[w.s] })
    await ask('window.__sweep?__sweep.cleanup():0').catch(() => {})
    if (listId) { await dropList(listId).catch((e) => say(`   list not deleted: ${e.message}`)); listId = null; savePending() }
    if (app.exited()) throw new Error('the browser is gone')
    if (failed[w.s]) await sleep(5000)
    else if (recs.length === before) await waitTill(end)   // (no ticker it could take: the rest of its window waits)
  }
  if (!stopWhy) stopWhy = 'the tickers are done'
}


// a run that cannot stop by itself (a wait that never ends) is ended: the browser closed, the session signed out
// (the wait for the device packs has its own limit, --main-wait, and its time is added to the run's only when it ends)
let hardStopped = false, holding = false
setInterval(() => { if (hardStopped || Date.now() < T_END + 8 * 60000 + (holding ? num('main-wait', 25) * 60000 : 0)) return; hardStopped = true; say('HARD STOP: the run did not end 8 minutes after its limit'); const bye = () => process.exit(1); setTimeout(bye, 25000).unref(); (app ? app.close().catch(() => {}) : Promise.resolve()).then(bye) }, 5000).unref()

try { await main() } catch (e) { exitCode = 1; stopWhy = stopWhy || `error: ${String(e.message).split('\n')[0].slice(0, 200)}`; say(`run stopped: ${e.message}`) } finally {
  if (run) {
    try { await ask('window.__sweep?__sweep.cleanup():0', 8000) } catch { /* the page is gone */ }
    if (opt['pack-timeline']) await notePT('end')
    await noteInfo('device-info.json')
    if (CPU !== 1) { try { calib.end = await calibrate(); writeFileSync(join(OUT, 'calib.json'), J(calib)); say(`   CPU throttle at the end: the loop took ${calib.end} ms (x${(calib.end / calib.before).toFixed(2)} of unthrottled)`) } catch (e) { say(`   calibration at the end failed: ${e.message}`) } }
    try { await goBlank() } catch (e) { say(`   the app is still on screen while the board is put back: ${e.message}`) }
    if (clock.start !== undefined) await readClock('end')
    if (packReads.length) {   // again: the app may have taken in newer packs during the run
      try { const p = JSON.parse(await ask('__sweep.packSymbols()', 60000)); const had = Object.keys(packReads[0]).filter((k) => packReads[0][k]?.syms); notePacks(p, had.every((k) => p[k]?.syms)) } catch (e) { say(`   the packs could not be read again at the end: ${e.message}`) }
    }
    for (const k of [...touched]) { try { await restorePref(k) } catch (e) { say(`PREFERENCE ${k} NOT RESTORED: ${e.message}; the next run does it`); exitCode = 1 } }
    if (listId) { try { await dropList(listId); listId = null } catch (e) { say(`LIST NOT DELETED ${listId}: ${e.message}`); exitCode = 1 } }
    if (boardVersion != null) {
      try {
        let status = 'unchanged'
        for (let k = 0; k < 4; k++) { const h = await headVersion(); if (h === boardVersion) { status = 'unchanged'; break } status = (await post('/api/workspace/doc/restore', { version: boardVersion, base_version: h, board: 'charts' })).status; if (status !== 409) break; await sleep(1500) }
        say(`board restore: ${status}`); if (status === 200 || status === 'unchanged') boardVersion = null; else exitCode = 1
      } catch (e) { say(`BOARD NOT RESTORED to version ${boardVersion}: ${e.message}; the next run does it`); exitCode = 1 }
    }
    savePending()
  }
  if (app && lsWas && !opt['ls-keep']) { try { await ask(`(()=>{const w=${J(lsWas)};for(const k in w){if(w[k]==null)localStorage.removeItem(k);else localStorage.setItem(k,w[k])}return 1})()`, 8000); say('   page keys put back as found') } catch (e) { say(`   page keys not put back: ${e.message}`) } }
  // what this run was and what it asked of production (counts and names only), then the browser: close() SIGNS OUT first
  try { writeFileSync(join(OUT, 'rig-meta.json'), J({ run: stamp, tag: TAG, slot: SLOT, seed: SEED, minutes: MINUTES, build: DIST === 'live' ? 'live' : 'dist', tier: { cpuThrottle: CPU, deviceMemory: DEVMEM, cores: CORES }, headless: HEADLESS, chrome: meta.chrome ?? null, runner: { github: !!process.env.GITHUB_ACTIONS, cores: os.cpus().length, cpu: os.cpus()[0]?.model ?? null, memGB: Math.round(os.totalmem() / 1e9) }, packsWaitSec: meta.packsWaitSec, packsMissing: meta.packsMissing ?? null, packReopens: meta.packReopens ?? 0, packStall: meta.packStall ?? null, mainWaitSec: meta.mainWaitSec, calib, rows: recs.length, box: meta.box ?? null, turns: meta.turns ?? null, rangePlan: meta.rangePlan ?? null, bootCheck: meta.bootCheck ?? null, stopWhy, exitCode, served: net?.info.dist ?? null, isolation: net ? net.isoFacts() : null, load: net ? net.load() : null })) } catch (e) { say(`   rig-meta.json not written: ${e.message}`) }
  if (app) await app.close({ graceful: !!lsWas }).catch(() => {})
  say(writeSummary())
  say(`results ${resFile}\nfails   ${failFile}\ndeep    ${deepFile}`)
}
process.exit(exitCode)
