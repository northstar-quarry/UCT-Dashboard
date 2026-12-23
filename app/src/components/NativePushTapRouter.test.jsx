// X1 (2026-12-20): a tapped notification navigates inside the running page.
import { render, act, cleanup } from '@testing-library/react'
import { vi, afterEach, test, expect } from 'vitest'
import { MemoryRouter, useLocation } from 'react-router-dom'

const bridge = vi.hoisted(() => ({ cb: null, off: 0 }))
vi.mock('../lib/nativeBridge', () => ({
  onPushTap: (cb) => { bridge.cb = cb; return () => { bridge.off += 1 } },
}))
import NativePushTapRouter, { pushTapPath } from './NativePushTapRouter'

afterEach(() => { cleanup(); bridge.cb = null; bridge.off = 0 })

function Where() { const l = useLocation(); return <div data-testid="where">{l.pathname + l.search}</div> }

test('a tap opens its path in this page, and the subscription ends with the component', () => {
  const { getByTestId, unmount } = render(<MemoryRouter initialEntries={['/breadth']}><NativePushTapRouter /><Where /></MemoryRouter>)
  expect(typeof bridge.cb, 'NON-VACUITY: subscribed').toBe('function')
  act(() => { bridge.cb({ actionId: 'tap', path: '/charts?sym=NVDA&alert=a1', data: {} }) })
  expect(getByTestId('where').textContent).toBe('/charts?sym=NVDA&alert=a1')
  unmount()
  expect(bridge.off).toBe(1)
})

test('a path that is not ours is never followed', () => {
  const { getByTestId } = render(<MemoryRouter initialEntries={['/breadth']}><NativePushTapRouter /><Where /></MemoryRouter>)
  for (const path of ['//evil.com/x', 'https://evil.com/', '/\\evil', null, undefined, 42]) {
    act(() => { bridge.cb({ path }) })
  }
  expect(getByTestId('where').textContent).toBe('/breadth')
  expect(pushTapPath({ path: '/charts?sym=A' }, 'https://uctintelligence.com')).toBe('/charts?sym=A')
})

test('a full same-origin URL (what the shell hands over for an https link) opens as its in-app path', () => {
  const { getByTestId } = render(<MemoryRouter initialEntries={['/breadth']}><NativePushTapRouter /><Where /></MemoryRouter>)
  act(() => { bridge.cb({ path: `${window.location.origin}/charts?sym=AMD&alert=z9` }) })
  expect(getByTestId('where').textContent).toBe('/charts?sym=AMD&alert=z9')
})

test('Lane Y4: a hub link opens the hub over the page the member is on', () => {
  const { getByTestId } = render(<MemoryRouter initialEntries={['/breadth']}><NativePushTapRouter /><Where /></MemoryRouter>)
  act(() => { bridge.cb({ path: '/today?hub=NVDA' }) })
  expect(getByTestId('where').textContent).toBe('/breadth?hub=NVDA')
})

test('Lane P: on a touch screen an alert that names /research/SYM opens the hub over this page', () => {
  const mq = window.matchMedia
  window.matchMedia = (q) => ({ matches: q === '(max-width: 1024px)', addEventListener() {}, removeEventListener() {} })
  try {
    const { getByTestId } = render(<MemoryRouter initialEntries={['/breadth']}><NativePushTapRouter /><Where /></MemoryRouter>)
    act(() => { bridge.cb({ path: '/research/NVDA' }) })
    expect(getByTestId('where').textContent).toBe('/breadth?hub=NVDA')
    act(() => { bridge.cb({ path: '/research/NVDA?section=ai' }) })
    expect(getByTestId('where').textContent, 'a deeper research link keeps its page').toBe('/research/NVDA?section=ai')
  } finally { window.matchMedia = mq }
})
