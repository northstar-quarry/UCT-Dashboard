// ⭐⭐⭐ START-TAINT parts 3, 4 and 6 (2026-12-12, `docs/pine/START-TAINT.md`): A RUN FROM THE BARS THE CHART HAS, DRAWN WHERE ITS
// START CANNOT MATTER. Every script here runs over the same 5-minute bars from several different first bars. The rule is one
// sentence: a bar drawn from a later start is drawn from every earlier one, with the same value. ⛔ And each has bars it must
// NOT draw, or the rule could be kept by drawing nothing. Synthetic scripts and bars.
import { describe, expect, it } from 'vitest'
import { columnTagBars } from '../taintColumns.js'
import { cappedLists } from '../taintLists.js'
import { plotStripNoticesOf } from '../../binder.js'
import { computeRuntimeColumns, HISTORY_START_REFUSAL, RUNTIME_START_TAINTED_GUARD, runtimeWarmupOf, setStartTaintEnabled } from '../runtimeColumns.js'
import { RUNTIME_OBJECTS_KEY } from '../runtimeObjects.js'
import { OP } from '../program.js'

const DAY = 78
/** 30 regular sessions of 5-minute bars, with prices no two sessions share and an unpredictable volume. */
const BARS = (() => {
  const out = []
  for (let d = 0, day = Date.UTC(2026, 5, 1); d < 30; day += 86400000) {
    if (new Date(day).getUTCDay() % 6 === 0) continue
    for (let i = 0; i < DAY; i += 1) {
      const c = 500 + 9 * Math.sin(d * 1.7 + i / 11) + ((d * 7919 + i * 104729) % 97) / 31
      out.push({ t: day / 1000 + 13.5 * 3600 + i * 300, o: c - 0.3, h: c + 1 + (i % 5) / 7, l: c - 1 - (i % 3) / 9, c, v: 1000 + ((d * 31 + i * 7907) % 503) })
    }
    d += 1
  }
  return out
})()
const CTX = { tf: '5', newestBarIsForming: false, symbol: { ticker: 'SPY', exchange: 'AMEX' }, historyFromListing: false }
const HEAD = '//@version=5\nindicator("t", overlay=true)\n'
const RESET = 'newDay = dayofmonth != dayofmonth[1]\n'
const run = (body, from, plots = 1) => computeRuntimeColumns({ id: 'u_t', meta: { runtimeHistory: 'listing' },
  compute: { kind: 'runtime', fn: 'x', rev: 1, source: HEAD + body, outputs: Object.fromEntries(Array.from({ length: plots }, (_, k) => [`p${k}`, k])) },
  plots: [] }, BARS.slice(from), CTX)
const STARTS = [11 * DAY + 40, 11 * DAY, 7 * DAY + 13, 0]
/** Runs `body` from each start; every bar drawn from a later one must be drawn from every earlier one, the same. */
function agree(body, plots = 1) {
  const runs = STARTS.map((s) => [s, run(body, s, plots)])
  const drawn = runs.map(() => 0)
  for (let k = 0; k < plots; k += 1) {
    for (let a = 0; a < runs.length; a += 1) {
      const [sa, ca] = runs[a]
      for (let i = sa; i < BARS.length; i += 1) {
        const v = ca[`p${k}`][i - sa]
        if (Number.isNaN(v)) continue
        drawn[a] += 1
        for (let b = a + 1; b < runs.length; b += 1) expect(Object.is(runs[b][1][`p${k}`][i - runs[b][0]], v), `p${k} bar ${i}: from ${sa} ${v}, from ${runs[b][0]} ${runs[b][1][`p${k}`][i - runs[b][0]]}`).toBe(true)
      }
    }
  }
  return { drawn, runs }
}
const firstDrawn = (c) => c.p0.findIndex((v) => !Number.isNaN(v))

/** name: [script, plots, the first bar drawn when the chart starts at a session's first bar] */
const SERVED = {
  'a session\'s high so far': [`${RESET}var float hi = na\nhi := newDay ? high : math.max(hi, high)\nplot(hi)`, 1, DAY],
  'an opening range, held to the close': [`${RESET}var float hi = na\nvar int at = na\nif newDay\n    at := time\n    hi := high\nelse if time - at < 900000\n    hi := math.max(hi, high)\nplot(hi)`, 1, DAY],
  'a first hour, by a loop over the bars since': [`${RESET}n = ta.barssince(newDay)\nint from = na\nfrom := n\nfloat hi = na\nif from >= 11\n    for i = from - 11 to from\n        hi := na(hi) ? high[i] : math.max(hi, high[i])\nplot(hi)`, 1, DAY + 11],
  'the day before\'s busiest price, from a list made each day': [`${RESET}var float poc = na\nif newDay and bar_index - ta.valuewhen(newDay, bar_index, 1) == 78\n    v = array.new_float(20, 0.0)\n    for i = 1 to 78\n        r = int(math.max(0, math.min(19, close[i] - 490)))\n        array.set(v, r, array.get(v, r) + volume[i])\n    poc := array.indexof(v, array.max(v)) + 490\nplot(poc)`, 1, null],
  'a list emptied each morning': [`${RESET}var a = array.new_float(0)\nif newDay\n    array.clear(a)\narray.push(a, close)\nplot(array.avg(a))\nplot(array.size(a))`, 2, DAY],
  'the average range of the last 3 sessions': [`${RESET}var float hi = na\nvar float lo = na\nvar rs = array.new_float(0)\nif newDay\n    if not na(hi)\n        array.push(rs, hi - lo)\n        if array.size(rs) > 3\n            array.shift(rs)\n    hi := high\n    lo := low\nelse\n    hi := math.max(hi, high)\n    lo := math.min(lo, low)\nplot(array.size(rs) > 0 ? array.avg(rs) : na)`, 1, 4 * DAY],
  '…beside another list, filled and thrown away each morning': [`${RESET}var rs = array.new_float(0)\nif newDay\n    v = array.new_float(4, 0.0)\n    for i = 1 to 8\n        array.set(v, i % 4, array.get(v, i % 4) + close[i])\n    array.push(rs, array.max(v))\n    if array.size(rs) > 3\n        array.shift(rs)\nplot(array.size(rs) > 0 ? array.avg(rs) : na)`, 1, 3 * DAY],
  '…written as a function': [`${RESET}f(src, n) =>\n    var a = array.new_float(0)\n    if newDay\n        array.push(a, src)\n        if array.size(a) > n\n            array.shift(a)\n    array.size(a) > 0 ? array.avg(a) : na\nplot(f(close, 3))`, 1, 3 * DAY],
  'a window over a value worked out in the run': [`x = close > open ? high : low\ny = x + nz(volume) * 0\nplot(ta.sma(y, 20))\nplot(ta.highest(y, 20))`, 2, 20],
  'a window over a value the run carries': [`${RESET}var float q = na\nq := newDay ? close : math.max(q, close)\nplot(ta.sma(q, 20))\nplot(ta.highest(q - low, 20))`, 2, DAY + 19],
  'a value kept from the last event but one': [`${RESET}x = high + 0\nplot(ta.valuewhen(newDay, x, 1))`, 1, 2 * DAY],
}
/** Carries something from before the chart: refused, or blank for ever. */
const REFUSED = {
  'a total since the listing': 'var float s = 0.0\ns := s + volume\nplot(s)',
  'an average that never quite forgets': 'x = close + 0\ny = nz(x)\nplot(ta.ema(y, 10))',
  'a decaying average of a value the run carries': `${RESET}var float q = na\nq := newDay ? close : math.max(q, close)\nplot(ta.ema(q, 10))`,
  'a list that only grows': 'var a = array.new_float(0)\nif close > open\n    array.push(a, close)\nplot(array.avg(a))',
  'a list cut to 5, and written another way too': 'var a = array.new_float(0)\nif close > open\n    array.push(a, close)\n    if array.size(a) > 5\n        array.shift(a)\nif volume < 0\n    array.unshift(a, 1.0)\nplot(array.avg(a))',
  'a list cut to 5, and written under its other name': 'var a = array.new_float(0)\nif close > open\n    array.push(a, close)\n    if array.size(a) > 5\n        array.shift(a)\nb = a\nif volume < 0\n    array.set(b, 0, 1.0)\nplot(array.avg(a))',
  'a list cut to a length that changes': 'var a = array.new_float(0)\nm = hour < 12 ? 4 : 5\nif close > open\n    array.push(a, close)\n    if array.size(a) > m\n        array.shift(a)\nplot(array.avg(a))',
  'a list written under a test that is not known': `${RESET}var a = array.new_float(0)\nvar float s = 0.0\ns := s + volume\nif newDay\n    array.clear(a)\narray.push(a, close)\nif s > 900000\n    array.set(a, 0, 1.0)\nplot(array.avg(a))`,
  'a value set by a run of its own history': 'var bool on = false\nif not on and close > 505\n    on := true\nplot(on ? 1 : 0)',
}

describe('⭐⭐⭐ what the chart\'s own bars settle is drawn, the same from every start', () => {
  it.each(Object.entries(SERVED))('%s', (_name, [body, plots, first]) => {
    const { drawn, runs } = agree(body, plots)
    for (const d of drawn) expect(d).toBeGreaterThan(DAY)
    if (first !== null) expect(firstDrawn(runs[1][1]), 'the first bar it can know').toBe(first)
    expect(runtimeWarmupOf(runs[1][1])).toMatchObject({ startFree: RUNTIME_START_TAINTED_GUARD })
  })
  it('⛔ a chart that starts in the middle of a session waits for the next one', () => {
    const c = run(SERVED['a session\'s high so far'][0], 11 * DAY + 40)
    expect(firstDrawn(c)).toBe(DAY - 40)
  })
})

describe('⛔ what only the listing settles is refused by name, as before', () => {
  it.each(Object.entries(REFUSED))('%s', (_name, body) => {
    expect(() => run(body, STARTS[1])).toThrow(HISTORY_START_REFUSAL.slice(0, 60))
  })
  it('beside a plot that is settled, it is blank and the other is drawn', () => {
    const c = run(`${RESET}var float s = 0.0\ns := s + volume\nvar float hi = na\nhi := newDay ? high : math.max(hi, high)\nplot(hi)\nplot(s)`, STARTS[1], 2)
    expect(c.p0.filter((v) => !Number.isNaN(v)).length).toBeGreaterThan(17 * DAY)
    expect(c.p1.every(Number.isNaN)).toBe(true)
  })
  it('CONTROL: with the switch off every one of them is refused', () => {
    setStartTaintEnabled(false)
    try { for (const [body] of Object.values(SERVED)) expect(() => run(body, STARTS[1])).toThrow(/first bar/) } finally { setStartTaintEnabled(true) }
  })
})

describe('the member is told from which day the values count', () => {
  const of = (body, plots) => {
    const n = plots.length
    const cols = computeRuntimeColumns({ id: 'u_t', meta: { runtimeHistory: 'listing' }, plots: plots.map((label, k) => ({ key: `p${k}`, label })),
      compute: { kind: 'runtime', fn: 'x', rev: 1, source: HEAD + body, outputs: Object.fromEntries(Array.from({ length: n }, (_, k) => [`p${k}`, k])) } }, BARS.slice(STARTS[1]), CTX)
    return plotStripNoticesOf(null, {}, cols)
  }
  it('one day, in New York\'s calendar, on the chart\'s own strip', () => {
    // the chart starts on Tue Jun 16, 2026: the first session that starts on it is the next day's
    expect(of(SERVED['a session\'s high so far'][0], ['High'])).toEqual([{ code: RUNTIME_START_TAINTED_GUARD,
      reason: 'Its values count from Jun 17, 2026 on this chart. Before that they depend on bars this chart hasn’t loaded, so they are left blank.' }])
  })
  it('two lines known from different days, and one that never is', () => {
    const [n] = of(`${RESET}var float s = 0.0\ns := s + volume\nvar float hi = na\nhi := newDay ? high : math.max(hi, high)\nplot(hi)\nplot(ta.valuewhen(newDay, high + 0, 2))\nplot(s)`, ['High', 'Three days back', 'Volume since listing'])
    expect(n.reason).toMatch(/^Its lines start between Jun 17, 2026 and Jun 19, 2026 on this chart\. /)
    expect(n.reason).toMatch(/Not drawn here: `Volume since listing`, which needs the symbol’s first bar\.$/)
  })
  it('a run from the listing says nothing', () => { expect(plotStripNoticesOf(null, {}, {})).toEqual([]) })
})

describe('a script\'s drawings', () => {
  it('are withheld by name beside its lines', () => {
    const c = computeRuntimeColumns({ id: 'u_t', meta: { runtimeHistory: 'listing' }, plots: [], compute: { kind: 'runtime', fn: 'x', rev: 1, objects: true, outputs: { p0: 0 },
      source: `${HEAD}${RESET}var float hi = na\nhi := newDay ? high : math.max(hi, high)\nif newDay\n    label.new(bar_index, high, "x")\nplot(hi)` } }, BARS.slice(STARTS[1]), CTX)
    expect(c.p0.filter((v) => !Number.isNaN(v)).length).toBeGreaterThan(17 * DAY)
    expect(c[RUNTIME_OBJECTS_KEY]).toMatchObject({ status: 'WITHHELD', guard: RUNTIME_START_TAINTED_GUARD, live: [] })
  })
})

describe('one column, bar by bar', () => {
  const N = 12
  const num = (value) => ({ type: 'num', value })
  const s = (name) => ({ type: 'series', name })
  const call = (name, ...args) => ({ type: 'call', name, args })
  const op = (name, ...args) => ({ type: 'op', name, args })
  const VALUES = { hole: Float64Array.from({ length: N }, (_, i) => (i === 6 ? NaN : i)), event: Float64Array.from({ length: N }, (_, i) => (i % 4 === 3 ? 1 : 0)) }
  const tags = (tree) => Array.from(columnTagBars(tree, { n: N, days: Array.from({ length: N }, (_, i) => Math.floor(i / 5)),
    valuesOf: (t) => (t.type === 'op' && t.name === '>' ? VALUES.event : t.type === 'op' && t.name === '/' ? VALUES.hole : new Float64Array(N).fill(1)),
    lookbackOf: (t) => (t.args[1] ? t.args[1].value - 1 : 1) }), (t) => 'COT'[t]).join('')
  const EVENT = op('>', s('close'), s('open'))          // true on bars 3, 7 and 11
  const HOLE = op('/', s('close'), s('open'))            // a number but for bar 6
  it.each([
    ['a price', s('close'), 'CCCCCCCCCCCC'],
    ['a count of bars', s('barindex'), 'OOOOOOOOOOOO'],
    ['…and the difference of two', op('-', s('barindex'), { type: 'offset', value: 3, args: [s('barindex')] }), 'TTTCCCCCCCCC'],
    ['the first bar', s('isfirst'), 'TCCCCCCCCCCC'],
    ['a day\'s open', s('dayopentime'), 'TTTTTCCCCCCC'],
    ['the close 2 bars ago', { type: 'offset', value: 2, args: [s('close')] }, 'TTCCCCCCCCCC'],
    ['a 4-bar high', call('highest', s('close'), num(4)), 'TTTCCCCCCCCC'],
    ['…over a hole', call('highest', HOLE, num(4)), 'TTTCCCTTTTCC'],
    ['an average that decays', call('ema', s('close'), num(4)), 'TTTTTTTTTTTT'],
    ['a value kept from an event', call('valuewhenOccurrence', EVENT, s('high'), num(0)), 'TTTCCCCCCCCC'],
    ['…from the one before', call('valuewhenOccurrence', EVENT, s('high'), num(1)), 'TTTTTTTCCCCC'],
    ['a total since an event', call('cumSince', s('volume'), EVENT), 'TTTCCCCCCCCC'],
    ['a name nobody classified', call('somethingNew', s('close')), 'TTTTTTTTTTTT'],
  ])('%s', (_n, tree, want) => { expect(tags(tree)).toBe(want) })
})

describe('a list of the last n, read off the program', () => {
  const ops = [{ fn: 'array.push' }, { fn: 'array.size' }, { fn: 'array.shift' }, { fn: 'array.clear' }]
  const code = (extra = [], n = [OP.READ_COLUMN, 0, 0]) => Int32Array.from([[OP.LOAD_PERSIST, 0, 0], [OP.READ_SERIES, 3, 0], [OP.ARRAY, 0, 2], [OP.LOAD_PERSIST, 0, 0],
    [OP.ARRAY, 1, 1], n, [OP.GT, 0, 0], [OP.JUMP_IF_FALSE, 11, 0], [OP.LOAD_PERSIST, 0, 0], [OP.ARRAY, 2, 1], [OP.DROP, 1, 0], ...extra, [OP.STORE_PERSIST, 0, 0], [OP.HALT, 0, 0]].flat())
  const lists = (c, consts = [true]) => [...cappedLists({ code: c, arrayOps: ops }, consts).keys()]
  it('is found by its test', () => { expect(lists(code())).toEqual([7]) })
  it('⛔ not when n can change', () => { expect(lists(code(), [false])).toEqual([]); expect(lists(code([], [OP.LOAD_LOCAL, 0, 0]))).toEqual([]) })
  it('⛔ not beside any other write', () => { expect(lists(code([[OP.LOAD_PERSIST, 0, 0], [OP.ARRAY, 3, 1]]))).toEqual([]) })
  it('⛔ not when the slot is given another list', () => { expect(lists(code([[OP.STORE_PERSIST, 0, 0]]))).toEqual([]) })
})
