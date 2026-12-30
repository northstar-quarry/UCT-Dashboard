// Notebook widgets O4: on the touch tier (820 and 390 px) a /calendar embed's buttons were drawn over its day header (the
// date and its day navigation). A card has one button now, its "…", in the top right corner at every width, and the card's
// head keeps that corner free.
//
// jsdom performs no layout, so the promise is pinned where it is made: the DOM order (the "…" first, the header inside the
// body after it) and the stylesheets (the "…" stands in the corner; the head's right side is wider than the "…" and the
// gap beside it, for a mouse and for a finger).
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { __resetNotebookFlags } from '../../lib/offline/notebookFlags'
import { pxOf as px } from '../../lib/testing/cssPx'

vi.mock('@tiptap/react', async (orig) => ({ ...(await orig()), NodeViewWrapper: (props) => <div {...props} /> }))
vi.mock('../../lib/embedArchive', async (orig) => ({
  ...(await orig()),
  captureElementPng: vi.fn(async () => null),
  storeFallbackImage: vi.fn(async () => ({ url: '/x.png' })),
  kickSnapshotWarm: vi.fn(),
}))
// The calendar body: its day header is the first thing it draws, top-left.
vi.mock('./CalendarEmbed', () => ({
  default: ({ attrs }) => <div data-testid="calendar-day-header">Earnings for {attrs.params.date}</div>,
}))

import WidgetEmbedView from './WidgetEmbedView'
import { widgetEmbedNode } from '../../lib/notebookWidgets'
import { etTodayIso } from '../../lib/widgetEmbedCore'
import { buildCalendarCapture, calendarCaptureSettings } from '../../../charts/widgets/captures/calendarCapture'

const sheet = (name) => readFileSync(join(process.cwd(), 'src/pages/journal-2-0/components/notebook', name), 'utf8')
  .replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')
/** The declarations of `selector`: on a computer, or inside `@media (max-width: 1024px)`. */
function rule(name, selector, small = false) {
  const css = sheet(name)
  const at = css.indexOf('@media (max-width: 1024px)')
  const part = small ? css.slice(at) : css.slice(0, at)
  const m = new RegExp(`(?:^|\\n)\\s*${selector.replace(/[.]/g, '\\.')} \\{([^}]*)\\}`).exec(part)
  if (!m) throw new Error(`${name} has no rule ${selector}`)
  return m[1]
}
const TAP = 44

const editor = () => ({ isEditable: true, storage: { uctJournalWidgets: { noteId: 'note-1' } }, on() {}, off() {} })

let RealIO
beforeAll(() => {
  RealIO = globalThis.IntersectionObserver
  globalThis.IntersectionObserver = class {
    constructor(cb) { this.cb = cb }
    observe() { this.cb([{ isIntersecting: true }], this) }
    unobserve() {}
    disconnect() {}
  }
})
afterAll(() => { globalThis.IntersectionObserver = RealIO })
beforeEach(() => {
  __resetNotebookFlags()
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) })))
})
afterEach(() => { __resetNotebookFlags(); vi.unstubAllGlobals() })

describe('a /calendar embed keeps its day header clear of the card\'s button', () => {
  it('the "…" comes BEFORE the body as a sibling, and the day header is drawn in the body', async () => {
    const payload = buildCalendarCapture({ date: etTodayIso() }, {
      econStars: 3, selectedSym: null, tbdOpen: false, settings: calendarCaptureSettings(null, 'dark'),
    })
    const { attrs } = widgetEmbedNode('calendar', payload)
    const { container } = render(<WidgetEmbedView node={{ attrs }} selected editor={editor()} updateAttributes={vi.fn()} />)
    const header = await screen.findByTestId('calendar-day-header')
    const frame = container.querySelector('[data-widget-embed-view="calendar"]')
    const more = screen.getByRole('button', { name: 'Options for this card' })
    const body = container.querySelector('[data-widget-embed-body]')
    expect(more.parentElement.parentElement).toBe(frame)
    expect(body.parentElement).toBe(frame)
    expect(more.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(body.contains(header)).toBe(true)
    // One button and no row of tools: those are a chart's.
    expect(within(frame).getAllByRole('button')).toEqual([more])
    expect(screen.queryByRole('toolbar')).toBeNull()
  })

  it('the "…" stands in the corner, and the head of a Charts widget keeps that corner free, for a mouse and for a finger', () => {
    const corner = rule('WidgetEmbedView.module.css', '.corner')
    expect(corner).toMatch(/position:\s*absolute/)
    expect(px(rule('EmbedCard.module.css', '.head'), 'padding-right'))
      .toBeGreaterThan(px(corner, 'right') + px(rule('CardMenu.module.css', '.btn'), 'width'))
    const small = rule('WidgetEmbedView.module.css', '.corner', true)
    expect(rule('CardMenu.module.css', '.btn', true)).toMatch(/width:\s*var\(--tap-min\)/)
    expect(px(rule('EmbedCard.module.css', '.head', true), 'padding-right')).toBeGreaterThan(px(small, 'right') + TAP)
  })

  it('no rule puts a row of buttons over a card that is not a chart', () => {
    // The row itself says nothing about where it stands: only the corner, a chart's plot and drawing on it do.
    const css = sheet('WidgetEmbedView.module.css')
    const placed = [...css.matchAll(/([^{}]+)\{([^{}]*position:\s*(?:absolute|fixed)[^{}]*)\}/g)].map((m) => m[1].trim().split('\n').at(-1).trim())
    expect(placed.filter((s) => /toolbar|corner|onPlot|headRow/.test(s))).toEqual(['.corner', '.onPlot'])
    expect(rule('WidgetEmbedView.module.css', '.headRow')).toMatch(/position:\s*static/)
  })
})
