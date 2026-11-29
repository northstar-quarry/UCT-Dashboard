// ⭐⭐ H5 — A FORMULA EDIT THAT BREAKS A MARKED BAR IS SHOWN BEFORE SAVE SENDS IT.
//
// ASKED open a saved formula whose document carries a mark (2026-01-08 should fire, close 13), change the
// formula, press Save · CLAIMED (before H5) the edit was stored and the mark broke silently · DID (now) the
// marks panel answers the draft on every change, Save is held with the bar's date, expected vs got and the
// condition's parts named, nothing is sent until "Save anyway", and the marks ride the saved document.
// Controls: an edit the mark survives saves straight through; a document's marks round-trip unchanged.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import { SWRConfig } from 'swr'

import BuilderSheet, { buildDefinition } from './BuilderSheet'
import { toStart, formulaBox } from '../../../testing/builder/builderStart.testkit.js'
import { BUILDER_INPUT_SCOPE } from './builderInputs'
import { evaluateFormula, FORMULA_DEBOUNCE_MS } from './FormulaField'
import { AuthContext } from '../../../context/AuthContext'
import { parseFormula } from '../engine/ast/parse'
import { clearUserDefinitions } from '../engine/nativeRegistry'
import { loadMarkCompute } from './inspect/markCompute'

const DEF_ID = 'u_beef0123cafe'
const closes = [10, 11, 12, 13, 14, 15, 14, 13, 16, 17]
const BARS = closes.map((c, i) => ({ t: `2026-01-${String(5 + i).padStart(2, '0')}`, o: c, h: c + 1, l: c - 1, c, v: 1000 }))
const MARK = Object.freeze({ t: '2026-01-08', symbol: 'SPY', tf: 'D', output: 'value', expect: true })

function storedRow({ source = 'close > 12', name = 'Above 12', marks = [MARK] } = {}) {
  const parsed = parseFormula(source)
  const ev = evaluateFormula(source, BUILDER_INPUT_SCOPE)
  const d = buildDefinition({ defId: DEF_ID, name, source, ast: parsed.ast, mode: ev.verdict.mode, readback: ev.readback })
  return { def_id: DEF_ID, version: 1, rev: 1, ast_hash: d.compute.fn, repaint: d.meta.repaint, created_at: 0,
    definition: marks.length ? { ...d, meta: { ...d.meta, expectations: marks } } : d }
}

const H = vi.hoisted(() => ({ requests: [], rows: [] }))
function stubFetch() {
  H.requests = []
  H.rows = []
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const method = init.method || 'GET'
    H.requests.push({ url: String(url), method, body: init.body ?? null })
    if (method === 'GET') return { ok: true, status: 200, json: async () => ({ definitions: H.rows }) }
    return { ok: true, status: 200, json: async () => ({ def_id: DEF_ID, version: 2, rev: 2, rev_bumped: true, migrated: 0 }) }
  })
}
const flush = async () => { await act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve() }) }

function mount() {
  return render(
    <AuthContext.Provider value={{ user: { id: 7 }, isPaid: true, loading: false }}>
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, revalidateOnFocus: false }}>
        <BuilderSheet open onClose={() => {}} onSaved={() => {}} bars={BARS} sym="SPY" tf="D" />
      </SWRConfig>
    </AuthContext.Provider>,
  )
}
async function openEdit(name = 'Above 12') {
  toStart()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: `Edit ${name}` })) })
  await act(async () => { vi.advanceTimersByTime(FORMULA_DEBOUNCE_MS) })
  await flush()
}
async function typeFormula(text) {
  fireEvent.change(formulaBox(), { target: { value: text } })
  await act(async () => { vi.advanceTimersByTime(FORMULA_DEBOUNCE_MS) })
  await flush()
}
async function clickSave() {
  await act(async () => { fireEvent.click(screen.getByTestId('sheet-save')) })
  await flush()
}
const puts = () => H.requests.filter((r) => r.method === 'PUT')
const rowStatuses = () => screen.getAllByTestId('mark-row').map((r) => r.dataset.status)

beforeEach(async () => {
  // the check runs behind the member-script gate (`markCompute.js`); these rails run with it on
  vi.stubEnv('VITE_PINE_MEMBER_PANE_ENABLED', '1')
  await loadMarkCompute()
  vi.useFakeTimers()
  stubFetch()
  clearUserDefinitions()
})
afterEach(() => {
  cleanup()
  clearUserDefinitions()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  delete globalThis.fetch
})

describe('H5 — the formula editor re-checks the marks and holds a save that breaks one', () => {
  it('⭐⭐ the draft answers the mark on every change; Save is held naming the bar; Save anyway sends it', async () => {
    H.rows = [storedRow()]
    mount()
    await flush()
    await openEdit()
    expect(rowStatuses()).toEqual(['pass'])                                  // close 13 > 12
    await typeFormula('close > 13.5')
    expect(rowStatuses()).toEqual(['fail'])                                  // re-run on the edit
    expect(screen.getByTestId('marks-panel').textContent).toContain('2026-01-08')

    await clickSave()
    const hold = screen.getByTestId('marks-hold')
    expect(hold.textContent).toContain('One of your marked bars fails on this version')
    const lines = screen.getByTestId('marks-hold-lines').textContent
    expect(lines).toContain('2026-01-08 (value): should fire here')
    expect(lines).toContain('expected it to fire, and it does not')
    expect(lines).toContain('was 13; it needed to be above')
    expect(puts()).toHaveLength(0)                                           // nothing sent

    await act(async () => { fireEvent.click(screen.getByTestId('marks-hold-save')) })
    await flush()
    expect(puts()).toHaveLength(1)                                           // saved on purpose
    const body = JSON.parse(puts()[0].body)
    const doc = body.definition || body
    expect(doc.meta.expectations).toEqual([MARK])                            // the marks ride the save
  })

  it('Keep editing sends nothing', async () => {
    H.rows = [storedRow()]
    mount()
    await flush()
    await openEdit()
    await typeFormula('close > 13.5')
    await clickSave()
    fireEvent.click(screen.getByTestId('marks-hold-cancel'))
    await flush()
    expect(screen.queryByTestId('marks-hold')).toBeNull()
    expect(puts()).toHaveLength(0)
  })

  it('control: an edit the mark survives saves straight through, marks kept', async () => {
    H.rows = [storedRow()]
    mount()
    await flush()
    await openEdit()
    await typeFormula('close > 11')
    await clickSave()
    expect(screen.queryByTestId('marks-hold')).toBeNull()
    expect(puts()).toHaveLength(1)
    const body = JSON.parse(puts()[0].body)
    expect((body.definition || body).meta.expectations).toEqual([MARK])
  })

  it('⭐ a definition without marks: no panel, no hold, and no expectations key in what is sent', async () => {
    H.rows = [storedRow({ marks: [] })]
    mount()
    await flush()
    await openEdit()
    expect(screen.queryByTestId('marks-panel')).toBeNull()
    await typeFormula('close > 13.5')
    await clickSave()
    expect(screen.queryByTestId('marks-hold')).toBeNull()
    expect(puts()).toHaveLength(1)
    const body = JSON.parse(puts()[0].body)
    expect('expectations' in (body.definition || body).meta).toBe(false)
  })

  it('a mark on a bar the chart does not hold is shown "not checked here" and never holds a save', async () => {
    H.rows = [storedRow({ marks: [{ ...MARK, t: '2025-02-03' }] })]
    mount()
    await flush()
    await openEdit()
    expect(rowStatuses()).toEqual(['not-checked'])
    expect(screen.getByTestId('marks-panel').textContent).toContain('not checked here: this chart does not hold the bar 2025-02-03')
    await typeFormula('close > 13.5')
    await clickSave()
    expect(screen.queryByTestId('marks-hold')).toBeNull()
    expect(puts()).toHaveLength(1)
  })
})
