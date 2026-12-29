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

  it('Today\u2019s "Read the Wire" opens the page at its top, which on touch is now the letter', () => {
    const card = TODAY_WIDGETS.find((w) => w.id === 'wire')
    expect(card.open).toBe('Read the Wire')
    expect(card.to).toBe('/morning-wire')
  })
})
