// Lane SP: every tab button names its page for the press warm (routePrefetch.js reads data-prefetch-route).
import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { expect, test, vi } from 'vitest'
import { AuthContext } from '../../context/AuthContext'

vi.mock('./motionLoader', () => ({ motion: () => undefined }))
const { default: AppTabBar } = await import('./AppTabBar')

test('each route tab names its page for the press warm; More names none', () => {
  globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ enabled: false }) }))
  const { container } = render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <AuthContext.Provider value={{ user: { id: 'u1' }, isPaid: true }}>
        <MemoryRouter initialEntries={['/today']}><AppTabBar /></MemoryRouter>
      </AuthContext.Provider>
    </SWRConfig>,
  )
  const named = [...container.querySelectorAll('[data-tab]')].map((b) => [b.dataset.tab, b.getAttribute('data-prefetch-route')])
  expect(named).toEqual([['charts', '/charts'], ['journal', '/journal'], ['flow', '/options-flow'], ['more', null]])
})
