// app/src/components/chart/builder/BuilderSheet.uses.test.jsx
//
// H4 + H9, TOLD TO THE MEMBER in the Builder's editor (scaffold copied from BuilderSheet.recheck.test.jsx; the hook
// runs for real against a stubbed `fetch`):
//   * H4 - an indicator built on another shows what it is built on; a source whose maths moved is said by name with
//     an update the member applies (a POST to `/uses/update`, never on its own); "Build" posts `/compose`.
//   * H9 - the engine the version was proved on, and an upgrade's before / after table, the moved bar marked.
// Server halves: tests/test_definition_uses.py, tests/test_definition_engine_pin.py.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import { SWRConfig } from 'swr'

import BuilderSheet, { buildDefinition } from './BuilderSheet'
import { toStart } from '../../../testing/builder/builderStart.testkit.js'
import { BUILDER_INPUT_SCOPE } from './builderInputs'
import { evaluateFormula, FORMULA_DEBOUNCE_MS } from './FormulaField'
import { AuthContext } from '../../../context/AuthContext'
import { parseFormula } from '../engine/ast/parse'
import { clearUserDefinitions } from '../engine/nativeRegistry'

function storedRow({ defId, name, recheck, uses }) {
  const source = 'sma(close, 20)'
  const parsed = parseFormula(source)
  const evaluated = evaluateFormula(source, BUILDER_INPUT_SCOPE)
  const row = {
    def_id: defId, version: 1, rev: 1,
    definition: buildDefinition({
      defId, name, source, ast: parsed.ast, mode: evaluated.verdict.mode,
      readback: evaluated.readback, version: 1, rev: 1,
    }),
  }
  return { ...row, ...(recheck === undefined ? {} : { recheck }), ...(uses === undefined ? {} : { uses }) }
}

let ROWS = []
let POSTS = []
beforeEach(() => {
  vi.useFakeTimers()
  clearUserDefinitions()
  POSTS = []
  global.fetch = vi.fn(async (url, init) => {
    if (init && init.method === 'POST') POSTS.push([String(url), init.body ? JSON.parse(init.body) : null])
    return { ok: true, status: 200, json: async () => ({ definitions: ROWS, seen: 1 }) }
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const flush = async () => {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
}

function mount() {
  return render(
    <AuthContext.Provider value={{ user: { id: 7 }, isPaid: true, loading: false }}>
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, revalidateOnFocus: false }}>
        <BuilderSheet open onClose={() => {}} onSaved={() => {}} settings={null} onChange={() => {}} />
      </SWRConfig>
    </AuthContext.Provider>,
  )
}

async function clickEdit(name) {
  toStart()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: `Edit ${name}` })) })
  await act(async () => { vi.advanceTimersByTime(FORMULA_DEBOUNCE_MS) })
  await flush()
}

const CHANGED = [{
  def_id: 'u_00000000aaaa', name: 'Breadth thrust', output: 'value', pinned: 1, latest: 3, state: 'changed',
  offer_update: true,
  sentence: 'Breadth thrust changed since this indicator was built on it (version 1 to 3). This indicator still '
    + 'computes version 1; update to use version 3.',
}]

describe('H4 — an indicator built on another', () => {
  it('says what it is built on and offers the update, applied only on the click', async () => {
    ROWS = [storedRow({ defId: 'u_0000000000e1', name: 'EMA of thrust', uses: CHANGED })]
    mount()
    await flush()
    await clickEdit('EMA of thrust')
    expect(screen.getByTestId('uses-notice').textContent).toContain(CHANGED[0].sentence)
    expect(POSTS).toEqual([])
    await act(async () => { fireEvent.click(screen.getByTestId('uses-update')) })
    await flush()
    expect(POSTS).toEqual([['/api/user-definitions/u_0000000000e1/uses/update', { source: 'u_00000000aaaa' }]])
  })

  it('a source on its pinned version offers nothing; "Build" posts the compose', async () => {
    ROWS = [storedRow({ defId: 'u_0000000000e2', name: 'Plain line', uses: [{ ...CHANGED[0], state: 'current',
      offer_update: false, sentence: 'Uses Breadth thrust version 1, its newest.' }] })]
    mount()
    await flush()
    await clickEdit('Plain line')
    expect(screen.getByTestId('uses-notice').textContent).toContain('Uses Breadth thrust version 1, its newest.')
    expect(screen.queryByTestId('uses-update')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByTestId('build-on-this-go')) })
    await flush()
    expect(POSTS).toEqual([['/api/user-definitions/compose', { source: 'u_0000000000e2.value', wrap: 'none', length: null }]])
    expect(screen.getByTestId('build-on-this-done').textContent).toContain('pinned to version 1 of this one')
  })
})

describe('H9 — the engine pin and an upgrade diff', () => {
  it('names the engine it was proved on and tables the before / after, the moved bar marked', async () => {
    ROWS = [storedRow({ defId: 'u_0000000000e3', name: 'Pinned line', recheck: {
      status: 'checked', reason: null, version: 1, changes: [],
      engine_pin: { proved_on: 'ast:aaaaaaaaaaaa', checked_on: 'ast:bbbbbbbbbbbb', upgrades: [{
        from: 'ast:aaaaaaaaaaaa', to: 'ast:bbbbbbbbbbbb', at: 1, state: 'moved', reason: 'engine',
        sentence: 'Engine upgrade ast:aaaaaaaaaaaa to ast:bbbbbbbbbbbb: on the same bars, value on 2026-03-05 was 105.27, now 105.77.',
        rows: [{ output: 'value', t: 20260304, before: 104.5, after: 104.5, moved: false },
          { output: 'value', t: 20260305, before: 105.27, after: 105.77, moved: true }],
      }] },
    } })]
    mount()
    await flush()
    await clickEdit('Pinned line')
    const pin = screen.getByTestId('engine-pin')
    expect(pin.textContent).toContain('Proved on engine ast:aaaaaaaaaaaa; last checked on engine ast:bbbbbbbbbbbb.')
    expect(pin.textContent).toContain('on the same bars, value on 2026-03-05 was 105.27, now 105.77.')
    const table = screen.getByRole('table', { name: 'Before and after engine ast:bbbbbbbbbbbb' })
    const rows = table.querySelectorAll('tbody tr')
    expect([...rows].map((r) => [r.getAttribute('data-moved'), r.textContent])).toEqual([
      ['no', 'value2026-03-04104.5104.5'], ['yes', 'value2026-03-05105.27105.77']])
  })
})

