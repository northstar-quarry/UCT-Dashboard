// ⭐ Create Indicator, rebuilt (ruling C + B + A, 2026-12-01), end to end in jsdom: the REAL engine, read-back and
// preview; the door is a stub that answers with the recorded 2026-12-01 replies' shapes; the headless compute is a
// stand-in whose count depends on the lookback in the formula (so a different reading has a different count).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'

const FIRES = { 10: 7, 20: 3, 50: 1 }
vi.mock('../inspect/markCompute', () => {
  const compute = (def, bars) => {
    const json = JSON.stringify(def.compute || def)
    const n = /"value":50\b/.test(json) ? 50 : /"value":20\b/.test(json) ? 20 : 10
    const hits = FIRES[n]
    const keys = (def.plots || []).map((p) => p.key)
    return { outputs: keys.map((key) => ({ key, values: bars.map((_, i) => (i >= bars.length - hits ? 1 : 0)) })) }
  }
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})

import IndicatorStudio from './IndicatorStudio'

const uarEnvelope = (n) => ({
  contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change',
  ops: [
    { op: 'create', name: 'Undercut and Rally', placement: 'price', primary: 'uar', outputs: [{ key: 'uar', label: 'Undercut and Rally', tree: {
      type: 'op', name: '&&', args: [
        { type: 'op', name: '<', args: [{ type: 'series', name: 'low' }, { type: 'offset', value: 1, args: [{ type: 'call', name: 'lowest', args: [{ type: 'series', name: 'low' }, { type: 'num', value: n }] }] }] },
        { type: 'op', name: '>', args: [{ type: 'series', name: 'close' }, { type: 'offset', value: 1, args: [{ type: 'call', name: 'lowest', args: [{ type: 'series', name: 'low' }, { type: 'num', value: n }] }] }] },
      ] } }] },
    { op: 'set_marker', output: 'uar', shape: 'arrowUp', position: 'belowBar', color: '#089981', text: 'U&R' },
  ],
  assumptions: [{ text: `The prior low is the lowest low of the ${n} bars before this one (the ${n}-bar window is in slots uar#0.1.0.1 and uar#1.1.0.1 and can be changed in the settings).` }],
})
const STEM = 'undercut and rally of the prior low'
const uarReply = (n) => ({
  ok: true, disposition: 'change', turn: 'patch', notUnderstood: [], unavailable: [],
  reply: `Built it on the price chart: a green up arrow under any bar whose low breaks below the lowest low of the prior ${n} bars and that then closes back above that low. The ${n}-bar lookback is adjustable in the settings.`,
  envelope: uarEnvelope(n),
  flips: [{ id: 'term:undercut_and_rally', about: `Undercut and rally: UCT's, The lowest low of the last ${n} bars`,
    choices: [10, 20, 50].filter((m) => m !== n).map((m) => ({ label: `The lowest low of the last ${m} bars`, message: `${STEM}. The lowest low of the last ${m} bars` })) }],
})
const REPLIES = {
  [STEM]: uarReply(10),
  [`${STEM}. The lowest low of the last 20 bars`]: uarReply(20),
  'schaff trend cycle': { ok: false, gate: 'named:formula', notUnderstood: [], unavailable: [],
    reason: "the UCT Agent did not build that named indicator to UCT's checked formula, so nothing was changed -- Schaff Trend Cycle" },
  'mark divergences': { ok: true, turn: 'question', disposition: 'clarify', reply: 'Two readings fit.', notUnderstood: [], unavailable: [], choice_cards: [{ label: 'On closing prices', preview: 'Swing points read on closes: fewer, cleaner signals.' }, { label: 'On highs and lows (wicks)', preview: '' }],
    envelope: { contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'clarify', ops: [], assumptions: [], reply: 'Two readings fit.',
      questions: [{ id: 'basis', text: 'Closing prices or highs and lows?', choices: ['On closing prices', 'On highs and lows (wicks)'] }] } },
  'minervini trend template all 8 criteria, light up when all true': { ok: false, gate: 'envelope:schema', notUnderstood: [], unavailable: [],
    reason: "the assistant's change did not follow the change format, so nothing was offered to apply" },
  'my trades': { ok: true, disposition: 'answer', turn: 'patch', notUnderstood: [], unavailable: [],
    envelope: { contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'answer', ops: [] },
    reply: "UCT's journal series hold your entry and exit events (MY:OWN_ENTRIES and MY:OWN_EXITS) in slot uar#0.1.0.1. This does not: no stop-loss price; no per-trade risk." },
}

function bars(n = 300) {
  const out = []
  const d = new Date('2025-01-01T00:00:00Z')
  for (let i = 0; i < n; i += 1) { out.push({ time: d.toISOString().slice(0, 10), open: 10, high: 11, low: 9, close: 10, volume: 1 }); d.setUTCDate(d.getUTCDate() + 1) }
  return out
}

function mount(extra = {}) {
  const sent = []
  const converse = vi.fn(async ({ message, state }) => {
    sent.push(message)
    const r = REPLIES[message] || REPLIES[message.toLowerCase()] || { ok: false, gate: 'http:500', reason: '', notUnderstood: [], unavailable: [] }
    // the door builds its patch against the state it was sent
    return r.envelope ? { ...r, envelope: { ...r.envelope, baseRevision: state ? state.revision : 0 } } : r
  })
  const onClose = vi.fn()
  render(
    <IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}} onClose={onClose}
      converse={converse} engineChart={{ bars: bars(), ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }} {...extra} />,
  )
  return { sent, converse, onClose }
}
async function say(text) {
  fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: text } })
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
  await act(async () => {})
}
const CODE = /[a-z0-9_]+#\d+(?:\.\d+)+|\b[A-Z]{2,}:[A-Z0-9_]{2,}\b/

afterEach(() => { cleanup(); registry.clearUserDefinitions() })

describe('start screen (B)', () => {
  it('goal tiles in trader words; the doors sit behind "More ways"; a goal starts a guided build', async () => {
    const onOpenBuilder = vi.fn()
    const { sent } = mount({ onOpenBuilder, onOpenLibrary: () => {} })
    const intro = screen.getByTestId('create-indicator-intro')
    expect(within(intro).getAllByTestId('create-indicator-goal-tile').map((b) => b.querySelector('span').textContent))
      .toEqual(['Spot breakouts', 'Undercut & rally', 'Trend strength', 'Compare to SPY', 'Stops & exits', 'Earnings moves', 'Volume surges', 'My trades'])
    expect(intro.textContent).not.toMatch(/\b(EMA|RSI|MACD|SMA)\b/)
    expect(screen.queryByTestId('create-indicator-doors')).toBeNull()
    fireEvent.click(screen.getByTestId('create-indicator-more'))
    expect(screen.getByTestId('create-indicator-doors').textContent).toMatch(/Write a formula.*Import a TradingView script.*Browse the library.*From a screenshot/)
    fireEvent.click(screen.getByTestId('create-indicator-more'))
    fireEvent.click(within(intro).getAllByTestId('create-indicator-goal-tile')[0])
    const ideas = screen.getAllByTestId('create-indicator-goal-idea')
    expect(ideas.length).toBeGreaterThanOrEqual(2)
    await act(async () => { fireEvent.click(ideas[0]) })
    expect(sent).toEqual(['Show me when it breaks out on big volume'])
  })
  it('a pasted script is sent like any message: it stays in the conversation (`startAndPaste.test.jsx` holds the rest)', async () => {
    const onOpenScript = vi.fn()
    const { sent } = mount({ onOpenScript })
    await say('//@version=5\nindicator("X", overlay=true)\nplot(ta.ema(close, 20))')
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('@version=5')
    expect(onOpenScript).not.toHaveBeenCalled()
  })
})

describe('built: chips, flips and fire counts (C + A)', () => {
  it('"Show it" moves the chart to the newest signal', async () => {
    const onShowBar = vi.fn()
    mount({ onShowBar })
    await say(STEM)
    fireEvent.click(screen.getByTestId('create-indicator-show-last'))
    expect(onShowBar).toHaveBeenCalledTimes(1)
    expect(bars().map((b) => b.time)).toContain(onShowBar.mock.calls[0][0])
  })
  it('renders the flip as a gold-dot chip, the count on this chart, and the alternatives with their counts', async () => {
    mount()
    await say(STEM)
    const chips = screen.getAllByTestId('create-indicator-chip')
    const flip = chips.find((c) => c.dataset.kind === 'flip')
    expect(flip.textContent).toBe('the lowest low of the last 10 bars')
    expect(screen.getByTestId('create-indicator-fire-count').dataset.count).toBe('7')
    expect(screen.getByTestId('create-indicator-fire-count').textContent).toBe('Happened 7 times in the last year')
    expect(screen.queryByTestId('create-indicator-show-last'), 'no chart to move, no button').toBeNull()
    fireEvent.click(flip)
    const opts = screen.getAllByTestId('create-indicator-flip-option')
    expect(opts.map((o) => [o.dataset.current, o.querySelector('[data-testid="create-indicator-flip-count"]').textContent])).toEqual([
      ['true', '7'], ['false', '3'], ['false', '1'],
    ])
  })
  it('a pick re-issues the turn with the flip\'s own message and says what changed', async () => {
    const { sent } = mount()
    await say(STEM)
    fireEvent.click(screen.getAllByTestId('create-indicator-chip').find((c) => c.dataset.kind === 'flip'))
    await act(async () => { fireEvent.click(screen.getAllByTestId('create-indicator-flip-option')[1]) })
    await act(async () => {})
    expect(sent.at(-1)).toBe(`${STEM}. The lowest low of the last 20 bars`)
    expect(screen.getByTestId('create-indicator-fire-count').dataset.count).toBe('3')
    expect(screen.getByTestId('create-indicator-flip-done').textContent).toMatch(/3 arrows in the last year instead of 7/)
    expect(screen.getAllByTestId('create-indicator-chip').find((c) => c.dataset.kind === 'flip').textContent).toBe('the lowest low of the last 20 bars')
  })
  it('never shows an engine code', async () => {
    mount()
    await say(STEM)
    expect(document.body.textContent).not.toMatch(CODE)
    await say('my trades')
    expect(document.body.textContent).not.toMatch(CODE)
    expect(screen.getByTestId('create-indicator-does-not').querySelectorAll('li')).toHaveLength(2)
  })
})

describe('refusals and failed builds always offer a next step', () => {
  it('a refusal by name: a friendly sentence and the closest thing UCT can build, as a button that sends it', async () => {
    const { sent } = mount()
    await say('schaff trend cycle')
    const r = screen.getByTestId('create-indicator-refusal')
    const text = r.querySelector('p').textContent
    expect(text).toMatch(/^I can’t build Schaff Trend Cycle/)
    expect(text).not.toMatch(/--|checked formula/)
    const steps = screen.getAllByTestId('create-indicator-next-step')
    expect(steps[0].textContent).toBe('Build MACD with its signal line instead')
    await act(async () => { fireEvent.click(steps[0]) })
    expect(sent.at(-1)).toBe('MACD 23 50 with a 10 signal line')
  })
  it("a question's choices carry the door's short line, and no empty one", async () => {
    mount()
    await say('mark divergences')
    const buttons = [...screen.getByTestId('create-indicator-choices').querySelectorAll('button')]
    expect(buttons.map((b) => b.textContent)).toEqual(['On closing pricesSwing points read on closes: fewer, cleaner signals.', 'On highs and lows (wicks)'])
    expect(screen.getAllByTestId('create-indicator-choice-hint')).toHaveLength(1)
  })
  it('a build that failed can be sent again in one press, and offers the first parts of the request', async () => {
    const { sent } = mount()
    await say('minervini trend template all 8 criteria, light up when all true')
    const steps = screen.getAllByTestId('create-indicator-next-step')
    expect(steps[0].textContent).toBe('Try again')
    expect(steps.length).toBeGreaterThanOrEqual(3)
    await act(async () => { fireEvent.click(steps.at(-1)) })
    expect(screen.getByTestId('create-indicator-input').value).toBe('minervini trend template all 8 criteria, light up when all true')
    await act(async () => { fireEvent.click(steps[0]) })
    expect(sent.at(-1)).toBe('minervini trend template all 8 criteria, light up when all true')
  })
})

describe('while it thinks', () => {
  it('says the request left and is being worked on, never a seconds counter and never a made-up step', async () => {
    let release
    const converse = vi.fn(() => new Promise((r) => { release = r }))
    render(<IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}} onClose={() => {}} converse={converse} />)
    fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: 'add a 20 ema' } })
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
    const working = screen.getByTestId('create-indicator-working')
    expect(screen.getByTestId('create-indicator-wait-stage').textContent).toBe('Sent. The UCT Agent is working on it.')
    expect(screen.queryByTestId('create-indicator-step')).toBeNull()
    expect(working.textContent).not.toMatch(/\d+s\b/)
    await act(async () => { release({ ok: false, gate: 'http:500', reason: '', notUnderstood: [], unavailable: [] }) })
  })
})
