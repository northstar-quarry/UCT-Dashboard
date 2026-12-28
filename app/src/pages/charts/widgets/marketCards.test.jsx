// The three market widgets on a Journal card (`card`, board/PartWidget.jsx): they wear the card, and what can be chosen
// stands in the card's one menu. No bar, gear, plus, refresh or ✕ of their own. And the list of ticks both use.
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { standAt } from '../../../testing/clock'
import BreadthWidget from './BreadthWidget'
import IndexesWidget from './IndexesWidget'
import MarketContextWidget from './MarketContextWidget'
import TickListMenu from './TickListMenu'
import { CARD_CELLS } from './breadthWidgetSettings'
import { CardMenuContext } from '../../journal-2-0/lib/cardMenu'

standAt('2026-12-28T15:00:00Z')

const answer = vi.fn()
vi.mock('../../../hooks/useMobileSWR', () => ({ default: function useMobileSWR() { return { data: answer(), mutate: vi.fn(), isValidating: false } } }))

const STAMP = Date.UTC(2026, 8, 10, 17, 26)       // 1:26 PM in New York
const day = date => ({ date, breadth_score: 72, uct_exposure: 95, up_4pct_today: 120, down_4pct_today: 40, ratio_5day: 1.7, ratio_10day: 1.4, vix: 15.2, new_52w_highs: 180, new_52w_lows: 40, advancing: 3200, declining: 1400 })
const ROWS = { rows: ['2026-07-22', '2026-07-21', '2026-07-18'].map(day) }
const SNAPSHOT = { _fetchedAt: STAMP, etfs: { SPY: { price: '645.12', chg: '+0.43%' }, QQQ: { price: '583.20', chg: '-0.12%' }, DIA: { price: '451.08', chg: '+0.21%' }, IWM: { price: '238.44', chg: '-0.87%' }, VIX: { price: '15.20', chg: '-2.10%' } }, futures: { BTC: { price: '96,401.00', chg: '+1.55%' } } }
const BREADTH = { _fetchedAt: STAMP, breadth_score: 71.5, distribution_days: 2, market_phase: 'Confirmed Uptrend', pct_above_50ma: 62.4, pct_above_200ma: 55.1, exposure: { score: 112 }, wire_date: '2026-09-10' }

let menu = null
function Card({ draw, first = {}, seen }) {
  const [opts, setOpts] = useState(first)
  return (
    <MemoryRouter>
      <CardMenuContext.Provider value={(items) => { menu = items }}>
        {draw({ card: true, opts, journalDoor: false, onOptsChange: (next) => { setOpts(next); seen?.(next) } })}
      </CardMenuContext.Provider>
    </MemoryRouter>
  )
}
const row = label => menu.find(it => it.label === label)
const press = label => act(() => { row(label).run(document.body.querySelector('[data-opener]') || document.body) })

beforeEach(() => { menu = null; document.documentElement.setAttribute('data-journal-page', '') })
afterEach(() => { cleanup(); document.documentElement.removeAttribute('data-journal-page'); vi.clearAllMocks() })

describe('Breadth on a Journal card', () => {
  it('has no controls of its own: its choices are rows of the card\'s menu', () => {
    answer.mockReturnValue(ROWS)
    render(<Card draw={p => <BreadthWidget {...p} />} />)
    expect(screen.getByText('Primary breadth')).toBeTruthy()
    for (const own of [/settings/i, /add or remove/i, /refresh/i, /^heatmap$/i, /^ratio bars$/i]) expect(screen.queryByRole('button', { name: own })).toBeNull()
    expect(screen.queryByLabelText(/^Remove /)).toBeNull()
    expect(menu.map(it => it.label)).toEqual(['Heatmap', 'Heatmap with trend lines', 'Ratio bars', 'Choose readings'])
    expect(menu.filter(it => it.on).map(it => it.label)).toEqual(['Heatmap'])
  })
  it('paints its tiles from the member\'s up and down colours', () => {
    answer.mockReturnValue(ROWS)
    render(<Card draw={p => <BreadthWidget {...p} />} />)
    const grounds = [...document.querySelectorAll('[data-mkey]')].map(el => el.getAttribute('style'))
    expect(grounds.length).toBeGreaterThan(20)
    expect(Object.values(CARD_CELLS).every(c => /var\(--(gain|loss|set-warn|set-soft)\)/.test(c))).toBe(true)
    for (const g of grounds) expect(g).not.toMatch(/#[0-9a-f]{3,8}|rgba?\(/i)
  })
  it('changes its view from the menu, and offers the readings only where there are tiles', () => {
    answer.mockReturnValue(ROWS)
    const seen = vi.fn()
    render(<Card draw={p => <BreadthWidget {...p} />} seen={seen} />)
    press('Ratio bars')
    expect(seen).toHaveBeenLastCalledWith({ view: 'ratio' })
    expect(screen.getByText('Advance / decline')).toBeTruthy()
    expect(menu.map(it => it.label)).toEqual(['Heatmap', 'Heatmap with trend lines', 'Ratio bars'])
    expect(row('Ratio bars').on).toBe(true)
    press('Heatmap with trend lines')
    expect(seen).toHaveBeenLastCalledWith({ view: 'trend' })
    expect(row('Heatmap with trend lines').on).toBe(true)
  })
  it('its list of readings takes one off the card and puts it back', () => {
    answer.mockReturnValue(ROWS)
    render(<Card draw={p => <BreadthWidget {...p} />} />)
    const tiles = () => [...document.querySelectorAll('[data-mkey]')].length
    const all = tiles()
    press('Choose readings')
    const list = screen.getByRole('menu', { name: 'Readings' })
    fireEvent.click(within(list).getByRole('menuitemcheckbox', { name: 'Up 4%+' }))
    expect(tiles()).toBe(all - 1)
    expect(within(list).getByRole('menuitemcheckbox', { name: 'Up 4%+' }).getAttribute('aria-checked')).toBe('false')
    fireEvent.click(within(list).getByRole('menuitemcheckbox', { name: 'Up 4%+' }))
    expect(tiles()).toBe(all)
  })
})

describe('Indexes and Market context on a Journal card', () => {
  it('Indexes: no bar and no ✕, chosen in the card\'s menu; with none chosen it says where', () => {
    answer.mockReturnValue(SNAPSHOT)
    const seen = vi.fn()
    render(<Card draw={p => <IndexesWidget {...p} />} seen={seen} />)
    expect(screen.queryAllByRole('button')).toEqual([])
    expect(menu.map(it => it.label)).toEqual(['Choose indexes'])
    press('Choose indexes')
    const list = screen.getByRole('menu', { name: 'Indexes' })
    fireEvent.click(within(list).getByRole('menuitemcheckbox', { name: 'Bitcoin' }))
    expect(seen).toHaveBeenLastCalledWith({ hiddenSymbols: ['BTC'] })
    expect(screen.queryByText('96,401.00')).toBeNull()
    for (const it of within(list).getAllByRole('menuitemcheckbox')) if (it.getAttribute('aria-checked') === 'true') fireEvent.click(it)
    expect(screen.getByText(/No index is chosen\. Pick some under “Choose indexes”/)).toBeTruthy()
  })
  it('Market context: rows of figures, a date in words, nothing to press', () => {
    answer.mockReturnValue(BREADTH)
    render(<Card draw={p => <MarketContextWidget {...p} />} />)
    expect(screen.getByText('Confirmed Uptrend')).toBeTruthy()
    expect(screen.getByText('Wire of Sep 10 · updated 1:26 PM ET')).toBeTruthy()
    expect(screen.queryAllByRole('button')).toEqual([])
    expect(menu).toBeNull()
  })
})

describe('the list of ticks', () => {
  const GROUPS = [{ name: 'First', items: [{ key: 'a', label: 'Alpha' }, { key: 'b', label: 'Beta' }] }, { name: 'Second', items: [{ key: 'c', label: 'Gamma' }] }]
  function Host({ onToggle = () => {}, onClose = () => {}, withToggler = false }) {
    const [el, setEl] = useState(null)
    const [opener, setOpener] = useState(null)
    return (
      <div ref={setEl}>
        <button type="button" ref={setOpener}>Opener</button>
        <p>Elsewhere</p>
        {el && opener && <TickListMenu title="Things" groups={GROUPS} hidden={new Set(['b'])} onToggle={onToggle} onClose={onClose} opener={opener} toggler={withToggler ? opener : null} hostEl={el} themeVars={{ '--menu-bg': '#0e0e10' }} />}
      </div>
    )
  }
  const rows = () => screen.getAllByRole('menuitemcheckbox')

  it('says what is on, turns one on or off, and stays open', () => {
    const onToggle = vi.fn(), onClose = vi.fn()
    render(<Host onToggle={onToggle} onClose={onClose} />)
    expect(rows().map(r => [r.textContent, r.getAttribute('aria-checked')])).toEqual([['Alpha', 'true'], ['Beta', 'false'], ['Gamma', 'true']])
    fireEvent.pointerDown(rows()[1]); fireEvent.click(rows()[1])
    expect(onToggle).toHaveBeenCalledWith('b')
    expect(onClose).not.toHaveBeenCalled()
  })
  it('takes the focus, walks with the arrow keys, and Escape gives the focus back and closes', () => {
    const onClose = vi.fn()
    render(<Host onClose={onClose} />)
    expect(document.activeElement).toBe(rows()[0])
    fireEvent.keyDown(document.activeElement, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(rows()[2])
    fireEvent.keyDown(document.activeElement, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rows()[0])
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Opener' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
  it('a press elsewhere closes it; a press on the button that toggles it is left to that button', () => {
    const onClose = vi.fn()
    const { unmount } = render(<Host onClose={onClose} withToggler />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Opener' }))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.pointerDown(screen.getByText('Elsewhere'))
    expect(onClose).toHaveBeenCalledTimes(1)
    unmount()
  })
  it('wears the member\'s theme in the Journal, and the chart\'s dark colours elsewhere', () => {
    const { unmount } = render(<Host />)
    expect(screen.getByRole('menu').getAttribute('data-menus')).toBe('theme')
    expect(screen.getByRole('menu').style.getPropertyValue('--menu-bg')).toBe('')
    unmount()
    document.documentElement.removeAttribute('data-journal-page')
    render(<Host />)
    expect(screen.getByRole('menu').hasAttribute('data-menus')).toBe(false)
    expect(screen.getByRole('menu').style.getPropertyValue('--menu-bg')).toBe('#0e0e10')
  })
})
