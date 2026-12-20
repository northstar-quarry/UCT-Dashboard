import { render, screen, act, fireEvent } from '@testing-library/react'
import HubCoachMark, { HINT_MS } from './HubCoachMark'

// The hint floats over page content, so it must clear itself: first scroll or HINT_MS, and either is "seen".
describe('HubCoachMark — one short look, never a lid on the page', () => {
  afterEach(() => { vi.useRealTimers() })

  test('the first scroll of any scroller clears it and records it as seen', () => {
    const onDismiss = vi.fn()
    render(<div><div data-testid="scroller" style={{ overflow: 'auto' }} /><HubCoachMark show onDismiss={onDismiss} /></div>)
    expect(screen.getByRole('status')).toBeInTheDocument()
    act(() => { fireEvent.scroll(screen.getByTestId('scroller')) })
    expect(screen.queryByRole('status')).toBeNull()
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  test('left alone it clears after HINT_MS, and not before', () => {
    vi.useFakeTimers()
    const onDismiss = vi.fn()
    render(<HubCoachMark show onDismiss={onDismiss} />)
    act(() => { vi.advanceTimersByTime(HINT_MS - 1) })
    expect(screen.getByRole('status')).toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.queryByRole('status')).toBeNull()
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  test('control: already seen renders nothing and dismisses nothing', () => {
    const onDismiss = vi.fn()
    render(<HubCoachMark show={false} onDismiss={onDismiss} />)
    expect(screen.queryByRole('status')).toBeNull()
    expect(onDismiss).not.toHaveBeenCalled()
  })
})
