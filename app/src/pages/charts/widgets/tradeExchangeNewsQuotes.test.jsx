// The tape's quote store (review of #3766): a headline that leaves the list stops listening. The list holds thousands of
// rows over a session (the pool, All history, paging); a headline that left subscribed would be told of every tick for
// the life of the widget, and its closure would keep the row alive.
//   U1 (holds what #3766 already did) each headline on screen holds one subscription; the ones that leave drop theirs; none after unmount
//   U2 CONTROL: a tick told to the store reaches the headlines still on screen (the tone changes)
// Synthetic headlines only.
import { act, render, within } from '@testing-library/react'
import { expect, test } from 'vitest'
import { Row } from './TradeExchangeNewsParts'
import { createQuoteStore } from './tradeExchangeNewsQuotes'

const NOW = Date.now()
const H = (seq, sym) => ({ type: 'headline', epoch: 'e', seq, id: `id${seq}`, source: 'TXNews1', content: `SYNTHETIC: row ${seq} about ${sym}`,
  tickers: [sym], category: 'News', received_at_ms: NOW - seq * 1000, repeat_count: 0, via: 'push', delayed: false })
const ITEMS = [H(1, 'NVDA'), H(2, 'AMD'), H(3, 'NVDA')]
const List = ({ items, quotes }) => items.map((it) => (
  <Row key={it.seq} item={it} quotes={quotes} colorMode="performance" onSym={() => {}} linkedSym={null} />
))

test('U1 a headline that leaves stops listening; none listen after the list unmounts', () => {
  const quotes = createQuoteStore()
  const r = render(<List items={ITEMS} quotes={quotes} />)
  expect(quotes.size, 'CONTROL: one subscription per headline on screen').toBe(3)
  r.rerender(<List items={ITEMS.slice(0, 1)} quotes={quotes} />)
  expect(quotes.size, 'subscriptions held by headlines that left').toBe(1)
  r.unmount()
  expect(quotes.size, 'subscriptions held after the list unmounted').toBe(0)
})

test('U2 CONTROL: a tick reaches the headlines still on screen', () => {
  const quotes = createQuoteStore()
  const r = render(<List items={ITEMS} quotes={quotes} />)
  const amd = () => within(r.container.querySelector('[data-seq="2"]')).getByRole('button', { name: 'AMD' })
  act(() => { quotes.prime({ AMD: { price: 50, change_pct: 2 } }, new Set()); quotes.publish() })
  expect(amd().className).toMatch(/symUp/)
  act(() => { quotes.prime({ AMD: { price: 48, change_pct: -1 } }, new Set()); quotes.publish() })
  expect(amd().className).toMatch(/symDown/)
})
