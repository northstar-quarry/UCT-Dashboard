// G10 — the one renderer: what each surface shows is `proofOf`, and the TradingView half moves from "checking" to the
// served answer through `tvVerdictClient`.
import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup, act } from '@testing-library/react'
import ProofBadges from './ProofBadges'
import { __setTvVerdictFetcherForTests } from '../engine/tvVerdictClient'
import { runtimeRepaintOf } from '../engine/runtime/runtimeRepaint'
import { getDefinition } from '../engine/nativeRegistry'

afterEach(() => { cleanup(); __setTvVerdictFetcherForTests(null) })

const close = { type: 'series', name: 'close' }
const plain = {
  id: 'g10-render-plain',
  compute: { kind: 'ast', fn: 'h', ast: close, trees: { v: close } },
  plots: [{ key: 'v', label: 'Value' }], inputs: [], meta: { name: 'Plain' },
}
const source = '//@version=5\nindicator("x")\nplot(ta.sma(close, 20))\n'
const runtime = {
  id: 'g10-render-rt',
  compute: { kind: 'runtime', source },
  plots: [{ key: 'p', label: 'Plot', forward: runtimeRepaintOf(source).forward }],
  inputs: [], meta: { name: 'Runtime', recurrenceOrigin: 'pine' },
}

describe('ProofBadges', () => {
  it('a plain formula: computed from UCT data, point-in-time (the pillar-5 sentence), non-repainting', () => {
    render(<ProofBadges def={plain} />)
    const root = document.querySelector('[data-proof]')
    expect(root.getAttribute('data-verdict')).toBe('computed-from-uct')
    expect(root.getAttribute('data-point-in-time')).toBe('yes')
    expect(root.getAttribute('data-repaint-label')).toBe('non-repainting')
    expect(screen.getByText('No value on this chart uses information that was not public on that bar.')).toBeTruthy()
  })

  it('a native reads "Not checked", never "Non-repainting"', () => {
    render(<ProofBadges compact def={getDefinition('rsi')} />)
    const root = document.querySelector('[data-proof]')
    expect(root.getAttribute('data-repaint-label')).toBe('not-checked')
    expect(root.textContent).toContain('Not checked')
    expect(root.textContent).not.toMatch(/non-repainting/i)
  })

  it('matches TradingView only once the served verdict lands as a match', async () => {
    let answer
    __setTvVerdictFetcherForTests(() => new Promise((r) => { answer = r }))
    render(<ProofBadges def={runtime} />)
    const root = () => document.querySelector('[data-proof]')
    expect(root().getAttribute('data-verdict')).toBe('computed-from-uct')
    expect(root().textContent).toContain('Checking against TradingView')
    await act(async () => {
      answer({ state: 'match', lane: 'runtime-on', engine: 98,
        captures: [{ id: 'x-rddt-1d-2026-11-28', symbol: 'NYSE:RDDT', timeframe: '1D', verdict: 'MATCH', engine: 98 }] })
      await Promise.resolve(); await Promise.resolve()
    })
    expect(root().getAttribute('data-verdict')).toBe('matches-tradingview')
    expect(root().textContent).toContain('x-rddt-1d-2026-11-28')
  })

  it('a failed read is never a match', async () => {
    __setTvVerdictFetcherForTests(() => Promise.reject(new Error('down')))
    render(<ProofBadges def={runtime} />)
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
    const root = document.querySelector('[data-proof]')
    expect(root.getAttribute('data-verdict')).toBe('computed-from-uct')
    expect(root.textContent).toContain('could not be read')
  })

  it('not yet names the blocker', () => {
    render(<ProofBadges def={null} blocked="Not yet: Strategy orders and backtests" />)
    expect(document.querySelector('[data-proof]').getAttribute('data-verdict')).toBe('not-yet')
    expect(screen.getByText('Not yet: Strategy orders and backtests')).toBeTruthy()
  })
})
