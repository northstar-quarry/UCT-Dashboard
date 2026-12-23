// Lane SP: every tab button names its page for the press warm, and the bar idle-warms the likely next tabs on the
// touch tier only (the bar is CSS-hidden on a desktop, which must warm nothing).
import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterEach, expect, test, vi } from 'vitest'
import { AuthContext } from '../../context/AuthContext'

const idleWarmRoutes = vi.hoisted(() => vi.fn(() => () => {}))
vi.mock('../../routePrefetch', () => ({ idleWarmRoutes }))
vi.mock('./motionLoader', () => ({ motion: () => undefined }))
const { default: AppTabBar } = await import('./AppTabBar')

function mount({ path = '/today', touch = true } = {}) {
  window.matchMedia = (q) => ({ matches: touch && /max-width/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ enabled: false }) }))
  return render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <AuthContext.Provider value={{ user: { id: 'u1' }, isPaid: true }}>
        <MemoryRouter initialEntries={[path]}><AppTabBar /></MemoryRouter>
      </AuthContext.Provider>
    </SWRConfig>,
  )
}

afterEach(() => { idleWarmRoutes.mockClear() })

test('each route tab names its page for the press warm', () => {
  const { container } = mount()
  const named = [...container.querySelectorAll('[data-tab]')].map((b) => [b.dataset.tab, b.getAttribute('data-prefetch-route')])
  expect(named).toEqual([['charts', '/charts'], ['journal', '/journal'], ['flow', '/options-flow'], ['more', null]])
})

test('on the touch tier the bar idle-warms the likely next tabs, never Charts, never the one you are on', () => {
  mount({ path: '/journal/notebook' })
  expect(idleWarmRoutes).toHaveBeenCalledTimes(1)
  expect(idleWarmRoutes.mock.calls[0][0]).toEqual(['/options-flow'])
})

test('from Today it warms Journal and Options Flow', () => {
  mount({ path: '/today' })
  expect(idleWarmRoutes.mock.calls[0][0]).toEqual(['/journal', '/options-flow'])
})

test('a desktop (the bar hidden by CSS) warms nothing', () => {
  mount({ touch: false })
  expect(idleWarmRoutes).not.toHaveBeenCalled()
})
