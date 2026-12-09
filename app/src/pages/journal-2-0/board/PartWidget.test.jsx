// The Journal's whole pages as board widgets, and the open book's hand-off to the closed trades.
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

vi.mock('../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'a1', account: { id: 'a1' } }) }))
vi.mock('../tabs/OpenPositionsTab', () => ({
  default: ({ onTradeWritten }) => <button type="button" onClick={() => onTradeWritten?.()}>review</button>,
}))
vi.mock('../surfaces/InsightsSurface', () => ({ default: () => <p>insights page</p> }))
vi.mock('../surfaces/CompassSurface', () => ({ default: () => <p>compass page</p> }))
vi.mock('../surfaces/AccountsSurface', () => ({ default: () => <p>accounts page</p> }))
vi.mock('../surfaces/CommunitySurface', () => ({ default: () => <p>community page</p> }))

import PartWidget, { CLOSED_TRADES_HREF } from './PartWidget'

function Where() {
  const l = useLocation()
  return <output data-testid="where">{l.pathname + l.search}</output>
}
const show = (part) => render(
  <MemoryRouter initialEntries={['/journal/boards']}>
    <Routes>
      <Route path="/journal/boards" element={<PartWidget part={part} />} />
      <Route path="*" element={<Where />} />
    </Routes>
  </MemoryRouter>,
)

describe('whole Journal pages on a board', () => {
  it.each([['insights-page', 'insights page'], ['compass-page', 'compass page'], ['accounts-page', 'accounts page'],
    ['community-page', 'community page']])('%s draws its own page', async (part, text) => {
    show(part)
    expect(await screen.findByText(text)).toBeTruthy()
    expect(screen.getByTestId('part-widget').getAttribute('data-part')).toBe(part)
  })
  it('a trade written from the open book opens the closed trades (the button did nothing on a board)', async () => {
    show('open-book')
    fireEvent.click(await screen.findByText('review'))
    expect((await screen.findByTestId('where')).textContent).toBe(CLOSED_TRADES_HREF)
    expect(CLOSED_TRADES_HREF).toBe('/journal/trades?seg=closed')
  })
})
