import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { Figure, Figures, Help, Part, StatTable, TradesButton } from './parts'
import { giveSetup, hourWord, inside, noOpenDayText, noSetupText, plural, rateOf, rateText, rateWithCount, rText, tooFew, withoutSetup } from './partWords'

afterEach(() => { document.documentElement.removeAttribute('data-privacy') })

describe('the words of a figure', () => {
  it('a rate has its count, and under ten there is the count alone', () => {
    expect(rateText(0.6, 30, 18)).toBe('60% (18 of 30)')
    expect(rateText(0.714, 7, 5)).toBe('5 of 7')
    expect(rateText(1, 2, 2)).toBe('2 of 2')
    expect(rateText(0.6, 30)).toBe('60%')           // the count of wins is not known
    expect(rateText(null, 30, 0)).toBe('—')
    expect(rateText(0, 0, 0)).toBe('—')
  })
  // Until 2026-12-31 half of the tables had "5 of 8" and the other half "63%" for the same trades.
  it('the rate of a counted row: under ten wins and losses their count, from ten on the percent, never more than it knows', () => {
    const row = (winCount, lossCount, winRate = winCount / (winCount + lossCount)) => ({ winRate, winCount, lossCount, tradeCount: winCount + lossCount + 1 })
    expect([row(5, 3), row(2, 0), row(5, 4), row(5, 5), row(18, 12)].map(rateOf)).toEqual(['5 of 8', '2 of 2', '5 of 9', '50%', '60%'])
    expect([row(5, 3), row(5, 5), row(18, 12)].map(rateWithCount)).toEqual(['5 of 8', '50% (5 of 10)', '60% (18 of 30)'])
    expect([rateOf, rateWithCount].map((of) => of({ winRate: null, winCount: 0, lossCount: 0, tradeCount: 3 }))).toEqual(['—', '—'])      // all of them broke even
    expect([rateOf, rateWithCount].map((of) => of({ winRate: 0.6, tradeCount: 5 }))).toEqual(['60%', '60%'])      // an answer that does not count them
  })
  it('the trades of no setup: how many they are, and the way to give them one', () => {
    expect([noSetupText(1), noSetupText(9)]).toEqual(['1 closed trade has no setup and is not here.', '9 closed trades have no setup and are not here.'])
    expect([giveSetup(1), giveSetup(9)]).toEqual(['Give it a setup', 'Give them a setup'])
    const counted = (tradeCount, ...of) => withoutSetup({ tradeCount, attribution: { bySetup: of.map((n) => ({ tradeCount: n })) } })
    expect([counted(37, 20, 8), counted(28, 20, 8), counted(4), withoutSetup(null)]).toEqual([9, 0, 4, 0])
  })
  it('a trade whose opening day nobody knows is in no group of time held, and that is said', () => {
    expect([noOpenDayText(1), noOpenDayText(3), noOpenDayText(2, false)]).toEqual([
      '1 trade has no opening day and is not under time held.', '3 trades have no opening day and are not under time held.', 'No opening day was logged, so there is nothing by time held.',
    ])
  })
  it('ten is enough to judge, nine is not, and no count is not', () => {
    expect([10, 9, 0, undefined, NaN].map(tooFew)).toEqual([false, true, true, true, true])
  })
  it('an R has its sign, and one that rounds to nothing has none', () => {
    expect([1.234, -0.5, 0.001, -0.001, 0, null, NaN].map(rText)).toEqual(['+1.23R', '-0.50R', '0.00R', '0.00R', '0.00R', '—', '—'])
  })
  it('counts, hours and names inside a line', () => {
    expect([plural(1, 'trade'), plural(1200, 'trade'), plural(0, 'entry', 'entries')]).toEqual(['1 trade', '1,200 trades', '0 entries'])
    expect([0, 9, 12, 15].map(hourWord)).toEqual(['12 AM', '9 AM', '12 PM', '3 PM'])
    expect(['Results in R', 'P&L', 'Win rate'].map(inside)).toEqual(['results in R', 'P&L', 'win rate'])
  })
})

describe('Figures', () => {
  const cols = (figures) => { const v = render(<Figures>{figures.map(([label, value, more], i) => <Figure key={i} label={label} value={value} {...more} />)}</Figures>); const n = v.container.querySelector('dl').dataset.cols; v.unmount(); return Number(n) }
  const lead = ['Result', '+$84,335.54', { lead: true }]
  const short = (n) => Array.from({ length: n }, () => ['Peak P&L', '+$86,487.20'])

  it('a phone gets three columns where the words are short and the rows fill up', () => {
    expect([[lead, ...short(4)], [lead, ...short(3)], short(5), short(3)].map(cols)).toEqual([3, 3, 3, 3])
  })
  it('it gets two where a name or a value is long, or three would leave one figure alone', () => {
    expect(cols([lead, ...short(3), ['Win rate', '55% (129 of 236)']])).toBe(2)
    expect(cols([lead, ...short(3), ['Longest winning streak', '7 wins']])).toBe(2)
    expect([short(4), [lead, ...short(2)]].map(cols)).toEqual([2, 2])
  })
  it('a figure that is not there does not count', () => {
    const v = render(<Figures><Figure label="A" value="1" />{null}{false}<Figure label="B" value="2" /><Figure label="C" value="3" /></Figures>)
    expect(v.container.querySelector('dl')).toHaveAttribute('data-cols', '3')
  })

  it('where a few would fall onto a second row, the rows are halved', () => {
    // A row of boxes 100 wide and 32 apart that wraps at `room`.
    const widest = (count, room, css = 'display: flex; column-gap: 32px') => {
      const per = Math.floor((room + 32) / 132)
      const rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
        const i = [...(this.parentElement?.children || [])].indexOf(this)
        const left = (i % per) * 132, top = Math.floor(i / per) * 60
        return { left, top, right: left + 100, bottom: top + 40, width: 100, height: 40 }
      })
      const styled = vi.spyOn(globalThis, 'getComputedStyle').mockReturnValue(Object.fromEntries(css.split('; ').map((c) => c.split(': ')).map(([k, v]) => [k.replace(/-(.)/g, (_, l) => l.toUpperCase()), v])))
      const v = render(<Figures>{Array.from({ length: count }, (_, i) => <Figure key={i} label={`L${i}`} value={i} />)}</Figures>)
      const max = v.container.querySelector('dl').style.maxWidth
      v.unmount(); rects.mockRestore(); styled.mockRestore()
      return max
    }
    expect([7, 6, 5, 4].map((n) => widest(n, (n - 1) * 132))).toEqual(['497px', '365px', '365px', '233px'])   // 4+3, 3+3, 3+2, 2+2
    expect([widest(7, 5 * 132), widest(9, 7 * 132)]).toEqual(['497px', '629px'])   // 5+2 is 4+3, 7+2 is 5+4
    expect([widest(7, 7 * 132), widest(7, 4 * 132), widest(7, 3 * 132), widest(3, 2 * 132)]).toEqual(['', '', '', ''])   // one row, even already, three rows, three figures
    expect(widest(5, 4 * 132, 'display: grid; column-gap: 16px')).toBe('')   // the phone's columns
  })
})

describe('Figure', () => {
  const dd = (props) => { const v = render(<Figures><Figure label="L" value="V" {...props} /></Figures>); const el = v.container.querySelector('dd'); v.unmount(); return el }
  it('takes its colour from the sign, and none where it stands on too few trades or on nothing', () => {
    expect(dd({ sign: 2 })).toHaveAttribute('data-tone', 'up')
    expect(dd({ sign: -2 })).toHaveAttribute('data-tone', 'down')
    for (const props of [{ sign: 0 }, { sign: null }, {}, { sign: 2, few: true }]) expect(dd(props)).not.toHaveAttribute('data-tone')
  })
  it('money is masked in privacy mode', () => {
    expect(dd({ money: true })).toHaveAttribute('data-private')
    expect(dd({})).not.toHaveAttribute('data-private')
  })
})

describe('StatTable', () => {
  const rows = [{ name: 'A', pnl: 300, n: 12 }, { name: 'B', pnl: -100, n: 3 }, { name: 'C', pnl: 0, n: 40 }]
  const columns = [
    { key: 'name', label: 'Name', cell: (r) => r.name },
    { key: 'pnl', label: 'P&L', main: true, money: true, bar: (r) => r.pnl, sign: (r) => r.pnl, cell: (r) => `$${r.pnl}` },
    { key: 'go', label: 'Open', blank: true, cell: (r) => <button type="button">Open {r.name}</button> },
  ]
  const draw = (props = {}) => render(<StatTable label="T" columns={columns} rows={rows} keyOf={(r) => r.name} countOf={(r) => r.n} {...props} />)
  const row = (name) => screen.getByRole('rowheader', { name: new RegExp(`^${name}`) }).closest('tr')
  const bar = (name) => row(name).querySelector('[style] i')
  const zero = (name) => row(name).querySelector('[style*="--zero"]').style.getPropertyValue('--zero')

  it('is a table with a name, a header to each column and to each row', () => {
    draw()
    const table = screen.getByRole('table', { name: 'T' })
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Name', 'P&L', 'Open'])
    expect(within(table).getByText('Open')).toHaveClass('sr-only')     // the column of buttons is named for a screen reader
    expect(within(table).getAllByRole('rowheader')).toHaveLength(3)
  })

  it('draws each result from one zero line on one scale: up to its right, down to its left, nothing for nothing', () => {
    draw()
    // -100 to 300: the zero line stands at a quarter.
    for (const name of ['A', 'B', 'C']) expect(zero(name)).toBe('25%')
    expect([bar('A').dataset.sign, bar('A').style.left, bar('A').style.width]).toEqual(['up', '25%', '75%'])
    expect([bar('B').dataset.sign, bar('B').style.left, bar('B').style.width]).toEqual(['down', '0%', '25%'])
    expect(bar('C')).toBeNull()
  })

  it('two lists that must compare share the scale they are given', () => {
    draw({ scale: [600, -200] })
    expect(bar('A').style.width).toBe('37.5%')
  })

  it('says it under the name where a row has too few trades, and only there', () => {
    draw({ noteOf: (r) => (r.name === 'A' ? 'a note' : null) })
    expect(within(row('B')).getByText('Too few to judge')).toBeInTheDocument()
    expect(row('B')).toHaveAttribute('data-few')
    for (const name of ['A', 'C']) expect(within(row(name)).queryByText('Too few to judge')).toBeNull()
    expect(within(row('A')).getByText('a note')).toBeInTheDocument()
  })

  // Until 2026-12-31 the words stood under every single name, twelve times on one page.
  describe('where every row has too few', () => {
    const said = () => screen.queryAllByText(/^Too few/).map((el) => el.textContent)
    it('it is said once, under the table, and the figures of the rows stay quiet', () => {
      const { container } = draw({ rows: rows.map((r) => ({ ...r, n: 3 })) })
      expect(said()).toEqual(['Too few trades in each to judge yet.'])
      expect(container.querySelector('table').contains(screen.getByText(/^Too few/))).toBe(false)
      for (const name of ['A', 'B', 'C']) expect(row(name)).toHaveAttribute('data-few')
    })
    it('one row alone has no "each"', () => {
      draw({ rows: [rows[1]] })
      expect(said()).toEqual(['Too few trades to judge yet.'])
    })
    it('a row with nothing to judge does not count: the others are still every one of them', () => {
      draw({ rows: rows.map((r) => ({ ...r, n: r.name === 'C' ? Infinity : 3 })) })
      expect(said()).toEqual(['Too few trades in each to judge yet.'])
      expect(row('C')).not.toHaveAttribute('data-few')
    })
    it('a table that does not say how many trades its rows stand on says nothing', () => {
      draw({ countOf: undefined })
      expect(said()).toEqual([])
    })
  })

  // Under 1024 px the headings are hidden and each figure has its name beside it, except the main one.
  describe('on a narrow card', () => {
    const css = readFileSync(join(process.cwd(), 'src/pages/journal-2-0/components/analytics/parts.module.css'), 'utf8')
    const said = [columns[0], { ...columns[1], label: 'Expectancy', said: true, title: 'What it is' }, columns[2]]

    it('a main figure that is no total is marked, with the name to print before it; a total is not', () => {
      const { unmount } = draw({ columns: said })
      expect(screen.getByRole('table')).toHaveAttribute('data-said')
      expect(row('A').querySelector('td[data-main]')).toHaveAttribute('data-said')
      expect(row('A').querySelector('td[data-main]')).toHaveAttribute('data-label', 'Expectancy')
      expect(screen.getByRole('columnheader', { name: 'Expectancy' })).toHaveAttribute('title', 'What it is')
      unmount()
      draw()
      expect(document.querySelectorAll('[data-said]')).toHaveLength(0)
      expect(css).toMatch(/\.table\[data-narrow\] tbody td\[data-said\]::before \{ content: attr\(data-label\)/)
    })

    it('a table that asks for it keeps its first heading over the rows', () => {
      const { unmount } = draw({ titled: true })
      expect(screen.getByRole('table')).toHaveAttribute('data-titled')
      unmount()
      draw()
      expect(screen.getByRole('table')).not.toHaveAttribute('data-titled')
      expect(css).toMatch(/\.table\[data-narrow\]\[data-titled\] thead \{[^}]*position: static;[^}]*clip-path: none;/)
      expect(css).toMatch(/\.table\[data-narrow\]\[data-titled\] thead th:not\(:first-child\) \{[^}]*clip-path: inset\(50%\);/)
    })
  })

  describe('how wide it needs to be', () => {
    const cols = [{ key: 'name', label: 'Name', cell: (r) => r.name }, { key: 'a', label: 'A', cell: () => 1 }]     // 196px, by the number of columns
    let tell; let box; let table
    beforeEach(() => {
      box = 0; table = 0
      vi.stubGlobal('ResizeObserver', class { constructor(fn) { tell = fn } observe() {} disconnect() {} })
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => box)
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => table)
    })
    afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })
    const at = (w, t = w) => { box = w; table = t; act(() => tell()); return screen.getByRole('table').dataset.narrow ?? 'wide' }

    it('columns side by side where they fit, a row under a row where not', () => {
      render(<StatTable label="T" columns={cols} rows={[{ name: 'A' }]} keyOf={(r) => r.name} />)
      expect(at(600)).toBe('wide')
      expect(at(190)).toBe('phone')
      expect(at(600)).toBe('wide')
    })
    it('long words that would stick out of the card count too, and it opens again only when they fit', () => {
      render(<StatTable label="T" columns={cols} rows={[{ name: 'A' }]} keyOf={(r) => r.name} />)
      expect(at(600, 640)).toBe('card')
      expect(at(630)).toBe('card')
      expect(at(640)).toBe('wide')
    })
  })

  it('a short name stays on one line, a long one may break', () => {
    render(<StatTable label="T" columns={[{ key: 'n', label: 'N', cell: (r) => r.n }]} rows={[{ n: 'Pullback to 21 EMA' }, { n: 'Pullback to the 21 day average after earnings' }]} keyOf={(r) => r.n} />)
    expect(screen.getAllByRole('rowheader').map((th) => th.hasAttribute('data-short'))).toEqual([true, false])
  })

  it('a figure that is not known is marked, so that a narrow card can leave it out; the result itself always stands', () => {
    const cols = [{ key: 'name', label: 'Name', cell: (r) => r.name }, { key: 'pnl', label: 'P&L', main: true, cell: () => '—' }, { key: 'r', label: 'R', cell: (r) => r.r ?? '—' }]
    render(<StatTable label="T" columns={cols} rows={[{ name: 'A', r: '+1.00R' }, { name: 'B' }]} keyOf={(r) => r.name} />)
    const marked = (label) => screen.getAllByRole('cell').filter((td) => td.dataset.label === label).map((td) => td.hasAttribute('data-unknown'))
    expect(marked('R')).toEqual([false, true])
    expect(marked('P&L')).toEqual([false, false])
  })

  it('in privacy mode the amounts are masked and no bar is drawn: its length and colour are the result', () => {
    document.documentElement.setAttribute('data-privacy', 'on')
    draw()
    expect(screen.getByText('$300')).toHaveAttribute('data-private')
    for (const name of ['A', 'B', 'C']) {
      expect(bar(name)).toBeNull()
      expect(row(name).querySelector('[style*="--zero"]')).toBeNull()
      expect(row(name).querySelector('[data-none]')).not.toBeNull()
    }
  })
})

describe('TradesButton', () => {
  it('is the number, and says whose trades it opens', () => {
    const open = vi.fn()
    render(<><TradesButton n={8} of="NVDA" onClick={open} /><TradesButton n={1} of="short" onClick={open} /></>)
    const one = screen.getByRole('button', { name: 'View 1 short trade in the journal' })
    expect(screen.getByRole('button', { name: 'View 8 NVDA trades in the journal' }).textContent).toBe('8')
    fireEvent.click(one)
    expect(open).toHaveBeenCalledTimes(1)
  })
})

describe('Part and its "?"', () => {
  it('has its name as a heading and a "?" only where there is something to explain', () => {
    const { rerender } = render(<Part title="Results in R">x</Part>)
    expect(screen.getByRole('heading', { name: 'Results in R' })).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
    rerender(<Part title="Results in R" help="What it is.">x</Part>)
    expect(screen.getByRole('button', { name: 'About results in R' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('opens beside its button, closes with Escape (and gives the focus back), with a press outside and when the page scrolls', () => {
    render(<><Help about="that">Words.</Help><p>outside</p></>)
    const btn = screen.getByRole('button', { name: 'About that' })
    const shown = () => screen.queryByRole('note')
    fireEvent.click(btn)
    expect(shown()).toHaveTextContent('Words.')
    expect(btn).toHaveAttribute('aria-controls', shown().id)
    fireEvent.pointerDown(shown())
    expect(shown()).not.toBeNull()
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(shown()).toBeNull()
    expect(btn).toHaveFocus()
    fireEvent.click(btn)
    fireEvent.pointerDown(screen.getByText('outside'))
    expect(shown()).toBeNull()
    fireEvent.click(btn)
    fireEvent.scroll(window)
    expect(shown()).toBeNull()
    fireEvent.click(btn)
    fireEvent.click(btn)
    expect(shown()).toBeNull()
  })

  it('Escape closes the "?" and not the window it stands in', () => {
    let closed = 0
    const onKey = () => { closed += 1 }
    window.addEventListener('keydown', onKey)
    render(<Help about="that">Words.</Help>)
    fireEvent.click(screen.getByRole('button', { name: 'About that' }))
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(closed).toBe(0)
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(closed).toBe(1)
    window.removeEventListener('keydown', onKey)
  })
})
