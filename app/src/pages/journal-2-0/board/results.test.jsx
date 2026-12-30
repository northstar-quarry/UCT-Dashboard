// The Results strip: which figures it shows, that each is the catalogue's own number, and that a figure opens its trades.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { FIGURES, FIRST_FIGURES, RESULTS, figuresOf, figuresPatch, stripTypes } from './results'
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
  it('its settings explain the figures it shows', () => {
    expect(explained(cardOf(cards, two), two).payload.measures.map(x => x.label)).toEqual(['Net P&L', 'Win rate'])
    expect(explained(null, two)).toBeNull()
  })
})
