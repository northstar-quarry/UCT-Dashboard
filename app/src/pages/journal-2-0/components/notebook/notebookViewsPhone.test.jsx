// The Notebook's views, looked at by hand on 2026-12-24 (computer and phone):
// * the board opened on empty columns with every note past the right edge;
// * the phone calendar hid Friday and Saturday;
// * the phone table repeated its sort buttons inside every card (its order is picked in the bar's Sort menu now);
// * a menu marked its chosen row in gold words instead of a tick.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { todayET } from '../../lib/calendar'
import NoteBoardView from './NoteBoardView'
import NoteCalendarView, { dayInWords } from './NoteCalendarView'
import NotesTableView from './NotesTableView'
import { MenuRows } from './NewNoteMenu'

const real = window.matchMedia
const phone = (on) => {
  window.matchMedia = (q) => ({
    matches: on && /max-width/.test(q) && !/min-width/.test(q), media: q, onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent() {},
  })
}
beforeEach(() => phone(false))
afterEach(() => { cleanup(); window.matchMedia = real })

const STATUS = {
  id: 'st', name: 'Status', type: 'select', source: 'user_set',
  options: [{ id: 'w', label: 'Watching' }, { id: 'a', label: 'Active' }],
}
const REVIEW = { id: 'rd', name: 'Review date', type: 'date', source: 'user_set' }
const note = (id, props = {}, extra = {}) => ({ id, title: `Note ${id}`, propertiesJson: props, updatedAt: new Date().toISOString(), ...extra })
const columnNames = () => screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))

describe('the board', () => {
  it('opens on the notes: with nothing sorted yet, "No value" comes first', () => {
    render(<NoteBoardView notes={[note('1'), note('2')]} propertyDefs={[STATUS]} />)
    expect(columnNames()).toEqual(['No value', 'Watching', 'Active'])
  })

  it('keeps the declared order once a note is sorted', () => {
    render(<NoteBoardView notes={[note('1', { st: 'w' }), note('2')]} propertyDefs={[STATUS]} />)
    expect(columnNames()).toEqual(['Watching', 'Active', 'No value'])
  })

  it('a column never jumps when the first card is moved', () => {
    const { rerender } = render(<NoteBoardView notes={[note('1'), note('2')]} propertyDefs={[STATUS]} />)
    rerender(<NoteBoardView notes={[note('1', { st: 'w' }), note('2')]} propertyDefs={[STATUS]} />)
    expect(columnNames()).toEqual(['No value', 'Watching', 'Active'])
  })
})

describe('the calendar on a phone', () => {
  it('shows a dot on the day and lists the note under the month, by day', () => {
    phone(true)
    const onOpenNote = vi.fn()
    render(<NoteCalendarView notes={[note('1', { rd: todayET() })]} propertyDefs={[REVIEW]} onOpenNote={onOpenNote} />)
    const cell = screen.getByRole('gridcell', { name: `${dayInWords(todayET())}, 1 note` })
    expect(cell.querySelector('[data-day-dot]')).not.toBeNull()
    expect(within(cell).queryByRole('button')).toBeNull()
    const list = screen.getByRole('region', { name: /^Notes in / })
    fireEvent.click(within(list).getByRole('button', { name: /Note 1/ }))
    expect(onOpenNote).toHaveBeenCalledTimes(1)
  })

  it('CONTROL: on a computer the note sits on its day and there is no list', () => {
    render(<NoteCalendarView notes={[note('1', { rd: todayET() })]} propertyDefs={[REVIEW]} />)
    expect(within(screen.getByRole('gridcell', { name: dayInWords(todayET()) })).getByRole('button', { name: /Note 1/ })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: /^Notes in / })).toBeNull()
  })
})

describe('the table on a phone', () => {
  const props = {
    propertyDefs: [STATUS], sort: 'updated', onSortChange: vi.fn(), propertySort: null,
    onPropertySortChange: vi.fn(), onQuickFilter: vi.fn(), onOpenNote: vi.fn(),
  }
  const sortButtons = () => screen.queryAllByRole('button', { name: /^(Title|Updated|Status)$/ })
  it('has no sort buttons, neither in a card nor over the cards: a card is its facts, each named once', () => {
    phone(true)
    render(<NotesTableView {...props} notes={[note('1', { st: 'w' }), note('2', { st: 'a' })]} />)
    expect(sortButtons()).toHaveLength(0)
    expect(screen.queryByRole('group', { name: 'Filter the table' })).toBeNull()
    expect(screen.getAllByText('Status')).toHaveLength(2)
    expect(screen.getByText('Watching')).toBeInTheDocument()
  })

  it('CONTROL: on a computer the headings sort', () => {
    render(<NotesTableView {...props} notes={[note('1', { st: 'w' })]} />)
    expect(sortButtons()).toHaveLength(3)
    fireEvent.click(screen.getByRole('button', { name: 'Status' }))
    expect(props.onPropertySortChange).toHaveBeenCalledWith('st')
  })

  it('a formula has no heading to filter by, so its filter stands once over the cards, by name', () => {
    phone(true)
    const R = { id: 'r1', name: 'R', type: 'formula', source: 'user_set', computed: true, config: {} }
    const value = { computed: { r1: { value: 2, kind: 'formula', name: 'R' } } }
    render(<NotesTableView {...props} propertyDefs={[STATUS, R]} propertyFilter={null} onComputedFilter={vi.fn()}
      notes={[note('1', {}, value), note('2', {}, value)]} />)
    const bar = screen.getByRole('group', { name: 'Filter the table' })
    expect(within(bar).getAllByRole('button').map((b) => b.textContent)).toEqual(['Filter R'])
    expect(screen.getAllByRole('button', { name: 'Filter R' })).toHaveLength(1)
  })

  it('a card names a ticker only when the note has one', () => {
    phone(true)
    render(<NotesTableView {...props} notes={[note('1'), note('2', {}, { ticker: 'NVDA' })]} />)
    expect(screen.getAllByText('Ticker')).toHaveLength(1)
    expect(screen.getByText('$NVDA')).toBeInTheDocument()
  })
})

describe('a menu', () => {
  it('ticks the chosen row, and only that one', () => {
    const menu = { sub: null, run: () => () => {}, openSub: () => {}, back: () => {} }
    render(<div role="menu"><MenuRows menu={menu} items={[
      { key: 'a', label: 'Rows', checked: true, run() {} }, { key: 'b', label: 'Cards', checked: false, run() {} },
    ]} /></div>)
    expect(screen.getByRole('menuitemradio', { name: 'Rows' }).querySelector('[data-menu-tick]')).not.toBeNull()
    expect(screen.getByRole('menuitemradio', { name: 'Cards' }).querySelector('[data-menu-tick]')).toBeNull()
  })
})
