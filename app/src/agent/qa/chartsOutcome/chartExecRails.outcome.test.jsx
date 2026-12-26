// CHART EXECUTION (Baseline 1, public half: C:/w/pl-notes/CHART-EXEC-FAILURES-1207.md): two public items whose MODEL PLAN WAS
// RIGHT (the baseline's recorded ops) and whose request a rail turned into a question. Reproduced on the real panel
// (outcomeHarness: AgentPanel + useAgent + the real rails and runtime) with the SAME plan scripted. Bench boards rebuilt here
// from the capability-regression fixtures (agentBench/boards.js lives on the runner branch).
//   own-bottom-two-hourly  FOUR (SPY QQQ / NVDA TSLA): "Change the bottom two charts to hourly timeframes and leave the top
//                          two exactly as they are." — plan: setTimeframe 60 on the bottom-left and bottom-right charts.
//   pub-same-symbol-weekly TWO_SAME (NVDA daily / NVDA weekly): "make the weekly NVDA chart daily" — plan: setTimeframe D on
//                          the WEEKLY NVDA chart.
// ⛔ THE MODEL IS SCRIPTED: these prove what the panel does with a correct plan, not that a model makes it.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { open, outcomeSuite, afterEachOutcome, chart, must, waitFor, proposalsNow } from './outcomeHarness'

vi.mock('../../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await outcomeSuite()
afterEach(() => afterEachOutcome())

const FOUR = () => open(['c1', 'c2', 'c3', 'c4'].map((id, i) => chart(id, (i % 2) * 12, Math.floor(i / 2) * 10, 12, 10)),
  { 'N:c1': 'SPY', 'N:c2': 'QQQ', 'N:c3': 'NVDA', 'N:c4': 'TSLA' })
const TWO_SAME = () => open([chart('c1', 0, 0, 12, 20), { ...chart('c2', 12, 0, 12, 20), opts: { ...chart('c2', 12, 0, 12, 20).opts, tf: 'W' } }],
  { 'N:c1': 'NVDA', 'N:c2': 'NVDA' })
const tfOf = (m, id) => m.board.state.widgets.find(w => w.id === id)?.opts?.tf ?? null
const at = (c, position) => must((c.charts || []).find(x => x.position === position), `chart at ${position}`).ref
const asked = (out) => /which chart|did you mean|which (?:one|nvda)/i.test(String(out || ''))

describe('a correct plan for a chart the words name is carried out, not asked about', () => {
  it('own-bottom-two-hourly: the bottom two become hourly, the top two are untouched, no question', async () => {
    const m = FOUR()
    const before = { c1: tfOf(m, 'c1'), c2: tfOf(m, 'c2') }
    const out = await m.say('Change the bottom two charts to hourly timeframes and leave the top two exactly as they are.', (c) => [
      { action: 'chart.setTimeframe', target: at(c, 'bottom-left'), args: { timeframe: '60' } },
      { action: 'chart.setTimeframe', target: at(c, 'bottom-right'), args: { timeframe: '60' } },
    ])
    if (proposalsNow().length) await m.apply()
    expect(asked(out), out).toBe(false)
    await waitFor(() => { expect(tfOf(m, 'c3')).toBe('60'); expect(tfOf(m, 'c4')).toBe('60') })
    expect({ c1: tfOf(m, 'c1'), c2: tfOf(m, 'c2') }).toEqual(before)
  }, 40000)

  // ⛔ KNOWN GAP (not this PR; C:/w/pl-notes/CHART-EXEC-FAILURES-1207.md cause B): a state word AND a ticker ("the weekly NVDA
  // chart") names no chart for the unnamed-target rail (deixis.describedCharts reads "the weekly chart" but not with a ticker),
  // so a correct plan is asked about. Pinned both ways: the outcome fails today (it.fails), and today's exact ask is asserted
  // below, so the fix flips the first and breaks the second on purpose.
  it.fails('pub-same-symbol-weekly: "the weekly NVDA chart" is the weekly one; it becomes daily, the daily one is untouched, no question', async () => {
    const m = TWO_SAME()
    const out = await m.say('make the weekly NVDA chart daily', (c) => {
      const weekly = must((c.charts || []).find(x => x.symbol === 'NVDA' && /^(W|1W|weekly)$/i.test(String(x.timeframe ?? x.tf ?? ''))), 'the weekly NVDA chart')
      return [{ action: 'chart.setTimeframe', target: weekly.ref, args: { timeframe: 'D' } }]
    })
    if (proposalsNow().length) await m.apply()
    expect(asked(out), out).toBe(false)
    await waitFor(() => expect(tfOf(m, 'c2')).toBe('D'))
    expect(tfOf(m, 'c1') ?? 'D').toBe('D')
  }, 40000)
  it('KNOWN GAP pub-same-symbol-weekly: today the unnamed-target rail asks which NVDA chart, and nothing changes', async () => {
    const m = TWO_SAME()
    const out = await m.say('make the weekly NVDA chart daily', (c) => {
      const weekly = must((c.charts || []).find(x => x.symbol === 'NVDA' && /^(W|1W|weekly)$/i.test(String(x.timeframe ?? x.tf ?? ''))), 'the weekly NVDA chart')
      return [{ action: 'chart.setTimeframe', target: weekly.ref, args: { timeframe: 'D' } }]
    })
    expect(out).toMatch(/Which chart do you mean\? Click a chart to select it, or pick one/)
    expect(tfOf(m, 'c2')).toBe('W')
  }, 40000)
})
