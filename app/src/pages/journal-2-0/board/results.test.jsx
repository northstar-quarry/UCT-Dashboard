// The Results strip: which figures it shows, that each is the catalogue's own number, and that a figure opens its trades.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { FIGURES, FIRST_FIGURES, RESULTS, figuresOf, figuresPatch, stripFit, stripTypes } from './results'
import { cardOf, cardsFor, emptyOf, explained, widgetDef } from './widgetRegistry'
import ResultsStrip from './ResultsStrip'

const drills = vi.hoisted(() => [])
vi.mock('../components/notebook/widgets/builtViews/DrillPanel', () => ({ default: ({ what, onClose }) => { drills.push(what); return <div data-testid="drill"><button type="button" onClick={() => onClose(true)}>close</button></div> } }))

const strip = (opts) => ({ id: 'w-1', type: 'results', x: 0, y: 0, w: 12, h: 3, ...(opts ? { opts } : {}) })
afterEach(() => { cleanup(); drills.length = 0 })

describe('which figures the strip shows', () => {
  it('starts with seven, and always in the same order whatever order they were ticked in', () => {
    expect(figuresOf(strip()).map(f => f.id)).toEqual([...FIRST_FIGURES])
    expect(FIRST_FIGURES).toHaveLength(7)
    expect(figuresOf(strip({ figs: ['fees', 'net_pnl'] })).map(f => f.id)).toEqual(['net_pnl', 'fees'])
    expect(figuresOf(strip({ figs: ['no-such-figure'] })).map(f => f.id)).toEqual([...FIRST_FIGURES])
  })
  it('stores nothing for the first seven, and refuses an empty strip', () => {
    expect(figuresPatch(strip(), 'fees', true).figs).toEqual([...FIRST_FIGURES, 'fees'])
    expect(figuresPatch(strip({ figs: [...FIRST_FIGURES, 'fees'] }), 'fees', false)).toEqual({ figs: undefined })
    expect(figuresPatch(strip({ figs: ['net_pnl'] }), 'net_pnl', false)).toBeNull()
  })
  it('every figure is a number of a widget in the list, asked for with that widget\'s own plan', () => {
    for (const f of FIGURES) {
      const plan = widgetDef(f.type)?.plan
      expect(plan, f.id).toBeTruthy()
      expect(plan.measures.map(x => x.key), `${f.type} has ${f.id}`).toContain(f.id)
      expect(plan.split, f.type).toBeFalsy()
    }
    const cards = cardsFor(strip(), { range: 'last_90d' })
    expect(cards.map(c => c.key)).toEqual(stripTypes(strip()).map(t => `w-1:${t}`))
    for (const c of cards) expect(c.def).toBe(widgetDef(c.key.split(':')[1]).plan)
    expect(RESULTS.strip).toBe(true)
  })
})

const answer = (type, values, more = {}) => {
  const measures = widgetDef(type).plan.measures
  const row = Object.fromEntries(measures.flatMap((x, i) => [[`v${i + 1}`, values[i]], [`n${i + 1}`, 60], [`s${i + 1}`, '']]))
  return { payload: { view: 'number', def: { measures }, measures: measures.map(x => ({ label: { net_pnl: 'Net P&L', win_rate: 'Win rate' }[x.key] || x.key, fmt: x.key === 'win_rate' ? 'percent' : 'money' })), value: { ...row, n: 60 }, count: 60, ...more } }
}
const draw = (widget, cards, more = {}) => render(<MemoryRouter><ResultsStrip widget={widget} card={cardOf(cards, widget)} {...more} /></MemoryRouter>)

describe('the strip on a board', () => {
  const two = strip({ figs: ['net_pnl', 'win_rate'] })
  const cards = { 'w-1:net-pnl': answer('net-pnl', [23707.4]), 'w-1:win-rate': answer('win-rate', [56.7]) }
  it('waits for all of its answers, then shows each figure with what it was made from said once', () => {
    draw(two, { 'w-1:net-pnl': cards['w-1:net-pnl'] })
    expect(screen.queryByTestId('results-strip')).toBeNull()
    cleanup()
    draw(two, cards)
    const figs = [...screen.getByTestId('results-strip').querySelectorAll('[data-figure]')]
    expect(figs.map(f => f.dataset.figure)).toEqual(['net_pnl', 'win_rate'])
    expect(figs[0].textContent).toContain('Net P&L')
    expect(figs[0].textContent).toContain('23,707')
    expect(figs[1].textContent).toContain('56.7')
    expect(figs[0].textContent).toMatch(/60/)
    expect(figs[1].textContent).not.toMatch(/60 /)
  })
  it('a figure opens the trades behind it, and only where a click may', () => {
    draw(two, cards)
    const net = screen.getByTestId('results-strip').querySelector('[data-figure="net_pnl"]')
    fireEvent.click(net)
    expect(drills).toEqual(['Net P&L'])
    fireEvent.click(within(screen.getByTestId('drill')).getByRole('button', { name: 'close' }))
    expect(screen.queryByTestId('drill')).toBeNull()
    cleanup()
    draw(two, cards, { drillable: false })
    fireEvent.click(screen.getByTestId('results-strip').querySelector('[data-figure="net_pnl"]'))
    expect(screen.queryByTestId('drill')).toBeNull()
  })
  it('one answer that failed is a dash with its reason, never a figure made up; all of them empty is one sentence', () => {
    draw(two, { ...cards, 'w-1:win-rate': { message: 'Could not be read.' } })
    const rate = screen.getByTestId('results-strip').querySelector('[data-figure="win_rate"]')
    expect(rate.textContent).toContain('—')
    expect(rate.getAttribute('title')).toBe('Could not be read.')
    cleanup()
    const none = { 'w-1:net-pnl': answer('net-pnl', [null], { empty: 'No closed trades yet.' }), 'w-1:win-rate': answer('win-rate', [null], { empty: 'No closed trades yet.' }) }
    expect(emptyOf(cardOf(none, two))).toBe('No closed trades yet.')
    draw(two, none)
    expect(screen.queryByTestId('results-strip')).toBeNull()
    expect(screen.getAllByText('No closed trades yet.')).toHaveLength(1)
  })
  // What the server says of each of a widget's figures: how many trades it was made from, and whether that is few.
  const made = (type, value, n, s = '') => {
    const a = answer(type, [value, value, value])
    for (const k of [1, 2, 3]) if (`v${k}` in a.payload.value) Object.assign(a.payload.value, { [`n${k}`]: Array.isArray(n) ? n[k - 1] : n, [`s${k}`]: s })
    return a
  }
  const under = id => screen.getByTestId('results-strip').querySelector(`[data-figure="${id}"]`).lastElementChild
  it('few trades behind all of them is said once; behind one of them, on that one (tablet, 2026-12-29: "19 trades, small …")', () => {
    const three = strip({ figs: ['net_pnl', 'win_rate', 'avg_win'] })
    draw(three, { 'w-1:net-pnl': made('net-pnl', 640, 12), 'w-1:win-rate': made('win-rate', 58, 12, 'small'), 'w-1:avg-win-loss': made('avg-win-loss', 120, 7, 'small') })
    expect(['net_pnl', 'win_rate', 'avg_win'].map(id => under(id).textContent.trim())).toEqual(['12 trades, small sample', '', '7 trades'])
    expect(screen.getByTestId('results-strip').querySelector('[data-figure="win_rate"]').title).toContain('small sample')
    cleanup()
    draw(three, { 'w-1:net-pnl': made('net-pnl', 640, 32), 'w-1:win-rate': made('win-rate', 58, 32), 'w-1:avg-win-loss': made('avg-win-loss', 120, 17, 'small') })
    expect(['net_pnl', 'win_rate', 'avg_win'].map(id => under(id).textContent.trim())).toEqual(['32 trades', '', '17 trades, small sample'])
    // where it takes two lines it breaks between the two, never inside one
    expect([...under('avg_win').children].map(x => x.textContent)).toEqual(['17 trades,', 'small sample'])
  })
  it('the days of a drawdown stand under it in January too; the years are on the figure (2027-01-01: nothing stood there)', () => {
    const one = strip({ figs: ['net_pnl', 'max_drawdown'] })
    const dates = (drawdown, asOf) => {
      cleanup()
      draw(one, { 'w-1:net-pnl': answer('net-pnl', [640]), 'w-1:max-drawdown': answer('max-drawdown', [-1735], { asOf, drawdown }) })
      return under('max_drawdown').textContent.trim()
    }
    const last = { peak: '2026-08-17', trough: '2026-08-25', recovered: null, line: 'From Aug 17, 2026 to Aug 25, 2026; not recovered yet.' }
    expect(dates(last, '2027-01-01T06:25:00Z')).toBe('Aug 17 to Aug 25')
    expect(screen.getByTestId('results-strip').querySelector('[data-figure="max_drawdown"]').title).toContain('From Aug 17, 2026 to Aug 25, 2026')
    expect(dates({ ...last, trough: '2027-01-05', line: 'From Aug 17, 2026 to Jan 5; not recovered yet.' }, '2027-01-08T15:00:00Z')).toBe('Aug 17 to Jan 5')
    // in its own year it is said as the server says it
    expect(dates({ ...last, line: 'From Aug 17 to Aug 25; not recovered yet.' }, '2026-12-31T15:00:00Z')).toBe('Aug 17 to Aug 25')
    // more than a year ago a day without its year would be read as the newest one: the year stays, or the line does not fit
    expect(dates({ ...last, peak: '2025-08-05', trough: '2025-08-09', line: 'From Aug 5, 2025 to Aug 9, 2025; not recovered yet.' }, '2027-01-01T06:25:00Z')).toBe('Aug 5, 2025 to Aug 9, 2025')
    expect(dates({ ...last, peak: '2025-12-30', trough: '2026-02-25', line: 'From Dec 30, 2025 to Feb 25, 2026; not recovered yet.' }, '2027-01-01T06:25:00Z')).toBe('')
  })
  it('what the server adds of a figure is on it: a scan that reached its end, an account left out', () => {
    draw(two, { ...cards, 'w-1:net-pnl': answer('net-pnl', [640], { notice: 'Only your newest 20,000 trades were read.' }) })
    const title = id => screen.getByTestId('results-strip').querySelector(`[data-figure="${id}"]`).title
    expect(title('net_pnl')).toContain('Only your newest 20,000 trades were read.')
    expect(title('win_rate')).not.toContain('newest')
  })
  it('its settings explain the figures it shows', () => {
    expect(explained(cardOf(cards, two), two).payload.measures.map(x => x.label)).toEqual(['Net P&L', 'Win rate'])
    expect(explained(null, two)).toBeNull()
  })
})

// How wide the words are: the seven first figures (the widest is a drawdown's dates), and with "Sharpe ratio (per day)" among them.
const SEVEN = [[54, 58], [50], [74], [66], [76], [77], [82, 94]]
const LONG = [...SEVEN, [122, 45]]
describe('how the strip stands in its card', () => {
  const fit = (width, height, figs = SEVEN, more = {}) => { const f = stripFit({ width, height, figs, long: 8, ...more }); return `${f.cols}${f.brief ? ' brief' : ''}` }
  it('all side by side where every word has room, else four to a row, else two', () => {
    expect([1326, 762, 755, 754, 644, 431, 430, 336].map(w => fit(w, 0))).toEqual(['7', '7', '7', '4', '4', '4', '2', '2'])
    expect([1326, 1089, 1088, 871, 498].map(w => fit(w, 0, LONG))).toEqual(['8', '8', '4', '4', '2'])
    expect(fit(336, 0, SEVEN.slice(0, 1))).toBe('1')
    for (const w of [300, 420, 500, 640, 760, 900, 1100, 1326]) {
      const { cols } = stripFit({ width: w, height: 0, figs: LONG })
      if (cols > 2) expect((w + 15) / cols - 16, `${w} px`).toBeGreaterThanOrEqual(122)
    }
  })
  it('a card too short for the line under the figures leaves it out; a phone\'s card, as tall as what it says, never does', () => {
    expect(fit(1326, 103)).toBe('7')
    expect(fit(1326, 53)).toBe('7 brief')
    expect(fit(644, 103)).toBe('6 brief')
    // the smallest card (4 x 2): four in its one row, not one figure and an empty row beside it
    expect(fit(417, 43)).toBe('4 brief')
    expect(fit(230, 43)).toBe('2 brief')
    expect(fit(871, 147, [...LONG, ...LONG])).toBe('6 brief')
    expect(fit(644, 160)).toBe('4')
    expect(fit(336, 0)).toBe('2')
    // "19 trades, small sample" on two lines needs a line more
    const few = SEVEN.map((f, i) => (i === 4 ? [76, 48, 70] : f))
    expect(fit(762, 80, few)).toBe('7 brief')
    expect(fit(762, 90, few)).toBe('7')
  })
})
