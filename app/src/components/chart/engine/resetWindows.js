// app/src/components/chart/engine/resetWindows.js
//
// ─── ⭐⭐ "THIS RUNNING VALUE DOES NOT REACH THE POINT IT COUNTS FROM" (2026-12-12, canary session_seasonal-006) ─────────
//
// `accum(start, event ? start : self + x, 900)` reads like "the total since the event", and is that only while the event
// lies inside its 900 bars. A year-to-date total on a 5-minute chart was a rolling total of the last five sessions, drawn
// under the name the member asked for. The engine computes what the formula says, so nothing was refused: this module says
// on which bars what is drawn is NOT the value counted from the last restart, by computing that value too
// (`interpret.js`, `opts.sinceReset`) and comparing. ⛔ It changes no value and withholds nothing.
//
// ONE DETECTOR. The chart's strip (`astColumns.chartClockReport`) and the door's self-check (`doorVerifyEntry`) read the
// same rows: `{output, window, barsShort, barsShown, restarts, event}`
//   barsShown  bars where the output has a value
//   barsShort  those where a restart exists on the loaded bars, further back than the window, and the running value drawn
//              differs from the one counted from it (a high that falls inside the window is right, and is not counted)
//   restarts   how many times the event happens on the loaded bars. 0: the value never starts where it says it does, and
//              what it should be is not known from these bars, so `barsShort` stays 0
//   event      the event in plain words, where this knows them, else null
// ⛔ FORMULA DOCUMENTS ONLY (`astColumns.js`): a Pine translation's windows are chosen and withheld by its own rules
// (`varOriginMask`). ⛔ A running value inside another timeframe's or symbol's read is not looked at: it runs on other bars.
import { interpret, resettingArm } from './ast/interpret.js'

const OTHER_BARS = new Set(['tf', 'tf_live', 'tf_merge', 'sym', 'ltf'])
const kidsOf = (n) => (n && Array.isArray(n.args) ? n.args : [])
const some = (n, f, d = 0) => !!n && typeof n === 'object' && d < 200 && (f(n) || kidsOf(n).some((k) => some(k, f, d + 1)))
const readsSelf = (n) => some(n, (x) => x.type === 'series' && x.name === 'self')
const holdsRunning = (n) => some(n, (x) => x.type === 'call' && /^accum[234]?$/.test(String(x.name)))

/** The running values of this tree that start afresh on an event, each once. */
export function resettingValuesOf(tree) {
  const out = []
  const seen = new Set()
  const stack = [tree]
  while (stack.length) {
    const n = stack.pop()
    if (!n || typeof n !== 'object' || seen.has(n) || OTHER_BARS.has(n.type)) continue
    seen.add(n)
    if (n.type === 'call' && n.name === 'accum' && kidsOf(n).length === 3 && n.args[2] && n.args[2].type === 'num'
      && resettingArm(n.args[1], readsSelf) && !n.args.some(holdsRunning)) out.push(n)
    for (const k of kidsOf(n)) stack.push(k)
  }
  return out
}

const CALENDAR = Object.freeze({ year: 'the start of the year', month: 'the start of the month' })
/** The event in plain words (`year != year[1]`, either way round), or null. */
export function eventWords(test) {
  if (!test || test.type !== 'op' || test.name !== '!=' || kidsOf(test).length !== 2) return null
  const [now, before] = test.args[0] && test.args[0].type === 'offset' ? [test.args[1], test.args[0]] : test.args
  const was = kidsOf(before)[0]
  if (!now || now.type !== 'series' || before.type !== 'offset' || before.value !== 1 || !was || was.type !== 'series' || was.name !== now.name) return null
  return Object.hasOwn(CALENDAR, now.name) ? CALENDAR[now.name] : null
}

const differs = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) > 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))

/** This output's row (its worst running value), or null when it holds none or every bar reaches its restart. */
export function resetWindowOf(output, tree, drawn, bars, { inputs, budget, scalars, opts }) {
  const values = resettingValuesOf(tree)
  if (!values.length || !drawn) return null
  const n = Array.isArray(bars) ? bars.length : 0
  let barsShown = 0
  for (let i = 0; i < n; i += 1) if (Number.isFinite(drawn[i])) barsShown += 1
  if (!barsShown) return null
  const quiet = { ...opts, chartClockSink: undefined, withheldBarsSink: undefined, stepSink: undefined }
  let worst = null
  for (const node of values) {
    const window = node.args[2].value
    const arm = resettingArm(node.args[1], readsSelf)
    const test = interpret(node.args[1].args[0], bars, inputs, budget, scalars, quiet)
    const value = node === tree ? drawn : interpret(node, bars, inputs, budget, scalars, quiet)
    const since = interpret(node, bars, inputs, budget, scalars, { ...quiet, crossMemo: undefined, sinceReset: true })
    let restarts = 0
    let barsShort = 0
    for (let i = 0; i < n; i += 1) {
      if (Number.isFinite(test[i]) && (test[i] !== 0) === (arm === 1)) restarts += 1
      // (`since` is unknown before the first restart, and the same number wherever the window reaches its restart)
      if (Number.isFinite(drawn[i]) && differs(value[i], since[i])) barsShort += 1
    }
    if (restarts > 0 && barsShort === 0) continue
    const row = { output, window, barsShort, barsShown, restarts, event: eventWords(node.args[1].args[0]) }
    if (!worst || (worst.restarts > 0 && (row.restarts === 0 || row.barsShort > worst.barsShort))) worst = row
  }
  return worst
}

export const RESET_WINDOW_SHORT = 'running-value:window-short'
export const RESET_WINDOW_NEVER = 'running-value:no-restart-here'
const count = (x) => String(x).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
/** What the member reads on the chart's strip for a row. */
export function resetWindowNote(row) {
  const point = row.event || 'the point it is meant to count from'
  if (row.restarts === 0) {
    return { code: RESET_WINDOW_NEVER, reason: `A running value here looks back only ${count(row.window)} bars, and this chart's `
      + `bars don't go back to ${point}. So it covers just the last ${count(row.window)} bars, not everything since then.` }
  }
  return { code: RESET_WINDOW_SHORT, reason: `A running value here looks back only ${count(row.window)} bars. On `
    + `${count(row.barsShort)} of the ${count(row.barsShown)} bars drawn, that doesn't reach back to ${point}, so it leaves out `
    + 'what came before.' }
}
