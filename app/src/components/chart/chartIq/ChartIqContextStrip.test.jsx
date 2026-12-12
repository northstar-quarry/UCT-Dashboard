// Chart IQ context strip (ROADMAP item 3): one line of plain facts under the read, from the v6 payload's `context`.
// SYNTHETIC payloads only.
import { describe, it, expect, beforeAll } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import FIX from './__fixtures__/syntheticV6.json'
import ChartIqContextStrip, { contextItems } from './ChartIqContextStrip'
import ChartIqPanel from './ChartIqPanel'
import { defaultAreas } from './chartIqPlan'

beforeAll(() => {
  globalThis.ResizeObserver = globalThis.ResizeObserver || class { observe() {} disconnect() {} }
})

const ITEMS = [
  { key: 'rs', text: 'RS 94' }, { key: 'rs_line', text: 'RS line new high' }, { key: 'group', text: 'Group 12/197' },
  { key: 'earnings', text: 'ER in 9d' }, { key: 'adr', text: 'ADR 4.1%' }, { key: 'stretch', text: '6.2% over 20 EMA' },
  { key: 'dollar_volume', text: '$Vol 85M' },
]
const WITH = { ...FIX, context: { items: ITEMS, line: ITEMS.map((i) => i.text).join(' · ') } }

describe('ChartIqContextStrip', () => {
  it('renders the facts in order on one line', () => {
    render(<ChartIqContextStrip data={WITH} />)
    const el = screen.getByTestId('chart-iq-context')
    expect(el.textContent).toBe('RS 94 · RS line new high · Group 12/197 · ER in 9d · ADR 4.1% · 6.2% over 20 EMA · $Vol 85M')
    expect(el.getAttribute('title')).toBe(el.textContent)
    expect(el.style.whiteSpace).toBe('nowrap')
    expect([...el.querySelectorAll('[data-ctx]')].map((s) => s.getAttribute('data-ctx'))).toEqual(ITEMS.map((i) => i.key))
  })
  it('renders nothing without a context, or with no facts', () => {
    const { container, rerender } = render(<ChartIqContextStrip data={FIX} />)
    expect(container.innerHTML).toBe('')
    rerender(<ChartIqContextStrip data={{ ...FIX, context: { items: [] } }} />)
    expect(container.innerHTML).toBe('')
    rerender(<ChartIqContextStrip data={null} />)
    expect(container.innerHTML).toBe('')
    expect(contextItems({ context: { items: [{ key: 'x' }, null, { key: 'rs', text: 'RS 90' }] } })).toEqual([{ key: 'rs', text: 'RS 90' }])
  })
  it('sits under the read in the panel and steps aside while the switches are open', () => {
    render(<ChartIqPanel data={WITH} layers={defaultAreas()} onLayer={() => {}} />)
    const strip = screen.getByTestId('chart-iq-context')
    expect(screen.getByTestId('chart-iq-panel').contains(strip)).toBe(true)
    // r19 B1: the strip and the fact row hang together in one block under the read
    const under = screen.getByTestId('chart-iq-under')
    expect(under.contains(strip)).toBe(true)
    expect(under.style.position).toBe('absolute')
    expect(under.style.top).toBe('100%')
    fireEvent.click(screen.getByTestId('chart-iq-strip'))
    expect(screen.queryByTestId('chart-iq-context')).toBeNull()
  })
  it('at the top-right spot the lines hang from the strip\'s right edge, so they never run past the chart (owner 12/11)', () => {
    render(<ChartIqPanel data={WITH} layers={defaultAreas()} onLayer={() => {}} />)
    const under = screen.getByTestId('chart-iq-under')
    expect(under.dataset.side).toBe('right')                 // no legend to dock under in jsdom: the fallback spot
    expect(under.style.right).toBe('0px')
    expect(under.style.left).toBe('')
    expect(under.style.alignItems).toBe('flex-end')
  })
  it('says no odds, plan or warning words', () => {
    render(<ChartIqContextStrip data={WITH} />)
    expect(screen.getByTestId('chart-iq-context').textContent).not.toMatch(/odds|probab|win rate|Plan|Stop|Target|ATR|chase|extended/i)
  })
})
