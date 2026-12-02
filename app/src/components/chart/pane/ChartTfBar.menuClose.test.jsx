// ⚡ (2026-12-02, the timeframe press: cloud rig 46967344880) A PICK FROM THE TIMEFRAME MENU CLOSES THE MENU AFTER THE
// FRAME, NOT IN THE PRESS. Closed in the press, the menu's portal (~134 elements) left the document in the commit the
// member waits on: removeChild and the removal's style and layout were paid in the press frame.
//   M1 (red first) right after the pick the timeframe is asked for and the menu is still in the document (0 elements
//      removed in the press commit)
//   M2 (control) after the frame the menu is gone
//   M3 (review of #3765) a chevron reopen inside that frame stays open: the deferred close is cancelled by the press
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, fireEvent, act, within } from '@testing-library/react'
import ChartTfBar from './ChartTfBar'

const styles = { tfBar: 'bar', tfBtn: 'btn', tfBtnActive: 'act', tfBtnPending: 'pend' }
const TFS = [['1', '1m'], ['5', '5m'], ['D', '1D']]

function openAndPick() {
  const onTf = vi.fn()
  const r = render(<ChartTfBar tf="1" visibleTfs={TFS} onTf={onTf} styles={styles} />)
  fireEvent.click(r.getByLabelText('More timeframes'))
  const menu = document.querySelector('[role="dialog"][aria-label="Timeframes"]')
  expect(menu, 'NON-VACUITY: the chevron opened no menu').toBeTruthy()
  const elements = menu.querySelectorAll('*').length
  expect(elements, 'SCENE: the menu is not the many-element portal this is about').toBeGreaterThan(50)
  // a row's label button (rows carry no aria-label; the favourite and delete buttons do), not the current one
  const pick = within(menu).getAllByRole('button').find((b) => !b.getAttribute('aria-label') && !b.getAttribute('aria-current') && b.textContent.trim())
  expect(pick, 'NON-VACUITY: no row to pick').toBeTruthy()
  act(() => { fireEvent.click(pick) })
  return { onTf, elements, r }
}

describe('ChartTfBar timeframe menu close', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('M1 (red first) right after the pick the timeframe is asked for and the menu is still in the document', () => {
    const { onTf, elements } = openAndPick()
    expect(onTf, 'the pick never asked for the timeframe').toHaveBeenCalledTimes(1)
    const still = document.querySelector('[role="dialog"][aria-label="Timeframes"]')
    const removed = elements - (still ? still.querySelectorAll('*').length : -1)
    expect(removed, 'menu elements removed in the press commit').toBe(0)
  })

  it('M2 (control) after the frame the menu is gone', () => {
    openAndPick()
    act(() => { vi.advanceTimersByTime(300) })
    expect(document.querySelector('[role="dialog"][aria-label="Timeframes"]'), 'the menu never closed').toBeNull()
  })

  it('M3 (review of #3765) a chevron reopen inside the frame after a pick leaves the menu open', () => {
    const { r } = openAndPick()
    act(() => { vi.advanceTimersByTime(0) })   // the menu's outside-press listener is armed a tick after it opens
    const chevron = r.getByLabelText('More timeframes')
    // a real press on the chevron: its mousedown is outside the menu (the menu closes), its click toggles it open again
    act(() => { fireEvent.mouseDown(chevron); fireEvent.click(chevron) })
    expect(document.querySelector('[role="dialog"][aria-label="Timeframes"]'), 'NON-VACUITY: the reopen did not open the menu').toBeTruthy()
    act(() => { vi.advanceTimersByTime(300) })
    expect(document.querySelector('[role="dialog"][aria-label="Timeframes"]'), 'the pick closed the menu the member reopened').toBeTruthy()
  })
})
