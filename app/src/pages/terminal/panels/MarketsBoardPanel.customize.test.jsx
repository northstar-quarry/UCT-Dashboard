// MKTS, Customize: a member hides a group and adds rows of their own. Rails:
//   * the board nobody changed stores nothing, asks for no quote and draws no "Your rows" group;
//   * a choice survives a remount from the saved record; putting it back stores nothing;
//   * a word that is not a ticker, a row already there and a row that does not fit are each named;
//   * a row with no quote says so and is never a 0; a small coin keeps its decimals; a CoinGecko price is credited;
//   * hiding a group silences that group's own missing-price note; hiding all four says how to get one back;
//   * their rows stay on screen when the board's other sources fail.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { SWRConfig } from 'swr'

vi.mock('../../../utils/jsonFetcher', () => ({ default: vi.fn() }))
const asked = vi.hoisted(() => ({ last: [], prices: {} }))
vi.mock('../../../hooks/useLivePrices', () => ({
  default: (tickers) => { asked.last = tickers; return { prices: Object.fromEntries(tickers.filter((t) => asked.prices[t]).map((t) => [t, asked.prices[t]])) } },
}))
import jsonFetcher from '../../../utils/jsonFetcher'
import { PanelListContext } from '../../../components/terminal'
import { ViewHost, savedView } from '../__tests__/panelViewHarness'
import { normalizeView } from '../../../components/terminal/panelView'
import MarketsBoardPanel from './MarketsBoardPanel'
import { MKTS_MINE_MAX, addMine, addedWords, mineOf, mineRows } from './marketsBoardModel'
import { RATES_URL } from './ratesModel'
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'

const leg = (price, chg) => ({ price, chg })
const SNAP = {
  etfs: { SPY: leg('645.12', '+0.43%'), QQQ: leg('560.40', '-0.21%'), IWM: leg('231.07', '0.00%'), DIA: leg('448.90', '+0.10%'), VIX: leg('—', '—') },
  futures: { BTC: leg('67,123.45', '-1.20%') },
}
const fail = (status) => Object.assign(new Error(`http ${status}`), { status })
let routes
const show = (saved = savedView()) => {
  const view = render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <PanelListContext.Provider value={{ open: vi.fn(), run: vi.fn(), rerun: vi.fn(), publish: vi.fn(), publishRows: vi.fn() }}>
        <ViewHost saved={saved}><MarketsBoardPanel /></ViewHost>
      </PanelListContext.Provider>
    </SWRConfig>,
  )
  return { saved, ...view }
}
const click = (id) => fireEvent.click(screen.getByTestId(id))
const type = (text) => { fireEvent.change(screen.getByTestId('terminal-mkts-add'), { target: { value: text } }); click('terminal-mkts-add-go') }

beforeEach(() => {
  routes = { '/api/snapshot': SNAP }
  asked.last = []
  asked.prices = { GLD: { price: 412.5, change_pct: 0.834 }, PEPEUSD: { price: 0.000003612, change_pct: -2.5, source: 'CoinGecko', asset_class: 'crypto' } }
  jsonFetcher.mockReset()
  jsonFetcher.mockImplementation((url) => (routes[url] ? Promise.resolve(routes[url]) : Promise.reject(fail(url === RATES_URL ? 500 : 404))))
})
afterEach(cleanup)

describe('MKTS Customize', () => {
  it('a board nobody changed stores nothing, asks for no quote and has no rows of its own', async () => {
    const { saved } = show()
    await screen.findByTestId('terminal-mkts-group-funds')
    expect(saved.writes).toBe(0)
    expect(asked.last).toEqual([])
    expect(screen.queryByTestId('terminal-mkts-group-mine')).toBeNull()
    expect(screen.queryByTestId('terminal-mkts-customize')).toBeNull()
  })

  it('adds typed rows and a suggested one, keeps them over a remount, and removing them stores nothing', async () => {
    const first = show()
    await screen.findByTestId('terminal-mkts-group-funds')
    click('terminal-mkts-edit')
    type('$gld, 12x')
    expect(screen.getByTestId('terminal-mkts-add-said').textContent).toContain('Not a ticker, left out: 12x.')
    expect(screen.getByTestId('terminal-mkts-mine-GLD-last').textContent).toBe('412.50')
    expect(screen.getByTestId('terminal-mkts-mine-GLD-chg').textContent).toBe('+0.83%')
    expect(screen.queryByTestId('terminal-mkts-idea-GLD')).toBeNull()
    click('terminal-mkts-idea-USO')
    expect(first.saved.view).toEqual({ filters: { mine: 'GLD,USO' } })
    // no quote for USO: named, never a 0, and the row stays
    expect(screen.getByTestId('terminal-mkts-mine-USO').textContent).toContain('No price right now')
    first.unmount()

    show(first.saved)
    await screen.findByTestId('terminal-mkts-mine-GLD')
    expect(asked.last).toEqual(['GLD', 'USO'])
    click('terminal-mkts-edit')
    click('terminal-mkts-remove-GLD')
    click('terminal-mkts-remove-USO')
    expect(first.saved.view).toBeNull()
    expect(screen.queryByTestId('terminal-mkts-group-mine')).toBeNull()
  })

  it('hides a group with its own missing-price note, says how many are hidden, and brings it back', async () => {
    const { saved } = show()
    expect((await screen.findByTestId('terminal-mkts-missing')).textContent).toContain('VIX')
    click('terminal-mkts-edit')
    click('terminal-mkts-show-vol')
    expect(screen.queryByTestId('terminal-mkts-group-vol')).toBeNull()
    expect(screen.queryByTestId('terminal-mkts-missing')).toBeNull()
    expect(screen.getByTestId('terminal-mkts-hidden').textContent).toBe('1 of 4 groups hidden')
    expect(screen.getByTestId('terminal-mkts-table').getAttribute('aria-label')).toBe('Markets board: index funds, Treasury yields, Bitcoin')
    expect(saved.view).toEqual({ cols: { hidden: ['vol'] } })
    click('terminal-mkts-show-vol')
    expect(screen.getByTestId('terminal-mkts-group-vol')).toBeTruthy()
    expect(saved.view).toBeNull()
  })

  it('with every group hidden it says how to get one back, and draws no empty table', async () => {
    show(savedView({ cols: { hidden: ['funds', 'vol', 'rates', 'crypto'] } }))
    expect((await screen.findByTestId('terminal-mkts-empty')).textContent).toContain('Press Customize')
    expect(screen.queryByTestId('terminal-mkts-table')).toBeNull()
  })

  it('their rows stay on screen when the snapshot and the yields both fail', async () => {
    routes = {}
    show(savedView({ filters: { mine: 'GLD' } }))
    expect(await screen.findByTestId('terminal-mkts-mine-GLD')).toBeTruthy()
    expect(screen.getByTestId('terminal-mkts-snapshot-failed')).toBeTruthy()
    expect(screen.queryByTestId('terminal-mkts-error')).toBeNull()
  })

  it('a small coin keeps its decimals, and a CoinGecko price carries its credit and its 24h change; axe', async () => {
    const { container } = show(savedView({ filters: { mine: 'PEPEUSD,GLD' } }))
    await screen.findByTestId('terminal-mkts-group-funds')
    expect(screen.getByTestId('terminal-mkts-mine-PEPEUSD-last').textContent).toBe('0.000003612')
    expect(screen.getByTestId('terminal-mkts-mine-PEPEUSD-chg').textContent).toBe('-2.50% 24h')
    expect(screen.getByTestId('terminal-mkts-mine-credit').textContent).toContain('CoinGecko')
    click('terminal-mkts-edit')
    await expectNoAxeViolations(container)
  })
})

describe('MKTS rows of their own (pure)', () => {
  it('reads the saved text, and names what a full board could not take', () => {
    expect(mineOf('GLD,,gld,1X,BRK.B')).toEqual(['GLD', 'BRK-B'])
    expect(mineOf(undefined)).toEqual([])
    const many = Array.from({ length: 14 }, (_, i) => `A${String.fromCharCode(65 + i)}`)
    const got = addMine([], many.join(' '))
    expect(got.mine).toHaveLength(MKTS_MINE_MAX)
    expect(got.over).toEqual(['AM', 'AN'])
    expect(addedWords(got)).toContain('Remove a row first')
    expect(addMine(['GLD'], 'gld').same).toEqual(['GLD'])
    // twelve long pairs do not fit the text a saved view keeps: refused by name here, not lost on save
    const long = addMine([], Array.from({ length: 12 }, (_, i) => `ABCDEFG${String.fromCharCode(65 + i)}US`).join(','))
    expect(long.over.length).toBeGreaterThan(0)
    expect(normalizeView({ filters: { mine: long.mine.join(',') } }).filters.mine).toBe(long.mine.join(','))
  })

  it('a missing, zero or malformed quote is no price, and no change is no direction', () => {
    expect(mineRows(['A', 'B', 'C'], { A: { price: 0, change_pct: 1 }, B: { price: 5, change_pct: null } }).map((r) => [r.price, r.chg, r.dir]))
      .toEqual([[null, null, null], ['5.00', null, null], [null, null, null]])
  })
})
