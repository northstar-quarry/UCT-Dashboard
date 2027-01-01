// A kept card says its day once. Until 2027-01-01 a note's History said "My open positions and risk: 2 positions · as of Oct 21, 2026 · as of Oct 21, 2026".
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'

vi.mock('@tiptap/react', async (orig) => ({ ...(await orig()), NodeViewWrapper: (props) => <div {...props} /> }))

import WidgetEmbedView from './WidgetEmbedView'
import { widgetEmbedNode } from '../../lib/notebookWidgets'

// Never in sight: the picture that was kept stands in the card's place.
let RealIO
beforeAll(() => { RealIO = globalThis.IntersectionObserver; globalThis.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} } })
afterAll(() => { globalThis.IntersectionObserver = RealIO })

const editor = { isEditable: false, storage: { uctJournalWidgets: { noteId: 'note-1' } }, on() {}, off() {} }
const caption = (attrs) => render(<WidgetEmbedView node={{ attrs }} selected={false} editor={editor} updateAttributes={() => {}} />).container.querySelector('figcaption').textContent
const kept = { fallback: { url: '/api/j2/att/x.png', w: 900, h: 500 }, capturedAt: '2026-10-21T14:00:00Z' }

describe('the words under a kept picture', () => {
  it('where the name has the day in it, the day is not said again', () => {
    const { attrs } = widgetEmbedNode('myPositionsRisk', { asOf: '2026-10-21T14:00:00Z', source: 'broker', accountSize: null, rows: [{ symbol: 'NVDA' }, { symbol: 'AVGO' }] })
    const said = caption({ ...attrs, ...kept })
    expect(said).toMatch(/^Saved picture · .*2 positions/)
    expect(said.match(/Oct 21, 2026/g)).toHaveLength(1)
  })

  it('where it has not, the day stands behind it', () => {
    expect(caption({ v: 1, widgetId: 'breadth', params: {}, mode: 'snapshot', ...kept })).toMatch(/ · as of Oct 21, 2026$/)
  })
})
