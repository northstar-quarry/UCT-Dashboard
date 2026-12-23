// Lane M (top-tier audit round 2): a sheet's close hands its backdrop to motion.js WHILE IT IS STILL IN THE
// DOCUMENT (the exit animates a copy of it), and a flick dismisses on speed as well as distance.
import { StrictMode, useState } from 'react'
import { act, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import Sheet from './Sheet'
import { __setMotion } from './motionLoader'

let fake
beforeEach(() => {
  fake = {
    sheetExit: vi.fn((el) => { fake.seen.push({ connected: el.isConnected, variant: el.dataset.sheetVariant }) }),
    sheetEnter: vi.fn(),
    seen: [],
  }
  __setMotion(fake)
})
afterEach(() => { __setMotion(null); vi.restoreAllMocks() })

// The StrictMode floor: a detach under 50 ms after the attach is not a close.
let clock = 1_000_000
beforeEach(() => { vi.spyOn(Date, 'now').mockImplementation(() => clock) })
const later = () => { clock += 1000 }

test('closing through `open` hands the backdrop over while it is still connected', () => {
  const { rerender } = render(<Sheet open onClose={() => {}} title="T" variant="bottom-sheet">b</Sheet>)
  later()
  rerender(<Sheet open={false} onClose={() => {}} title="T" variant="bottom-sheet">b</Sheet>)
  expect(fake.sheetExit).toHaveBeenCalledTimes(1)
  expect(fake.seen[0]).toEqual({ connected: true, variant: 'bottom-sheet' })
  // …and the real sheet is gone in the same commit: nobody waits for the animation.
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('a caller that unmounts its sheet gets the same exit', () => {
  function Host() {
    const [on, setOn] = useState(true)
    return <>{on && <Sheet open onClose={() => setOn(false)} title="T" variant="modal">b</Sheet>}<button onClick={() => setOn(false)}>x</button></>
  }
  render(<Host />)
  later()
  fireEvent.click(screen.getByText('x'))
  expect(fake.seen).toEqual([{ connected: true, variant: 'modal' }])
})

test('the exit and the re-entry are keyed on the same sheet instance', () => {
  const { rerender } = render(<Sheet open onClose={() => {}} variant="bottom-sheet">b</Sheet>)
  later()
  rerender(<Sheet open={false} onClose={() => {}} variant="bottom-sheet">b</Sheet>)
  rerender(<Sheet open onClose={() => {}} variant="bottom-sheet">b</Sheet>)
  const exitKey = fake.sheetExit.mock.calls[0][1]
  const enterKey = fake.sheetEnter.mock.calls[fake.sheetEnter.mock.calls.length - 1][1]
  expect(exitKey).toBeTruthy()
  expect(enterKey).toBe(exitKey)
})

test('StrictMode\'s development detach right after mounting is not a close', () => {
  render(<StrictMode><Sheet open onClose={() => {}} variant="bottom-sheet">b</Sheet></StrictMode>)
  expect(fake.sheetExit).not.toHaveBeenCalled()
})

// ── the drag ──
function drag(el, moves, { upAt } = {}) {
  const fire = (type, y, t) => {
    const ev = createEvent[type](el, { clientY: y, pointerId: 1 })
    Object.defineProperty(ev, 'timeStamp', { value: t })
    act(() => { el.dispatchEvent(ev) })
  }
  fire('pointerDown', moves[0][0], moves[0][1])
  for (const [y, t] of moves.slice(1)) fire('pointerMove', y, t)
  const [y, t] = moves[moves.length - 1]
  fire('pointerUp', y, upAt ?? t + 8)
}

test('a quick flick dismisses well short of the distance threshold, and the exit carries its speed', () => {
  const onClose = vi.fn()
  render(<Sheet open onClose={onClose} variant="bottom-sheet">b</Sheet>)
  const grip = document.querySelector('[class*="grip"]')
  drag(grip, [[100, 1000], [110, 1008], [140, 1016]]) // 30 px in 8 ms on the last move: 3.75 px/ms
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('CONTROL: the same 40 px dragged slowly springs back', () => {
  const onClose = vi.fn()
  render(<Sheet open onClose={onClose} variant="bottom-sheet">b</Sheet>)
  const grip = document.querySelector('[class*="grip"]')
  drag(grip, [[100, 1000], [120, 1200], [140, 1400]]) // 0.1 px/ms
  expect(onClose).not.toHaveBeenCalled()
})

test('a finger that stopped before letting go has no speed left', () => {
  const onClose = vi.fn()
  render(<Sheet open onClose={onClose} variant="bottom-sheet">b</Sheet>)
  const grip = document.querySelector('[class*="grip"]')
  drag(grip, [[100, 1000], [110, 1008], [140, 1016]], { upAt: 1400 })
  expect(onClose).not.toHaveBeenCalled()
})

test('a long drag flung back up does not dismiss', () => {
  const onClose = vi.fn()
  render(<Sheet open onClose={onClose} variant="bottom-sheet">b</Sheet>)
  const grip = document.querySelector('[class*="grip"]')
  drag(grip, [[100, 1000], [300, 1100], [260, 1108]]) // 160 px down, then -5 px/ms
  expect(onClose).not.toHaveBeenCalled()
})

test('the flick speed reaches the exit animation', () => {
  function Host() {
    const [open, setOpen] = useState(true)
    return <Sheet open={open} onClose={() => setOpen(false)} variant="bottom-sheet">b</Sheet>
  }
  render(<Host />)
  later()
  drag(document.querySelector('[class*="grip"]'), [[100, 1000], [110, 1008], [140, 1016]])
  expect(fake.sheetExit).toHaveBeenCalledTimes(1)
  expect(fake.sheetExit.mock.calls[0][2]).toBeCloseTo(3.75)
})

test('the header drags the sheet down too', () => {
  const onClose = vi.fn()
  render(<Sheet open onClose={onClose} title="Header" variant="bottom-sheet">b</Sheet>)
  const header = screen.getByText('Header').parentElement
  drag(header, [[100, 1000], [300, 1100]])
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('CONTROL: a field in the header is typed in, never dragged', () => {
  const onClose = vi.fn()
  render(<Sheet open onClose={onClose} title={<input aria-label="find" />} variant="bottom-sheet">b</Sheet>)
  drag(screen.getByLabelText('find'), [[100, 1000], [300, 1100]])
  expect(onClose).not.toHaveBeenCalled()
})
