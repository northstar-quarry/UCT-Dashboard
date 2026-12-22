// The bars, the runner and the comparison behind the helper reference tests (`helperReferences.js` holds the references).
//
// A program evaluates every case's expressions on each bar and says the answers as JSON through `bar.alert` (each piece
// under its 512-character limit), so a list or an object is compared whole and every double arrives exactly. `undefined`,
// NaN and an infinity are spelled out: JSON would hide them as a missing key or a null.
// No imports from the lane here: `tests/test_script_helpers_reference.py` runs the same programs in the server's engine.

/** A seeded generator (mulberry32): the same numbers on every run and every machine. */
export function rng(seed) {
  let a = seed >>> 0
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

const DAY = 86400000
/** Weekdays at UTC midnight, from a Monday. */
export function dailyStamps(n, from = Date.UTC(2023, 9, 2)) {
  const out = []
  for (let ms = from; out.length < n; ms += DAY) { const wd = new Date(ms).getUTCDay(); if (wd > 0 && wd < 6) out.push(ms) }
  return out
}
/** 30-minute bars from 08:00 to 17:30 New York (pre-market and after hours included) over sessions either side of the
 *  2024-03-10 clock change. */
export function intradayStamps(sessions) {
  const out = []
  for (const day of dailyStamps(sessions, Date.UTC(2024, 1, 26))) {
    const summer = day >= Date.UTC(2024, 2, 10)
    for (let m = 480; m <= 1050; m += 30) out.push(day + (m + (summer ? 240 : 300)) * 60000)
  }
  return out
}

/** A random walk. `scale` is the price, `vol` one bar's move, `round` the tick prices land on (ties happen on a coarse one). */
export function walk(stamps, seed, { scale = 100, vol = 0.02, round = 0, volume = () => null } = {}) {
  const r = rng(seed); const q = (x) => (round ? Math.max(round, Math.round(x / round) * round) : x)
  let c = scale
  return stamps.map((ms, i) => {
    const o = q(c * (1 + (r() - 0.5) * vol)); c = q(o * (1 + (r() - 0.5) * 2 * vol))
    const h = q(Math.max(o, c) * (1 + r() * vol)), l = q(Math.min(o, c) * (1 - r() * vol))
    const own = volume(i, r)
    return { t: ms / 1000, o, h: Math.max(h, o, c), l: Math.min(l, o, c), c, v: own === null ? Math.round(1e5 + r() * 9e5) : own }
  })
}
const holes = (bars, at, fields = ['o', 'h', 'l', 'c', 'v']) => bars.map((b, i) => (at(i) ? { ...b, ...Object.fromEntries(fields.map((f) => [f, null])) } : b))

const N = 180
/** The awkward series, by name. */
export const SERIES = {
  'no bars': () => [],
  'one bar': () => walk(dailyStamps(1), 1),
  'three bars': () => walk(dailyStamps(3), 2),
  'thirteen bars': () => walk(dailyStamps(13), 3),
  'random 1': () => walk(dailyStamps(N), 11),
  'random 2': () => walk(dailyStamps(N), 12, { vol: 0.05 }),
  'whole-number prices with ties': () => walk(dailyStamps(N), 14, { scale: 20, vol: 0.09, round: 1 }),
  'constant price': () => dailyStamps(70).map((ms, i) => ({ t: ms / 1000, o: 100.1, h: 100.1, l: 100.1, c: 100.1, v: 1000 + ((i * 7) % 13) })),
  'constant, then moving, then constant': () => walk(dailyStamps(180), 15).map((b, i) => (i < 60 || i >= 120 ? { ...b, o: 33.3, h: 33.3, l: 33.3, c: 33.3 } : b)),
  'missing at the start': () => holes(walk(dailyStamps(120), 16), (i) => i < 7),
  'missing in the middle': () => holes(walk(dailyStamps(N), 17), (i) => i === 40 || (i >= 90 && i < 93) || i === 95 || (i >= 120 && i < 140)),
  'missing at the end': () => holes(walk(dailyStamps(120), 18), (i) => i >= 116),
  'one field missing': () => ['c', 'h', 'l', 'v', 'o'].reduce((b, f, k) => holes(b, (i) => i === 30 + 32 * k, [f]), walk(dailyStamps(N), 19)),
  'no volume at all': () => walk(dailyStamps(90), 20, { volume: () => 0 }),
  'volume 0 on some bars': () => walk(dailyStamps(N), 21, { volume: (i, r) => (r() < 0.3 || (i > 90 && i < 115) ? 0 : Math.round(1000 + 9000 * r())) }),
  'very large prices': () => walk(dailyStamps(N), 22, { scale: 7.5e7 }),
  'very small prices': () => walk(dailyStamps(N), 23, { scale: 3e-6 }),
  '30-minute bars with extended hours': () => walk(intradayStamps(12), 24, { vol: 0.006 }),
  'weekly bars': () => walk(Array.from({ length: 160 }, (_, i) => Date.UTC(2020, 0, 6) + 7 * i * DAY), 25, { vol: 0.05 }),
}

/** What every program sets first: a helper's output as a source ('x', null while it warms up), a series with holes ('g'),
 *  an event ('ev') and one that never fires ('never'). `referenceSeries` works the same four out in plain code. */
export const PRE = `bar.set('x', bar.ta.sma('close', 4)); bar.set('g', bar.index % 41 === 37 ? null : bar.close);
bar.set('ev', bar.close > bar.open && bar.index % 3 !== 0); bar.set('never', 0);`

/** What `compute` does: say {case: {field: value}} on every bar `when` is true on. */
const bodyOf = (cases, when, pre) => `${pre}
if (${when}) {
  var said = JSON.stringify({ ${cases.map((c) => `${JSON.stringify(c.id)}: { ${Object.entries(c.js).map(([k, e]) => `${JSON.stringify(k)}: ${e}`).join(', ')} }`).join(',\n')} }, function (k, v) { return v === undefined ? '~undefined' : typeof v === 'number' && !isFinite(v) ? '~' + v : v; });
  for (var p = 0; p < said.length; p += 500) bar.alert(said.slice(p, p + 500));
}
return { x: 1 };`
/** A program that says {case: {field: value}} on every bar `when` is true on. */
export const programOf = (cases, { when = 'true', pre = PRE, head = '' } = {}) => `indicator({ ${head}outputs: { x: { type: 'value' } }, compute(bar) {
${bodyOf(cases, when, pre)} } });`
/** The same as a pasted Deepvue program (the shape `script_server_lane.port_deepvue` writes), reading SPY on the chart's
 *  timeframe twice: 'spy' carries its last value over a bar it has none for, 'exact' does not. */
export const deepvueProgramOf = (cases, { when = 'true' } = {}) => `var __dvH = { name: "R", pane: "own", timeframes: [], symbols: ["SPY"], reqs: { spy: { tf: "", sym: "SPY" }, exact: { tf: "", sym: "SPY", gaps: "none" } } };
globalThis.__dvDef = { name: 'R', panel: 'separate', params: {}, resolve() { return { spy: { symbol: 'SPY' }, exact: { symbol: 'SPY', gaps: 'none' } }; },
outputs: { x: { type: 'line' } }, compute(bar) {
${bodyOf(cases, when, '')} } };
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));`
/** SPY's own bars beside a chart's: another walk, with none on some of them. */
export const spyBeside = (bars) => walk(bars.map((b) => b.t * 1000), 77, { scale: 400 }).map((b, i) => (i < 2 || i % 11 === 6 || (i > 50 && i < 58) ? { ...b, o: null, h: null, l: null, c: null, v: null } : b))

// ── a higher timeframe beside a chart, for the helpers that read one (`bar.ta.divergence`'s tf)
const isoOf = (ms) => new Date(ms).toISOString().slice(0, 10)
/** A bar's New York day, and whether the bar is in the regular session (a daily bar is), in plain code. */
export function dayOfBar(ms, daily) {
  if (daily) return { day: isoOf(ms), regular: true }
  const summer = ms >= Date.UTC(2024, 2, 10, 7) && ms < Date.UTC(2024, 10, 3, 6), ny = new Date(ms - (summer ? 4 : 5) * 3600000), m = ny.getUTCHours() * 60 + ny.getUTCMinutes()
  return { day: ny.toISOString().slice(0, 10), regular: m >= 570 && m < 960 }
}
/** The first day of the period a day is in, as text: itself, its Monday, or the 1st. */
export function periodStart(tf, day) {
  if (tf === 'D') return day
  if (tf === 'M') return `${day.slice(0, 7)}-01`
  const ms = Date.parse(day); return isoOf(ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY)
}
/** The finished periods of `tf` beside a chart, oldest first: another walk, from 14 periods before the chart to its last, so
 *  a value read a period early or late is another number. Some have no volume, one has no close (the
 *  host does not hold it). */
export function periodsBeside(bars, tf, daily) {
  const starts = [...new Set(bars.map((b) => periodStart(tf, dayOfBar(b.t * 1000, daily).day)))]
  if (!starts.length) return []
  const first = Date.parse(starts[0]), before = []
  for (let ms = first - DAY; before.length < 14; ms -= DAY) { const d = periodStart(tf, isoOf(ms)), wd = new Date(ms).getUTCDay(); if (wd > 0 && wd < 6 && before[0] !== d && d !== starts[0]) before.unshift(d) }
  const rows = walk([...before, ...starts].map((d) => Date.parse(d)), 78, { vol: 0.05 })
  return rows.map((r, i) => ({ day: isoOf(r.t * 1000), ...r, ...(i % 9 === 4 ? { v: null } : {}), ...(i === 21 ? { c: null } : {}) }))
}
/** The chart without the bars of every 6th period: periods the host holds and the chart does not. */
const without = (bars, tf, daily) => { const of = (b) => periodStart(tf, dayOfBar(b.t * 1000, daily).day), all = [...new Set(bars.map(of))]; return bars.filter((b) => all.indexOf(of(b)) % 6 !== 4) }
/** The host's answers to a run that declares `tf`: each bar the last period BEFORE its own, k more back. */
export function readsBeside(bars, tf, rows, daily) {
  const at = bars.map((b) => { const own = periodStart(tf, dayOfBar(b.t * 1000, daily).day); let j = -1; rows.forEach((r, q) => { if (r.day < own) j = q }); return j })
  const F = { open: 'o', high: 'h', low: 'l', close: 'c', volume: 'v' }
  return { symbols: [], timeframes: [tf], read: (key) => {
    const [, , field, back] = key.split('|')
    if (back === 'raw') return { v: rows.map((r) => (field === 'time' ? r.t * 1000 : r[F[field]])) }
    return { v: at.map((j) => { const r = rows[j - Number(back || 0)]; return !r ? null : field === 'time' ? r.t * 1000 : r[F[field]] }) } } }
}
/** Charts with a higher timeframe: {name: {tf, daily, bars}}, and `held`, the bars the host's periods come from where the chart lacks some. */
export const HIGHER_SERIES = {
  'days on 30-minute bars with extended hours': () => ({ tf: 'D', daily: false, bars: walk(intradayStamps(70), 41, { vol: 0.006 }) }),
  'days on 30-minute bars, some missing from the chart': () => { const held = walk(intradayStamps(110), 42, { vol: 0.006 }); return { tf: 'D', daily: false, bars: without(held, 'D', false), held } },
  'days on 30-minute bars with holes': () => ({ tf: 'D', daily: false, bars: holes(walk(intradayStamps(60), 43, { vol: 0.006, round: 0.5 }), (i) => i % 13 === 5) }),
  'weeks on daily bars': () => ({ tf: 'W', daily: true, bars: walk(dailyStamps(320), 44) }),
  'months on daily bars': () => ({ tf: 'M', daily: true, bars: walk(dailyStamps(1500), 46) }),
}
export const higherOf = (name) => { const s = HIGHER_SERIES[name](), rows = periodsBeside(s.held || s.bars, s.tf, s.daily); return { ...s, rows, reads: readsBeside(s.bars, s.tf, rows, s.daily) } }
/** What such a program sets first: the timeframe's volume and close as oscillators ('hx', with holes, and 'hc'). */
export const higherPre = (tf) => `bar.set('hx', bar.tf('${tf}', 'volume')); bar.set('hc', bar.tf('${tf}', 'close'));`
export const higherProgramOf = (cases, tf, opts = {}) => programOf(cases(tf), { head: `timeframes: ['${tf}'], `, pre: higherPre(tf), ...opts })
/** The answers by bar, off a run's `alerts`. */
export const saidOf = (alerts) => Object.fromEntries(Object.entries(alerts).map(([i, parts]) => [i, JSON.parse(parts.join(''))]))

/** Where `got` differs from `want`, as a path and both values; null when equal. Numbers may differ by 1 part in 1e9, or by
 *  `abs` where the value itself is a small difference of large ones. */
export function differs(got, want, abs = 0, path = '') {
  if (want === undefined) return `${path}: the reference is undefined`
  if (typeof want === 'number' && typeof got === 'number') {
    return Math.abs(got - want) <= Math.max(abs, 1e-9 * Math.max(Math.abs(got), Math.abs(want))) ? null : `${path}: got ${got}, reference ${want}`
  }
  if (want !== null && typeof want === 'object' && got !== null && typeof got === 'object') {
    const keys = [...new Set([...Object.keys(want), ...Object.keys(got)])]
    for (const k of keys) {
      if (!(k in want) || !(k in got)) return `${path}.${k}: only in ${k in want ? 'the reference' : 'the answer'}`
      const d = differs(got[k], want[k], abs, `${path}.${k}`); if (d) return d
    }
    return null
  }
  return got === want ? null : `${path}: got ${JSON.stringify(got)}, reference ${JSON.stringify(want)}`
}

/** Every place `said` (by bar) leaves the reference, as "helper(arguments): how many bars, the first one"; [] when none. */
export function mismatches(said, cases, S) {
  const out = []
  for (const c of cases) {
    const ref = c.ref(S), abs = c.abs ? c.abs(S) : 0
    for (const k of Object.keys(ref)) {
      const bad = Object.keys(said).map((i) => [i, differs(said[i][c.id][k], ref[k][i], abs)]).filter(([, d]) => d)
      if (bad.length) out.push(`${c.id}(${k}) on ${bad.length} of ${Object.keys(said).length} bars, first bar ${bad[0][0]}${bad[0][1]}`)
    }
  }
  return out
}
