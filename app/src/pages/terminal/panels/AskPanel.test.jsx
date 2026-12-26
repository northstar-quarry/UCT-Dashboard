// ASK in a panel: a typed question is asked once, a failed read is said, the conversation comes back, and the answer leads to the tools.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
vi.mock('../../../context/AuthContext', async (real) => ({ ...(await real()), useAuth: () => ({ loading: true }), useIsPaid: () => false }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {} }), parsePref: (v, d) => d }))
vi.mock('../../../components/community/ShareToFloor', () => ({ default: () => null }))
import { PanelListContext, PanelViewContext } from '../../../components/terminal'
import { sendQuestion, takeQuestion } from '../askQueue'
import AskPanel from './AskPanel'

const ANSWER = { answer: 'It moves about 5.6%. See [Nvidia]($NVDA).', answer_id: 'a1', citations: [], related_questions: [] }
let open, run, setView, calls, reply
const json = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body), headers: { get: () => 'application/json' } })
beforeEach(() => {
  open = vi.fn(); run = vi.fn(); setView = vi.fn(); calls = []; takeQuestion()
  reply = () => json(200, ANSWER)
  globalThis.fetch = vi.fn(async (url, init) => { calls.push([String(url), init]); return String(url).startsWith('/api/ai-search') ? reply(String(url), init) : json(200, {}) })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })
const show = (view = null) => render(
  <PanelListContext.Provider value={{ open, run }}><PanelViewContext.Provider value={{ view, setView, get: () => view }}><AskPanel /></PanelViewContext.Provider></PanelListContext.Provider>)
const asked = () => calls.filter(([u, i]) => u === '/api/ai-search' && i?.method === 'POST').map(([, i]) => JSON.parse(i.body).query)

it('opening the panel, or opening it again, asks nothing', async () => {
  show(); cleanup(); show()
  await act(async () => {})
  expect(calls.filter(([, i]) => i?.method === 'POST')).toEqual([])
  expect(screen.getByText('Ask the markets anything')).toBeTruthy()
})

it('a question typed before the panel was ready is asked once, and never again by a second panel', async () => {
  sendQuestion('How much does NVDA move on earnings?')
  show(); show()
  await waitFor(() => expect(screen.getAllByText(/It moves about 5.6%/)).toHaveLength(1))
  expect(asked()).toEqual(['How much does NVDA move on earnings?'])
})

it('the answer leads to the tools that show it, and a ticker in it loads into the board', async () => {
  show()
  await act(async () => { sendQuestion('How much does NVDA move on earnings?') })
  await waitFor(() => screen.getByTestId('terminal-ask-open-ERX'))
  fireEvent.click(screen.getByTestId('terminal-ask-open-ERX'))
  expect(open).toHaveBeenCalledWith('NVDA ERX')
  fireEvent.click(screen.getByText('Nvidia'))
  expect(run).toHaveBeenCalledWith('$NVDA')
})

it('a second question while one is being answered waits in the box instead of being lost', async () => {
  let finish
  reply = () => new Promise((r) => { finish = () => r(json(200, ANSWER)) })
  show()
  await act(async () => { sendQuestion('first question here') })
  await act(async () => { sendQuestion('second question here') })
  expect(screen.getByRole('textbox').value).toBe('second question here')
  await act(async () => { finish() })
})

it('a failed answer is said, with a way to ask again', async () => {
  reply = () => json(500, { detail: 'The research desk is down.' })
  show()
  await act(async () => { sendQuestion('What moved the market today?') })
  await waitFor(() => screen.getByText(/The research desk is down/))
  expect(screen.getByText('Retry')).toBeTruthy()
  expect(screen.queryByTestId('terminal-ask-new')).toBeNull()
})

it('a conversation kept with the board comes back; one that cannot be read starts clean', async () => {
  reply = (u) => (u.startsWith('/api/ai-search/threads/') ? json(200, { turns: [{ q: 'Where is breadth?', a: 'Breadth is strong.' }] }) : json(200, {}))
  show({ filters: { chat: 'c-9' } })
  await waitFor(() => screen.getByText(/Breadth is strong/))
  expect(calls.some(([u]) => u === '/api/ai-search/threads/c-9')).toBe(true)
  cleanup()
  reply = () => { throw new Error('offline') }
  show({ filters: { chat: 'c-9' } })
  await waitFor(() => screen.getByText('Ask the markets anything'))
})

it('the conversation is kept with the board once there is an answer, and New conversation starts over', async () => {
  show()
  await act(async () => { sendQuestion('How much does NVDA move on earnings?') })
  await waitFor(() => screen.getByTestId('terminal-ask-new'))
  expect(JSON.stringify(setView.mock.calls)).toContain('"chat":"')
  fireEvent.click(screen.getByTestId('terminal-ask-new'))
  expect(screen.getByText('Ask the markets anything')).toBeTruthy()
  expect(screen.queryByTestId('terminal-ask-new')).toBeNull()
})

it('a question whose panel never came up is dropped, not asked later', () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
  sendQuestion('What moved the market today?')
  now.mockReturnValue(1_000_000 + 61_000)
  expect(takeQuestion()).toBeNull()
  now.mockReturnValue(1_000_000)
  expect(takeQuestion()).toBeNull()
})
