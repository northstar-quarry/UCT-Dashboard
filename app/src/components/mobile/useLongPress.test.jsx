import { render, screen, fireEvent, act } from '@testing-library/react'
import { vi, afterEach } from 'vitest'
import useLongPress, { useLongPressBinder, LONG_PRESS_MS } from './useLongPress'

function Probe({ onTrigger, opts }) {
  const lp = useLongPress(onTrigger, opts)
  return <div data-testid="target" {...lp}>press me</div>
}

afterEach(() => { vi.useRealTimers() })

test('right-click (contextmenu) fires the handler immediately', () => {
  const onTrigger = vi.fn()
  render(<Probe onTrigger={onTrigger} />)
  fireEvent.contextMenu(screen.getByTestId('target'))
  expect(onTrigger).toHaveBeenCalledTimes(1)
})

test('touch press held past the threshold fires the handler', () => {
  vi.useFakeTimers()
  const onTrigger = vi.fn()
  render(<Probe onTrigger={onTrigger} opts={{ ms: 450 }} />)
  fireEvent.pointerDown(screen.getByTestId('target'), { pointerType: 'touch', clientX: 10, clientY: 10 })
  expect(onTrigger).not.toHaveBeenCalled()
  act(() => { vi.advanceTimersByTime(460) })
  expect(onTrigger).toHaveBeenCalledTimes(1)
})

test('moving past tolerance before the threshold cancels (it was a scroll)', () => {
  vi.useFakeTimers()
  const onTrigger = vi.fn()
  render(<Probe onTrigger={onTrigger} opts={{ ms: 450, moveTolerance: 10 }} />)
  const el = screen.getByTestId('target')
  fireEvent.pointerDown(el, { pointerType: 'touch', clientX: 10, clientY: 10 })
  fireEvent.pointerMove(el, { clientX: 10, clientY: 40 }) // moved 30px > tolerance
  act(() => { vi.advanceTimersByTime(460) })
  expect(onTrigger).not.toHaveBeenCalled()
})

test('mouse pointerdown does not start the long-press timer', () => {
  vi.useFakeTimers()
  const onTrigger = vi.fn()
  render(<Probe onTrigger={onTrigger} />)
  fireEvent.pointerDown(screen.getByTestId('target'), { pointerType: 'mouse', clientX: 10, clientY: 10 })
  act(() => { vi.advanceTimersByTime(1000) })
  expect(onTrigger).not.toHaveBeenCalled()
})

/* The release-click swallow: a FIRED long-press releases into a synthetic
 * click, which used to also run the element's own onClick — selecting the row
 * underneath the menu the press just opened. The hook now swallows exactly
 * that one click, and nothing else. */
function ClickProbe({ onTrigger, onClick }) {
  const lp = useLongPress(onTrigger)
  return <div data-testid="target" {...lp} onClick={onClick}>press me</div>
}

test('the click that releases a FIRED long-press is swallowed', () => {
  vi.useFakeTimers()
  const onTrigger = vi.fn()
  const onClick = vi.fn()
  render(<ClickProbe onTrigger={onTrigger} onClick={onClick} />)
  const el = screen.getByTestId('target')
  fireEvent.pointerDown(el, { pointerType: 'touch', clientX: 10, clientY: 10 })
  act(() => { vi.advanceTimersByTime(510) })
  expect(onTrigger).toHaveBeenCalledTimes(1)
  fireEvent.pointerUp(el)
  fireEvent.click(el)
  expect(onClick).not.toHaveBeenCalled()
  // …and only THAT click: the next tap goes through normally.
  fireEvent.pointerDown(el, { pointerType: 'touch', clientX: 10, clientY: 10 })
  fireEvent.pointerUp(el)
  fireEvent.click(el)
  expect(onClick).toHaveBeenCalledTimes(1)
})

test('a plain tap (released before the threshold) clicks normally', () => {
  vi.useFakeTimers()
  const onTrigger = vi.fn()
  const onClick = vi.fn()
  render(<ClickProbe onTrigger={onTrigger} onClick={onClick} />)
  const el = screen.getByTestId('target')
  fireEvent.pointerDown(el, { pointerType: 'touch', clientX: 10, clientY: 10 })
  act(() => { vi.advanceTimersByTime(100) })
  fireEvent.pointerUp(el)
  fireEvent.click(el)
  expect(onTrigger).not.toHaveBeenCalled()
  expect(onClick).toHaveBeenCalledTimes(1)
})

test('a right-click never arms the swallow — the next mouse click passes', () => {
  const onTrigger = vi.fn()
  const onClick = vi.fn()
  render(<ClickProbe onTrigger={onTrigger} onClick={onClick} />)
  const el = screen.getByTestId('target')
  fireEvent.contextMenu(el)
  expect(onTrigger).toHaveBeenCalledTimes(1)
  fireEvent.click(el)
  expect(onClick).toHaveBeenCalledTimes(1)
})

test('a long press taps the iOS app\'s haptics (iOS app program PR-11)', () => {
  vi.useFakeTimers()
  window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: ['haptics'],
    haptics: { impact: vi.fn(async () => {}), notify: vi.fn(), select: vi.fn() } }
  try {
    render(<Probe onTrigger={vi.fn()} opts={{ ms: 450 }} />)
    fireEvent.pointerDown(screen.getByTestId('target'), { pointerType: 'touch', clientX: 10, clientY: 10 })
    act(() => { vi.advanceTimersByTime(460) })
    expect(window.uctNative.haptics.impact).toHaveBeenCalledWith('LIGHT')
  } finally { delete window.uctNative }
})

/* Lane Y5 (X9): one long-press timing everywhere (500 ms, the iOS/Android menu
 * timing), one menu per press on Android (Chrome sends its own contextmenu for a
 * held touch), and a binder for elements rendered in a loop. */
test('the default hold is 500 ms', () => {
  vi.useFakeTimers()
  const onTrigger = vi.fn()
  render(<Probe onTrigger={onTrigger} />)
  fireEvent.pointerDown(screen.getByTestId('target'), { pointerType: 'touch', clientX: 100, clientY: 10 })
  act(() => { vi.advanceTimersByTime(LONG_PRESS_MS - 20) })
  expect(onTrigger).not.toHaveBeenCalled()
  act(() => { vi.advanceTimersByTime(30) })
  expect(onTrigger).toHaveBeenCalledTimes(1)
  expect(LONG_PRESS_MS).toBe(500)
})

test('Android: the contextmenu Chrome sends AFTER a fired press opens nothing more', () => {
  vi.useFakeTimers()
  const onTrigger = vi.fn()
  render(<Probe onTrigger={onTrigger} />)
  const el = screen.getByTestId('target')
  fireEvent.pointerDown(el, { pointerType: 'touch', clientX: 100, clientY: 10 })
  act(() => { vi.advanceTimersByTime(510) })
  fireEvent.contextMenu(el)
  expect(onTrigger).toHaveBeenCalledTimes(1)
})

test('Android: a contextmenu that arrives BEFORE the timer opens the menu once, and the timer never fires again', () => {
  vi.useFakeTimers()
  const onTrigger = vi.fn()
  render(<Probe onTrigger={onTrigger} />)
  const el = screen.getByTestId('target')
  fireEvent.pointerDown(el, { pointerType: 'touch', clientX: 100, clientY: 10 })
  act(() => { vi.advanceTimersByTime(300) })
  fireEvent.contextMenu(el)
  act(() => { vi.advanceTimersByTime(600) })
  expect(onTrigger).toHaveBeenCalledTimes(1)
})

test('a filter keeps a press (and a right-click) that is not on the wanted target from doing anything', () => {
  vi.useFakeTimers()
  const onTrigger = vi.fn()
  render(<Probe onTrigger={onTrigger} opts={{ filter: (e) => e.clientX > 50 }} />)
  const el = screen.getByTestId('target')
  fireEvent.pointerDown(el, { pointerType: 'touch', clientX: 10, clientY: 10 })
  act(() => { vi.advanceTimersByTime(600) })
  fireEvent.contextMenu(el, { clientX: 10 })
  expect(onTrigger).not.toHaveBeenCalled()
})

function BinderProbe({ onTrigger }) {
  const lpFor = useLongPressBinder()
  return ['a', 'b'].map((k) => <div key={k} data-testid={`t-${k}`} {...lpFor((e) => onTrigger(k, e))}>{k}</div>)
}

test('useLongPressBinder: elements rendered in a loop each open their own menu', () => {
  vi.useFakeTimers()
  const onTrigger = vi.fn()
  render(<BinderProbe onTrigger={onTrigger} />)
  fireEvent.pointerDown(screen.getByTestId('t-b'), { pointerType: 'touch', clientX: 100, clientY: 10 })
  act(() => { vi.advanceTimersByTime(510) })
  expect(onTrigger).toHaveBeenCalledTimes(1)
  expect(onTrigger.mock.calls[0][0]).toBe('b')
  fireEvent.contextMenu(screen.getByTestId('t-a'))
  expect(onTrigger.mock.calls[1][0]).toBe('a')
})
