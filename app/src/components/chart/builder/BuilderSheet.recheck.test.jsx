// app/src/components/chart/builder/BuilderSheet.recheck.test.jsx
//
// H8 — THE NIGHTLY RE-CHECK IS TOLD TO THE MEMBER. The server serves each saved definition with `recheck`
// (`api/services/definition_recheck.py::notices_for`, railed server side by `tests/test_definition_recheck.py`).
// This file proves the member SEES it, by rendered text: a "Values moved" mark on the definition's row in "Your
// indicators", the server's sentence (bars, old vs new, why) when it is opened, a dismiss that posts the read, and
// the "not re-checked on the server" reason when the server could not compute it. The hook runs for real against a
// stubbed `fetch`, as in `BuilderSheet.repaintNotice.test.jsx`.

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

const SENTENCE = 'Values moved on SPY D: value on 2026-03-05 was 105.27, now 105.77. Why: UCT\'s indicator '
  + 'engine changed since the last check (same bars, new maths).'

function storedRow({ defId, name, recheck }) {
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
  return recheck === undefined ? row : { ...row, recheck }
}

let ROWS = []
let POSTS = []
beforeEach(() => {
  vi.useFakeTimers()
  clearUserDefinitions()
  POSTS = []
  global.fetch = vi.fn(async (url, init) => {
    if (init && init.method === 'POST') POSTS.push(String(url))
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

const MOVED = { status: 'checked', reason: null, version: 1,
  changes: [{ id: 41, reason: 'engine', sentence: SENTENCE, sym: 'SPY', tf: 'D', findings: [] }] }

describe('H8 — the nightly re-check tells the member', () => {
  it('a definition whose values moved is marked on its row and explained when opened, with a dismiss', async () => {
    ROWS = [storedRow({ defId: 'u_0000000000d1', name: 'Moved line', recheck: MOVED })]
    mount()
    await flush()
    toStart()
    expect(screen.getByTestId('recheck-badge').textContent).toBe('Values moved')
    expect(screen.getByTestId('recheck-badge').getAttribute('title')).toBe(SENTENCE)
    await clickEdit('Moved line')
    const notice = screen.getByTestId('recheck-notice')
    expect(notice.textContent).toContain(SENTENCE)
    await act(async () => { fireEvent.click(screen.getByTestId('recheck-dismiss')) })
    await flush()
    expect(POSTS).toEqual(['/api/user-definitions/u_0000000000d1/recheck/seen'])
  })

  it('a definition the server could not re-check says so by name, never as unchanged', async () => {
    ROWS = [storedRow({ defId: 'u_0000000000d2', name: 'Reads breadth', recheck: {
      status: 'not-rechecked', version: 1, changes: [],
      reason: 'not re-checked on the server: it reads UCT data (breadth:nh), which alerts and scans do not compute yet' } })]
    mount()
    await flush()
    toStart()
    expect(screen.queryByTestId('recheck-badge')).toBeNull()
    await clickEdit('Reads breadth')
    expect(screen.queryByTestId('recheck-notice')).toBeNull()
    expect(screen.getByTestId('recheck-not-rechecked').textContent)
      .toBe('Nightly re-check: not re-checked on the server, it reads UCT data (breadth:nh), which alerts and scans do not compute yet')
  })

  it('CONTROL — a definition with no re-check answer shows nothing', async () => {
    ROWS = [storedRow({ defId: 'u_0000000000d3', name: 'Plain line' })]
    mount()
    await flush()
    toStart()
    expect(screen.queryByTestId('recheck-badge')).toBeNull()
    await clickEdit('Plain line')
    expect(screen.queryByTestId('recheck-notice')).toBeNull()
    expect(screen.queryByTestId('recheck-not-rechecked')).toBeNull()
  })
})
