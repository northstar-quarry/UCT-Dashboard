// A CHART IN A NOTE IS PART OF ITS TEXT (2027-01-02, the second reader of #7215; chart/keysToChart.js). A press on the chart's own title row selects it,
// and the card says "Del removes the chart, Esc back to writing" (WidgetEmbedView). The nearest thing that takes the focus there is the note's editor
// itself, and the rule that hands the keyboard to a chart took it for the pressed control. The real note page, its real editor, the real card and the
// real ChartPane (the plot alone is a stand-in).
//   N1 (red first) Del and Backspace remove the selected chart
//   N2 (red first) Esc goes back to writing
import { render, screen, act, waitFor, fireEvent, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { NodeSelection } from '@tiptap/pm/state'
import { __resetNotebookFlags } from '../../pages/journal-2-0/lib/offline/notebookFlags'
import { buildWidgetEmbedAttrs } from '../../pages/journal-2-0/lib/widgetEmbedCore'

Range.prototype.getClientRects = () => []
Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })
Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return 1200 } })
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get() { return 700 } })

vi.mock('../StockChart', async (importOriginal) => {
  const { forwardRef } = await import('react')
  return { ...(await importOriginal()), default: forwardRef(function Plot() { return <div data-testid="plot" /> }) }
})
vi.mock('../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../hooks/usePreferences', async (importOriginal) => ({ ...(await importOriginal()), default: () => ({ prefs: {}, setPref: () => {}, setPrefMerged: () => {}, loading: false }) }))
vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

// every card is on screen (WidgetEmbedView draws a chart only then; the shim of test-setup.js never says so)
globalThis.IntersectionObserver = class {
  constructor(cb) { this.cb = cb }
  observe(el) { this.cb([{ isIntersecting: true, target: el }], this) }
  unobserve() {}
  disconnect() {}
  takeRecords() { return [] }
}

const T1 = '2026-10-01T14:00:00.000000+00:00'
let NOTE
const updateMock = vi.fn()
vi.mock('../../pages/journal-2-0/hooks/useJ2Notes', () => ({
  useJ2Note: () => ({ note: NOTE, isLoading: false, error: null, update: updateMock, refresh: vi.fn() }),
  recordNoteOpened: vi.fn(),
  setNoteFavorite: vi.fn(),
}))
vi.mock('../../pages/journal-2-0/hooks/useJ2NoteFolders', () => ({ default: () => ({ folders: [] }) }))

beforeEach(() => {
  localStorage.clear()
  __resetNotebookFlags()
  NOTE = {
    id: 'n1', title: 'NVDA thesis', subtitle: '', folderId: 'f1', ticker: 'NVDA', tags: [],
    heroImageUrl: null, updatedAt: T1, isFavorite: false, locked: false,
    bodyJson: { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'before' }] },
      { type: 'widgetEmbed', attrs: buildWidgetEmbedAttrs('chart', { symbol: 'NVDA', tf: 'D', to: Math.floor(Date.now() / 1000) }) },
      { type: 'paragraph', content: [{ type: 'text', text: 'after' }] },
    ] },
  }
  updateMock.mockReset()
  updateMock.mockImplementation(async (patch) => ({ ...NOTE, ...patch, updatedAt: '2026-10-01T14:09:00.000000+00:00' }))
  globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({}), text: async () => '{}' }))
})
afterEach(() => { cleanup(); vi.clearAllMocks(); __resetNotebookFlags(); localStorage.clear() })

const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const charts = (ed) => { let n = 0; ed.state.doc.descendants((x) => { if (x.type.name === 'widgetEmbed') n += 1 }); return n }
const selected = (ed) => ed.state.selection instanceof NodeSelection && ed.state.selection.node.type.name === 'widgetEmbed'
const where = (ed) => { const at = document.activeElement; return at === ed.view.dom ? 'the editor' : `${at?.tagName} ${at?.getAttribute?.('role') || ''} ${at?.getAttribute?.('aria-label') || ''}` }

async function open() {
  const NoteEditorPage = (await import('../../pages/journal-2-0/components/notebook/NoteEditorPage')).default
  render(<MemoryRouter initialEntries={['/journal/notebook?note=n1']}><NoteEditorPage noteId="n1" onBack={vi.fn()} /></MemoryRouter>)
  await screen.findByPlaceholderText('Title', {}, { timeout: 30000 })
  const ed = await waitFor(() => { const el = document.querySelector('.ProseMirror'); if (!el?.editor) throw new Error('editor not mounted'); return el.editor }, { timeout: 30000 })
  const head = await waitFor(() => { const h = ed.view.dom.querySelector('[data-chrome="chart-head"]'); if (!h) throw new Error(`no chart header: ${ed.view.dom.textContent.slice(0, 200)}`); return h }, { timeout: 30000 })
  await wait(300)
  expect([charts(ed), ed.isEditable, !!ed.view.dom.querySelector('[data-testid="plot"]')], 'NON-VACUITY: an editable note with its chart').toEqual([1, true, true])
  return { ed, head }
}
/** The whole press on the chart's title row, with the mouse's own events: ProseMirror selects the chart and the editor has the keyboard. */
async function press(ed, head) {
  const at = { button: 0, buttons: 1, clientX: 40, clientY: 20, detail: 1 }
  const real = document.elementFromPoint
  document.elementFromPoint = () => head
  try {
    act(() => { fireEvent.mouseDown(head, at); ed.view.dom.focus() })   // (the browser's own part: the nearest element that takes the focus)
    act(() => { fireEvent.mouseUp(head, { ...at, buttons: 0 }) })
    expect([selected(ed), where(ed)], 'NON-VACUITY: ProseMirror selected the chart').toEqual([true, 'the editor'])
    act(() => { fireEvent.click(head, { ...at, buttons: 0 }) })
    await wait(700)
  } finally { document.elementFromPoint = real }
}

describe('a chart in a note, selected by a press on its title row', () => {
  it.each(['Delete', 'Backspace'])('N1 (red first) %s removes it', async (key) => {
    const { ed, head } = await open()
    await press(ed, head)
    expect(where(ed), 'who has the keyboard after the press').toBe('the editor')
    act(() => { fireEvent.keyDown(document.activeElement, { key }) })
    expect(charts(ed), `charts in the note after ${key}`).toBe(0)
  }, 90000)

  it('N2 (red first) Esc goes back to writing', async () => {
    const { ed, head } = await open()
    await press(ed, head)
    act(() => { fireEvent.keyDown(document.activeElement, { key: 'Escape' }) })
    expect([selected(ed), where(ed)]).toEqual([false, 'the editor'])
  }, 90000)
})
