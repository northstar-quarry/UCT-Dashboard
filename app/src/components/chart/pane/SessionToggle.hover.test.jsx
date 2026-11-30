// (E1 review of #3295) THE SESSION CONTROL'S HOVER NEVER STICKS. The double buffer prepares the other session while the
// pointer is over the intraday session control (doubleBuffer.noteSessionHover). The control tells the hover off once
// for every time it told it on: at the pointer's leave, and when the control goes with the pointer still over it.
//   H1 enter: wanted; leave: not
//   H2 unmounted while hovered: not wanted (the visit never toggled)
//   H3 the control stops being the intraday one (a D/W/M timeframe) while hovered: not wanted
//   H4 a second enter without a leave counts once
import { render, fireEvent } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { SessionToggle } from './ChartIdentityRow'
import { noteSessionHover, sessionWanted, __resetSessionUseForTests } from '../doubleBuffer'

const styles = { sessionToggle: 'g', sessionBtn: 'b', sessionBtnActive: 'a' }
const intraday = { mode: 'intraday', extHoursOn: false, onExtHours: () => {}, onHover: noteSessionHover, abbrev: true }
const group = () => document.querySelector('[aria-label="Chart extended hours"]')
afterEach(() => __resetSessionUseForTests(false))

test('H1 enter: wanted; leave: not', () => {
  render(<SessionToggle session={intraday} styles={styles} />)
  fireEvent.pointerEnter(group())
  expect(sessionWanted()).toBe(true)
  fireEvent.pointerLeave(group())
  expect(sessionWanted()).toBe(false)
})

test('H2 unmounted while hovered: not wanted', () => {
  const r = render(<SessionToggle session={intraday} styles={styles} />)
  fireEvent.pointerEnter(group())
  expect(sessionWanted()).toBe(true)
  r.unmount()
  expect(sessionWanted(), 'a stuck hover kept the session layer wanted for the visit').toBe(false)
})

test('H3 no longer the intraday control while hovered: not wanted', () => {
  const r = render(<SessionToggle session={intraday} styles={styles} />)
  fireEvent.pointerEnter(group())
  r.rerender(<SessionToggle session={{ mode: 'dwm', view: 'regular', onView: () => {}, extEnabled: false, extLabel: 'Include post-market', abbrev: true }} styles={styles} />)
  expect(sessionWanted()).toBe(false)
})

test('H4 a second enter without a leave counts once', () => {
  render(<SessionToggle session={intraday} styles={styles} />)
  fireEvent.pointerEnter(group())
  fireEvent.pointerEnter(group())
  fireEvent.pointerLeave(group())
  expect(sessionWanted()).toBe(false)
})
