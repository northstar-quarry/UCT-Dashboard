// Lane SP: the idle tab warm is fetched by the lazy MemberSync leaf once it mounts (off the always-mounted bytes and the
// Notebook's first open), signed in only.
import { render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { expect, test, vi } from 'vitest'

const auth = vi.hoisted(() => ({ value: { user: null, loading: false } }))
const startIdleTabWarm = vi.hoisted(() => vi.fn(() => () => {}))
vi.mock('../context/AuthContext', () => ({ useAuth: () => auth.value }))
vi.mock('../lib/memberSync', () => ({ startMemberSync: () => () => {} }))
vi.mock('./a11y/DisplayPrefsHost', () => ({ default: () => null }))
vi.mock('./ResumeRevalidate', () => ({ default: () => null }))
vi.mock('../lib/idleWarm', () => ({ startIdleTabWarm }))
const { default: MemberSync } = await import('./MemberSync')

test('signed in: the idle tab warm starts; signed out: it does not', async () => {
  auth.value = { user: null, loading: false }
  render(<MemberSync />)
  await new Promise((r) => setTimeout(r, 50))
  expect(startIdleTabWarm).not.toHaveBeenCalled()
  auth.value = { user: { id: 'u1' }, loading: false }
  render(<MemberSync />)
  await vi.waitFor(() => expect(startIdleTabWarm).toHaveBeenCalledTimes(1))
})

test('the idle warm is fetched on mount, never imported statically (the always-mounted bytes)', () => {
  const src = readFileSync(join(process.cwd(), 'src/components/MemberSync.jsx'), 'utf8')
  expect(src).not.toMatch(/(?:^|\n)\s*import\s[^;]*?from\s+['"][^'"]*\/idleWarm['"]/)
  expect(src).toMatch(/import\('\.\.\/lib\/idleWarm'\)/)
})

test('signed out before the code lands: the warm never starts', async () => {
  startIdleTabWarm.mockClear()
  auth.value = { user: { id: 'u2' }, loading: false }
  const { unmount } = render(<MemberSync />)
  unmount()
  await new Promise((r) => setTimeout(r, 50))
  expect(startIdleTabWarm).not.toHaveBeenCalled()
})
