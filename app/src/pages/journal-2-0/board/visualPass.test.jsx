// The Journal's second visual pass: what a member could see was off, each held by one rail.
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { resolve } from 'node:path'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import OutOfCard from '../components/OutOfCard'
import EngineWidget from './EngineWidget'
import ComparisonGrid from '../components/accounts/ComparisonGrid'
import { StatCell } from '../components/insights/MyPlaybook'
import { BoardPartContext } from '../lib/tabHotkey'
import { fmtDollar } from '../lib/playbookFormat'
import ScatterView from '../components/notebook/widgets/builtViews/ScatterView'
import DrillPanel from '../components/notebook/widgets/builtViews/DrillPanel'
import ChoiceMenu from '../../../components/chart/ChoiceMenu'

const css = f => readFileSync(resolve(process.cwd(), 'src/pages/journal-2-0', f), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')
/** The declarations of every rule whose selector is `sel`, or ends its list with it. */
const rule = (text, sel) => `\n${text}`.split(`\n${sel} {`).slice(1).map(t => t.slice(0, t.indexOf('}'))).join('\n')

describe('a window opened from inside a card', () => {
  // the card is on the page first, then a button in it opens the window
  const page = (onBoard) => {
    const at = open => <div data-boards=""><div data-testid="card"><BoardPartContext.Provider value={onBoard}><OutOfCard>{open && <p>Close AVGO</p>}</OutOfCard></BoardPartContext.Provider></div></div>
    const { rerender } = render(at(false))
    rerender(at(true))
  }
  it('is drawn on the Journal\'s page, outside the card and inside the root its button tones come from', () => {
    page(true)
    const p = screen.getByText('Close AVGO')
    expect(screen.getByTestId('card').contains(p)).toBe(false)
    expect(document.querySelector('[data-boards]').contains(p)).toBe(true)
  })
  it('CONTROL: off a board it stays where it is written', () => {
    page(false)
    expect(screen.getByTestId('card').contains(screen.getByText('Close AVGO'))).toBe(true)
  })
})

describe('a widget with nothing in it', () => {
  const EMPTY = 'No closed share trades in this range. Widen the range, or log a trade.'
  const card = (over = {}) => ({ payload: { view: 'number', sourceKey: 'closed_trades', empty: EMPTY, measures: [], rows: [], scope: {}, ...over } })
  it('says "log a trade" once, and that is the link', () => {
    const { container } = render(<EngineWidget card={card()} />)
    expect(container.textContent).toBe(EMPTY)
    expect(screen.getByRole('link', { name: 'log a trade' })).toBeInTheDocument()
  })
  it('CONTROL: a sentence that does not offer it keeps the link after it', () => {
    const { container } = render(<EngineWidget card={card({ empty: 'Nothing closed yet.' })} />)
    expect(container.textContent).toBe('Nothing closed yet. Log a trade')
  })
})

describe('money on the pages under the bar', () => {
  it('an account with no trades has a plain zero and no profit factor', () => {
    render(<ComparisonGrid accounts={[{ id: 'a', name: 'New', color: 'teal', currentBalance: 25000, totalReturn: 0, totalPnl: 0, tradeCount: 0, winRate: null, profitFactor: null, maxDrawdown: 0, maxDrawdownPct: 0 }]} />)
    expect(screen.getAllByText('$0.00')).toHaveLength(2)
    expect(screen.queryByText('∞')).toBeNull()
  })
  it('CONTROL: wins and no losses is still an endless profit factor', () => {
    render(<ComparisonGrid accounts={[{ id: 'a', name: 'New', color: 'teal', currentBalance: 1, totalReturn: 0.1, totalPnl: 5, tradeCount: 2, avgWin: 2.5, profitFactor: null, maxDrawdown: 0 }]} />)
    expect(screen.getByText('∞')).toBeInTheDocument()
  })
  it('an account whose only trade was closed at its entry price has no profit factor either', () => {
    render(<ComparisonGrid accounts={[{ id: 'a', name: 'New', color: 'teal', currentBalance: 1, totalReturn: 0, totalPnl: 0, tradeCount: 1, avgWin: null, profitFactor: null, maxDrawdown: 0 }]} />)
    expect(screen.queryByText('∞')).toBeNull()
    expect(screen.getByRole('row', { name: /^Profit factor/ })).toHaveTextContent('Profit factor—')
  })
  it('My Playbook groups its thousands, and only a signed figure wears a colour', () => {
    expect([fmtDollar(38672.13), fmtDollar(-1959.28), fmtDollar(0)]).toEqual(['+$38,672.13', '-$1,959.28', '$0.00'])
    const cell = (v, fmt) => <StatCell label="x" stat={{ value: v, n: 31, band: 'ok' }} fmt={fmt} onDrill={() => {}} />
    const { rerender } = render(<MemoryRouter>{cell(-5, fmtDollar)}</MemoryRouter>)
    expect(screen.getByRole('button')).toHaveAttribute('data-tone', 'down')
    rerender(<MemoryRouter>{cell(0.5, v => `${v * 100}%`)}</MemoryRouter>)
    expect(screen.getByRole('button')).not.toHaveAttribute('data-tone')
  })
})

describe('a phone shows the whole of it', () => {
  it('two fields side by side may shrink: a number field\'s own width pushed Entry price off the screen', () => {
    const form = css('components/formParts.module.css')
    expect(rule(form, '.row, .row3')).toContain('repeat(2, minmax(0, 1fr))')
    expect(rule(form, '.moneyInput')).toContain('min-width: 0')
    expect(rule(form, '.field')).toContain('min-width: 0')
  })
  it('the legs of an option strategy stand two fields to a line, not in a table wider than the screen', () => {
    const legs = css('components/options/optionForm.module.css')
    expect(legs).toMatch(/max-width: 640px\) \{[\s\S]*\[data-legs='each'\], \[data-legs='custom'\]\) \{ --cols: repeat\(2, minmax\(0, 1fr\)\)/)
    expect(rule(legs, '.cell')).toContain('min-width: 0')
  })
  it('the day page is as wide as the phone, not as its table', () => {
    expect(css('components/calendar/DayDetailPage.module.css')).toMatch(/max-width: 1024px\) \{\s*\.layout \{ grid-template-columns: minmax\(0, 1fr\)/)
  })
})

describe('the printed report', () => {
  const report = css('components/ReportPage.module.css')
  it('is white paper with inks of its own, never the app theme\'s', () => {
    const wrap = rule(report, '.wrap')
    for (const ink of ['--text', '--text-bright', '--text-muted']) expect(wrap).toMatch(new RegExp(`\\s${ink}: #`))
    expect(report).not.toMatch(/\bcolor: var\(--bg\)/)
  })
  it('its number columns line up on the right', () => {
    expect(rule(report, '.table .right')).toContain('text-align: right')
  })
})

describe('a chart on a board', () => {
  // The chart brings its own card, which may be white on a dark page: whatever the board drew under it showed as a dark
  // line round it and dark arcs in its corners.
  it('has nothing of the board\'s own card round it, whatever card the board gives', () => {
    const sheet = css('board/Board.module.css')
    const bare = rule(sheet, '.w.w[data-in-chart]')
    for (const said of ['background: transparent', 'border-color: transparent', 'box-shadow: none']) expect(bare).toContain(said)
    // the heaviest rule it has to win over (a card with colours of its own) weighs the same, so it stands after them all
    const at = (sel) => { const i = sheet.indexOf(`\n${sel} {`); expect(i, sel).toBeGreaterThan(-1); return i }
    const own = ".w[data-own-colours]:is([data-card='outlined'], [data-card='bare'], [data-card='bare']:hover)"
    for (const sel of [own, ".w[data-card='filled']", ".w[data-card='outlined']"]) expect(at('.w.w[data-in-chart]')).toBeGreaterThan(at(sel))
  })
})

describe('a map of trades (one dot each) on a board', () => {
  const params = { view: 'scatter', sourceKey: 'closed_trades', scope: {}, value: {}, coverage: [], measures: [
    { label: 'Days held', fmt: 'number', kind: 'sum', unit: 'trades' }, { label: 'Net P&L', fmt: 'money', kind: 'sum', unit: 'trades' }],
  points: [['AVGO', 2, 1800, 'win'], ['HOOD', 9, -640, 'loss'], ['PLTR', 21, 3900, 'win']].map(([id, x, y, r]) => ({ id, label: id, x, y, r })) }
  const ticks = (c, axis) => [...c.querySelectorAll(`[data-tick="${axis}"]`)].map(t => t.textContent)
  it('has round values up its side and along its foot, not the two odd ends of the data', () => {
    const { container } = render(<ScatterView params={params} width={600} height={300} board />)
    expect(ticks(container, 'y')).toEqual(['$0', '$1k', '$2k', '$3k', '$4k'])
    expect(ticks(container, 'x')).toEqual(['5', '10', '15', '20'])
  })
  it('CONTROL: in a note it is drawn as it was', () => {
    const { container } = render(<ScatterView params={params} width={600} />)
    expect([ticks(container, 'x'), container.querySelectorAll('[data-axis]').length]).toEqual([[], 2])
  })
})

it('a losing day in the month map wears a minus, so it does not depend on its colour', () => {
  expect(rule(css('board/Board.module.css'), ".heatCell[data-dir='down']")).toContain('linear-gradient')
})

describe('a list of choices', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  const tops = (touch) => {
    vi.stubGlobal('matchMedia', () => ({ matches: touch, addEventListener() {}, removeEventListener() {} }))
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 200, top: 700, bottom: 730, width: 200, height: 30 })
    const { unmount } = render(<ChoiceMenu ariaLabel="Range" value="0" options={Array.from({ length: 10 }, (_, i) => ({ value: String(i), label: `r${i}` }))} />)
    fireEvent.click(screen.getByRole('button', { name: /Range/ }))
    const top = parseInt(screen.getByRole('listbox').style.top, 10)
    unmount(); vi.restoreAllMocks()
    return top
  }
  it('opens above its button by its whole height, the taller one on touch', () => {
    expect([tops(false), tops(true)]).toEqual([700 - 4 - 320, 700 - 4 - 462])
  })
})

describe('the trades behind a figure', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  const list = async (setups) => {
    const rows = setups.map((setup, i) => ({ id: `t${i}`, symbol: ['AVGO', 'HOOD'][i], side: 'Long', day: '2026-12-01', net: 5, r: 1, setup, flagged: false }))
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ sourceKey: 'closed_trades', rows, total: 2 }) })))
    const { unmount } = render(<MemoryRouter><DrillPanel params={{ sourceKey: 'closed_trades', def: {} }} cell={{}} what="Flag" onClose={() => {}} board detached /></MemoryRouter>)
    const items = (await screen.findAllByRole('listitem')).map(li => [li.hasAttribute('data-why'), /Flag|Base/.test(li.textContent)])
    unmount()
    return items
  }
  it('is headed by what was pressed and how many are behind it', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ rows: [{ id: 't1', symbol: 'AVGO', side: 'Long', day: '2026-12-01', net: 5, r: 1 }], more: 20 }) })))
    render(<MemoryRouter><DrillPanel params={{ sourceKey: 'closed_trades', def: {} }} cell={{}} what="Breakout" onClose={() => {}} board detached /></MemoryRouter>)
    const panel = screen.getByRole('dialog', { name: 'Breakout: the trades behind it' })
    await screen.findByText('21 trades')
    expect(panel.textContent).toMatch(/^Breakout21 trades/)
    expect(panel.textContent).not.toContain('Behind')
  })
  it('says the setup only where the rows differ in it, and marks the row that has one (a phone gives it a line)', async () => {
    expect(await list(['Flag', 'Base'])).toEqual([[true, true], [true, true]])
    expect(await list(['Flag', ''])).toEqual([[true, true], [false, false]])
    expect(await list(['Flag', 'Flag'])).toEqual([[false, false], [false, false]])
  })
})
