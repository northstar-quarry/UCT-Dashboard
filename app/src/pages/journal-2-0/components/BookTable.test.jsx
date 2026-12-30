// The table both books are drawn with, and the rows behind it: a heading sorts the whole book, more rows come as they are needed, all
// the rows are one Tab stop, and a press on something with a use of its own is not a press on the row.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import BookTable, { MoreRows } from './BookTable'
import useBookRows, { STEP } from '../lib/useBookRows'

const RULE = Object.freeze({ initialKey: 'name', initialDir: 'asc', defaultDirFor: (k) => (k === 'name' ? 'asc' : 'desc'), valueOf: (k, r) => r[k], isNumeric: (k) => k !== 'name' })
const COLUMNS = [{ key: 'made', label: 'Made', align: 'right', tooltip: 'What it made' }, { key: 'name', label: 'Name', nonHideable: true }]
const some = (n) => Array.from({ length: n }, (_, i) => ({ id: `r${i}`, name: `S${String(i).padStart(3, '0')}`, made: (i * 37) % 1009 }))
const PRIVATE = new Set(['made'])
const saysName = (k, r) => (k === 'name' ? <a href={`#${r.name}`}>{r.name}</a> : r.made)

function Book({ rows, ...rest }) {
  return <><button type="button">before</button><BookTable label="Things" list={useBookRows(rows, RULE)} columns={COLUMNS} cell={saysName} masked={PRIVATE} {...rest} /></>
}
const drawn = () => [...document.querySelectorAll('tbody tr')]
const names = () => drawn().map((tr) => tr.querySelector('a').textContent)
const stops = () => [...document.querySelectorAll('tbody [tabindex="0"]')]
const key = (k, more) => fireEvent.keyDown(document.activeElement, { key: k, ...more })

afterEach(() => vi.unstubAllGlobals())

describe('its rows', () => {
  it('what a row is about stands first, wherever the member put it', () => {
    render(<Book rows={some(2)} />)
    expect([...document.querySelectorAll('thead th')].map((th) => th.textContent.replace(/[▲▼]/, ''))).toEqual(['Name', 'Made'])
    expect(drawn()[0].children[0].querySelector('a')).not.toBeNull()
  })
  it(`the first ${STEP} are drawn and the rest are one press away`, () => {
    render(<Book rows={some(250)} />)
    expect(drawn()).toHaveLength(STEP)
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(drawn()).toHaveLength(2 * STEP)
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(drawn()).toHaveLength(250)
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  })
  it('they come by themselves when the end of the list comes into sight', () => {
    let seen = null
    const watched = []
    vi.stubGlobal('IntersectionObserver', class { constructor(fn) { seen = fn } observe(el) { watched.push(el) } disconnect() {} })
    render(<Book rows={some(250)} />)
    act(() => seen([{ isIntersecting: false }]))
    expect(drawn()).toHaveLength(STEP)
    act(() => seen([{ isIntersecting: true }]))
    expect(drawn()).toHaveLength(2 * STEP)
    expect(new Set(watched).size).toBe(2)      // the next end is watched too
  })
  // The log used to sort the fifty rows of the page that was open: "biggest first" was the biggest of that page.
  it('a heading sorts ALL of them, not the ones drawn so far', () => {
    const rows = some(250)
    render(<Book rows={rows} />)
    fireEvent.click(screen.getByRole('button', { name: 'Made' }))
    const best = [...rows].sort((a, b) => b.made - a.made).slice(0, 5).map((r) => r.name)
    expect(names().slice(0, 5)).toEqual(best)
    expect(rows.slice(STEP).map((r) => r.name)).toEqual(expect.arrayContaining([best[0]]))      // CONTROL: the best was not among the first hundred
    const th = document.querySelector('th[aria-sort]')
    expect([th.textContent, th.getAttribute('aria-sort')]).toEqual(['Made▼', 'descending'])
    expect(document.querySelectorAll('th[aria-sort]')).toHaveLength(1)
  })
  it('hides the money of a member who asked for it, and nothing else', () => {
    render(<Book rows={some(1)} />)
    expect([...document.querySelectorAll('tbody td')].map((td) => Boolean(td.querySelector('[data-private]')))).toEqual([false, true])
  })
})

describe('a press', () => {
  it('on a row is the row’s; on a link, a button or something opened from the row it is not', () => {
    const onRow = vi.fn()
    render(<Book rows={some(1)} onRow={onRow} end={() => <button type="button">menu</button>} />)
    fireEvent.click(screen.getByRole('link', { name: 'S000' }))
    fireEvent.click(screen.getByRole('button', { name: 'menu' }))
    expect(onRow).not.toHaveBeenCalled()
    fireEvent.click(drawn()[0].children[1])
    expect(onRow).toHaveBeenCalledWith(expect.objectContaining({ name: 'S000' }))
    expect(screen.getByText('Actions')).toHaveClass('sr-only')      // the menus' column has a name for a screen reader
  })
  it('that ends the selecting of text opens nothing', () => {
    const onRow = vi.fn()
    render(<Book rows={some(1)} onRow={onRow} />)
    const was = window.getSelection
    window.getSelection = () => ({ toString: () => '37' })
    try { fireEvent.click(drawn()[0].children[1]) } finally { window.getSelection = was }
    expect(onRow).not.toHaveBeenCalled()
  })
  it('without anything to open, a row does not look like something to press', () => {
    render(<Book rows={some(1)} />)
    expect(drawn()[0]).not.toHaveAttribute('data-opens')
  })
})

describe('with the keyboard', () => {
  const end = (r) => <button type="button">{`menu ${r.name}`}</button>
  it('all the rows are one Tab stop; the arrows go from row to row and through what a row holds', () => {
    render(<Book rows={some(4)} end={end} />)
    expect(stops()).toEqual([screen.getByRole('link', { name: 'S000' })])
    screen.getByRole('link', { name: 'S000' }).focus()
    key('ArrowDown')
    expect(document.activeElement).toHaveTextContent('S001')
    key('ArrowRight')
    expect(document.activeElement).toHaveTextContent('menu S001')
    key('End')
    expect(document.activeElement).toHaveTextContent('menu S003')
    key('ArrowLeft')
    key('Home')
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'S000' }))
    expect(stops()).toEqual([document.activeElement])
  })
  it('a letter goes to the next name that starts with it, and does not reach the page’s own shortcuts', () => {
    const heard = vi.fn()
    document.addEventListener('keydown', heard)
    render(<Book rows={['AAPL', 'GOOG', 'NVDA', 'NFLX'].map((name) => ({ id: name, name, made: 1 }))} />)
    screen.getByRole('link', { name: 'AAPL' }).focus()
    key('g')
    expect(document.activeElement).toHaveTextContent('GOOG')
    key('c', { ctrlKey: true })
    document.removeEventListener('keydown', heard)
    expect(heard).toHaveBeenCalledTimes(1)      // Ctrl+C is not a letter to go by
    expect(document.activeElement).toHaveTextContent('GOOG')
  })
  it('a list that a control in the row has open keeps the keys to itself', () => {
    render(<Book rows={some(3)} end={(r) => <button type="button" aria-haspopup="listbox" aria-expanded={r.name === 'S000'}>{`pick ${r.name}`}</button>} />)
    const open = screen.getByRole('button', { name: 'pick S000' })
    open.focus()
    key('ArrowDown')
    expect(document.activeElement).toBe(open)
    screen.getByRole('button', { name: 'pick S001' }).focus()      // CONTROL: a closed one lets them through
    key('ArrowDown')
    expect(document.activeElement).toHaveTextContent('pick S002')
  })
  it('a page can put the keyboard on the list, and a script alone', () => {
    render(<Book rows={some(1)} landing />)
    const body = document.querySelector('[data-route-landing]')
    expect([body.tagName, body.getAttribute('tabindex'), body.getAttribute('aria-label')]).toEqual(['TBODY', '-1', 'Things'])
  })
})

it('MoreRows is a real button, for a keyboard', () => {
  const add = vi.fn()
  render(<MoreRows end={() => {}} add={add} />)
  fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
  expect(add).toHaveBeenCalledTimes(1)
})
