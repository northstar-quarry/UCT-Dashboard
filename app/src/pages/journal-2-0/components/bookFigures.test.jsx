// The line of figures over the open book and over the trade log: which ones, what each is out of, and a dash with its reason where there
// is nothing to say. What they are worked out from: lib/accountHeadline.test.js, lib/tradeLog.test.js.
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import OpenBookStats from './OpenBookStats'
import TradeLogStats from './TradeLogStats'

/** What a reader sees: a dash's reason is there for a screen reader and in its hint. */
const seen = (el) => { const copy = el.cloneNode(true); copy.querySelectorAll('.sr-only').forEach((x) => x.remove()); return copy.textContent }
const figures = () => Object.fromEntries([...document.querySelectorAll('[class*="stat"]')].map((el) => [seen(el.children[0]), seen(el.children[1])]))
const why = (name) => screen.getByText(name).parentElement.querySelector('[title]').getAttribute('title')

describe('the open book', () => {
  const SUM = { count: 7, value: 52_340.4, invested: 0.5234, risk: 812.6, riskPercent: 0.0081, heat: 1_204, heatPercent: 0.012, unrealized: 391.4, unpriced: 0 }
  const show = (more) => render(<OpenBookStats aggregates={SUM} stops={{ with: 7, without: 0 }} {...more} />)

  it('an account kept by hand: five figures, in whole dollars, the share of the account beside', () => {
    show()
    expect(figures()).toEqual({ Positions: '7', Invested: '$52,34052%', Risk: '$8130.8%', Heat: '$1,2041.2%', Unrealized: '+$391' })
  })
  it("a broker's: what it is worth and what can be spent; how many there are the rows say", () => {
    show({ headline: { value: 100_250.4, today: 250.4, todayPct: 0.0025, word: 'today', after: { dollar: -31, pct: -0.0003 }, buyingPower: 40_000, from: null } })
    expect(Object.keys(figures())).toEqual(['Account value', 'Buying power', 'Invested', 'Risk', 'Heat', 'Unrealized'])
    expect(figures()['Account value']).toBe('$100,250+$250 today-$31 after hours'.replace('-', screen.getByText(/31$/).textContent[0]))
  })
  it('its value opens the chart, and says whether it is open', () => {
    const turn = vi.fn()
    show({ headline: { value: 1, today: null, after: null, buyingPower: null }, chart: { open: false, turn } })
    const fold = screen.getByRole('button', { name: 'Account value' })
    expect(fold).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(fold)
    expect(turn).toHaveBeenCalledTimes(1)
  })
  it('no prices: the figures made of prices are dashes that say so; the risk stands, it is made of entries and stops', () => {
    show({ noPrices: true })
    expect(figures()).toMatchObject({ Invested: '—', Heat: '—', Unrealized: '—', Risk: '$8130.8%' })
    expect(['Invested', 'Heat', 'Unrealized'].map(why)).toEqual(Array(3).fill('There are no prices for them right now.'))
  })
  it('no stop anywhere: "$0 at risk" would be the opposite of true', () => {
    show({ stops: { with: 0, without: 7 } })
    expect(figures()).toMatchObject({ Risk: '—', Heat: '—' })
    expect([why('Risk'), why('Heat')]).toEqual(['No stops set.', 'No stops set.'])
  })
  it('some without a stop: the figure says they are not in it', () => {
    show({ stops: { with: 5, without: 2 } })
    expect(screen.getByText('Risk').closest('[title]').title).toBe('What you lose from your entries if every stop is hit. 2 positions have no stop and are not in it.')
  })
  it('one without a price is named beside the sum it is missing from', () => {
    show({ aggregates: { ...SUM, unpriced: 1 } })
    expect(figures().Invested).toBe('$52,34052%1 without a price')
  })
  it('while it loads the names stand and no figure is made up', () => {
    show({ loading: true })
    expect(new Set(Object.values(figures()))).toEqual(new Set(['—']))
  })
  it('nothing open: nothing, or for a broker its value alone', () => {
    const empty = { ...SUM, count: 0 }
    const { container, unmount } = show({ aggregates: empty })
    expect(container).toBeEmptyDOMElement()
    unmount()
    show({ aggregates: empty, headline: { value: 5_000, today: null, after: null, buyingPower: 5_000 } })
    expect(Object.keys(figures())).toEqual(['Account value', 'Buying power'])
  })
  it('every dollar can be hidden', () => {
    show({ headline: { value: 100_250, today: 250, after: null, buyingPower: 40_000 } })
    const open = [...document.querySelectorAll('[class*="value"]')].filter((el) => [...el.querySelectorAll('*')].some((x) => !x.children.length && /\$/.test(x.textContent) && !x.closest('[data-private]')))
    expect(open).toEqual([])
  })
})

describe('the trade log', () => {
  const trades = (won, lost, even = 0, r = 1) => [...Array(won).fill('Win'), ...Array(lost).fill('Loss'), ...Array(even).fill('BE')].map((result, i) => ({ id: i, result, pnlDollarNet: result === 'Win' ? 100.4 : -20, rMultiple: r }))
  it('ten or more decided: the percent, with how many it is out of', () => {
    render(<TradeLogStats trades={trades(7, 5, 2)} />)
    expect(figures()).toEqual({ Trades: '14', 'Win rate': '58%7 of 12', 'Net P&L': '+$563', 'Average R': '+1.0R' })
  })
  it('under ten a percent would say more than there is to say', () => {
    render(<TradeLogStats trades={trades(5, 2)} />)
    expect(figures()['Win rate']).toBe('5 of 7')
  })
  it('none with a stop, none decided: dashes with their reasons', () => {
    render(<TradeLogStats trades={trades(0, 0, 3, null)} />)
    expect([why('Win rate'), why('Average R')]).toEqual(['None of them was won or lost.', 'None of them had a stop, so there is nothing to compare them with.'])
  })
  it('no trades, no line', () => {
    const { container } = render(<TradeLogStats trades={[]} />)
    expect(container).toBeEmptyDOMElement()
  })
})
