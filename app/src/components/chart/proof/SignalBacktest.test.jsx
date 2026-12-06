// app/src/components/chart/proof/SignalBacktest.test.jsx
//
// G7 panel: closed until opened; opened, it prints each horizon's rates BESIDE their base rates, "too few" by name,
// and withholds a definition G10's real `proofOf` measures as repainting (a pivot that confirms five bars later).
// The compute is handed in (it is `computeHeadless` in the product) so the series are known.
import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import SignalBacktest from './SignalBacktest'
import { BACKTEST_ASK } from './signalBacktestDoor'

const close = { type: 'series', name: 'close' }
const num = (value) => ({ type: 'num', value })
let n = 0
const astDef = (tree) => ({
  id: `g7-fixture-${(n += 1)}`,
  compute: { kind: 'ast', fn: 'h', ast: tree, trees: { v: tree } },
  plots: [{ key: 'v', label: 'Signal' }],
  inputs: [],
  meta: { name: 'Fixture' },
})
const CLEAN = astDef({ type: 'call', name: 'sma', args: [close, num(20)] })
const REPAINTS = astDef({ type: 'call', name: 'pivothigh', args: [{ type: 'series', name: 'high' }, num(5), num(5)] })

const bars = Array.from({ length: 200 }, (_, i) => {
  const c = 100 + (i % 10)
  return { t: i, o: c, h: c, l: c, c }
})
const series = (period) => Array.from({ length: 200 }, (_, i) => (i % period === 0 ? 1 : 0))
const computeWith = (values) => () => ({ outputs: [{ key: 'v', title: 'Buy', values }] })

function openPanel(container) {
  const details = container.querySelector('[data-signal-backtest]')
  details.open = true
  fireEvent(details, new Event('toggle'))
  return details
}

describe('G7 SignalBacktest panel', () => {
  it('is closed until opened, and computes nothing before', async () => {
    let calls = 0
    const { container } = render(<SignalBacktest def={CLEAN} bars={bars} compute={() => { calls += 1; return { outputs: [] } }} />)
    expect(screen.getByText("How it did on this chart's history")).toBeTruthy()
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    expect(container.querySelector('[data-backtest-trust]')).toBeNull()
    expect(calls).toBe(0)
    openPanel(container)
    await waitFor(() => expect(calls).toBe(1))
  })

  // ⭐ coverage C (2026-12-06, audit item 6): a "backtest" ask opens the card at once and it computes; the mutant that
  // ignores `initialOpen` (useState(false)) leaves it closed, with no result, and turns this red
  it('a backtest ask opens the card at once: computed with no press', async () => {
    let calls = 0
    const { container } = render(<SignalBacktest def={CLEAN} bars={bars} initialOpen
      compute={(...a) => { calls += 1; return computeWith(series(10))(...a) }} />)
    expect(container.querySelector('details[data-signal-backtest]').open).toBe(true)
    await waitFor(() => expect(container.querySelector('[data-backtest-trust="trusted"]')).toBeTruthy())
    expect(calls).toBe(1)
  })
  it('BACKTEST_ASK reads the asks that mean a backtest, and not others', () => {
    for (const ask of ['backtest the 20/50 EMA cross', 'Back-test it on this chart', 'how would this have backtested?']) expect(BACKTEST_ASK.test(ask), ask).toBe(true)
    for (const ask of ['plot the 20 EMA', 'color the bars when RSI > 70', 'test it']) expect(BACKTEST_ASK.test(ask), ask).toBe(false)
  })

  it('opened on a clean signal: every rate beside its base rate', async () => {
    const { container } = render(<SignalBacktest def={CLEAN} bars={bars} compute={computeWith(series(10))} />)
    openPanel(container)
    await waitFor(() => expect(container.querySelector('[data-backtest-trust="trusted"]')).toBeTruthy())
    const rose = container.querySelector('[data-backtest-horizon="5"] [data-backtest-stat="rose"]')
    expect(rose.textContent).toBe('100.0% rose (every bar: 51.3%)')
    for (const cell of container.querySelectorAll('[data-backtest-stat]')) {
      expect(cell.textContent).toMatch(/\(every bar: /)
    }
    expect(container.textContent).toContain('20 signals on 200 bars')
    expect(container.querySelector('[data-backtest-why]')).toBeNull()
  })

  it('too few signals: the reason by name, and no percentage at all', async () => {
    const { container } = render(<SignalBacktest def={CLEAN} bars={bars} compute={computeWith(series(30))} />)
    openPanel(container)
    await waitFor(() => expect(container.querySelector('[data-backtest-trust]')).toBeTruthy())
    const rows = container.querySelectorAll('[data-backtest-horizon]')
    expect(rows.length).toBe(3)
    for (const r of rows) {
      expect(r.getAttribute('data-backtest-status')).toBe('too-few')
      expect(r.textContent).toMatch(/Too few signals: \d+ of 10 needed/)
      expect(r.textContent).not.toMatch(/%/)
    }
  })

  it('a repainting signal is withheld with the proof\'s reason: no number is shown', async () => {
    const { container } = render(<SignalBacktest def={REPAINTS} bars={bars} compute={computeWith(series(10))} />)
    openPanel(container)
    await waitFor(() => expect(container.querySelector('[data-backtest-trust="withheld"]')).toBeTruthy())
    const why = container.querySelector('[data-backtest-why]').textContent
    expect(why).toMatch(/^Withheld\. This indicator repaints/)
    expect(why).toContain('not public')
    expect(container.querySelector('[data-backtest-horizon]')).toBeNull()
    expect(container.textContent).not.toMatch(/rose|every bar/)
  })

  it('an indicator with no signal output says so', async () => {
    const ma = bars.map((b) => b.c)
    const { container } = render(<SignalBacktest def={CLEAN} bars={bars} compute={computeWith(ma)} />)
    openPanel(container)
    await waitFor(() => expect(container.querySelector('[data-backtest-none]')).toBeTruthy())
  })

  it('a refused compute is said by name', async () => {
    const { container } = render(<SignalBacktest def={CLEAN} bars={bars}
      compute={() => ({ outputs: null, refusal: { message: 'reads another symbol' } })} />)
    openPanel(container)
    await waitFor(() => expect(container.querySelector('[data-backtest-refused]').textContent).toContain('reads another symbol'))
  })
})
