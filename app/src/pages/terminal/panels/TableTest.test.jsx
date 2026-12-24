// TABLE's "Test it": asked for with the rules alone, waited for, shown; a refusal and a failure each say so.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'
import TableTest from './TableTest'
import { TEST_POLL_MS } from './tableTestModel'

const h = (over = {}) => ({ n: 80, few: false, up: 61.2, avg: 2.44, median: 1.1, best: 9, worst: -7, base: 1.2, edge: 1.24, beat: 55, ...over })
const FEW = { n: 3, few: true }
const ANSWER = {
  weeks: 1090, first: '2006-01-06', last: '2030-01-04', horizons: [5, 21, 63], floor: 30, notes: ['A record of what happened, not a forecast.'],
  signals: 1234, stocks: 410, now: 7, all: [h({ avg: 0.6 }), h(), FEW],
  years: [{ year: 2029, signals: 60, h: [h(), h({ edge: -0.8 }), FEW] }], phases: [{ phase: 'correction', signals: 90, h: [h(), h(), h()] }],
  recent: [{ symbol: 'ZZA', day: '2030-01-04', h: [null, null, null] }, { symbol: 'ZZB', day: '2029-12-28', h: [-3.4, null, null] }],
}
const KEY = 'a'.repeat(32)
const table = (min = 80) => ({ filters: [{ key: 'rs_rank', op: 'gte', min }], sort: { key: 'price', dir: 'asc' }, columns: ['ticker'], indicators: [], rest: {} })
let answers, calls
beforeEach(() => {
  vi.useFakeTimers()
  answers = []; calls = []
  vi.stubGlobal('fetch', vi.fn(async (url, o = {}) => {
    calls.push([o.method || 'GET', String(url), o.body ? JSON.parse(o.body) : null])
    const [status, body] = answers.length > 1 ? answers.shift() : answers[0]
    return { ok: status < 400, status, headers: { get: () => null }, json: async () => body }
  }))
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })
const flush = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
const ui = (t = table()) => <MemoryRouter><TableTest table={t} /></MemoryRouter>

it('asks with the rules, waits while it runs, then shows the answer and stops asking', async () => {
  answers = [[200, { key: KEY, state: 'queued', done: 0 }], [200, { key: KEY, state: 'running', done: 0.42 }], [200, { key: KEY, state: 'done', done: 1, answer: ANSWER, built_at: 1893456000 }]]
  const { container } = render(ui())
  await flush()
  expect(calls[0]).toEqual(['POST', '/api/research/table-test', { spec: { filters: table().filters } }])
  expect(screen.getByRole('status').textContent).toContain('next in line')
  await flush(TEST_POLL_MS)
  expect(screen.getByRole('status').textContent).toContain('42% done')
  await flush(TEST_POLL_MS)
  expect(screen.getByTestId('terminal-table-test-headline').textContent).toContain('1 month later they were up 2.4%')
  expect(screen.getByTestId('terminal-table-test-years').textContent).toContain('-0.8 pts')
  fireEvent.click(screen.getByRole('button', { name: '3 months' }))
  expect(screen.getByTestId('terminal-table-test-years').textContent).toContain('Too few to say (3)')
  expect(screen.getByTestId('terminal-table-test-recent').textContent).toContain('open')
  expect(screen.getByText('A record of what happened, not a forecast.')).toBeTruthy()
  const n = calls.length
  await flush(TEST_POLL_MS * 5)
  expect(calls.length).toBe(n)
  vi.useRealTimers()
  await expectNoAxeViolations(container)
})

it('a changed rule is a new test; a changed sort is not', async () => {
  answers = [[200, { key: KEY, state: 'done', done: 1, answer: ANSWER, built_at: 1893456000 }]]
  const { rerender } = render(ui())
  await flush()
  rerender(ui({ ...table(), sort: { key: 'rs_rank', dir: 'desc' } })); await flush()
  expect(calls.length).toBe(1)
  rerender(ui(table(90))); await flush()
  expect(calls[1][2].spec.filters[0].min).toBe(90)
})

it('a table that cannot be tested says why, with nothing to retry', async () => {
  answers = [[422, { detail: 'This table cannot be tested on past weeks: no history is held for a watchlist.' }]]
  render(ui()); await flush()
  expect(screen.getByText(/no history is held for a watchlist/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
})

it('a failed test offers another try, and one dropped read while it runs is not a failure', async () => {
  answers = [[200, { key: KEY, state: 'running', done: 0.1 }], [502, {}], [200, { key: KEY, state: 'failed', reason: 'This test could not be finished. Try it again.' }]]
  render(ui()); await flush()
  await flush(TEST_POLL_MS)
  expect(screen.getByRole('status')).toBeTruthy()
  await flush(TEST_POLL_MS * 2)
  expect(screen.getByText('This test could not be finished. Try it again.')).toBeTruthy()
  answers = [[200, { key: KEY, state: 'queued', done: 0 }]]
  fireEvent.click(screen.getByRole('button', { name: 'Try again' })); await flush()
  expect(screen.getByRole('status').textContent).toContain('next in line')
})
