// Notebook widgets fix F4 (D1, browser walk 2026-10-21): the buttons of a snapshot widget covered its title. At 1200 px on
// hover it read "‹ ⋯ More positions and risk"; on the touch tier, where they are always shown with 44 px controls, the title
// was hidden outright at 820 and 390.
//
// The card's one button is its "…" in the corner now, and the title row of a snapshot widget keeps that corner free. jsdom
// performs no layout, so that is pinned where it is made: the order in the DOM, and the two stylesheets' own numbers.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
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
vi.mock('./widgets/MyPositionsRiskEmbed', () => ({ default: () => <div data-testid="risk-stub">My open positions and risk</div> }))
vi.mock('./ChartEmbed', () => ({ default: () => <div data-testid="chart-embed-stub" /> }))

import WidgetEmbedView from './WidgetEmbedView'
import { widgetEmbedNode } from '../../lib/notebookWidgets'
import { buildWidgetEmbedAttrs } from '../../lib/widgetEmbedCore'

const sheet = (name) => readFileSync(join(process.cwd(), 'src/pages/journal-2-0/components/notebook', name), 'utf8')
  .replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')
/** The declarations of `selector`: on a computer, or inside `@media (max-width: 1024px)`. */
function rule(name, selector, small = false) {
  const css = sheet(name)
  const at = css.indexOf('@media (max-width: 1024px)')
  const part = small ? css.slice(at) : css.slice(0, at)
  const m = new RegExp(`(?:^|\\n)\\s*${selector.replace(/[.[\]]/g, '\\$&')} \\{([^}]*)\\}`).exec(part)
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

describe('a snapshot widget keeps its title clear of the card\'s button', () => {
  it('the frame of a snapshot kind says so, and its "…" comes BEFORE the body, as a sibling', async () => {
    const { attrs } = widgetEmbedNode('myPositionsRisk', { asOf: '2026-10-21T11:39:00Z', source: 'manual', rows: [] })
    const { container } = render(
      <WidgetEmbedView node={{ attrs }} selected editor={editor()} updateAttributes={vi.fn()} />,
    )
    await screen.findByTestId('risk-stub')
    const frame = container.querySelector('[data-widget-embed-view="myPositionsRisk"]')
    expect(frame.getAttribute('data-snapshot-embed')).toBe('true')
    const more = screen.getByRole('button', { name: 'Options for this card' })
    const body = container.querySelector('[data-widget-embed-body]')
    expect(more.parentElement.parentElement).toBe(frame)
    expect(body.parentElement).toBe(frame)
    expect(more.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // The title the buttons used to cover is rendered (stub text) inside the body.
    expect(body.textContent).toContain('My open positions and risk')
    expect(screen.queryByRole('toolbar')).toBeNull()
  })

  it('a chart embed is not marked: its tools lie on its plot, under its own header', async () => {
    const attrs = buildWidgetEmbedAttrs('chart', { symbol: 'NVDA', tf: 'D', to: Math.floor(Date.now() / 1000) })
    const { container } = render(<WidgetEmbedView node={{ attrs }} selected={false} editor={editor()} updateAttributes={vi.fn()} />)
    await screen.findByTestId('chart-embed-stub')
    expect(container.querySelector('[data-widget-embed-view="chart"]').hasAttribute('data-snapshot-embed')).toBe(false)
    expect(screen.getByRole('toolbar', { name: 'Chart tools' })).toBeTruthy()
    const onPlot = rule('WidgetEmbedView.module.css', '.onPlot')
    expect(onPlot).toMatch(/position:\s*absolute/)
    expect(onPlot).toMatch(/top:\s*calc\(6px \+ var\(--embed-head-h, 0px\)\)/)
  })

  it('the title row of a card with a "…" keeps its corner free, for a mouse and for a finger', () => {
    const corner = rule('WidgetEmbedView.module.css', '.corner')
    const button = px(rule('CardMenu.module.css', '.btn'), 'width')
    expect(button).toBeGreaterThan(20)                          // non-vacuity: the numbers are really read
    const free = px(rule('widgets/SnapshotFrame.module.css', '.frame'), 'padding-right') + px(rule('widgets/SnapshotFrame.module.css', '.frame[data-held] .head'), 'padding-right')
    expect(free).toBeGreaterThan(px(corner, 'right') + button)
    const phone = px(/@media \(max-width: 640px\) \{\s*\.frame \{([^}]*)\}/.exec(sheet('widgets/SnapshotFrame.module.css'))[1], 'padding-right')
    const small = phone + px(rule('widgets/SnapshotFrame.module.css', '.frame[data-held] .head', true), 'padding-right')
    expect(small).toBeGreaterThan(px(rule('WidgetEmbedView.module.css', '.corner', true), 'right') + TAP)
  })
})
