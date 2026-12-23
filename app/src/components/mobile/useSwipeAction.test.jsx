import { render, screen, fireEvent } from '@testing-library/react'
import { vi, afterEach } from 'vitest'
import useSwipeAction from './useSwipeAction'

afterEach(() => { delete navigator.vibrate })

function Probe({ onSwipeLeft, onSwipeRight }) {
  const { offset, props } = useSwipeAction({ onSwipeLeft, onSwipeRight, threshold: 60 })
  return <div data-testid="row" data-offset={offset} {...props}>row</div>
}

test('swiping left past the threshold fires onSwipeLeft', () => {
  const onSwipeLeft = vi.fn()
  render(<Probe onSwipeLeft={onSwipeLeft} />)
  const row = screen.getByTestId('row')
  fireEvent.pointerDown(row, { pointerType: 'touch', clientX: 200 })
  fireEvent.pointerMove(row, { clientX: 120 }) // dx = -80
  fireEvent.pointerUp(row, { clientX: 120 })
  expect(onSwipeLeft).toHaveBeenCalledTimes(1)
})

test('swiping right past the threshold fires onSwipeRight', () => {
  const onSwipeRight = vi.fn()
  render(<Probe onSwipeRight={onSwipeRight} />)
  const row = screen.getByTestId('row')
  fireEvent.pointerDown(row, { pointerType: 'touch', clientX: 100 })
  fireEvent.pointerMove(row, { clientX: 180 }) // dx = +80
  fireEvent.pointerUp(row, { clientX: 180 })
  expect(onSwipeRight).toHaveBeenCalledTimes(1)
})

test('a small drag under the threshold does not fire and resets offset to 0', () => {
  const onSwipeLeft = vi.fn()
  render(<Probe onSwipeLeft={onSwipeLeft} />)
  const row = screen.getByTestId('row')
  fireEvent.pointerDown(row, { pointerType: 'touch', clientX: 200 })
  fireEvent.pointerMove(row, { clientX: 180 }) // dx = -20
  fireEvent.pointerUp(row, { clientX: 180 })
  expect(onSwipeLeft).not.toHaveBeenCalled()
  expect(row.getAttribute('data-offset')).toBe('0')
})

test('mouse pointer is ignored (touch-only)', () => {
  const onSwipeLeft = vi.fn()
  render(<Probe onSwipeLeft={onSwipeLeft} />)
  const row = screen.getByTestId('row')
  fireEvent.pointerDown(row, { pointerType: 'mouse', clientX: 200 })
  fireEvent.pointerMove(row, { clientX: 100 })
  fireEvent.pointerUp(row, { clientX: 100 })
  expect(onSwipeLeft).not.toHaveBeenCalled()
})

// A row's swipe area sits near a phone's left edge, so a finger has less than longThreshold of room: reaching the
// edge (FULL_SWIPE_EDGE_PX) past the short threshold is the long swipe there (Lane Y5, found on the live site).
test('a FULL swipe to the left edge is the long swipe even under longThreshold; the same travel mid-screen is not', () => {
  const onSwipeLeft = vi.fn()
  render(<Probe onSwipeLeft={onSwipeLeft} />)
  const row = screen.getByTestId('row')
  fireEvent.pointerDown(row, { pointerType: 'touch', clientX: 120 })
  fireEvent.pointerMove(row, { clientX: 30 }) // dx = -90, finger at the edge
  fireEvent.pointerUp(row, { clientX: 30 })
  expect(onSwipeLeft).toHaveBeenLastCalledWith(true)
  fireEvent.pointerDown(row, { pointerType: 'touch', clientX: 300 })
  fireEvent.pointerMove(row, { clientX: 210 }) // dx = -90, mid-screen
  fireEvent.pointerUp(row, { clientX: 210 })
  expect(onSwipeLeft).toHaveBeenLastCalledWith(false)
  expect(onSwipeLeft).toHaveBeenCalledTimes(2)
})

// Lane M (top-tier audit round 2): iOS's trailing actions and a symmetric long swipe.
function RevealProbe({ onSwipeLeft, onSwipeRight }) {
  const { offset, open, close, pending, props } = useSwipeAction({ onSwipeLeft, onSwipeRight, reveal: 80 })
  return (
    <div>
      <div data-testid="row" data-offset={offset} data-open={String(open)} data-pending={pending || ''} {...props}>row</div>
      {open && <button data-swipe-action="" onClick={close}>Remove</button>}
      <p>elsewhere</p>
    </div>
  )
}
const swipeOn = (row, x0, x1) => {
  fireEvent.pointerDown(row, { pointerType: 'touch', clientX: x0, clientY: 10 })
  fireEvent.pointerMove(row, { clientX: x1, clientY: 10 })
  fireEvent.pointerUp(row, { clientX: x1, clientY: 10 })
}

test('with `reveal`, a short swipe left fires nothing and stays open at -reveal; a long one still fires', () => {
  const onSwipeLeft = vi.fn()
  render(<RevealProbe onSwipeLeft={onSwipeLeft} />)
  const row = screen.getByTestId('row')
  swipeOn(row, 200, 120) // dx -80
  expect(onSwipeLeft).not.toHaveBeenCalled()
  expect(row.dataset.open).toBe('true')
  expect(row.dataset.offset).toBe('-80')
  // Open is a resting state, not a release in progress: no pending action (no tint, and the row's slide still eases).
  expect(row.dataset.pending).toBe('')
  fireEvent.pointerDown(screen.getByText('elsewhere'))
  expect(row.dataset.open).toBe('false')
  expect(row.dataset.offset).toBe('0')
  swipeOn(row, 230, 40) // dx -190: past longThreshold
  expect(onSwipeLeft).toHaveBeenCalledWith(true)
})

test('with `reveal`, reaching the left edge is NOT the full swipe (the swipe area is at the left: it would always be)', () => {
  const onSwipeLeft = vi.fn()
  render(<RevealProbe onSwipeLeft={onSwipeLeft} />)
  swipeOn(screen.getByTestId('row'), 110, 30) // dx -80 ending within the edge
  expect(onSwipeLeft).not.toHaveBeenCalled()
  expect(screen.getByTestId('row').dataset.open).toBe('true')
})

test('a press on the revealed action does not close it; the press that closes a row on the row itself is spent', () => {
  const onSwipeRight = vi.fn()
  render(<RevealProbe onSwipeLeft={() => {}} onSwipeRight={onSwipeRight} />)
  const row = screen.getByTestId('row')
  swipeOn(row, 200, 120)
  fireEvent.pointerDown(screen.getByText('Remove'))
  expect(row.dataset.open).toBe('true')
  swipeOn(row, 100, 200) // closes it, and is not also a swipe right
  expect(row.dataset.open).toBe('false')
  expect(onSwipeRight).not.toHaveBeenCalled()
})

test('a long swipe RIGHT (or one reaching the right edge) fires onSwipeRight(true); a short one (false)', () => {
  const onSwipeRight = vi.fn()
  render(<Probe onSwipeRight={onSwipeRight} />)
  const row = screen.getByTestId('row')
  swipeOn(row, 100, 180)
  expect(onSwipeRight).toHaveBeenLastCalledWith(false)
  swipeOn(row, 100, 260)
  expect(onSwipeRight).toHaveBeenLastCalledWith(true)
  swipeOn(row, window.innerWidth - 120, window.innerWidth - 20) // dx 100, at the right edge
  expect(onSwipeRight).toHaveBeenLastCalledWith(true)
})
