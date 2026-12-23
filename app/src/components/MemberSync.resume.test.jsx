// Lane SP: the return-to-the-app refresh rides the lazy MemberSync leaf (no lazy host of its own: the Notebook first-open
// byte budget), and only while a member is signed in.
import { render } from '@testing-library/react'
import { expect, test, vi } from 'vitest'

const auth = vi.hoisted(() => ({ value: { user: null, loading: false } }))
vi.mock('../context/AuthContext', () => ({ useAuth: () => auth.value }))
vi.mock('../lib/memberSync', () => ({ startMemberSync: () => () => {} }))
vi.mock('./a11y/DisplayPrefsHost', () => ({ default: () => null }))
vi.mock('./ResumeRevalidate', () => ({ default: () => <i data-resume="" /> }))
const { default: MemberSync } = await import('./MemberSync')

test('signed in: the resume refresh is mounted', () => {
  auth.value = { user: { id: 'u1' }, loading: false }
  const { container } = render(<MemberSync />)
  expect(container.querySelector('[data-resume]')).not.toBe(null)
})

test('signed out: it is not', () => {
  auth.value = { user: null, loading: false }
  const { container } = render(<MemberSync />)
  expect(container.querySelector('[data-resume]')).toBe(null)
})
