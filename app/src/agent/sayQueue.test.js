// A line typed in a page's box reaches the Agent panel once, whether the panel is open already or still loading.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { onSaid, sayToAgent, takeSaid } from './sayQueue'

afterEach(() => { vi.useRealTimers(); takeSaid() })
describe('sayQueue', () => {
  it('waits for a panel that is still loading, and is taken once', () => {
    sayToAgent('  build me a board  ')
    expect(takeSaid()).toBe('build me a board')
    expect(takeSaid()).toBeNull()
    sayToAgent(' ')
    expect(takeSaid()).toBeNull()
  })
  it('tells an open panel at once, and stops when it closes', () => {
    const got = []
    const off = onSaid(() => got.push(takeSaid()))
    sayToAgent('a')
    off()
    sayToAgent('b')
    expect(got).toEqual(['a'])
  })
  it('is forgotten when no panel came up within a minute', () => {
    vi.useFakeTimers()
    sayToAgent('late')
    vi.advanceTimersByTime(61_000)
    expect(takeSaid()).toBeNull()
  })
})
