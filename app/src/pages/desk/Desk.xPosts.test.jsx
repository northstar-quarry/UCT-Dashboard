// The Desk's Posts tab is the team's X accounts. Inside the phone apps there is no such tab (lib/xPosts.js), and an
// address or a remembered choice that names it opens Videos. A browser keeps the tab.
import { render, screen, cleanup } from '@testing-library/react'
import { vi, test, expect, afterEach, beforeEach } from 'vitest'

// Stub the lazy section modules so they render synchronously in jsdom (as Desk.test.jsx does).
vi.mock('./VideosSection', () => ({ default: () => <div>VIDEOS_SECTION</div> }))
vi.mock('./CoursesSection', () => ({ default: () => <div>COURSES_SECTION</div> }))
vi.mock('./ArticlesSection', () => ({ default: () => <div>ARTICLES_SECTION</div> }))
vi.mock('./PostsSection', () => ({ default: () => <div>POSTS_SECTION</div> }))
vi.mock('./TeamSection', () => ({ default: () => <div>TEAM_SECTION</div> }))
vi.mock('../traderArchive/TraderArchive', () => ({ default: () => <div>ARCHIVE_SECTION</div> }))

const auth = { deskArchiveTab: false }
vi.mock('../../context/AuthContext', () => ({ useAuth: () => auth }))

const router = { params: new URLSearchParams(), setParams: vi.fn() }
vi.mock('react-router-dom', () => ({
  useSearchParams: () => [router.params, router.setParams],
}))

import Desk from './Desk'

const IOS = { platform: 'ios', bridgeVersion: 13, capabilities: [], billingMode: 'none' }
const realFetch = globalThis.fetch
const tabs = () => screen.getAllByRole('tab').map((t) => t.textContent)

beforeEach(() => {
  localStorage.removeItem('desk_section')
  router.params = new URLSearchParams()
  router.setParams.mockClear()
  globalThis.fetch = vi.fn(() => new Promise(() => {}))
})
afterEach(() => {
  cleanup()
  delete window.uctNative
  localStorage.removeItem('desk_section')
  globalThis.fetch = realFetch
})

test('CONTROL, in a browser: Posts is a tab, and a remembered Posts opens it', async () => {
  localStorage.setItem('desk_section', 'posts')
  render(<Desk />)
  expect(tabs()).toEqual(['Videos', 'Courses', 'Articles', 'Posts', 'Team'])
  expect(await screen.findByText('POSTS_SECTION')).toBeTruthy()
})

test('inside the app: there is no Posts tab, and every other tab is still there', async () => {
  window.uctNative = IOS
  render(<Desk />)
  expect(tabs()).toEqual(['Videos', 'Courses', 'Articles', 'Team'])
  expect(screen.queryByRole('tab', { name: /Posts/ })).toBeNull()
  expect(await screen.findByText('VIDEOS_SECTION')).toBeTruthy()
})

test('inside the app: a remembered Posts opens Videos, never the posts and never an empty page', async () => {
  window.uctNative = IOS
  localStorage.setItem('desk_section', 'posts')
  render(<Desk />)
  expect(await screen.findByText('VIDEOS_SECTION')).toBeTruthy()
  expect(screen.queryByText('POSTS_SECTION')).toBeNull()
  expect(screen.getByRole('tab', { name: /Videos/ }).getAttribute('aria-selected')).toBe('true')
})

test('inside the app: an address that names Posts opens Videos and is corrected', async () => {
  window.uctNative = IOS
  router.params = new URLSearchParams('section=posts')
  render(<Desk />)
  expect(await screen.findByText('VIDEOS_SECTION')).toBeTruthy()
  expect(screen.queryByText('POSTS_SECTION')).toBeNull()
  const written = router.setParams.mock.calls.at(-1)
  expect(written[0].get('section')).toBe('videos')
  expect(written[1]).toEqual({ replace: true })
})
