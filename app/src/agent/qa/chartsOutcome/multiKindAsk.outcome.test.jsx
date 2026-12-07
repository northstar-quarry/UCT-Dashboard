// A MULTI-KIND ASK KEEPS ITS CHOICES (needless-ask fix #4, 12-07). A target rail's "which chart?" about a plan whose ops span
// several target kinds (a timeframe AND an indicator on one chart) used to say "Click it … and ask again" with no choices, so the
// member had to retype. Now it offers the charts as choices; a pick re-aims EVERY op to that chart's own target of its kind and
// runs through the existing rail-choice path (exactly that chart, refused if the chart changed since). A plan on two charts, or
// an op that is not chart-backed, keeps the old sentence. Nothing runs before the pick.
// ⛔ THE MODEL IS SCRIPTED (outcomeHarness: the real panel, rails, capabilities and runtime over the fixture board).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { open, outcomeSuite, afterEachOutcome, chart, fireEvent } from './outcomeHarness'

vi.mock('../../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await outcomeSuite()
afterEach(() => afterEachOutcome())

const board = () => open([chart('l', 0, 0, 12, 20), chart('r', 12, 0, 12, 20)], { 'N:l': 'NVDA', 'N:r': 'AMD' })
const cref = (c, sym) => c.charts.find(x => x.symbol === sym).ref
const ixe = (c, sym) => c.indicatorEdits.find(e => e.symbol === sym).ref
const tf = (c, sym) => ({ action: 'chart.setTimeframe', target: cref(c, sym), args: { timeframe: 'W' } })
const rsi = (c, sym) => ({ action: 'indicator.add', target: ixe(c, sym), args: { defId: 'rsi', inputs: null } })
const stored = (m, id) => JSON.stringify(m.board.state.widgets.find(w => w.id === id))
const chartButtons = () => [...document.querySelectorAll('[data-testid="agent-transcript"] button')].map(b => b.textContent.trim()).filter(t => /^Chart \(/.test(t))
const settle = async (m) => { await m.p.idle(); await new Promise(r => setTimeout(r, 0)); await m.p.idle() }
const pick = async (m, label) => {
  const b = [...document.querySelectorAll('[data-testid="agent-transcript"] button')].filter(x => x.textContent.trim() === label).at(-1)
  fireEvent.click(b)
  await settle(m)
}
const OLD = /Click it \(or say left, right…\) and ask again/

describe('a multi-kind ask keeps its choices', () => {
  it('a timeframe + an indicator on ONE unidentified chart: asked WITH the charts as choices, nothing changed yet', async () => {
    const m = board()
    const L0 = stored(m, 'l'), R0 = stored(m, 'r')
    const out = await m.say('switch it to weekly and add RSI', (c) => [tf(c, 'NVDA'), rsi(c, 'NVDA')])
    expect(out, out).not.toMatch(OLD)
    expect(chartButtons()).toEqual(expect.arrayContaining(['Chart (NVDA)', 'Chart (AMD)']))
    expect(stored(m, 'l')).toBe(L0)
    expect(stored(m, 'r')).toBe(R0)
  }, 40000)

  it('the pick runs EVERY op on the picked chart (even another than the model aimed) — and only there', async () => {
    const m = board()
    const L0 = stored(m, 'l'), R0 = stored(m, 'r')
    await m.say('switch it to weekly and add RSI', (c) => [tf(c, 'NVDA'), rsi(c, 'NVDA')])
    await pick(m, 'Chart (AMD)')
    if ([...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Apply')) await m.apply()
    expect(stored(m, 'l')).toBe(L0)                                  // NVDA untouched
    const r = m.board.state.widgets.find(w => w.id === 'r')
    expect(stored(m, 'r')).not.toBe(R0)
    expect(r.opts?.tf).toBe('W')                                      // the timeframe op landed on AMD
    expect(JSON.stringify(r.opts)).toMatch(/rsi/i)                     // …and so did the indicator op
  }, 40000)

  it('a chart re-symboled between the ask and the pick is refused (bound to what it showed)', async () => {
    const m = board()
    await m.say('switch it to weekly and add RSI', (c) => [tf(c, 'NVDA'), rsi(c, 'NVDA')])
    const R0 = stored(m, 'r')
    m.board.state.groupSyms['N:r'] = 'TSLA'
    await pick(m, 'Chart (AMD)')
    expect(m.p.transcript()).toMatch(/Your board changed since I asked/)
    expect(m.board.state.widgets.find(w => w.id === 'r')?.opts?.tf).toBeUndefined()
    expect(stored(m, 'r')).toBe(R0)
  }, 40000)

  it('CONTROL: a plan on TWO charts keeps the old sentence (no choice could re-aim it safely)', async () => {
    const m = board()
    const out = await m.say('switch it to weekly and add RSI', (c) => [tf(c, 'NVDA'), rsi(c, 'AMD')])
    expect(out).toMatch(OLD)
    expect(chartButtons()).toEqual([])
  }, 40000)

  it('CONTROL: a single-kind ask is unchanged (its own choices, its own pick path)', async () => {
    const m = board()
    const out = await m.say('switch it to weekly', (c) => [tf(c, 'NVDA')])
    expect(out).not.toMatch(OLD)
    expect(chartButtons()).toEqual(expect.arrayContaining(['Chart (NVDA)', 'Chart (AMD)']))
    await pick(m, 'Chart (AMD)')
    expect(m.board.state.widgets.find(w => w.id === 'r')?.opts?.tf).toBe('W')
  }, 40000)
})
