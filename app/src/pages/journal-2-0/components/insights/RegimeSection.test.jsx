import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import RegimeSection from './RegimeSection'

const analytics = {
  regime: {
    byRegime: [
      { regime: 'green', tradeCount: 24, winRate: 0.6522, winCount: 15, lossCount: 8, avgR: 0.9, expectancy: 88.5 },
      { regime: 'red', tradeCount: 5, winRate: 0.4, winCount: 2, lossCount: 3, avgR: -0.3, expectancy: -40 },
    ],
    unknownCount: 7,
  },
}
const open = (data = analytics) => render(<RegimeSection analytics={data} />)
const rowOf = (name) => screen.getByRole('rowheader', { name: new RegExp(`^${name}`) }).closest('tr')
const cell = (row, label) => [...row.querySelectorAll('td')].find((td) => td.dataset.label === label)
const help = () => { fireEvent.click(screen.getByRole('button', { name: 'About results by market backdrop' })); return screen.getByRole('note') }

describe('RegimeSection', () => {
  it('has a row to a backdrop, with the result a trade, the trades and the rates', () => {
    open()
    const row = rowOf('Green')
    expect(cell(row, 'Expectancy').textContent).toBe('+$88.50')
    expect(cell(row, 'Expectancy').querySelector('[data-private]')).not.toBeNull()
    expect(cell(row, 'Trades').textContent).toBe('24')
    expect(cell(row, 'Win rate').textContent).toBe('65%')
    expect(cell(row, 'Average R').textContent).toBe('+0.90R')
    expect(cell(rowOf('Red'), 'Expectancy').textContent).toBe('-$40.00')
    expect(cell(rowOf('Red'), 'Win rate').textContent).toBe('2 of 5')
  })

  // On a phone the headings are gone: "+$88.50, Trades 24" read as what 24 trades made together.
  it('what a trade made keeps its name on a narrow card', () => {
    open()
    expect(rowOf('Green').querySelector('td[data-main]')).toHaveAttribute('data-said')
  })

  // O8: one word for the backdrop. The bucket key stays `amber`; the member reads Yellow (regimeWords.js).
  it('O8: the amber bucket reads Yellow in its row and in the help, and an id the map does not hold reads Unknown', () => {
    const { container } = open({ regime: { byRegime: [
      { regime: 'amber', tradeCount: 12, winRate: 0.5, avgR: 0.1, expectancy: 10 },
      { regime: 'constructor', tradeCount: 3, winRate: 0.3, avgR: -0.1, expectancy: -5 },
    ], unknownCount: 0 } })
    expect(rowOf('Yellow')).toBeInTheDocument()
    expect(rowOf('Unknown')).toBeInTheDocument()
    const box = help()
    expect(within(box).getByText('Yellow')).toBeInTheDocument()
    expect(`${container.textContent} ${box.textContent}`).not.toMatch(/amber|constructor|undefined|function/i)
  })

  it('says it where a backdrop has too few trades to judge, and only there', () => {
    open()
    expect(within(rowOf('Red')).getByText('Too few to judge')).toBeInTheDocument()
    expect(within(rowOf('Green')).queryByText('Too few to judge')).toBeNull()
  })

  it('counts the trades without a backdrop out loud, and says nothing where there are none', () => {
    open().unmount()
    const { rerender } = open()
    expect(screen.getByText('7 trades have no backdrop, imported or logged before it was kept, and are not in any row.')).toBeInTheDocument()
    rerender(<RegimeSection analytics={{ regime: { ...analytics.regime, unknownCount: 1 } }} />)
    expect(screen.getByText('1 trade has no backdrop, imported or logged before it was kept, and is not in any row.')).toBeInTheDocument()
    rerender(<RegimeSection analytics={{ regime: { ...analytics.regime, unknownCount: 0 } }} />)
    expect(screen.queryByText(/no backdrop/)).toBeNull()
  })

  it.each([['an empty list', { regime: { byRegime: [], unknownCount: 0 } }], ['no list at all', {}]])('%s: one line, no table', (_, data) => {
    open(data)
    expect(screen.getByText(/^No trades with a market backdrop yet\./)).toBeInTheDocument()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('option trades have none: they are counted out loud, and a list of them alone is not "none yet"', () => {
    const { rerender } = render(<RegimeSection analytics={{ regime: { ...analytics.regime, unknownCount: 0 }, strategyCount: 4 }} />)
    expect(screen.getByText('4 option trades are not in any row: a backdrop is kept with share trades only.')).toBeInTheDocument()
    rerender(<RegimeSection analytics={{ regime: { byRegime: [], unknownCount: 0 }, strategyCount: 1 }} />)
    expect(screen.getByText('None of these trades has a market backdrop. Every share trade you log on a day with a market reading is counted here.')).toBeInTheDocument()
    expect(screen.getByText('1 option trade is not in it: a backdrop is kept with share trades only.')).toBeInTheDocument()
    expect(screen.queryByText(/backdrop yet/)).toBeNull()
  })

  it('what a backdrop is stands behind the "?"', () => {
    open()
    expect(screen.queryByText(/How friendly the market was/)).toBeNull()
    expect(within(help()).getByText('How friendly the market was on the day you entered.')).toBeInTheDocument()
    expect(within(screen.getByRole('note')).getAllByRole('listitem')).toHaveLength(4)
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(screen.queryByRole('note')).toBeNull()
  })

  // PACKET-W CP1 (fingerprint 425778f2c): the word "regime" is retired from every rendered string. The bucket keys and
  // the `regime`/`byRegime` field names are untouched, but a member never reads the bare word.
  it.each([['with rows', analytics], ['empty', { regime: { byRegime: [], unknownCount: 0 } }]])('never says "regime" to the member, %s', (_, data) => {
    open(data)
    help()
    expect(document.body.textContent).not.toMatch(/\bregimes?\b/i)
  })

  it('renders no emoji (all iconography via UIcon)', () => {
    const { container } = open()
    expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u)
  })
})
