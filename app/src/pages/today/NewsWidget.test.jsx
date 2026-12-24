// Lane AL (top-tier audit round 3, #10): Today's Market news card — the top headlines, newest first, in the market's
// time, each opening its story through the app's external-link path.
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { vi, afterEach, beforeEach, test, expect } from 'vitest'

const m = vi.hoisted(() => ({ open: vi.fn(async () => 'tab') }))
vi.mock('../../lib/openExternal', () => ({ openExternal: m.open }))

import NewsWidget, { topStories, storyWhen, NEWS_ROWS } from './NewsWidget'

const S = (i, time, extra = {}) => ({ headline: `Story ${i}`, url: `https://news.example/${i}`, source: 'Wire', time, ...extra })
let items
beforeEach(() => {
  m.open.mockClear()
  items = [S(1, '2026-12-22 09:00:00'), S(2, '2026-12-22 14:31:00', { tickers: ['nvda', 'AMD', 'TSLA'] }), S(3, '2026-12-21 16:05:00')]
  globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(items), { status: 200, headers: { 'content-type': 'application/json' } }))
})
afterEach(() => { cleanup(); delete globalThis.fetch })

const ui = () => render(<MemoryRouter><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><NewsWidget /></SWRConfig></MemoryRouter>)

test('lists the headlines newest first, and a press opens the story through openExternal', async () => {
  ui()
  const links = await screen.findAllByRole('link', { name: /^Story \d/ })
  expect(links.map((a) => a.textContent.match(/Story \d/)[0])).toEqual(['Story 2', 'Story 1', 'Story 3'])
  expect(links[0].getAttribute('href')).toBe('https://news.example/2')
  fireEvent.click(links[0])
  expect(m.open).toHaveBeenCalledWith('https://news.example/2')
  // at most two tickers, upper-cased, each a chart link
  expect(screen.getByRole('link', { name: 'NVDA' }).getAttribute('href')).toBe('/charts?sym=NVDA')
  expect(screen.queryByRole('link', { name: 'TSLA' })).toBeNull()
})

test('a failed read says so with Retry; an empty feed says so in words', async () => {
  globalThis.fetch = vi.fn(async () => new Response('{}', { status: 500 }))
  ui()
  expect(await screen.findByTestId('today-news-error')).toBeTruthy()
  cleanup()
  items = []
  globalThis.fetch = vi.fn(async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }))
  ui()
  await screen.findByText('No market news right now.')
})

test('topStories: drops blank, linkless and repeated stories, keeps the newest NEWS_ROWS', () => {
  const many = Array.from({ length: 9 }, (_, i) => S(i, `2026-12-22 1${i}:00:00`))
  const got = topStories([...many, S(8, '2026-12-22 18:00:00'), { headline: ' ', url: 'https://x' }, { headline: 'h', url: 'javascript:alert(1)' }, null])
  expect(got.map((s) => s.headline)).toEqual(['Story 8', 'Story 7', 'Story 6', 'Story 5', 'Story 4'])
  expect(got).toHaveLength(NEWS_ROWS)
  expect(topStories(null)).toEqual([])
})

test('storyWhen: the market clock — relative within the hour, ET time today, ET date and time before', () => {
  const now = new Date('2026-12-22T20:00:00Z') // 3:00 PM ET
  expect(storyWhen('2026-12-22T19:48:00Z', now)).toBe('12m ago')
  expect(storyWhen('2026-12-22T14:32:00Z', now)).toBe('9:32 AM ET')
  expect(storyWhen('2026-12-21T21:05:00Z', now)).toBe('Dec 21, 4:05 PM ET')
  expect(storyWhen(null, now)).toBe('')
})

test('the feed\u2019s ET wall clock is read as New York time (2:31 PM ET stays 2:31 PM ET)', () => {
  const [s] = topStories([S(1, '2026-12-22 14:31:00')])
  expect(s.at).toBe('2026-12-22T19:31:00.000Z')
})
