// app/src/components/chart/proof/WalkForwardPanel.test.jsx
//
// G9 panel: closed until opened and nothing computed before Search; Search shows the verdict sentence first, every
// period's rate beside its base rate (or "too few"), and Keep hands the G8/H12 Keep path the exact combination row.
// The compute is the real `computeHeadless` on "close > SMA n" over an 800-bar 10-bar zigzag.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react'
import { newAuthoringState, applyTurn, openAuthoringState } from '../builder/authoring/authoringState'
import { PATCH_CONTRACT } from '../builder/authoring/patchValidate'
import { settingsOf } from '../builder/authoring/derivedSettings'
import { computeHeadless } from '../engine/headlessCompute'
import WalkForwardPanel from './WalkForwardPanel'
import VariantsPanel from './VariantsPanel'

afterEach(cleanup)

const close = { type: 'series', name: 'close' }
const sma = (n) => ({ type: 'call', name: 'sma', args: [close, { type: 'num', value: n }] })
function made(tree, name) {
  const out = applyTurn(newAuthoringState(), {
    contract: PATCH_CONTRACT, baseRevision: 0, disposition: 'change', assumptions: [],
    ops: [{ op: 'create', name, placement: 'price', outputs: [{ key: 'value', tree, label: name }] }],
  }, { gateCtx: { tf: 'D' } })
  return { ...out.state.working, id: 'u_0123456789ab', version: 2 }
}
const ABOVE = made({ type: 'op', name: '>', args: [close, sma(3)] }, 'Above SMA 3')
const PHASE = [100, 101, 102, 103, 104, 105, 104, 103, 102, 101]
const bars = Array.from({ length: 800 }, (_, i) => {
  const c = PHASE[i % 10]
  return { t: Date.UTC(2023 + Math.floor(i / 200), 0, 1) / 1000 + (i % 200) * 86400 * 1.8, o: c, h: c, l: c, c, v: 100 }
})
const state = openAuthoringState(ABOVE)
const settings = settingsOf(ABOVE)

function openIt(container) {
  const d = container.querySelector('[data-walk-forward]')
  d.open = true
  fireEvent(d, new Event('toggle'))
}

describe('G9 WalkForwardPanel', () => {
  it('is closed until opened and computes nothing before Search', async () => {
    const compute = vi.fn(computeHeadless)
    const { container } = render(<WalkForwardPanel state={state} settings={settings} readBars={() => bars} compute={compute} tf="D" />)
    expect(screen.queryByLabelText('Values for the first setting')).toBeNull()
    openIt(container)
    expect(screen.getByLabelText('Values for the first setting')).toBeTruthy()
    await new Promise((r) => { setTimeout(r, 20) })
    expect(compute).not.toHaveBeenCalled()
  })

  it('Search: the verdict first, each period beside its base rate, and Keep hands back the combination', async () => {
    const onKeep = vi.fn(() => ({ ok: true, message: 'Kept length 5 after comparing 3 settings tested walk-forward. Undo takes it back.' }))
    const { container } = render(<WalkForwardPanel state={state} settings={settings} readBars={() => bars} compute={computeHeadless} tf="D" onKeep={onKeep} />)
    openIt(container)
    fireEvent.change(screen.getByLabelText('Values for the first setting'), { target: { value: '5, 2.5, 8' } })
    fireEvent.change(screen.getByLabelText('Bars after each signal'), { target: { value: '5' } })
    await act(async () => { fireEvent.click(screen.getByText('Search')) })
    await waitFor(() => expect(container.querySelector('[data-wf-result]')).toBeTruthy())
    const res = container.querySelector('[data-wf-result]')
    expect(res.firstChild.getAttribute('data-wf-sentence')).toBe('')
    expect(res.firstChild.textContent.length).toBeGreaterThan(20)
    expect([...container.querySelectorAll('th')].map((t) => t.textContent).slice(0, 5)).toEqual(['Setting', '2023', '2024', '2025', '2026'])
    const rows = [...container.querySelectorAll('[data-wf-combo]')]
    expect(rows.map((r) => r.getAttribute('data-wf-combo'))).toEqual(['3', '5', '8'])
    for (const cell of container.querySelectorAll('[data-wf-cell="ok"]')) expect(cell.textContent).toMatch(/% rose \(every bar: [\d.]+%\); \d+(st|nd|rd|th) of \d/)
    expect(container.querySelector('[data-wf-not-tried]').textContent).toBe('Not tried: length 2.5. This is a count of bars: a whole number of at least 1.')
    expect(container.textContent).not.toMatch(/—/)
    expect(rows[0].querySelector('[data-wf-keep]')).toBeNull()               // the indicator as it is now
    fireEvent.click(rows[1].querySelector('[data-wf-keep]'))
    expect(onKeep).toHaveBeenCalledTimes(1)
    const [row, compared] = onKeep.mock.calls[0]
    expect(row).toMatchObject({ status: 'ready', values: [5], fromRevision: state.revision })
    expect(row.changes.map((c) => c.value)).toEqual([5])
    expect(compared).toEqual(['3 settings tested walk-forward'])
    expect(container.querySelector('[data-wf-kept]').textContent).toMatch(/^Kept length 5/)
  })

  it('values it cannot read are refused by name, nothing computed', async () => {
    const compute = vi.fn(computeHeadless)
    const { container } = render(<WalkForwardPanel state={state} settings={settings} readBars={() => bars} compute={compute} />)
    openIt(container)
    fireEvent.change(screen.getByLabelText('Values for the first setting'), { target: { value: '1 to 100 step 1' } })
    await act(async () => { fireEvent.click(screen.getByText('Search')) })
    expect(container.querySelector('[data-wf-problem]').textContent).toBe('length: That range names 100 values; up to 40 at once.'.replace('length', settings[0].caption))
    expect(compute).not.toHaveBeenCalled()
  })

  it('Cancel stops the search; nothing is shown as a result', async () => {
    let release
    const gate = new Promise((r) => { release = r })
    const compute = vi.fn(computeHeadless)
    const { container } = render(<WalkForwardPanel state={state} settings={settings} readBars={() => bars} compute={gate.then(() => compute)} />)
    openIt(container)
    fireEvent.change(screen.getByLabelText('Values for the first setting'), { target: { value: '4 to 8 step 1' } })
    await act(async () => { fireEvent.click(screen.getByText('Search')) })
    expect(container.querySelector('[data-wf-running]')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByText('Cancel')) })
    await act(async () => { release(); await gate; await new Promise((r) => { setTimeout(r, 30) }) })
    expect(container.querySelector('[data-wf-cancelled]').textContent).toBe('Search cancelled. Nothing was kept.')
    expect(container.querySelector('[data-wf-result]')).toBeNull()
    expect(compute).not.toHaveBeenCalled()
  })

  it('sits inside the G8 panel', () => {
    const { container } = render(<VariantsPanel def={ABOVE} bars={bars} tf="D" compute={computeHeadless} />)
    const d = container.querySelector('[data-variants]')
    d.open = true
    fireEvent(d, new Event('toggle'))
    expect(container.querySelector('[data-walk-forward]')).toBeTruthy()
    expect(screen.getByText('Search for a better setting, tested out of sample')).toBeTruthy()
  })
})
