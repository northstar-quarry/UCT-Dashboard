// The Journal's whole pages as board widgets, and the open book's hand-off to the closed trades.
import { useContext } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { BoardPartContext } from '../lib/tabHotkey'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

const chosen = vi.hoisted(() => ({ id: 'a1' }))
vi.mock('../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: chosen.id, account: { id: chosen.id } }) }))
vi.mock('../tabs/OpenPositionsTab', () => ({
  default: function Open({ onTradeWritten }) {
    const inPart = useContext(BoardPartContext)
    return <button type="button" data-in-part={String(inPart)} onClick={() => onTradeWritten?.()}>review</button>
  },
}))
vi.mock('../surfaces/InsightsSurface', () => ({ default: () => <p>insights page</p> }))
vi.mock('../tabs/CompassTab', () => ({ default: () => <p>compass page</p> }))
vi.mock('../surfaces/NotebookSurface', () => ({ default: () => <p>notebook page</p> }))
vi.mock('../components/CompassChat', async () => {
  const { useState } = await import('react')
  return { default: function Chat({ accountId, fill }) { const [openedFor] = useState(accountId); return <p data-opened-for={openedFor}>{`chat ${accountId} ${fill}`}</p> } }
})
const plan = vi.hoisted(() => ({ paid: true, mode: 'web' }))
vi.mock('../../../context/AuthContext', () => ({ useIsPaid: () => plan.paid, useAuth: () => ({}) }))
vi.mock('../../../lib/billingMode', () => ({ useBillingMode: () => plan.mode }))
vi.mock('../surfaces/AccountsSurface', () => ({ default: () => <p>accounts page</p> }))
vi.mock('../surfaces/CommunitySurface', () => ({ default: () => <p>community page</p> }))

// The Charts board's market widgets: stand-ins that show what they were handed and hand a change back.
vi.mock('../../charts/widgets/BreadthWidget', () => ({
  default: ({ opts, onOptsChange, journalDoor }) => (
    <button type="button" data-door={String(journalDoor)} onClick={() => onOptsChange?.({ ...(opts || {}), hiddenMetrics: ['health'] })}>
      breadth {JSON.stringify(opts?.hiddenMetrics || [])}
    </button>
  ),
}))
vi.mock('../../charts/widgets/MarketContextWidget', () => ({ default: ({ journalDoor }) => <p data-door={String(journalDoor)}>market context</p> }))
vi.mock('../../charts/widgets/IndexesWidget', () => ({ default: ({ journalDoor }) => <p data-door={String(journalDoor)}>indexes</p> }))

import PartWidget, { CLOSED_TRADES_HREF, COACH_NONE, COACH_PAID } from './PartWidget'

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
    ['community-page', 'community page'], ['notebook-page', 'notebook page'], ['coach-chat', 'chat a1 true']])('%s draws its own page', async (part, text) => {
    show(part)
    expect(await screen.findByText(text)).toBeTruthy()
    expect(screen.getByTestId('part-widget').getAttribute('data-part')).toBe(part)
  })
  it('another account is another chat, never the one of before with another name', async () => {
    const { rerender } = render(<MemoryRouter><PartWidget part="coach-chat" /></MemoryRouter>)
    expect(await screen.findByText('chat a1 true')).toHaveAttribute('data-opened-for', 'a1')
    chosen.id = 'a2'
    try {
      rerender(<MemoryRouter><PartWidget part="coach-chat" /></MemoryRouter>)
      expect(await screen.findByText('chat a2 true')).toHaveAttribute('data-opened-for', 'a2')
    } finally { chosen.id = 'a1' }
  })

  it.each(['coach-chat', 'compass-page', 'week-review', 'day-recap', 'trader-profile'])('%s says it needs a plan, and in the phone apps names none', (part) => {
    plan.paid = false
    try {
      const web = show(part)
      expect(screen.getByText(COACH_PAID)).toBeTruthy()
      web.unmount()
      plan.mode = 'ios'
      show(part)
      expect(screen.getByText(COACH_NONE)).toBeTruthy()
      expect(COACH_NONE).not.toMatch(/plan|upgrade|paid|subscri/i)
    } finally { plan.paid = true; plan.mode = 'web' }
  })
  it('a trade written from the open book opens the closed trades (the button did nothing on a board)', async () => {
    show('open-book')
    // and the page is told it is a board widget, which turns its single-letter shortcuts off
    expect((await screen.findByText('review')).getAttribute('data-in-part')).toBe('true')
    fireEvent.click(await screen.findByText('review'))
    expect((await screen.findByTestId('where')).textContent).toBe(CLOSED_TRADES_HREF)
    expect(CLOSED_TRADES_HREF).toBe('/journal/trades?seg=closed')
  })
})

describe('the market on a board: the Charts board\'s own widgets', () => {
  it.each([['market-breadth', /breadth/], ['market-context', /market context/], ['market-indexes', /indexes/]])(
    '%s draws the Charts widget, marked as a market widget, with no "Send to Journal" door', async (part, text) => {
      render(<MemoryRouter><PartWidget part={part} /></MemoryRouter>)
      const el = await screen.findByText(text)
      expect(el.getAttribute('data-door')).toBe('false')
      expect(screen.getByTestId('part-widget').hasAttribute('data-market')).toBe(true)
    })
  it('the open book in one strip waits as one line, the open book itself as a page part', () => {
    const wait = part => { const v = render(<MemoryRouter><PartWidget part={part} /></MemoryRouter>); const k = v.queryByRole('status')?.getAttribute('data-kind'); v.unmount(); return k }
    expect([wait('open-summary'), wait('trade-log')]).toEqual(['line', 'part'])
  })
  it('a Journal piece is not marked as a market widget', async () => {
    render(<MemoryRouter><PartWidget part="insights-page" /></MemoryRouter>)
    await screen.findByText('insights page')
    expect(screen.getByTestId('part-widget').hasAttribute('data-market')).toBe(false)
  })
  it('hands the widget its saved options, and its change back to the board', async () => {
    const onOptsChange = vi.fn()
    render(<MemoryRouter><PartWidget part="market-breadth" opts={{ hiddenMetrics: ['nhnl'] }} onOptsChange={onOptsChange} /></MemoryRouter>)
    fireEvent.click(await screen.findByText(/breadth \["nhnl"\]/))
    expect(onOptsChange).toHaveBeenCalledWith({ hiddenMetrics: ['health'] })
  })
})
