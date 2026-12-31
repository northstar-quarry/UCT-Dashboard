// The trade page's one menu (TradeMoreMenu.jsx): what a member does with a trade.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ pictures: true, privacy: false, chat: true, png: null, copied: true, saved: [], capture: null }))
vi.mock('../../featureFlags', () => ({ useFeatureFlag: () => h.pictures }))
vi.mock('../../../../components/a11y/usePrivacyOn', () => ({ default: () => h.privacy }))
vi.mock('../../lib/tradeCardPng', () => ({ renderTradeCardPng: async () => { if (!h.png) throw new Error('no canvas'); return h.png } }))
vi.mock('../../../../components/chart/chartScreenshot', () => ({ downloadBlob: (...a) => h.saved.push(a), copyBlobToClipboard: async () => h.copied }))
vi.mock('../../../../components/community/ShareToFloor', () => ({ useFloorChat: () => h.chat, FloorShareForm: ({ card }) => <p>{`share ${card.kind} ${card.tradeId}`}</p> }))
vi.mock('../CaptureMenu', () => ({ default: (p) => { h.capture = p; return p.open ? <p>capture</p> : null } }))
import TradeMoreMenu from './TradeMoreMenu'

const trade = { id: 't1', symbol: 'NVDA', entryDate: '2026-12-01', exitDate: '2026-12-10', source: 'manual' }
const show = (props) => { const onSaid = vi.fn(); render(<TradeMoreMenu trade={trade} tf="D" onSaid={onSaid} {...props} />); return onSaid }
const rows = () => { fireEvent.click(screen.getByRole('button', { name: 'More for this trade' })); return screen.getAllByRole('menuitem').map((r) => r.textContent) }
const press = (name) => { if (!screen.queryByRole('menu')) rows(); fireEvent.click(screen.getByRole('menuitem', { name })) }
beforeEach(() => { Object.assign(h, { pictures: true, privacy: false, chat: true, png: new Blob(['x']), copied: true, saved: [], capture: null }) })

describe('what a member does with a trade', () => {
  it('is one menu, and shows only what this member can use', () => {
    show({ onCustomize: () => {} })
    expect(rows()).toEqual(['Save to Notebook', 'Save picture', 'Copy picture', 'Share to the Floor', 'Customize this page', 'Delete trade'])
  })
  it('without the live chat, a page layout or a date there is no row that does nothing', () => {
    h.chat = false
    show({ trade: { ...trade, entryDate: null } })
    expect(rows()).toEqual(['Save picture', 'Copy picture', 'Delete trade'])
  })
  it('privacy mode holds the picture back and the menu says why', () => {
    h.privacy = true
    show()
    expect(rows()).toEqual(['Save to Notebook', 'Share to the Floor', 'Delete trade'])
    expect(screen.getByRole('note')).toHaveTextContent('Privacy mode is on')
  })
  it('saves the picture under the symbol\'s name, and says it when it could not be made', async () => {
    const onSaid = show()
    press('Save picture')
    await waitFor(() => expect(h.saved).toEqual([[h.png, 'NVDA-trade.png']]))
    expect(onSaid).not.toHaveBeenCalled()
    h.png = null
    press('Save picture')
    await waitFor(() => expect(onSaid).toHaveBeenCalledWith('The picture could not be made.'))
  })
  it('says whether the picture was copied, and what to do when the browser cannot', async () => {
    const onSaid = show()
    press('Copy picture')
    await waitFor(() => expect(onSaid).toHaveBeenLastCalledWith('Picture copied.'))
    h.copied = false
    press('Copy picture')
    await waitFor(() => expect(onSaid).toHaveBeenLastCalledWith('This browser cannot copy pictures. Use Save picture.'))
  })
  it('the Notebook gets this trade and the chart as the page shows it', () => {
    show()
    press('Save to Notebook')
    expect(screen.getByText('capture')).toBeInTheDocument()
    expect(h.capture).toMatchObject({ widgetId: 'chart', label: 'NVDA', tradeRef: 't1', tradeRefType: 'equity_trade', capture: { symbol: 'NVDA', tf: 'D' } })
  })
  it('sharing opens its form for this trade', () => {
    show()
    press('Share to the Floor')
    expect(screen.getByText('share trade t1')).toBeInTheDocument()
  })
})
