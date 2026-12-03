// app/src/components/chart/proof/VariantsPanel.test.jsx
//
// G8 panel: closed until opened and nothing computed before Compare; Compare draws every version in its own colour,
// labelled by its value, each with G10's badges and G7's figures; a value that cannot be made says why and draws
// nothing; H12's Keep hands back exactly the compared row. The compute is the real `computeHeadless` (SMA n of
// close = 1..10 is known by hand: SMA 3 ends at 9, SMA 5 ends at 8).
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react'
import { newAuthoringState, applyTurn, openAuthoringState } from '../builder/authoring/authoringState'
import { PATCH_CONTRACT } from '../builder/authoring/patchValidate'
import { computeHeadless } from '../engine/headlessCompute'
import VariantsPanel from './VariantsPanel'
import { SCRIPT_VARIANTS_TEXT } from '../builder/authoring/memberWords'
import { VARIANT_COLOURS } from './variants'

afterEach(cleanup)

const close = { type: 'series', name: 'close' }
const num = (value) => ({ type: 'num', value })
function made(tree, name) {
  const out = applyTurn(newAuthoringState(), {
    contract: PATCH_CONTRACT, baseRevision: 0, disposition: 'change', assumptions: [],
    ops: [{ op: 'create', name, placement: 'price', outputs: [{ key: 'value', tree, label: name }] }],
  }, { gateCtx: { tf: 'D' } })
  return { ...out.state.working, id: 'u_0123456789ab', version: 2 }
}
const SMA3 = made({ type: 'call', name: 'sma', args: [close, num(3)] }, 'SMA 3')
const bars = Array.from({ length: 10 }, (_, i) => ({ t: 1700000000 + i * 86400, o: i + 1, h: i + 1, l: i + 1, c: i + 1, v: 100 }))

function openIt(container) {
  const d = container.querySelector('[data-variants]')
  d.open = true
  fireEvent(d, new Event('toggle'))
}
async function compareWith(container, words) {
  fireEvent.change(screen.getByLabelText('Values to try'), { target: { value: words } })
  await act(async () => { fireEvent.click(screen.getByText('Compare')) })
  await waitFor(() => expect(container.querySelector('[data-variants-result]')).toBeTruthy())
}

describe('G8 VariantsPanel', () => {
  it('is closed until opened, and computes nothing before Compare', async () => {
    const compute = vi.fn(computeHeadless)
    const { container } = render(<VariantsPanel def={SMA3} bars={bars} tf="D" compute={compute} />)
    expect(screen.getByText('Try other values side by side')).toBeTruthy()
    expect(screen.queryByLabelText('Values to try')).toBeNull()
    openIt(container)
    expect(screen.getByLabelText('Values to try')).toBeTruthy()
    await new Promise((r) => { setTimeout(r, 20) })
    expect(compute).not.toHaveBeenCalled()
  })

  it('Compare: each version in its own colour, labelled by its value, with badges and figures', async () => {
    const { container } = render(<VariantsPanel def={SMA3} bars={bars} tf="D" compute={computeHeadless} />)
    openIt(container)
    await compareWith(container, 'try 5 and 2.5')
    const lines = [...container.querySelectorAll('[data-variants-line]')]
    expect(lines.map((g) => g.getAttribute('data-variants-line'))).toEqual(['3', '5'])
    expect(lines.map((g) => g.querySelector('polyline').getAttribute('stroke'))).toEqual([VARIANT_COLOURS[0], VARIANT_COLOURS[1]])
    expect(lines.map((g) => g.querySelector('text').textContent)).toEqual(['3', '5'])
    const rows = [...container.querySelectorAll('[data-variant]')]
    expect(rows.map((r) => [r.getAttribute('data-variant'), r.getAttribute('data-variant-status')]))
      .toEqual([['3', 'now'], ['5', 'ready'], ['2.5', 'refused']])
    expect(rows[0].textContent).toContain('length 3 (now)')
    expect(rows[1].querySelector('[data-proof]')).toBeTruthy()
    expect(rows[1].querySelector('[data-variant-backtest="none"]')).toBeTruthy()
    expect(rows[2].querySelector('[data-proof]')).toBeNull()
    expect(rows[2].querySelector('[data-variant-why]').textContent).toBe('Not shown: This is a count of bars: a whole number of at least 1.')
    expect(container.textContent).not.toMatch(/—/)                      // no em dash in what a member reads
  })

  it('words with no number are refused by name and nothing is computed', async () => {
    const compute = vi.fn(computeHeadless)
    const { container } = render(<VariantsPanel def={SMA3} bars={bars} tf="D" compute={compute} />)
    openIt(container)
    fireEvent.change(screen.getByLabelText('Values to try'), { target: { value: 'try some' } })
    await act(async () => { fireEvent.click(screen.getByText('Compare')) })
    expect(container.querySelector('[data-variants-problem]').textContent).toMatch(/for example "try 10, 20 and 50"/)
    expect(compute).not.toHaveBeenCalled()
  })

  it('an indicator that cannot be varied says why, with the door’s words', () => {
    const bare = { ...SMA3, compute: { ...SMA3.compute, source: undefined } }
    const { container } = render(<VariantsPanel def={bare} bars={bars} compute={computeHeadless} />)
    openIt(container)
    expect(container.querySelector('[data-variants-refused]').textContent).toMatch(/saved without its formula text/)
    expect(screen.queryByLabelText('Values to try')).toBeNull()
  })

  it('a computer that is not switched on refuses every version by name', async () => {
    const off = () => ({ outputs: null, refusal: { message: 'the check runs on the engine that runs member scripts, which is not switched on here' } })
    const { container } = render(<VariantsPanel def={SMA3} bars={bars} compute={off} />)
    openIt(container)
    await compareWith(container, '5')
    expect(container.querySelector('[data-variants-chart]')).toBeNull()
    for (const r of container.querySelectorAll('[data-variant]')) {
      expect(r.getAttribute('data-variant-status')).toBe('refused')
      expect(r.textContent).toMatch(/not switched on here/)
    }
  })

  it('"try 5 and 8" said in the dock opens it, fills it in and compares', async () => {
    const state = openAuthoringState(SMA3)
    const { container, rerender } = render(<VariantsPanel state={state} bars={bars} compute={computeHeadless} />)
    rerender(<VariantsPanel state={state} bars={bars} compute={computeHeadless} ask={{ values: [5, 8], settingId: 'value#1', seq: 1 }} />)
    await waitFor(() => expect(container.querySelector('[data-variants-result]')).toBeTruthy())
    expect(screen.getByLabelText('Values to try').value).toBe('5, 8')
    expect([...container.querySelectorAll('[data-variant]')].map((r) => r.getAttribute('data-variant'))).toEqual(['3', '5', '8'])
  })

  it('H12: Keep hands back exactly the compared row and what was compared, and only where it can keep', async () => {
    const onKeep = vi.fn(() => ({ ok: true, message: 'Kept length 5 after comparing 3 and 5. Undo takes it back.' }))
    const state = openAuthoringState(SMA3)
    const { container } = render(<VariantsPanel state={state} bars={bars} compute={computeHeadless} onKeep={onKeep} />)
    openIt(container)
    await compareWith(container, '5, 2.5')
    expect(container.querySelector('[data-variant-keep="3"]')).toBeNull()      // the indicator as it is now
    expect(container.querySelector('[data-variant-keep="2.5"]')).toBeNull()    // could not be made
    await act(async () => { fireEvent.click(container.querySelector('[data-variant-keep="5"]')) })
    expect(onKeep).toHaveBeenCalledTimes(1)
    const [row, compared] = onKeep.mock.calls[0]
    expect(row.value).toBe(5)
    expect(row.def.compute.source).toBe('sma(close, 5)')
    expect(compared).toEqual([3, 5, 2.5])
    expect(container.querySelector('[data-variants-kept]').textContent).toMatch(/^Kept length 5/)
    expect(container.querySelector('[data-variants-result]')).toBeNull()
  })

  it('the About page offers no Keep (nothing there is a draft)', async () => {
    const { container } = render(<VariantsPanel def={SMA3} bars={bars} compute={computeHeadless} />)
    openIt(container)
    await compareWith(container, '5')
    expect(container.querySelector('[data-variant-keep]')).toBeNull()
  })
})

// ⭐ (review of #3762, M3) the About page of a saved SCRIPT says it is one, never "has no length, level or multiple"
const SCRIPT_PINE = '//@version=5\nindicator("Sum")\nvar float s = 0.0\ns := s + close\nplot(s, title="Sum")\n'
const SCRIPT_DEF = (version) => ({
  id: 'u_00000000r001', version, schemaVersion: 1,
  meta: { name: 'Bar By Bar Sum', lane: 'runtime', runtimeLanguage: 'pine' },
  placement: { target: 'pane' },
  compute: { kind: 'runtime', fn: 'runtime:u_00000000r001', rev: 1, source: SCRIPT_PINE, outputs: { value: 0 } },
  plots: [{ key: 'value', label: 'Sum', style: 'line' }],
})

describe('G8 VariantsPanel on a saved script', () => {
  it('says the script\'s own reason when opened, and computes nothing', () => {
    const compute = vi.fn()
    const { container } = render(<VariantsPanel def={SCRIPT_DEF(3)} bars={bars} tf="D" compute={compute} />)
    openIt(container)
    const note = container.querySelector('[data-variants-refused]')
    expect(note && note.textContent).toBe(SCRIPT_VARIANTS_TEXT)
    expect(container.textContent).not.toMatch(/no length, level or multiple/)
    expect(compute).not.toHaveBeenCalled()
  })
})
