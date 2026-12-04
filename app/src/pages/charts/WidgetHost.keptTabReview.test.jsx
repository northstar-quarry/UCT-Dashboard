// (2026-12-04, review of #3845) what a kept hidden tab must not leak into the slot it shares:
//   R1 the header's colour is read from the SHOWN tab's surface, never from a hidden tab's (paintedSurface skips a
//      subtree that is not displayed instead of descending into it)
//   R2 the header row measured is the first row SHOWN (firstShownChild)
//   R3 a kept tab whose widget threw is tried again when it is shown again (its boundary's resetKey)
// Mutation proof: paintedSurface descending into a display:none node -> R1 red; firstShownChild returning the first child
// -> R2 red; the boundary's resetKey removed -> R3 red.
import { render, act } from '@testing-library/react'
import { vi, describe, it, expect } from 'vitest'
import { paintedSurface } from './uctSurface'

const flaky = vi.hoisted(() => ({ throwing: false }))
vi.mock('./widgets/ThemesWidget', () => ({ default: () => { if (flaky.throwing) throw new Error('boom: transient'); return <div data-testid="body-themes">themes</div> } }))
vi.mock('./widgets/ScannerWidget', () => ({ default: () => <div data-testid="body-scanner">scanner</div> }))
const { WorkspaceContext } = await import('./WorkspaceContext')
const { default: WidgetHost, firstShownChild } = await import('./WidgetHost')

describe('a kept hidden tab leaks nothing into its slot', () => {
  it('R1 the header colour comes from the shown tab', () => {
    const body = document.createElement('div')
    body.innerHTML = '<div style="display:none"><div style="background-color: rgb(0, 128, 128)">hidden tab</div></div><div style="background-color: rgb(10, 10, 10)">shown tab</div>'
    document.body.appendChild(body)
    expect(paintedSurface(body)).toBe('rgb(10, 10, 10)')
    body.remove()
  })

  it('R2 the header row measured is the first one shown', () => {
    const slot = document.createElement('div')
    slot.innerHTML = '<div id="h" style="display:none">old row</div><div id="s">row</div>'
    document.body.appendChild(slot)
    expect(firstShownChild(slot).id).toBe('s')
    slot.remove()
  })

  it('R3 a kept tab that threw is tried again when shown again', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ws = { groupSyms: { A: null, B: null, C: null, D: null }, setGroupSym: () => {} }
    const host = (active) => (
      <WorkspaceContext.Provider value={ws}>
        <WidgetHost widget={{ id: 'w9', type: 'themes', color: 'A', opts: {}, wtabs: [{ id: 'wtS', type: 'scanner', color: 'A', opts: {} }], activeWtab: active }} onRemove={() => {}} onColorChange={() => {}} onOptsChange={() => {}} onReplaceWidget={() => {}} />
      </WorkspaceContext.Provider>
    )
    try {
      flaky.throwing = true
      const r = render(host(0))
      expect(r.queryByTestId('body-themes'), 'NON-VACUITY: the widget threw').toBe(null)
      expect(r.getAllByRole('alert').length).toBeGreaterThan(0)
      flaky.throwing = false
      await act(async () => { r.rerender(host(1)) })
      await act(async () => { r.rerender(host(0)) })
      expect(r.getByTestId('body-themes'), 'shown again: tried again').toBeTruthy()
    } finally { flaky.throwing = false; spy.mockRestore() }
  })
})
