// AGENT BENCH: the bench's own fixture boards, added to the capability-regression BOARDS (the same board spec, the same
// mount). Built from TWO so the chart widgets are exactly that board's (bare settings, same cells). Made-up fixtures.
//   TWO_SAME        two NVDA charts, unlinked: chart 1 Daily, chart 2 Weekly (a label alone cannot tell them apart)
//   TWO_SAME_LINKED two NVDA charts in ONE link group (colour A): chart 1 Daily, chart 2 Weekly (a symbol change moves both)
//   FOUR_DEFAULT_RSI FOUR_DEFAULT + RSI (14) on NVDA
import { BOARDS } from '../capabilityRegression/testing/harness'

export const BENCH_EXTRA_BOARDS = {
  TWO_SAME: () => {
    const [w] = BOARDS.TWO()
    return [[w[0], { ...w[1], opts: { ...w[1].opts, tf: 'W' } }], { 'N:c1': 'NVDA', 'N:c2': 'NVDA' }]
  },
  TWO_SAME_LINKED: () => {
    const [w] = BOARDS.TWO()
    return [[{ ...w[0], color: 'A' }, { ...w[1], color: 'A', opts: { ...w[1].opts, tf: 'W' } }], { A: 'NVDA' }]
  },
  // the owner's 12-05 board for the three-part indicator edit (i): FOUR_DEFAULT's own charts and default averages
  FOUR_DEFAULT_RSI: () => {
    const [w, g, extra] = BOARDS.FOUR_DEFAULT()
    return [w.map(c => (c.id === 'c3' ? { ...c, opts: { ...c.opts, settings: { indicatorInstances: [{ instanceId: 'inst:rsi:1', defId: 'rsi', inputs: { period: 14 } }] } } } : c)), g, extra]
  },
}
for (const [k, v] of Object.entries(BENCH_EXTRA_BOARDS)) if (!BOARDS[k]) BOARDS[k] = v
