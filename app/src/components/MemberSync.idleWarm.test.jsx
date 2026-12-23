// Lane SP: the idle tab warm rides the lazy MemberSync leaf (the Notebook first-open byte budget), signed in only.
import { render } from '@testing-library/react'
import { expect, test, vi } from 'vitest'

const auth = vi.hoisted(() => ({ value: { user: null, loading: false } }))
const startIdleTabWarm = vi.hoisted(() => vi.fn(() => () => {}))
vi.mock('../context/AuthContext', () => ({ useAuth: () => auth.value }))
vi.mock('../lib/memberSync', () => ({ startMemberSync: () => () => {} }))
vi.mock('./a11y/DisplayPrefsHost', () => ({ default: () => null }))
vi.mock('./ResumeRevalidate', () => ({ default: () => null }))
vi.mock('../lib/idleWarm', () => ({ startIdleTabWarm }))
const { default: MemberSync } = await import('./MemberSync')

test('signed in: the idle tab warm starts; signed out: it does not', () => {
  auth.value = { user: null, loading: false }
  render(<MemberSync />)
  expect(startIdleTabWarm).not.toHaveBeenCalled()
  auth.value = { user: { id: 'u1' }, loading: false }
  render(<MemberSync />)
  expect(startIdleTabWarm).toHaveBeenCalledTimes(1)
})
