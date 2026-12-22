// E4 — the dock's Saved versions list: the member's name for a version (or its date), naming one in place, and Compare
// against the current version. ⛔ CONTROL: a version identical to the current one compares as "No differences".
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react'
import { parseFormula } from '../../engine/ast/parse'
import { applyPatch } from '../authoring/index'
import { savedVersionRows } from '../authoring/restoreVersion'
import SavedVersionsList from './SavedVersionsList'

afterEach(cleanup)

const P = (src) => { const r = parseFormula(src); if (!r.ok) throw new Error(src); return r.ast }
const ID = 'u_0123456789ab'
const stored = (version, outputs) => {
  const r = applyPatch(null, { contract: 'uct.authoring.patch/1', baseRevision: 0, assumptions: [], ops: [{ op: 'create', name: 'Mine',
    outputs: outputs.map(([key, src]) => ({ key, label: key, tree: P(src) })) }] }, { gateCtx: { tf: 'D', symbol: 'AAPL' } })
  return { ...r.definition, id: ID, version }
}
const served = (def, extra = {}) => ({ def_id: ID, version: def.version, definition: def, created_at: 1763300000 + def.version * 86400, deleted_at: null, ...extra })

const V1 = stored(1, [['fast', 'ema(close, 10)'], ['slow', 'ema(close, 50)']])
const V2 = stored(2, [['fast', 'ema(close, 20)'], ['mid', 'sma(close, 30)']])
const V3 = { ...stored(3, [['fast', 'ema(close, 20)'], ['mid', 'sma(close, 30)']]) }     // the same document as V2

const rowsOf = (versions, current) => savedVersionRows(versions, { currentDef: current.definition, currentVersion: current.version, workingDef: current.definition })

describe('names', () => {
  it('a named version shows its name; an unnamed one shows its date', () => {
    const rows = rowsOf([served(V1, { label: 'before the volume filter' }), served(V2)], served(V2))
    render(<SavedVersionsList rows={rows} onUse={() => {}} onLabel={async () => ({ ok: true })} />)
    const titles = screen.getAllByTestId('create-indicator-version-title').map((n) => n.textContent)
    expect(titles[1]).toBe('before the volume filter')
    expect(titles[0]).toMatch(/\d{4}/)                     // a date, not "Version 2"
  })

  it('"Name this version" edits in place: Enter saves through onLabel, the editor closes on success', async () => {
    const onLabel = vi.fn(async () => ({ ok: true, label: 'wider' }))
    render(<SavedVersionsList rows={rowsOf([served(V1), served(V2)], served(V2))} onUse={() => {}} onLabel={onLabel} />)
    const row1 = screen.getAllByTestId('create-indicator-version').find((n) => n.dataset.version === '1')
    fireEvent.click(within(row1).getByRole('button', { name: 'Name version 1' }))
    const input = within(row1).getByLabelText('Name for version 1')
    expect(input).toHaveProperty('maxLength', 60)
    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: 'wider' } })
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
    expect(onLabel).toHaveBeenCalledWith(1, 'wider')
    expect(within(row1).queryByLabelText('Name for version 1')).toBeNull()
  })

  it('a refused name stays open with the store\'s sentence; Escape cancels without saving', async () => {
    const onLabel = vi.fn(async () => ({ ok: false, error: 'A version name is at most 60 characters.' }))
    render(<SavedVersionsList rows={rowsOf([served(V1), served(V2)], served(V2))} onUse={() => {}} onLabel={onLabel} />)
    const row1 = screen.getAllByTestId('create-indicator-version').find((n) => n.dataset.version === '1')
    fireEvent.click(within(row1).getByTestId('create-indicator-version-name'))
    const input = within(row1).getByTestId('create-indicator-version-name-input')
    await act(async () => { fireEvent.click(within(row1).getByTestId('create-indicator-version-name-save')) })
    expect(within(row1).getByRole('alert').textContent).toBe('A version name is at most 60 characters.')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    onLabel.mockClear()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onLabel).not.toHaveBeenCalled()
    expect(within(row1).queryByTestId('create-indicator-version-name-input')).toBeNull()
  })
})

describe('compare', () => {
  it('opens under the row, with what differs from the current version, and closes again', () => {
    render(<SavedVersionsList rows={rowsOf([served(V1), served(V2)], served(V2))} onUse={() => {}} />)
    const rows = screen.getAllByTestId('create-indicator-version')
    // the current version has nothing to compare against itself
    expect(within(rows.find((n) => n.dataset.version === '2')).queryByTestId('create-indicator-version-compare-open')).toBeNull()
    const row1 = rows.find((n) => n.dataset.version === '1')
    const btn = within(row1).getByRole('button', { name: 'Compare version 1 with the current version' })
    fireEvent.click(btn)
    expect(btn.getAttribute('aria-expanded')).toBe('true')
    const cmp = within(row1).getByRole('region', { name: 'Version 1 compared with version 2' })
    expect(document.activeElement).toBe(cmp)
    expect(within(cmp).getByTestId('compare-outputs-added').textContent).toContain('SMA 30')
    expect(within(cmp).getByTestId('compare-outputs-removed').textContent).toContain('EMA 50')
    expect(within(cmp).getByTestId('compare-settings').textContent).toMatch(/10\s*->.*20/)
    expect(within(cmp).queryByTestId('create-indicator-version-compare-same')).toBeNull()
    fireEvent.keyDown(cmp, { key: 'Escape' })
    expect(within(row1).queryByTestId('create-indicator-version-compare')).toBeNull()
  })

  it('CONTROL: a version identical to the current one shows "No differences"', () => {
    render(<SavedVersionsList rows={rowsOf([served(V1), served(V2), served(V3)], served(V3))} onUse={() => {}} />)
    const row2 = screen.getAllByTestId('create-indicator-version').find((n) => n.dataset.version === '2')
    fireEvent.click(within(row2).getByTestId('create-indicator-version-compare-open'))
    expect(within(row2).getByTestId('create-indicator-version-compare-same').textContent).toBe('No differences')
    expect(within(row2).queryByTestId('compare-settings')).toBeNull()
  })

  it('a script version shows its source as a line diff', () => {
    const script = (version, source) => ({ id: ID, version, meta: { name: 'Pine one' }, compute: { kind: 'runtime', source },
      plots: [{ key: 'p0', label: 'Plot', style: 'line', color: '#2962FF', width: 1 }] })
    const rows = rowsOf([served(script(1, 'indicator("x")\nlen = 14\nplot(close)')), served(script(2, 'indicator("x")\nlen = 21\nplot(close)'))],
      served(script(2, 'indicator("x")\nlen = 21\nplot(close)')))
    render(<SavedVersionsList rows={rows} onUse={() => {}} />)
    const row1 = screen.getAllByTestId('create-indicator-version').find((n) => n.dataset.version === '1')
    fireEvent.click(within(row1).getByTestId('create-indicator-version-compare-open'))
    const code = within(row1).getByLabelText('Source lines that changed')
    expect([...code.querySelectorAll('[data-op="del"]')].map((n) => n.textContent.trim())).toEqual(['- len = 14'])
    expect([...code.querySelectorAll('[data-op="add"]')].map((n) => n.textContent.trim())).toEqual(['+ len = 21'])
    expect(code.tabIndex).toBe(0)
  })

  it('"Go back to this" brings a usable version back', () => {
    const onUse = vi.fn()
    render(<SavedVersionsList rows={rowsOf([served(V1), served(V2)], served(V2))} onUse={onUse} />)
    fireEvent.click(screen.getByRole('button', { name: 'Go back to this: version 1' }))
    expect(onUse).toHaveBeenCalledWith(1)
  })
})
