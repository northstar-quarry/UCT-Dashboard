// (2026-12-05) The command line closes its suggestions 120 ms after a blur. A line unmounted inside those 120 ms (a
// board change, a closed panel, a test's teardown) must not set state afterwards: on GitHub's full Terminal run the
// timer fired after TerminalShell.movers.test's page was gone ("window is not defined", an unhandled error that turned
// a 7,744-test shard red). The timer is cleared on unmount, and a refocus inside the window keeps the list open.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import CommandLine from './CommandLine'

const input = () => screen.getByTestId('terminal-command')

beforeEach(() => {
  vi.useFakeTimers()
  global.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ results: [] }) }))
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('the blur close', () => {
  it('leaves no timer behind when the line unmounts inside the 120 ms', () => {
    const { unmount } = render(<CommandLine onSubmit={() => {}} />)
    fireEvent.focus(input())
    fireEvent.blur(input())
    unmount()
    expect(vi.getTimerCount(), 'a timer outlived the command line').toBe(0)
  })

  it('a refocus inside the 120 ms keeps the suggestions open (the stale close is dropped)', () => {
    render(<CommandLine onSubmit={() => {}} />)
    fireEvent.focus(input())
    fireEvent.blur(input())
    fireEvent.focus(input())
    expect(vi.getTimerCount()).toBe(0)
  })

  it('CONTROL: a blur with the line still mounted closes after 120 ms', () => {
    render(<CommandLine onSubmit={() => {}} />)
    fireEvent.focus(input())
    fireEvent.blur(input())
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(120)
    expect(vi.getTimerCount()).toBe(0)
  })
})
