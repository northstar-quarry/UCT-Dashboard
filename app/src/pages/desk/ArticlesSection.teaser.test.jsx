// QA pass 2 (2026-12-21), owner decision 1: in the phone apps the Desk leaves out articles titled "Coming soon …"
// (App Review 2.1); the website and desktop app list them all. Member content itself is never edited.
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { vi, afterEach, test, expect } from 'vitest'

vi.mock('../../components/mobile/Sheet', () => ({ default: () => null }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { role: 'pro-user' } }) }))
const art = (id, title, display_title) => ({ id, slug: id, title, display_title, url: 'https://sub.test/p/' + id, published_at: 1786902774 })
const LIST = [art('a', 'Coming soon — June 1, 2025'), art('b', 'Weekly Recap'), art('c', 'x', '  coming soon: the course')]
vi.mock('swr', () => ({ default: (key) => ({ data: key && String(key).includes('/search') ? { results: LIST } : { articles: LIST }, isLoading: false, mutate: vi.fn() }) }))

import ArticlesSection, { appVisible } from './ArticlesSection'

afterEach(() => { delete window.uctNative })
const renderIt = () => render(<MemoryRouter><ArticlesSection /></MemoryRouter>)

test('the phone app leaves out "Coming soon" titled articles', () => {
  window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: [], billingMode: 'none' }
  renderIt()
  expect(screen.getByText('Weekly Recap')).toBeInTheDocument()
  expect(screen.queryByText(/coming soon/i)).toBeNull()
})

test('the website lists every article, teaser titles included', () => {
  renderIt()
  expect(screen.getByText('Coming soon — June 1, 2025')).toBeInTheDocument()
  expect(screen.getByText('Weekly Recap')).toBeInTheDocument()
})

test('search results get the same filter in the app; a title that only mentions it later stays', () => {
  window.uctNative = { platform: 'android', bridgeVersion: 3, capabilities: [], billingMode: 'none' }
  const later = art('d', 'What is coming soon for breadth')
  expect(appVisible([...LIST, later]).map((a) => a.id)).toEqual(['b', 'd'])
})

test('archive search results drawn in the app leave out the teaser titles too', () => {
  window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: [], billingMode: 'none' }
  render(<MemoryRouter initialEntries={['/desk?q=june']}><ArticlesSection /></MemoryRouter>)
  expect(screen.getByText(/1 article matching/)).toBeInTheDocument()
  expect(screen.queryByText(/coming soon/i)).toBeNull()
})
