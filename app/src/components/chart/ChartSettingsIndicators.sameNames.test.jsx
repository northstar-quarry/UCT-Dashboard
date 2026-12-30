// Two saved indicators of one name in the real Chart settings window (sameNames.js): each row says when it was saved.
// SN2 is the control: a name of its own says nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const H = vi.hoisted(() => ({ rows: [] }))
vi.mock('../../hooks/useUserDefinitions', () => ({
  useUserDefinitions: () => ({ rows: H.rows, isLoading: false, error: null, refresh: () => {} }),
  useInstalledUserDefinitions: () => ({ installedIds: H.rows.map((r) => r.def_id), errors: [], generation: 1, isLoading: false, error: null }),
}))

import ChartSettingsModal from './ChartSettingsModal'
import { mergeChartSettings } from './chartDefaults'
import { buildDefinition } from './builder/BuilderSheet'
import { evaluateFormula } from './builder/FormulaField'
import { installUserDefinitions, clearUserDefinitions } from './engine/nativeRegistry'

/** Built by the function the builder saves with, so the document is a real one. */
const doc = (defId, name) => {
  const f = evaluateFormula('sma(close, 20)')
  return buildDefinition({ defId, name, source: f.source, ast: f.ast, mode: f.verdict.mode, readback: f.readback })
}
const at = (iso) => Date.parse(iso) / 1000
beforeEach(() => {
  H.rows = [
    ['u_00000000000a', 'Twin line', '2026-08-30T15:00:00Z'], ['u_00000000000b', 'Twin line', '2026-11-02T15:00:00Z'],
    ['u_00000000000c', 'Lone line', '2026-11-02T15:00:00Z'],
  ].map(([id, name, saved]) => ({ def_id: id, version: 1, created_at: at(saved), definition: doc(id, name) }))
  const res = installUserDefinitions(H.rows.map((r) => r.definition))
  expect(res.errors ?? []).toEqual([])
})
afterEach(() => { cleanup(); clearUserDefinitions() })

async function openYours() {
  render(<ChartSettingsModal open settings={mergeChartSettings({})} onChange={() => {}} onClose={() => {}} />)
  fireEvent.click(screen.getByRole('tab', { name: /Indicators/i }))
  fireEvent.click(screen.getAllByRole('button', { name: /Add indicator/i })[0])
  fireEvent.click(await screen.findByText('Your indicators'))
  await waitFor(() => expect(screen.getAllByText('Twin line')).toHaveLength(2))
}

describe('Your indicators', () => {
  it('SN1 two of one name each say when they were saved', async () => {
    await openYours()
    expect(screen.getAllByTestId('your-indicator-saved').map((e) => e.textContent).sort()).toEqual(['saved Aug 30, 2026', 'saved Nov 2, 2026'])
  })
  it('SN2 CONTROL a name of its own says nothing', async () => {
    await openYours()
    const lone = screen.getByText('Lone line').parentElement
    expect(within(lone).queryByTestId('your-indicator-saved')).toBeNull()
  })
})
