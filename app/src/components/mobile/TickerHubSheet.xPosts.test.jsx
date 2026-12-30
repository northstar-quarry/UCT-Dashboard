// The phone ticker sheet's "Why it's moving" block is two posts from X. Inside the phone apps it is not drawn
// (lib/xPosts.js), even when the posts hook has posts to hand over; in a browser it is drawn as before.
//
// The posts hook is replaced here on purpose: it always answers with posts, so what is tested is the SHEET's own
// decision. That the hook itself asks for nothing inside the app is lib/xPosts.test.jsx.
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { vi, describe, it, expect, afterEach } from 'vitest'

const POSTS = [
  { id: '1', text: 'ENPH guides above the street' },
  { id: '2', text: 'ENPH upgraded at a large bank' },
  { id: '3', text: 'a third post, never drawn' },
]
vi.mock('../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: vi.fn() }) }))
vi.mock('../../hooks/useLivePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../hooks/useWatchlistAlerts', () => ({ default: () => ({ createAlert: vi.fn(), hasAlert: () => false }) }))
vi.mock('../../hooks/useTickerTweets', () => ({ default: () => ({ data: POSTS }) }))
vi.mock('../../hooks/useFilingWatch', () => ({
  default: () => ({ enabled: false, watchState: () => 'NOT_WATCHING', getWatch: () => null, createOrReactivate: vi.fn(), suspend: vi.fn() }),
}))
vi.mock('./StockPage', () => ({ StockChartBlock: () => <div data-testid="stock-chart" />, StockSections: () => <div data-testid="stock-sections" /> }))
vi.mock('../chart/pane/ChartPane', () => ({ default: () => <div data-testid="chart-pane" /> }))
vi.mock('../voice/CompassAssistButton', () => ({ default: ({ label }) => <button>{label}</button> }))
vi.mock('../CompareSymbolSearch', () => ({ default: () => <button>Compare</button> }))

import { TickerHubProvider, useTickerHub } from './TickerHubContext'
import TickerHubSheet from './TickerHubSheet'

const IOS = { platform: 'ios', bridgeVersion: 13, capabilities: [], billingMode: 'none' }
afterEach(() => { cleanup(); delete window.uctNative })

function Opener() {
  const { openTicker } = useTickerHub()
  return <button onClick={() => openTicker('ENPH')}>open ENPH</button>
}
function openSheet() {
  render(<MemoryRouter><TickerHubProvider><Opener /><TickerHubSheet /></TickerHubProvider></MemoryRouter>)
  fireEvent.click(screen.getByText('open ENPH'))
  return screen.getByRole('dialog')
}

describe('the phone ticker sheet and posts from X', () => {
  it('CONTROL, in a browser: the heading and the first two posts', () => {
    const sheet = openSheet()
    expect(screen.getByText("Why it's moving")).toBeInTheDocument()
    expect(screen.getByText('ENPH guides above the street')).toBeInTheDocument()
    expect(screen.getByText('ENPH upgraded at a large bank')).toBeInTheDocument()
    expect(sheet.textContent).not.toContain('a third post')
  })

  it('inside the app: no heading and no post, and the rest of the sheet is as it was', () => {
    window.uctNative = IOS
    const sheet = openSheet()
    expect(screen.queryByText("Why it's moving")).toBeNull()
    expect(sheet.textContent).not.toContain('ENPH guides above the street')
    expect(sheet.textContent).not.toContain('ENPH upgraded at a large bank')
    // the sheet itself is whole: its title, its actions and the Compass row above where the block was
    expect(screen.getByText('ENPH')).toBeInTheDocument()
    expect(screen.getByText('Chart')).toBeInTheDocument()
    expect(screen.getByText('Alert')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ask Compass about ENPH' })).toBeInTheDocument()
  })
})
