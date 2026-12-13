// VERSION HISTORY AND UNDO: the "Version history" card in a member's own indicator settings.
// Restore is one click, sends the version the list showed as current, and the list re-reads after it.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import IndicatorVersionHistory from './IndicatorVersionHistory'

const ID = 'u_0123456789ab'
const doc = (n) => ({ id: ID, version: 1, meta: { name: 'Mine' }, inputs: [{ key: 'len', label: 'Length', type: 'int', default: n }],
  compute: { kind: 'ast', ast: { type: 'num', value: n } }, plots: [{ key: 'v', style: 'line' }] })
const versions = (n) => Array.from({ length: n }, (_, i) => ({ version: i + 1, created_at: 1765550000 + i * 60, definition: doc(10 + i) }))

function setup({ list = versions(3), restore } = {}) {
  let served = list
  const readHistory = vi.fn(async () => ({ ok: true, versions: served, olderVersions: 0, maxVersions: 50 }))
  const restoreFn = restore || vi.fn(async (defId, version) => {
    served = [...served, { version: served.length + 1, created_at: 1765559999, definition: served[version - 1].definition, restored_from: version }]
    return { ok: true, row: { version: served.length } }
  })
  render(<IndicatorVersionHistory defId={ID} readHistory={readHistory} restore={restoreFn} />)
  return { readHistory, restoreFn }
}

describe('IndicatorVersionHistory', () => {
  it('reads nothing until opened, then lists newest first with a time and a one-line change', async () => {
    const { readHistory } = setup()
    expect(readHistory).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('indicator-version-history-toggle'))
    await waitFor(() => expect(screen.getAllByTestId('indicator-version-row')).toHaveLength(3))
    const rows = screen.getAllByTestId('indicator-version-row')
    expect(rows.map((r) => r.dataset.version)).toEqual(['3', '2', '1'])
    expect(rows[0].textContent).toMatch(/\(current\)/)
    expect(rows[0].textContent).toMatch(/\d{1,2}:\d{2}/)
    expect(screen.getAllByTestId('indicator-version-change')[0].textContent).toMatch(/Length: 11 -> 12/)
    // the current version has no Restore; the others do
    expect(screen.getAllByTestId('indicator-version-restore').map((b) => b.getAttribute('aria-label')))
      .toEqual(['Restore version 2', 'Restore version 1'])
  })

  it('restores in one click with the current version as the base, then re-reads the list', async () => {
    const { readHistory, restoreFn } = setup()
    fireEvent.click(screen.getByTestId('indicator-version-history-toggle'))
    await waitFor(() => expect(screen.getAllByTestId('indicator-version-row')).toHaveLength(3))
    fireEvent.click(screen.getByLabelText('Restore version 1'))
    await waitFor(() => expect(screen.getAllByTestId('indicator-version-row')).toHaveLength(4))
    expect(restoreFn).toHaveBeenCalledWith(ID, 1, { baseVersion: 3 })
    expect(readHistory).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('indicator-version-notice').textContent).toBe('Restored version 1 as version 4.')
    expect(screen.getAllByTestId('indicator-version-change')[0].textContent).toBe('Restored version 1')
  })

  it('a stale list says so and writes nothing; a refusal shows the server sentence', async () => {
    const restore = vi.fn()
      .mockResolvedValueOnce({ ok: false, conflict: true, error: 'x' })
      .mockResolvedValueOnce({ ok: false, error: 'That version is a deletion; there is nothing in it to restore.' })
    setup({ restore })
    fireEvent.click(screen.getByTestId('indicator-version-history-toggle'))
    await waitFor(() => expect(screen.getAllByTestId('indicator-version-row')).toHaveLength(3))
    fireEvent.click(screen.getByLabelText('Restore version 2'))
    await waitFor(() => expect(screen.getByTestId('indicator-version-notice').textContent).toMatch(/changed somewhere else/))
    await waitFor(() => expect(screen.getByLabelText('Restore version 2')).not.toBeDisabled())
    fireEvent.click(screen.getByLabelText('Restore version 2'))
    await waitFor(() => expect(screen.getByTestId('indicator-version-notice').textContent).toMatch(/a deletion/))
    expect(screen.getByTestId('indicator-version-notice').getAttribute('role')).toBe('alert')
  })

  it('says how many older versions are kept but not listed', async () => {
    const readHistory = vi.fn(async () => ({ ok: true, versions: versions(2), olderVersions: 3, maxVersions: 50 }))
    render(<IndicatorVersionHistory defId={ID} readHistory={readHistory} restore={vi.fn()} />)
    fireEvent.click(screen.getByTestId('indicator-version-history-toggle'))
    await waitFor(() => expect(screen.getByTestId('indicator-version-older').textContent).toMatch(/3 older versions are kept/))
  })
})
