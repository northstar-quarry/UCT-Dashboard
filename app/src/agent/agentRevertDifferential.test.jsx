// ── P0.2 DIFFERENTIAL: the v1 model path and planner v2 decide a model-planned revert IDENTICALLY (AUDIT 11-29) ────────────
//
// The no-silent-revert rule lives in two copies (useAgent's v1 model path, and v2RevertCard for the planner-v2 step loop). This
// rail runs the SAME phrase set through BOTH paths — the same board, the same last turn, the same canonical plan (a scripted v1
// envelope / the scripted v2 step server: testing/stepServer.js) — and asserts the same decision: card or not, the card's choice
// labels, and what the board is after the member's Apply / "Just …" (or, with no card, after the turn). A drift between the
// copies (an exemption one has and the other lacks) fails here. Planner v2 stays OFF in production (only this scripted config).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, screen, fireEvent, waitFor } from '@testing-library/react'
import { registerCatalog, kindsFor } from './qa/capabilityRegression/testing/registry'
import { pinClock } from './qa/capabilityRegression/testing/clock'
import { mountCase } from './qa/capabilityRegression/testing/harness'
import * as drawingsStore from '../components/chart/drawingsStore'

pinClock()
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()
afterEach(() => { vi.restoreAllMocks(); cleanup() })

const charts = (ctx) => ctx?.charts || []
const chartOf = (ctx, sym) => charts(ctx).find(c => c.symbol === sym || c.label === `Chart (${sym})`)?.ref ?? charts(ctx)[0]?.ref
const tf = (sym, timeframe) => (ctx) => ({ action: 'chart.setTimeframe', target: chartOf(ctx, sym), args: { timeframe } })
const symbol = (sym, to) => (ctx) => ({ action: 'chart.setSymbol', target: chartOf(ctx, sym), args: { symbol: to } })
const replay = (date) => (ctx) => ({ action: 'chart.replay', target: charts(ctx)[0]?.ref, args: { date } })
const addLine = (ctx) => ({ action: 'drawing.addLevel', target: ctx?.drawings?.[0]?.ref, args: { price: 200, color: null, style: null } })
const removeLine = (ctx) => ({ action: 'drawing.remove', target: ctx?.drawings?.[0]?.ref, args: { drawing: ctx?.drawings?.[0]?.drawings?.[0]?.id } })

// each: the board, the last turn (its plan), and the phrase under test (its canonical plan — what a faithful model returns)
const XR = ["that's wrong", 'fix that', 'try again', 'no, not like that', 'that is not what I wanted']
// (the vague rows run on ONE chart: on a board of several, v1's target rails — the deictic "which chart?", the ticker-word "did you
//  mean …?" — answer before the revert rule is reached, rails planner v2 does not have: a separate v1/v2 difference this rail
//  does not judge. The non-revert on two charts names its chart. Every row here is decided by the revert rule alone.)
const SCENARIOS = [
  ...XR.map(w => ({ id: `X/R "${w}"`, board: 'ONE', first: ['show META on the left panel', [symbol('NVDA', 'META')]], say: w, plan: [(ctx) => symbol('META', 'NVDA')(ctx)] })),
  { id: 'a revert RIDING with another change', board: 'ONE', first: ['retune the left panel to weekly', [tf('NVDA', 'W')]],
    say: 'fix that, and make it a line chart', plan: [tf('NVDA', 'D'), (ctx) => ({ action: 'chart.setType', target: chartOf(ctx, 'NVDA'), args: { type: 'line' } })] },
  { id: '"leave replay mode"', board: 'TIMED', first: ['show me this chart as of march 2 2026', [replay('2026-03-02')]], say: 'leave replay mode', plan: [replay(null)] },
  { id: '"put NVDA back on the left panel"', board: 'ONE', first: ['show META on the left panel', [symbol('NVDA', 'META')]],
    say: 'put NVDA back on the left panel', plan: [(ctx) => symbol('META', 'NVDA')(ctx)] },
  { id: '"delete that line" after drawing it', board: 'DRAW', first: ['draw a horizontal line at 200', [addLine]], say: 'delete that line', plan: [removeLine] },
  { id: 'a non-revert', board: 'TWO', first: ['retune the left panel to weekly', [tf('NVDA', 'W')]], say: 'and give the AMD chart the monthly view', plan: [tf('AMD', 'M')] },
]

const ENV = (ops) => ({ disposition: 'apply', reply: '', question: null, unsupported_category: null, ops })
const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing')) throw new Error('busy') }, { timeout: 15000 }); await new Promise(r => setTimeout(r, 0)) }
const say = async (t) => {
  const box = screen.getByLabelText('Message UCT Agent')
  await settled()
  fireEvent.change(box, { target: { value: t } }); fireEvent.keyDown(box, { key: 'Enter' })
  await settled(); await settled()
}
const snap = (m) => JSON.stringify({ charts: (m.h?.charts?.list?.() || []).map(c => [c.ref, c.tf, c.symbol, c.cs?.chartType ?? null]),
  replay: m.st?.replay ?? null, lines: drawingsStore.peekDrawings('NVDA').length })
const cardUp = () => /back the way it was before my last change/.test(screen.getByTestId('agent-transcript').textContent)
const labels = () => [...document.querySelectorAll('button')].map(b => b.textContent.trim()).filter(t => /^(Apply|Cancel|Just )/.test(t))

/** One path's decision on a scenario: `click` = null (no pick) | 'Apply' | 'Just'. */
async function decide(path, sc, click) {
  drawingsStore.clearAll('NVDA'); drawingsStore.clearAll('AMD')
  const steps = (fns) => (fns.length > 1 ? [{ group: fns.map(f => (c) => ({ ...f(c.body.context), mode: 'apply' })) }] : fns.map(f => (c) => ({ ...f(c.body.context), mode: 'apply' })))
  const m = path === 'v2'
    ? mountCase(sc.board, { kinds: kindsFor({}), stepScript: [...steps(sc.first[1]), { reply: '' }, ...steps(sc.plan), { reply: '' }] })
    : mountCase(sc.board, { kinds: kindsFor({}) })
  if (path === 'v1') {
    m.p.st.envelopes.push((body) => ENV(sc.first[1].map(f => f(body.context))))
    m.p.st.envelopes.push((body) => ENV(sc.plan.map(f => f(body.context))))
  }
  await say(sc.first[0])
  const turns0 = path === 'v1' ? m.p.turns() : (m.srv?.results?.length ?? 0)
  await say(sc.say)
  const reached = path === 'v1' ? m.p.turns() > turns0 : (m.srv?.results?.length ?? 0) > turns0
  const out = { card: cardUp(), labels: labels(), reached, board: snap(m) }
  if (click && out.card) {
    const name = click === 'Just' ? out.labels.find(l => /^Just /.test(l)) : 'Apply'
    if (name) { fireEvent.click(screen.getAllByRole('button', { name }).at(-1)); await settled(); out.after = snap(m) }
  }
  m.srv?.uninstall?.()
  cleanup()
  return out
}

describe('P0.2 differential: v1 and planner v2 decide a model-planned revert identically', () => {
  for (const sc of SCENARIOS) {
    it(sc.id, async () => {
      const v1 = await decide('v1', sc, null)
      const v2 = await decide('v2', sc, null)
      expect(v2, `${sc.id}: card / labels / board (no pick)`).toEqual(v1)
      if (v1.card) {
        expect(await decide('v2', sc, 'Apply'), `${sc.id}: after Apply`).toEqual(await decide('v1', sc, 'Apply'))
        if (v1.labels.some(l => /^Just /.test(l))) expect(await decide('v2', sc, 'Just'), `${sc.id}: after Just the rest`).toEqual(await decide('v1', sc, 'Just'))
      }
      console.log('DIFF', sc.id, JSON.stringify({ card: v1.card, labels: v1.labels, reached: v1.reached }))
    }, 120000)
  }
})
