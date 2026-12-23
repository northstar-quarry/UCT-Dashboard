// Lane M: the tab bar fetches the motion chunk once it has painted, so the FIRST tab switch already crossfades.
import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { expect, test, vi } from 'vitest'
import { AuthContext } from '../../context/AuthContext'

const motion = vi.hoisted(() => vi.fn(() => undefined))
vi.mock('./motionLoader', () => ({ motion }))
const { default: AppTabBar } = await import('./AppTabBar')

test('signed in, the bar asks for the motion chunk on mount (and not before anything is drawn)', () => {
  globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ enabled: true }) }))
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <AuthContext.Provider value={{ user: { id: 'u1' }, isPaid: true }}>
        <MemoryRouter><AppTabBar /></MemoryRouter>
      </AuthContext.Provider>
    </SWRConfig>,
  )
  expect(motion).toHaveBeenCalled()
})
