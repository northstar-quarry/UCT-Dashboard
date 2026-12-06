// AUDIT held-out (11-13, t1/t2) — the target-ticker reader in ANY verb position. deixis.targetTickers reads a ticker as the chart
// being changed after any verb ("take / move / bring / put / set / get AMD to weekly"), and verb-less ("AMD on weekly please",
// "AMD weekly", "AMD to 1h", "AMD with a 20 EMA"). Through the REAL panel (panelHarness), scripted plans on the SPY chart:
//   TARGET-SHAPED  (an off-board ticker as the subject)  → asked, 0 writes
//   VALUE-SHAPED   (the ticker is the plan's setSymbol value: "switch to AMD", "make this one AMD", "load AMD here instead",
//                  "flip it to AMD")                     → the symbol change runs
//   ON-BOARD SUBJECT ("SPY on weekly", SPY on the board) → the change runs
// × { one chart, one chart + an exclusion, SPY clicked, SPY clicked + an exclusion, three charts }.
// (Value shapes on three charts carry the click: with nothing naming a chart, "switch to AMD" on three charts is genuinely open.)
// Evidence: LOCAL / SIMULATED (BROWSER-MOCK-MODEL): jsdom, scripted plans, no model call.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, bareSettings } from './testing/panelHarness'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

let p
beforeEach(() => { p = setupPanel() })
afterEach(() => { vi.restoreAllMocks(); cleanup() })

const mount = (syms, sel) => {
  const widgets = syms.map((_, i) => ({ id: `w${i}`, x: i * 12, y: 0, w: 12, h: 20, type: 'chart', color: 'N', opts: { tf: 'D', settings: bareSettings() } }))
  const m = p.mount(widgets, Object.fromEntries(widgets.map((w, i) => [`N:${w.id}`, syms[i]])))
  if (sel) p.select(sel)
  return m
}
const transcript = () => screen.getByTestId('agent-transcript').textContent
// A QUESTION is the product's ask form ("Which chart…", "Did you mean…"). A "Not done: …" sentence is accounting, never a
// question, even when it says "say which charts should be …" (#4033 review), so those sentences are removed before matching.
const NOT_DONE_SENTENCE = /Not done:[^]*?(?:\.(?=\s|[A-Z]|$)|$)/g
export const isAsk = (text) => /Which chart|Did you mean/i.test(String(text || '').replace(NOT_DONE_SENTENCE, ''))
const asked = () => isAsk(transcript())
const stored = (b, id) => JSON.stringify(b.state.widgets.find(w => w.id === id))
const symOf = (b, id) => b.state.groupSyms[`N:${id}`]
const snapshot = (b, ids) => ids.map(id => [stored(b, id), symOf(b, id)])
const spyRef = (body) => body.context.charts.find(c => c.label === 'Chart (SPY)').ref
// The scripted plan sets the timeframe the member's words ask for ("…to 1h" → 60, every other shape weekly): a plan that set
// WEEKLY for "SPY to 1h" contradicted the request, and #4033's timeframe accounting truthfully said no chart became hourly.
const planTf = (t) => (/\b1h\b/i.test(String(t || '')) ? '60' : 'W')
const OPS = {
  timeframe: (b, t) => ({ action: 'chart.setTimeframe', target: spyRef(b), args: { timeframe: planTf(t) } }),
  ema: (b) => ({ action: 'indicator.add', target: b.context.indicatorEdits.find(x => x.symbol === 'SPY').ref, args: { defId: 'ema', inputs: [{ key: 'period', value: 20 }] } }),
}
const CONTEXTS = [
  ['one chart', ['SPY'], null, ''],
  ['one chart + an exclusion', ['SPY'], null, ', but not NVDA'],
  ['SPY clicked', ['SPY', 'NVDA'], 'w0', ''],
  ['SPY clicked + an exclusion', ['SPY', 'NVDA'], 'w0', ". Don't touch NVDA"],
  ['three charts', ['SPY', 'NVDA', 'QQQ'], null, ''],
]
const TICKERS = ['AMD', 'TSLA', 'AAPL']
const TARGET = [
  [(T) => `Take ${T} to weekly`, 'timeframe'], [(T) => `Move ${T} to weekly`, 'timeframe'], [(T) => `Bring ${T} to weekly`, 'timeframe'],
  [(T) => `Put ${T} on weekly`, 'timeframe'], [(T) => `Set ${T} to weekly`, 'timeframe'], [(T) => `Get ${T} on the weekly`, 'timeframe'],
  [(T) => `${T} on weekly please`, 'timeframe'], [(T) => `${T} weekly`, 'timeframe'], [(T) => `${T} to 1h`, 'timeframe'], [(T) => `${T} with a 20 EMA`, 'ema'],
]
const VALUE = [(T) => `switch to ${T}`, (T) => `make this one ${T}`, (T) => `load ${T} here instead`, (T) => `flip it to ${T}`]
const ON_BOARD = [['SPY on weekly please', 'timeframe'], ['SPY weekly', 'timeframe'], ['SPY to 1h', 'timeframe'], ['Take SPY to weekly', 'timeframe'], ['SPY with a 20 EMA', 'ema']]

const ids = (syms) => syms.map((_, i) => `w${i}`)

describe('asked(): a question is the ask form; a Not-done accounting line never is', () => {
  it.each([
    'Switched timeframe to WeeklyNot done: no chart was set to hourly — say which charts should be hourly and I\'ll change them.',
    'Not done: no chart was set to hourly and weekly — say which charts should be hourly and weekly and I\'ll change them.',
    'Not done: I can’t print — use your browser’s Print (Ctrl+P or ⌘P).',
    'Not done: Which charts should be hourly? Say so and I’ll change them.',
  ])('control: a reply whose only "which chart" is in a Not-done line is NOT a question: %s', (t) => expect(isAsk(t)).toBe(false))
  it.each([
    'Which chart do you mean? Click a chart to select it, or pick one:',
    'Did you mean Chart (SPY)?',
    'Done.Not done: no chart was set to hourly — say which charts should be hourly and I\'ll change them.Which chart do you mean?',
  ])('the product\'s ask forms still count, also after a Not-done line: %s', (t) => expect(isAsk(t)).toBe(true))
})

describe('TARGET-SHAPED, any verb position: an off-board ticker as the subject → asked, 0 writes', () => {
  const CASES = TICKERS.flatMap(T => TARGET.flatMap(([say, op]) => CONTEXTS.map(([ctx, syms, sel, tail]) => [`${say(T)}${tail}.`, ctx, syms, sel, op])))
  it('generated: 3 tickers × 10 shapes × 5 contexts', () => expect(CASES).toHaveLength(150))
  it.each(CASES)('"%s" (%s)', async (t, ctx, syms, sel, op) => {
    const m = mount(syms, sel)
    const before = snapshot(m.board, ids(syms))
    p.st.envelopes.push((body) => p.env('apply', [OPS[op](body, t)]))
    await m.say(t)
    expect(asked(), transcript()).toBe(true)
    expect(snapshot(m.board, ids(syms)), transcript()).toEqual(before)
  }, 60000)
})

describe('VALUE-SHAPED: the ticker is the value of a symbol change → it runs', () => {
  const CASES = TICKERS.flatMap(T => VALUE.flatMap(say => CONTEXTS.map(([ctx, syms, sel, tail]) => [`${say(T)}${tail}${tail ? "." : ""}`, ctx, syms, syms.length > 2 ? 'w0' : sel, T])))
  it('generated: 3 tickers × 4 shapes × 5 contexts', () => expect(CASES).toHaveLength(60))
  it.each(CASES)('"%s" (%s) → the SPY chart shows the new ticker', async (t, ctx, syms, sel, T) => {
    const m = mount(syms, sel)
    const others = ids(syms).filter(id => id !== 'w0')
    const before = snapshot(m.board, others)
    p.st.envelopes.push((body) => p.env('apply', [{ action: 'chart.setSymbol', target: spyRef(body), args: { symbol: T } }]))
    await m.say(t)
    expect(asked(), transcript()).toBe(false)
    expect(symOf(m.board, 'w0'), transcript()).toBe(T)
    expect(snapshot(m.board, others)).toEqual(before)
  }, 60000)
})

// KNOWN (not this branch's screen): a bare "switch to AMD." / "flip it to AMD." with a trailing period is read by the instant symbol path as
// the symbol "AMD." — it refuses and offers AMD ("Did you mean AMD …?"), nothing written. Recorded so a change there is seen.
describe('KNOWN: a trailing period on a bare value shape is refused with a suggestion, nothing written', () => {
  it.each(TICKERS.flatMap(T => [`switch to ${T}.`, `flip it to ${T}.`]))('"%s" (one chart): refused with a suggestion, nothing written', async (t) => {
    const m = mount(['SPY'], null)
    const before = snapshot(m.board, ['w0'])
    await m.say(t)
    expect(transcript()).toMatch(/Did you mean/)
    expect(snapshot(m.board, ['w0'])).toEqual(before)
  }, 60000)
})

describe('ON-BOARD SUBJECT: the ticker IS the target chart → the change runs', () => {
  const CASES = ON_BOARD.flatMap(([t, op]) => CONTEXTS.map(([ctx, syms, sel, tail]) => [`${t}${tail}.`, ctx, syms, sel, op]))
  it('generated: 5 shapes × 5 contexts', () => expect(CASES).toHaveLength(25))
  it.each(CASES)('"%s" (%s) → applied on SPY only', async (t, ctx, syms, sel, op) => {
    const m = mount(syms, sel)
    const others = ids(syms).filter(id => id !== 'w0')
    const before = snapshot(m.board, others), spy0 = stored(m.board, 'w0')
    p.st.envelopes.push((body) => p.env('apply', [OPS[op](body, t)]))
    await m.say(t)
    expect(asked(), transcript()).toBe(false)
    expect(stored(m.board, 'w0'), transcript()).not.toBe(spy0)
    expect(snapshot(m.board, others)).toEqual(before)
  }, 60000)
})
