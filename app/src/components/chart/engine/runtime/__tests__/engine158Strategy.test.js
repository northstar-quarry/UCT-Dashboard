// ⭐⭐⭐ ENGINE 158 — STRATEGIES AS TRADINGVIEW RUNS THEM (hist-check-691 to -851, NYSE:RDDT 1D from its listing, read 2026-12-25 and -26).
// Each capture is graded here whole: every plot, every one of its 694 bars, against what TradingView drew. (`strategyGrading.test.js` grades the same
// captures by TradingView's own report: trades, fills and figures.) What each group measured is said in `docs/pine/strategy-broker-spec.md`, "Engine 158".
import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'

const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const FACTS = { mintick: 0.01, pointvalue: 1, mincontract: 1 }
const NOW = 1798090000000
const run = (source, bars, opts = {}) => {
  const b = buildRuntimeIr(source, { strategyBroker: true, bars, inputs: {}, tf: 'D', basePeriod: 'D', objectsInRun: true, pane: true, historyFromListing: true,
    newestBarIsForming: false, symbol: { ticker: 'RDDT', exchange: 'NYSE' }, realtimeLedger: true, now: NOW, interpretOpts: { tf: 'D', now: NOW } })
  if (!b.ok) throw new Error(`${b.refusal.guard}: ${b.refusal.message}`)
  const p = lowerIrProgram(b.ir, { historyFromListing: true })
  return execute(p, { bars: bars.length, series: ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars, (x) => x[k])), columns: p.columns, confirmed: true,
    barTimes: bars.map((x) => x.t), historyFromListing: true, historyWindowBars: 5000, brokerHistory: { fromListing: true, start: 0 }, pointvalue: 1, minContract: 1,
    mintick: 0.01, brokerSymbol: FACTS, brokerFacts: FACTS }, undefined, { now: NOW, ...opts })
}
const none = (x) => x === null || x === undefined || Number.isNaN(x)
const same = (a, b) => (none(a) || none(b) ? none(a) && none(b) : Math.abs(a - b) <= 1e-7 * Math.max(1, Math.abs(b)))

const GROUPS = [
  ['the limits of strategy.risk', [692, 693, 694, 695, 698, 699, 700, 701, 702, 703, 704, 705, 706, 707, 708, 796, 797, 819, 820, 858, 859, 881]],
  ['a waiting entry has the size and the funds of its call', [709, 710, 711, 712, 713, 714, 715, 716, 723, 724, 729, 730, 731, 734, 735, 736, 739, 740, 741, 743, 828, 831, 853, 856]],
  ['the pyramiding limit is asked at the call', [717, 718, 719, 721, 722]],
  ['several orders at one open', [720, 725, 726, 727, 728, 777, 779, 781, 782, 798, 802, 808, 811, 814, 815, 816, 817, 818, 821, 822, 823, 824, 825, 854, 882, 883]],
  ['two market entries of one bar, their sizes together', [737, 738, 744, 765]],
  ['fees, slippage and cash in a size', [747, 748, 749, 750, 751, 752, 754, 755, 756, 757, 758, 759, 760, 761, 762, 774, 775, 852, 873, 874, 880]],
  ['margin calls, at any margin, over several trades, beside exits', [732, 733, 745, 763, 764, 766, 767, 768, 799, 801, 857]],
  ['exits: blanks, parts, one id for two entries, a stop beside a trail', [746, 753, 771, 772, 773, 776, 778, 783, 788, 789, 793, 800, 810, 812, 826, 827, 855, 875, 876, 877]],
  ['trailing stops', [786, 787, 794, 807, 809]],
  ['a script run again on its own fills', [770, 784, 785, 803, 804, 805, 806, 829, 860, 861, 862, 879]],
  ['a limit that waits for ticks past its level', [697, 830]],
  ['the shapes published strategies use for their stops', [840, 841, 842, 843, 844, 845, 846, 847, 849, 850, 851]],
  ['a close at once', [832, 833, 838]],
  ['an entry with a stop and a limit', [834, 835, 836]],
  ['a close that takes its own entry first', [691, 837, 848, 872, 884]],
  ['Pine version 1, and a script that names no version', [863, 864]],
  ['dates written in words', [865]],
  ['margin calls where orders fill at the close', [839]],
  ['sizes of nothing', [790, 791, 795, 813]],
]
const capture = (n) => JSON.parse(readFileSync(['25', '26'].map((d) => path.join(DIR, `hist-check-${n}-rddt-1d-2026-12-${d}.json`)).find(existsSync), 'utf8'))
describe.each(GROUPS)('%s', (_, numbers) => {
  it.each(numbers)('hist-check-%i, every plot on every bar', (n) => {
    const d = capture(n)
    const bars = d.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
    const { outputs } = run(d.source.text, bars)
    const rows = new Map(d.plotValues.rows.map((r) => [r[0], r]))
    expect(outputs).toHaveLength(d.plotValues.fields.length - 1)
    const wrong = []
    outputs.forEach((col, k) => bars.forEach((b, i) => { if (!same(col[i], rows.get(b.t)[k + 1])) wrong.push([k, i, col[i], rows.get(b.t)[k + 1]]) }))
    expect(wrong.slice(0, 3)).toEqual([])
    expect(rows.size).toBe(694)
  })
})

describe('what stays unanswered, by name', () => {
  it.each([
    [780, /trades of different sizes meet on one level/],
  ])('hist-check-%i', (n, says) => {
    const d = capture(n)
    const bars = d.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
    expect(() => run(d.source.text, bars)).toThrow(says)
  })
})

describe('a function may end in an order, which hands nothing back', () => {
  const HEAD = '//@version=5\nstrategy("t")\nif bar_index % 5 == 0\n    strategy.entry("L", strategy.long)\n'
  const bars = capture(691).bars.rows.slice(0, 40).map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
  const held = (src) => Array.from(run(`${src}plot(strategy.position_size)\n`, bars).outputs[0])
  const plain = held(`${HEAD}if bar_index % 5 == 3\n    strategy.close("L")\n`)
  it.each([
    ['alone', 'leave() =>\n    strategy.close("L")\n', 'leave()'],
    ['in both arms of an if', 'leave() =>\n    if close > open\n        strategy.close("L")\n    else\n        strategy.close("L")\n', 'leave()'],
    ['in an arm of a switch', 'leave(d) =>\n    switch d\n        3 => strategy.close("L")\n        => strategy.cancel_all()\n', 'leave(bar_index % 5)'],
  ])('%s', (_, fn, call) => {
    expect(plain.filter((x) => x > 0).length).toBeGreaterThan(10)
    expect(held(`${fn}${HEAD}if bar_index % 5 == 3\n    ${call}\n`)).toEqual(plain)
  })
})
