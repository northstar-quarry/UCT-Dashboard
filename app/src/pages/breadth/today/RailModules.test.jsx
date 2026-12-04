// The breadth module stack under Today's moves (owner 2026-12-02): Signals with "What it takes", Streaks & records,
// Breadth regime — collapse, move, remove, add.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'

const entry = (key, pct, prox = {}) => ({
  key, label: `Sig ${key}`, definition: `def ${key}`, history: [], lastDate: null, sessionsAgo: null,
  forward: [{ h: 5, n: 0, avg: null, higher: 0 }, { h: 20, n: 0, avg: null, higher: 0 }],
  prox: { reading: `reading ${key}`, line: `fires at ${key}`, pct, ...prox },
})
vi.mock('./signalsModel', () => ({
  MIN_N: 3,
  signalsModel: () => ({
    fired: [{ ...entry('f', 1), forward: [{ h: 5, n: 24, avg: 0.003, higher: 12 }, { h: 20, n: 22, avg: 0.004, higher: 14 }], provisional: true }],
    building: [
      entry('ftd', 0.5, { steps: [
        { key: 'rally', label: 'Rally day', value: '5', need: '4+', met: true },
        { key: 'qqq', label: 'QQQ today', value: '+0.40%', need: '+1.25%', met: false },
      ] }),
      ...[0.8, 0.7, 0.6, 0.1].map((p, i) => entry(`b${i}`, p)),
    ],
    unavailable: [], sessions: 261,
  }),
}))
import { SWRConfig } from 'swr'
import RailModules from './RailModules'
import { DEFAULT_MODULES } from './moduleStack'

const rows = Array.from({ length: 40 }, (_, i) => ({
  date: `2026-10-${String(40 - i).padStart(2, '0')}`.replace(/-(\d)(\d)$/, '-$1$2'),
  market_phase: i < 4 ? 'Under Pressure' : 'Uptrend',
  advancing: i < 5 ? 1000 : 3000, declining: i < 5 ? 3000 : 1000,
  pct_above_20sma: i === 0 ? 5 : 40 + i,
}))
const api = () => ({ toggleModule: vi.fn(), removeModule: vi.fn(), addModule: vi.fn(), moveModule: vi.fn() })

describe('RailModules', () => {
  it('the stack is the Breadth summary then the Breadth Lab, both always open (owner 2026-12-02, 12-04)', () => {
    render(<SWRConfig value={{ provider: () => new Map(), fetcher: async () => ({ headline: 'Narrow rally. The S&P is +1.0%.', verdict: 'Narrow rally', live: false, bullets: [{ id: 'divergence', text: 'Under the surface.', tone: 'loss' }] }) }}>
      <RailModules modules={DEFAULT_MODULES} api={api()} data={{ signalRows: rows, windowRows: rows }} />
    </SWRConfig>)
    expect(screen.getAllByRole('heading').map(h => h.textContent)).toEqual(['Breadth summary', 'Breadth Lab'])
    expect(screen.queryByTestId('module-add')).toBeNull()
    expect(screen.queryByTestId('module-toggle-lab')).toBeNull()          // no collapse arrows
  })

  it('Signals: a tile per signal, no numbers on it — lit when fired, a ring for how close; the words open from the tile', () => {
    render(<RailModules modules={[{ id: 'signals' }]} api={api()} data={{ signalRows: rows, windowRows: rows }} />)
    const tiles = screen.getAllByRole('listitem')
    expect(tiles.map(t => t.dataset.testid)).toEqual(['signal-f', 'signal-ftd', 'signal-b0', 'signal-b1', 'signal-b2', 'signal-b3'])
    const f = screen.getByTestId('signal-f')
    expect(f).toHaveAttribute('data-state', 'fired')
    expect(f).toHaveTextContent(/^Sig f$/)                        // the name, nothing else
    expect(screen.getByRole('button', { name: 'Sig b0: 80% of the way to firing' })).toBeInTheDocument()
    // the card: definition, today, what it still needs, what followed
    fireEvent.click(within(screen.getByTestId('signal-ftd')).getByRole('button'))
    const card = screen.getByTestId('info-pop')
    expect(card).toHaveTextContent('def ftd')
    expect(card).toHaveTextContent('✓ Rally day 5')
    expect(card).toHaveTextContent('○ QQQ today +0.40% (needs +1.25%)')
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(within(f).getByRole('button'))
    expect(screen.getByTestId('info-pop')).toHaveTextContent('Fired, live: confirms at the close')
    expect(screen.getByTestId('info-pop')).toHaveTextContent('5 sessions+0.3%12 of 24')
  })

  it('Streaks & records and Breadth regime read the daily rows; the regime says its phase, the run before is its hover', () => {
    render(<RailModules modules={[{ id: 'streaks' }, { id: 'regime' }]} api={api()} data={{ signalRows: rows, windowRows: rows }} />)
    expect(screen.getByTestId('fact-pct_above_20sma')).toHaveTextContent('% above 20-day 5.0% — lowest in 39 sessions')
    expect(screen.getByTestId('fact-adv_dec')).toHaveTextContent('5th straight session with more decliners than advancers')
    expect(screen.getByTestId('regime-now')).toHaveTextContent(/^Under pressure$/)
    expect(screen.getByTestId('regime-now')).toHaveAttribute('title', 'After 36 sessions of Uptrend')
    expect(screen.getByText('Day 4')).toBeInTheDocument()
  })

  it('with one module on offer it is always open: no collapse arrow, no ⋯; + Add module only when the brief is gone', () => {
    const a = api()
    // (owner 2026-12-03) a module saved as collapsed still shows open, and there is nothing to toggle
    const { unmount } = render(<RailModules modules={[{ id: 'signals' }, { id: 'regime', collapsed: true }]} api={a} data={{ signalRows: rows, windowRows: rows }} />)
    expect(screen.queryByTestId('module-toggle-signals')).toBeNull()
    expect(screen.getByTestId('module-regime')).not.toHaveAttribute('data-collapsed')
    expect(screen.queryByRole('button', { name: /module options/ })).toBeNull()
    unmount()
    render(<RailModules modules={[]} api={a} data={{ signalRows: rows, windowRows: rows }} />)
    fireEvent.click(screen.getByTestId('module-add'))
    fireEvent.click(screen.getByRole('option', { name: /Breadth summary/ }))
    expect(a.addModule).toHaveBeenCalledWith('brief')
  })
})
