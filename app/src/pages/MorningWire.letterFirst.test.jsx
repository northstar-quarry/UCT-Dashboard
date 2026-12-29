// Phone UX audit #10 (2026-12-29): on a phone the Morning Wire opened on a live clock, the quote of the day and six
// index tiles; the letter's first paragraph began two screens down (y = 1,656 px at 390 x 844). On the touch tier the
// letter's card is first and the masthead follows it, in the tree (so a screen reader reads it in the drawn order).
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, renderWithProviders, screen } from '../test-utils'
import { MQ } from '../styles/breakpoints'
import { TODAY_WIDGETS } from './today/todayLayout'

const LETTER = { date: '2026-12-24', html: '<p>UPDATED 7:35 AM ET</p><p data-testid="letter-opening">Everything green into a holiday half-session.</p>' }
/** What the rundown read answers: the letter, `undefined` while it is on its way, `{ html: '' }` when it is not out. */
const wire = vi.hoisted(() => ({ answer: undefined, error: undefined }))
vi.mock('swr', () => ({
  default: vi.fn((key) => (key === '/api/rundown' ? { data: wire.answer, error: wire.error } : { data: null })),
  useSWRConfig: () => ({ mutate: vi.fn() }),
}))

import MorningWire from './MorningWire'

const realMatchMedia = window.matchMedia
beforeEach(() => { wire.answer = LETTER; wire.error = undefined })
afterEach(() => { cleanup(); window.matchMedia = realMatchMedia })
/** The window as the touch tier (<= 1024 px) or as a desktop: only the canonical touch query answers yes. */
const width = (touch) => {
  window.matchMedia = (query) => ({
    matches: touch && query === MQ.touchDown, media: query, onchange: null,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false },
  })
}
/** True when `a` comes before `b` in the document. */
const before = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
const mastheads = (root) => root.querySelectorAll('[data-wire-masthead]')

describe('Morning Wire on the touch tier: the letter comes first', () => {
  it('touch: the letter is ahead of the clock, the quote and the index tiles, which follow its card', () => {
    width(true)
    const { container } = renderWithProviders(<MorningWire />)
    const letter = screen.getByTestId('letter-opening')
    expect(mastheads(container)).toHaveLength(1)                  // moved, not drawn twice
    const masthead = mastheads(container)[0]
    expect(before(letter, masthead)).toBe(true)
    // it is the same masthead, whole: the dateline and the index tiles are in it
    expect(masthead.textContent).toMatch(/2026-12-24/)
    expect(masthead.textContent).toMatch(/Indexes/)
    // and it stays ahead of what closed the page before: the disclaimer
    expect(before(masthead, screen.getByText(/For educational and informational purposes only/))).toBe(true)
  })

  it('CONTROL, desktop: the masthead band is above the letter, as it was', () => {
    width(false)
    const { container } = renderWithProviders(<MorningWire />)
    expect(mastheads(container)).toHaveLength(1)
    expect(before(mastheads(container)[0], screen.getByTestId('letter-opening'))).toBe(true)
  })

  it('the touch grid names no masthead row (an empty named row kept its gap above the letter)', () => {
    const css = fs.readFileSync(path.join(process.cwd(), 'src', 'pages', 'MorningWire.module.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')
    const touch = [...css.matchAll(/@media \(max-width: 1024px\) \{((?:[^{}]|\{[^{}]*\})*)\}/g)].map((m) => m[1]).join(' ')
    expect(touch).toMatch(/\.page \{ grid-template-areas: "main" "rail"; \}/)
    // CONTROL: the base grid (desktop, and the wide two-column layout) still names it
    expect(css).toMatch(/\.page \{ display: grid; grid-template-columns: 1fr; grid-template-areas: "masthead" "main" "rail";/)
    expect(css).toMatch(/grid-template-areas: "masthead masthead" "main rail";/)
  })

  // The letter arrives after the page. With its card first, the masthead stood in view under the loading card and was
  // pushed off the screen when the letter landed. While it loads, the card holds a full screen on touch.
  it('while the letter is on its way its card is marked loading, and on touch that card is a full screen tall', () => {
    width(true)
    wire.answer = undefined
    const { container } = renderWithProviders(<MorningWire />)
    const area = container.querySelector('[class*="rundownArea"]')
    expect(area).not.toBeNull()
    expect(area.hasAttribute('data-loading')).toBe(true)
    expect(before(area, mastheads(container)[0])).toBe(true)
    const css = fs.readFileSync(path.join(process.cwd(), 'src', 'pages', 'MorningWire.module.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')
    const touch = [...css.matchAll(/@media \(max-width: 1024px\) \{((?:[^{}]|\{[^{}]*\})*)\}/g)].map((m) => m[1]).join(' ')
    expect(touch).toMatch(/\.rundownArea\[data-loading\] \{ min-height: 100vh; min-height: 100dvh; \}/)
    // CONTROL: only on touch (on desktop the masthead is above the letter and nothing under the card is in view)
    expect(css.split('.rundownArea[data-loading]')).toHaveLength(2)
  })

  it('a letter that is in, is not out yet, or could not be read is not "loading": the card is its own height', () => {
    width(true)
    const loading = (root) => root.querySelector('[class*="rundownArea"]').hasAttribute('data-loading')
    const first = renderWithProviders(<MorningWire />)
    expect(loading(first.container), 'the letter is in').toBe(false)
    first.unmount()
    wire.answer = { html: '' }
    const second = renderWithProviders(<MorningWire />)
    expect(screen.getByTestId('rundown-not-out')).toBeInTheDocument()
    expect(loading(second.container), 'not out yet').toBe(false)
    second.unmount()
    wire.answer = undefined
    wire.error = new Error('503')
    const third = renderWithProviders(<MorningWire />)
    expect(screen.getByTestId('rundown-error')).toBeInTheDocument()
    expect(loading(third.container), 'could not be read').toBe(false)
  })

  // Seen in this pull request's WebKit captures (and master's): in the one-column layout the reading column is a
  // stretched grid item, a card's `height: 100%` resolved against it, and flex-shrink squeezed the letter's card and
  // the Past issues card to one height. The letter was cut off inside its card and the masthead was a strip.
  it('on touch every card of the reading column keeps its own height (the letter is not cut off inside its card)', () => {
    const src = path.join(process.cwd(), 'src')
    const flat = (f) => fs.readFileSync(path.join(src, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')
    const css = flat('pages/MorningWire.module.css')
    const touch = [...css.matchAll(/@media \(max-width: 1024px\) \{((?:[^{}]|\{[^{}]*\})*)\}/g)].map((m) => m[1]).join(' ')
    // no shrinking, and no share of the column's height: two classes, so it outranks the card's own one-class rule
    expect(touch).toMatch(/\.page \.mainStack > \* \{ flex: none; height: auto; \}/)
    // non-vacuity: the three facts that make the squeeze (a card asks for the whole column and hides what overflows;
    // the column is a flex column; the page is a one-column grid whose items stretch)
    const tile = /\.tile \{([^}]*)\}/.exec(flat('components/TileCard.module.css'))?.[1] || ''
    expect(tile).toMatch(/height: 100%;/)
    expect(tile).toMatch(/overflow: hidden;/)
    expect(/\.mainStack \{([^}]*)\}/.exec(css)?.[1]).toMatch(/display: flex; flex-direction: column;/)
    // and the cards are the column's own children: the letter's card, then (on touch) the masthead, then Past issues
    width(true)
    const { container } = renderWithProviders(<MorningWire />)
    const column = container.querySelector('[class*="mainStack"]')
    const letterCard = screen.getByTestId('letter-opening').closest('[class*="mainStack"] > *')
    expect(letterCard.parentElement).toBe(column)
    expect(mastheads(container)[0].parentElement).toBe(column)
    expect([...column.children].indexOf(letterCard)).toBe(0)
    expect([...column.children].indexOf(mastheads(container)[0])).toBe(1)
  })

  it('Today\u2019s "Read the Wire" opens the page at its top, which on touch is now the letter', () => {
    const card = TODAY_WIDGETS.find((w) => w.id === 'wire')
    expect(card.open).toBe('Read the Wire')
    expect(card.to).toBe('/morning-wire')
  })
})
