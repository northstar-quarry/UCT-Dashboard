// H11 / H14 IN THE BUILDER: the draft's refinement panel and its lesson are mounted beside its proofs, and a
// suggestion's Apply goes through the same door as typing the number into its field (`setFormSetting`): the
// formula text changes, and only on the press. The panel itself is stubbed here so the press is the test's; the
// panel's own behaviour is `proof/ImprovementSuggestion.test.jsx`'s.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import { SWRConfig } from 'swr'

vi.mock('../proof/ImprovementSuggestion', async () => {
  const { settingsOf } = await import('./authoring/derivedSettings')
  return {
    default: function Stub({ def, onApply }) {
      const s = settingsOf(def)[0]
      return (
        <button type="button" data-testid="stub-apply"
          onClick={() => { window.__applied = onApply ? onApply(s, 30) : 'no-apply' }}>apply</button>
      )
    },
  }
})

import BuilderSheet from './BuilderSheet'
import { writeMyself, formulaBox } from '../../../testing/builder/builderStart.testkit.js'
import { FORMULA_DEBOUNCE_MS } from './FormulaField'
import { AuthContext } from '../../../context/AuthContext'

const BARS = Array.from({ length: 120 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100 + i, h: 101 + i, l: 99 + i, c: 100 + i, v: 1000 }))

function mount() {
  render(
    <AuthContext.Provider value={{ user: { id: 7 }, isPaid: true, loading: false }}>
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, revalidateOnFocus: false }}>
        <BuilderSheet open onClose={() => {}} onSaved={() => {}} settings={null} onChange={() => {}} bars={BARS} sym="AAPL" tf="D" />
      </SWRConfig>
    </AuthContext.Provider>,
  )
  writeMyself()
}
async function typeFormula(text) {
  await act(async () => { fireEvent.change(formulaBox(), { target: { value: text } }) })
  await act(async () => { vi.advanceTimersByTime(FORMULA_DEBOUNCE_MS + 10) })
}

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); window.__applied = undefined })
afterEach(() => { vi.useRealTimers(); cleanup() })

describe('the Builder mounts the refinement and the lesson', () => {
  it('the lesson is offered for the draft, and a suggestion is applied only on the press, into the formula', async () => {
    mount()
    await typeFormula('close > sma(close, 20)')
    await act(async () => { await vi.dynamicImportSettled?.() })
    const teach = await screen.findByText('Teach me how it works')
    expect(teach).toBeTruthy()
    const apply = await screen.findByTestId('stub-apply')
    expect(formulaBox().value).toBe('close > sma(close, 20)')
    await act(async () => { fireEvent.click(apply) })
    await act(async () => { vi.advanceTimersByTime(FORMULA_DEBOUNCE_MS + 10) })
    expect(window.__applied).toEqual({ ok: true })
    expect(formulaBox().value).toBe('close > sma(close, 30)')
  })
})
