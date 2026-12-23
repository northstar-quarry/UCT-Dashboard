import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import EngineWidget from './EngineWidget'
import { FILTERED_OUT } from './boardWords'

const EMPTY = 'No closed trades in this range. Widen the range, or log a trade.'
const card = (over = {}) => ({ payload: { view: 'number', sourceKey: 'closed_trades', empty: EMPTY, measures: [], rows: [], scope: {}, ...over } })

describe('a board widget with nothing to show', () => {
  it('blames the board\'s filters when they are why, and does not send the member to log a trade', () => {
    render(<EngineWidget card={card({ scope: { sides: ['Short'] } })} asked={{ sides: ['Short'] }} />)
    expect(screen.getByText(FILTERED_OUT)).toBeInTheDocument()
    expect(screen.queryByText('Log a trade')).toBeNull()
  })
  it('keeps its own sentence with no filter, with one its data has no field for, and for another source', () => {
    const { rerender } = render(<EngineWidget card={card()} />)
    expect(screen.getByText(/Widen the range/)).toBeInTheDocument()
    rerender(<EngineWidget card={card()} asked={{ sides: ['Short'] }} />)
    expect(screen.getByText(/Widen the range/)).toBeInTheDocument()
    rerender(<EngineWidget card={card({ sourceKey: 'notes', empty: 'No notes match.', scope: { symbol: 'NVDA' } })} asked={{ symbol: 'NVDA' }} />)
    expect(screen.getByText('No notes match.')).toBeInTheDocument()
  })
})

describe('privacy mode', () => {
  const P = { view: 'number', sourceKey: 'closed_trades', scope: {}, rows: [], measures: [{ label: 'Net P&L', fmt: 'money', kind: 'sum' }, { label: 'Win rate', fmt: 'pct', kind: 'avg' }],
    value: { v1: 4812.5, n1: 9, s1: '', v2: 0.5, n2: 9, s2: '', n: 9 } }
  const B = { ...P, view: 'bar', value: undefined, rows: [{ label: 'Flag', v1: 1500, n1: 9, s1: '', v2: 0.5, n2: 9, s2: '' }, { label: 'VCP', v1: -900, n1: 9, s1: '', v2: 0.4, n2: 9, s2: '' }] }
  afterEach(() => { delete document.documentElement.dataset.privacy })
  const words = c => c.innerHTML       // the spoken labels and tooltips too, not only what is drawn
  it('writes none of the member\'s dollars, in any view, and keeps the percents', () => {
    document.documentElement.dataset.privacy = 'on'
    for (const payload of [P, B, { ...B, view: 'table' }, { ...B, view: 'list' }]) {
      const { container, unmount } = render(<EngineWidget card={{ payload }} />)
      expect(words(container), payload.view).not.toMatch(/4,?812|1,?500|\$|\b900\b/)
      expect(words(container), payload.view).toMatch(/50\.0%/)
      expect(container.querySelector('[data-testid="engine-widget"]').hasAttribute('data-private-chart'), payload.view).toBe(payload.view === 'bar')
      unmount()
    }
  })
  it('CONTROL: with it off they are written, and nothing is masked', () => {
    const { container } = render(<EngineWidget card={{ payload: P }} />)
    expect(words(container)).toMatch(/4,812/)
    expect(container.querySelector('[data-masked]')).toBeNull()
  })
})

