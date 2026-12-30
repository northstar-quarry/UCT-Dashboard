// "Research" on a trade, a position or an option (ResearchMenu.jsx).
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import ResearchMenu from './ResearchMenu'

vi.mock('../../../components/CompareSymbolSearchLazy', () => ({
  default: ({ sym, openAtOnce, onSymbolChange }) => <button type="button" data-testid="compare" data-at-once={String(openAtOnce)} onClick={() => onSymbolChange('amd')}>{sym}</button>,
}))
function Here() { const { pathname, search } = useLocation(); return <output>{pathname + search}</output> }
const mount = (props) => render(<MemoryRouter initialEntries={['/journal-2-0/trade/t1']}><ResearchMenu symbol="PLTR" from="trade" fromId="t1" {...props}>Research</ResearchMenu><Here /></MemoryRouter>)
const pick = (name) => { fireEvent.click(screen.getByRole('button', { name: 'Research' })); fireEvent.click(screen.getByRole('menuitem', { name })) }

describe('the Research menu', () => {
  it('goes to the symbol’s page and says where the member came from', () => {
    mount()
    pick('Full research')
    expect(screen.getByRole('status')).toHaveTextContent(/^\/research\/PLTR\?.*t1/)
  })

  it('asks the agent on the same page', () => {
    mount()
    pick('Ask the UCT Agent about PLTR')
    expect(screen.getByRole('status')).toHaveTextContent(/^\/research\/PLTR\?section=ai/)
  })

  it('Compare opens the search at once, and goes to the two side by side', () => {
    mount()
    expect(screen.queryByTestId('compare')).toBeNull()
    pick('Compare PLTR with…')
    expect(screen.getByTestId('compare')).toHaveAttribute('data-at-once', 'true')
    fireEvent.click(screen.getByTestId('compare'))
    expect(screen.getByRole('status')).toHaveTextContent(/^\/research\/PLTR\/compare\/AMD/)
  })

  it('is not there without a symbol', () => {
    mount({ symbol: '' })
    expect(screen.queryByRole('button', { name: 'Research' })).toBeNull()
  })
})
