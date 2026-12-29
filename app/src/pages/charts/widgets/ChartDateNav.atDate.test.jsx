// ⚡ (2026-12-29, the typed date) THE DATE BOX OF A CHART SET TO ANOTHER DATE SHOWS IT ONCE THE CHART HAS DRAWN THERE (`atDate`), not
// at the box's next 250 ms look: Enter shows a layer with a box of its own, and its field must read the date in the swap's
// first frame.
//   A1 the chart set to a date: the field reads it two animation frames later (red without the effect: the old date until 250 ms)
//   A2 CONTROL no `atDate`: the field changes at the 250 ms look, as ever
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import ChartDateNav from './ChartDateNav'

const ms = (iso) => Date.parse(`${iso}T00:00:00Z`)
let at, frames
beforeEach(() => {
  vi.useFakeTimers()
  at = '2026-11-13'; frames = []
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', (i) => { frames[i - 1] = null })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
const pane = { current: { getDateMeta: () => ({ rightMs: ms(at), firstYear: 2000, lastYear: 2026, fullyLoaded: true, loading: false }) } }
const field = () => screen.getByPlaceholderText('M/D/YYYY').value
const frame = () => act(() => { const q = frames; frames = []; for (const f of q) f?.(0) })

it('A1 the chart set to a date: the field reads it two frames later', () => {
  const v = render(<ChartDateNav paneRef={pane} atDate={null} />)
  expect(field()).toBe('11/13/2026')
  v.rerender(<ChartDateNav paneRef={pane} atDate="2015-03-13|160" />)
  at = '2015-03-13'   // the chart draws there in its next frame
  frame(); frame()
  expect(field()).toBe('3/13/2015')
})
it('A2 CONTROL with no atDate the field changes at the 250 ms look', () => {
  const v = render(<ChartDateNav paneRef={pane} />)
  v.rerender(<ChartDateNav paneRef={pane} />)
  at = '2015-03-13'
  frame(); frame()
  expect(field()).toBe('11/13/2026')
  act(() => { vi.advanceTimersByTime(260) })
  expect(field()).toBe('3/13/2015')
})
