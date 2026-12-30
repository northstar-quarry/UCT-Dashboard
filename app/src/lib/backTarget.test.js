import { backLabelFor, backTargetFor, canGoBackInApp } from './backTarget'

describe('backTargetFor — detail routes name their parent; roots have no Back', () => {
  test.each([
    ['/research/NVDA', '/charts'],
    ['/research/NVDA/compare/AMD', '/research/NVDA'],
    ['/community/abc123', '/community'],
    ['/desk/article/how-to', '/desk'],
    ['/journal-2-0/position/AAPL', '/journal'],
    ['/journal-2-0/trade/42', '/journal'],
    ['/journal/notebook/research/TSLA', '/journal/notebook'],
    ['/methodology/relative-strength', '/methodology'],
  ])('%s -> %s', (path, to) => {
    expect(backTargetFor(path)?.to).toBe(to)
  })

  test.each(['/charts', '/journal', '/journal/notebook', '/community', '/options-flow', '/morning-wire', '/settings', '/'])(
    '%s is a root (no chevron)', (path) => { expect(backTargetFor(path)).toBeNull() })

  test('in-app history is read from React Router\'s entry index', () => {
    expect(canGoBackInApp({ history: { state: { idx: 3 } } })).toBe(true)
    expect(canGoBackInApp({ history: { state: { idx: 0 } } })).toBe(false)
    expect(canGoBackInApp({ history: { state: null } })).toBe(false)
  })

  // 2026-12-29 (phone UX audit #13): "Back to Charts" went to Today. The name is the parent only when the press goes there.
  test('the name is plain "Back" when the press walks history, and names the parent only when it goes there', () => {
    const stock = backTargetFor('/research/NVDA')
    expect(backLabelFor(stock, true)).toBe('Back')
    expect(backLabelFor(stock, false)).toBe('Back to Charts')
    expect(backLabelFor(backTargetFor('/research/NVDA/compare/AMD'), false)).toBe('Back to Research')
    expect(backLabelFor(null, true)).toBeNull()
    expect(backLabelFor(null, false)).toBeNull()
  })
})
