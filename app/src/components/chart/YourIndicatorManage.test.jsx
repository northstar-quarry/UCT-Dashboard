// ⭐⭐ (2026-12-21) Rename and Delete on a row of "Your indicators": the real row controls over the real rules
// (`builder/ownIndicator.js`), with only the network stood in. Positives: a rename saves the SAME document with only
// its name changed, against the version that was read, with its script beside it; a delete asks in the row first and
// sends one DELETE. Controls: Keep and Cancel send nothing; a failure says so and changes nothing; a script document
// whose script cannot be sent back is not renamed; a row that is not a stored indicator has neither control; the
// chart's own menu says "Remove from chart", never "Delete".
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import YourIndicatorManage from './YourIndicatorManage'
import YourIndicatorActions from './YourIndicatorActions'
import { renameOwnIndicator, deleteOwnIndicator, deleteAskLine, notDeletedLine, notRenamedLine, OWN_INDICATOR_WORDS as W } from './builder/ownIndicator'
import { chipMenuItems, REMOVE_FROM_CHART_LABEL } from './legend/chipMenu'
import WINDOW_SRC from './ChartSettingsIndicators.jsx?raw'
import STUDIO_SRC from './builder/studio/IndicatorStudio.jsx?raw'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const ID = 'u_0123456789ab'
const STORED = { id: ID, version: 3, meta: { name: 'Old name', category: 'custom' }, compute: { kind: 'ast', source: 'close > open', rev: 2 },
  inputs: [{ key: 'len', default: 20 }] }
/** The store, as the network: GET one row (with its script when asked), PUT a version, DELETE. Records what was sent. */
function store({ row = { def_id: ID, version: 3, definition: STORED }, put = null, del = null } = {}) {
  const sent = []
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const method = init.method || 'GET'
    const u = String(url)
    if (!u.includes(`/api/user-definitions/${ID}`)) return { ok: true, status: 200, json: async () => ({ definitions: [] }) }
    if (method === 'GET') { sent.push({ method, url: u }); return { ok: true, status: 200, json: async () => row } }
    sent.push({ method, url: u, body: init.body ? JSON.parse(init.body) : null })
    if (method === 'PUT') return put ? put() : { ok: true, status: 200, json: async () => ({ def_id: ID, version: 4 }) }
    if (method === 'DELETE') return del ? del() : { ok: true, status: 200, json: async () => ({ ok: true, def_id: ID }) }
    return { ok: false, status: 404, json: async () => ({}) }
  })
  return sent
}
const writes = (sent) => sent.filter((r) => r.method !== 'GET')
const mount = (over = {}) => render(<div onClick={over.rowClick}><YourIndicatorManage defId={ID} name="Old name" {...over} /></div>)
const renameTo = async (name) => {
  fireEvent.click(screen.getByTestId('your-indicator-rename'))
  fireEvent.change(screen.getByTestId('your-indicator-rename-input'), { target: { value: name } })
  fireEvent.click(screen.getByTestId('your-indicator-rename-save'))
}

describe('renaming one of your indicators, in its row', () => {
  it('saves the same document with only its name changed, against the version that was read', async () => {
    const sent = store()
    mount()
    expect(screen.getByTestId('your-indicator-rename').textContent).toBe('Rename')
    fireEvent.click(screen.getByTestId('your-indicator-rename'))
    expect(screen.getByTestId('your-indicator-rename-input').value).toBe('Old name')
    fireEvent.change(screen.getByTestId('your-indicator-rename-input'), { target: { value: '  Tight   pullback ' } })
    fireEvent.keyDown(screen.getByTestId('your-indicator-rename-input'), { key: 'Enter' })
    await waitFor(() => expect(screen.queryByTestId('your-indicator-renaming')).toBeNull())
    expect(sent[0]).toEqual({ method: 'GET', url: `/api/user-definitions/${ID}?source=1` })
    const [put] = writes(sent)
    expect(put.method).toBe('PUT')
    expect(put.body.base_version).toBe(3)
    expect(put.body.pine_source).toBeUndefined()
    expect(put.body.definition).toEqual({ ...STORED, meta: { ...STORED.meta, name: 'Tight pullback' } })
    expect(writes(sent)).toHaveLength(1)
    expect(screen.queryByTestId('your-indicator-problem')).toBeNull()
  })

  it('a script document goes back with its script and its stamp, so only the name changes', async () => {
    const def = { ...STORED, meta: { name: 'Old name', recurrenceOrigin: 'pine', engineVersion: 7 } }
    const sent = store({ row: { def_id: ID, version: 5, definition: def, has_pine_source: true, pine_source: '//@version=5\nplot(close)', repaint: 'preview-repaints' } })
    mount()
    await renameTo('From my script')
    await waitFor(() => expect(writes(sent)).toHaveLength(1))
    const { body } = writes(sent)[0]
    expect(body.pine_source).toBe('//@version=5\nplot(close)')
    expect(body.base_version).toBe(5)
    expect(body.repaint_acknowledged).toBe(true)
    expect(body.definition.meta).toEqual({ ...def.meta, name: 'From my script' })
    expect(body.definition.meta.scriptEdited).toBeUndefined()
  })

  it.each([
    ['it holds a script the read did not return', { has_pine_source: true }, {}],
    ['it was imported from a script that was never kept', {}, { recurrenceOrigin: 'pine' }],
  ])('CONTROL: a script document that cannot go back with its script is NOT renamed (%s)', async (_, rowOver, metaOver) => {
    const sent = store({ row: { def_id: ID, version: 3, definition: { ...STORED, meta: { ...STORED.meta, ...metaOver } }, ...rowOver } })
    mount()
    await renameTo('Another name')
    await waitFor(() => expect(screen.getByTestId('your-indicator-problem').textContent).toBe(W.scriptNotKept))
    expect(writes(sent)).toHaveLength(0)
    expect(screen.getByTestId('your-indicator-rename-input').value).toBe('Another name')
  })

  it.each([
    ['refused by the store', () => ({ ok: false, status: 400, json: async () => ({ detail: 'That name is not allowed.' }) }),
      'It was not renamed. That name is not allowed.'],
    ['changed somewhere else first', () => ({ ok: false, status: 409, json: async () => ({ detail: 'A newer version exists.' }) }),
      W.changedElsewhere],
    ['the server could not be reached', () => { throw new TypeError('Failed to fetch') },
      'It was not renamed. Could not reach the server — check your connection and try again.'],
  ])('a rename that did not happen says so and keeps the typed name (%s)', async (_, put, line) => {
    store({ put })
    const onRenamed = vi.fn()
    mount({ onRenamed })
    await renameTo('New name')
    await waitFor(() => expect(screen.getByTestId('your-indicator-problem').textContent).toBe(line))
    expect(screen.getByTestId('your-indicator-problem').getAttribute('role')).toBe('alert')
    expect(screen.getByTestId('your-indicator-rename-input').value).toBe('New name')
    expect(onRenamed).not.toHaveBeenCalled()
  })

  it('CONTROL: an empty name, the same name, Cancel and Escape write nothing', async () => {
    const sent = store()
    mount()
    await renameTo('   ')
    await waitFor(() => expect(screen.getByTestId('your-indicator-problem').textContent).toBe(W.noName))
    fireEvent.change(screen.getByTestId('your-indicator-rename-input'), { target: { value: 'Old name' } })
    fireEvent.click(screen.getByTestId('your-indicator-rename-save'))
    await waitFor(() => expect(screen.queryByTestId('your-indicator-renaming')).toBeNull())
    fireEvent.click(screen.getByTestId('your-indicator-rename'))
    fireEvent.click(screen.getByTestId('your-indicator-rename-cancel'))
    expect(screen.queryByTestId('your-indicator-renaming')).toBeNull()
    fireEvent.click(screen.getByTestId('your-indicator-rename'))
    fireEvent.keyDown(screen.getByTestId('your-indicator-rename-input'), { key: 'Escape' })
    expect(screen.queryByTestId('your-indicator-renaming')).toBeNull()
    expect(writes(sent)).toHaveLength(0)
  })
})

describe('deleting one of your indicators, in its row', () => {
  it('asks in the row, naming the indicator and what goes with it; nothing is sent until Delete is pressed', async () => {
    const sent = store()
    const onDeleted = vi.fn()
    const confirmSpy = vi.spyOn(window, 'confirm')
    mount({ onDeleted })
    expect(screen.getByTestId('your-indicator-delete').textContent).toBe('Delete')
    fireEvent.click(screen.getByTestId('your-indicator-delete'))
    expect(screen.getByTestId('your-indicator-delete-ask').textContent)
      .toBe('Delete Old name? It leaves Your indicators and stops drawing on every chart it is on.')
    expect(sent).toHaveLength(0)
    fireEvent.click(screen.getByTestId('your-indicator-delete-confirm'))
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(ID))
    expect(writes(sent)).toEqual([{ method: 'DELETE', url: `/api/user-definitions/${ID}`, body: null }])
    expect(confirmSpy).not.toHaveBeenCalled()   // the house confirm, never the browser's
    expect(screen.queryByTestId('your-indicator-problem')).toBeNull()
  })

  it('CONTROL: Keep sends nothing and puts the row back', () => {
    const sent = store()
    mount()
    fireEvent.click(screen.getByTestId('your-indicator-delete'))
    fireEvent.click(screen.getByTestId('your-indicator-delete-keep'))
    expect(screen.queryByTestId('your-indicator-deleting')).toBeNull()
    expect(screen.getByTestId('your-indicator-delete')).toBeTruthy()
    expect(sent).toHaveLength(0)
  })

  it.each([
    ['the server refused', () => ({ ok: false, status: 404, json: async () => ({ detail: 'Not found' }) }), 'It was not deleted. Not found'],
    ['the server gave no reason', () => ({ ok: false, status: 500, json: async () => ({}) }),
      'It was not deleted. The server refused to delete this formula (500).'],
    ['the server could not be reached', () => { throw new TypeError('Failed to fetch') },
      'It was not deleted. Could not reach the server — check your connection and try again.'],
  ])('a delete that did not happen says so and the row stays (%s)', async (_, del, line) => {
    store({ del })
    const onDeleted = vi.fn()
    mount({ onDeleted })
    fireEvent.click(screen.getByTestId('your-indicator-delete'))
    fireEvent.click(screen.getByTestId('your-indicator-delete-confirm'))
    await waitFor(() => expect(screen.getByTestId('your-indicator-problem').textContent).toBe(line))
    expect(screen.getByTestId('your-indicator-problem').getAttribute('role')).toBe('alert')
    expect(onDeleted).not.toHaveBeenCalled()
    expect(screen.getByTestId('your-indicator-delete')).toBeTruthy()
  })

  it('a press on any of these controls never also adds the row to the chart', async () => {
    store()
    const rowClick = vi.fn()
    mount({ rowClick })
    fireEvent.click(screen.getByTestId('your-indicator-rename'))
    fireEvent.click(screen.getByTestId('your-indicator-rename-input'))
    fireEvent.click(screen.getByTestId('your-indicator-rename-cancel'))
    fireEvent.click(screen.getByTestId('your-indicator-delete'))
    fireEvent.click(screen.getByTestId('your-indicator-delete-ask'))
    fireEvent.click(screen.getByTestId('your-indicator-delete-keep'))
    expect(rowClick).not.toHaveBeenCalled()
  })
})

describe('who gets them, and the words', () => {
  it('CONTROL: a row that is not a stored indicator (a built-in, a draft) has neither control', () => {
    for (const id of ['rsi', 'draft_1', '', null, 'u_XYZ']) {
      const { container } = render(<YourIndicatorManage defId={id} name="RSI" />)
      expect(container.textContent).toBe('')
      cleanup()
    }
  })

  it('CONTROL: the rules refuse an id that is not a stored indicator before any request', async () => {
    const sent = store()
    expect((await renameOwnIndicator('rsi', 'Mine')).ok).toBe(false)
    expect((await deleteOwnIndicator('rsi')).ok).toBe(false)
    expect(sent).toHaveLength(0)
  })

  it('they sit with the row’s other doors, after them', () => {
    const doors = { canModify: () => true, modify: vi.fn(), editFormula: vi.fn(), customCopy: vi.fn() }
    render(<YourIndicatorActions def={{ id: ID, label: 'Old name' }} doors={doors}><YourIndicatorManage defId={ID} name="Old name" /></YourIndicatorActions>)
    const labels = [...screen.getByTestId('your-indicator-actions').querySelectorAll('button')].map((b) => b.textContent)
    expect(labels).toEqual(['Modify', 'Edit formula', 'Custom copy', 'Run over a list', 'Share', 'Rename', 'Delete'])
  })

  it('the list gives them to every saved indicator, and the full-list message points at this list', () => {
    const code = WINDOW_SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
    // before the kind is asked: an indicator of any kind the member saved can be renamed and deleted
    expect(code.indexOf('<YourIndicatorManage')).toBeGreaterThan(-1)
    expect(code.indexOf('<YourIndicatorManage')).toBeLessThan(code.indexOf("definitionKindOf(d) !== 'user'", code.indexOf('<YourIndicatorManage')))
    // the studio's one-press door for the full-list refusal is named for this list
    expect(STUDIO_SRC).toContain('>Open Your indicators</button>')
  })

  it('"Delete" deletes a saved indicator; taking one off the chart is "Remove from chart"', () => {
    expect([W.delete, W.rename, W.keep]).toEqual(['Delete', 'Rename', 'Keep'])
    expect(REMOVE_FROM_CHART_LABEL).toBe('Remove from chart')
    const noop = () => {}
    const rows = chipMenuItems({ defId: 'rsi', plotKey: 'rsi', instanceId: 'legacy:rsi', label: 'RSI' }, { id: 'rsi', meta: { name: 'RSI' } },
      { onSettings: noop, onToggleHidden: noop, onMove: noop, onDuplicate: noop, onAlerts: noop, onAbout: noop, onRemove: noop }, {})
    expect(rows.find((r) => r.key === 'remove').label).toBe('Remove from chart')
    expect(rows.filter((r) => /delete/i.test(r.label || ''))).toEqual([])
    expect(deleteAskLine('')).toBe('Delete this indicator? It leaves Your indicators and stops drawing on every chart it is on.')
    expect(notDeletedLine(null)).toBe('It was not deleted. Try again in a moment.')
    expect(notRenamedLine(null)).toBe('It was not renamed. Try again in a moment.')
  })
})
