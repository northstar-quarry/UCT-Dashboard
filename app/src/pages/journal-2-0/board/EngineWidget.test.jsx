import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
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
