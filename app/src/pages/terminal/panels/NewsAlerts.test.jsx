// The news alerts on UNEWS, against a small stand-in for the server's own rules.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
import { SWRConfig } from 'swr'
import NewsAlerts from './NewsAlerts'
import { NEWS_ALERTS_URL, ruleKey, ruleOf } from './newsAlertModel'
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'

const PHONE = { platform: 'ios', bridgeVersion: 13, capabilities: [], billingMode: 'none' }
const server = {}
const answer = (status, body) => ({ ok: status < 400, status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body, text: async () => JSON.stringify(body) })
beforeEach(() => {
  Object.assign(server, { rules: [], next: 1, read: 200, write: 200, calls: [], limits: {} })
  globalThis.fetch = vi.fn(async (url, opts = {}) => {
    const u = String(url), method = (opts.method || 'GET').toUpperCase()
    if (!u.startsWith(NEWS_ALERTS_URL)) throw new Error(`unexpected request ${method} ${u}`)
    if (method === 'GET') {
      return server.read === 200
        ? answer(200, { predicates: server.rules, limits: { rules: 25, tickers: 10, keywords: 10, per_hour: 12, ...server.limits }, cooldown: { checking: true } })
        : answer(server.read, { detail: 'no' })
    }
    server.calls.push([method, u, opts.body ? JSON.parse(opts.body) : null])
    if (server.write !== 200) return answer(server.write, { detail: 'no' })
    if (method === 'POST') {
      const params = JSON.parse(opts.body)
      if (!server.rules.some((r) => ruleKey(r.params) === ruleKey(params))) server.rules = [{ id: `p${server.next++}`, params }, ...server.rules]
      return answer(200, { predicate_id: 'p' })
    }
    const id = decodeURIComponent(u.split('/').pop())
    server.rules = server.rules.filter((r) => r.id !== id)
    return answer(200, { suspended: true })
  })
})
afterEach(cleanup)

const show = (props) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}><NewsAlerts {...props} /></SWRConfig>)
const quick = () => screen.findByTestId('terminal-news-alert-quick')
const type = (id, value) => fireEvent.change(screen.getByTestId(id), { target: { value } })

describe('news alerts on UNEWS', () => {
  it('one press saves the alert for the stock on screen, and a second press removes it', async () => {
    show({ sym: 'ZZQA' })
    const b = await quick()
    expect(b.textContent).toBe('Alert me when a headline names ZZQA')
    expect(b.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(b)
    await waitFor(() => expect(b.getAttribute('aria-pressed')).toBe('true'))
    expect(server.calls[0]).toEqual(['POST', NEWS_ALERTS_URL, ruleOf({ tickers: ['ZZQA'] })])
    expect(screen.getByTestId('terminal-news-alerts-status').textContent).toMatch(/^Saved\./)
    fireEvent.click(b)
    await waitFor(() => expect(b.getAttribute('aria-pressed')).toBe('false'))
    expect(server.calls[1].slice(0, 2)).toEqual(['DELETE', `${NEWS_ALERTS_URL}/p1`])
  })

  it('the whole wire offers the watchlists, a filter offers its words, a two letter filter offers neither', async () => {
    const { unmount } = show({})
    expect((await quick()).textContent).toBe('Alert me when a headline names a stock on my watchlists')
    unmount()
    const second = show({ query: 'Rate Cut' })
    expect((await quick()).textContent).toBe('Alert me when a headline says "rate cut"')
    second.unmount()
    show({ query: 'ai' })
    await screen.findByTestId('terminal-news-alerts-open')
    expect(screen.queryByTestId('terminal-news-alert-quick')).toBeNull()
  })

  it('says posts on X, and offers to leave them out, only when the server watches them', async () => {
    server.limits = { tweets: true }
    show({ sym: 'ZZQA' })
    expect((await quick()).textContent).toBe('Alert me when a headline or post on X names ZZQA')
    fireEvent.click(screen.getByTestId('terminal-news-alerts-open'))
    const box = screen.getByTestId('terminal-news-alert-posts')
    const input = box.matches('input') ? box : box.querySelector('input') || box
    fireEvent.click(input)
    type('terminal-news-alert-stocks', 'ZZQB')
    fireEvent.submit(screen.getByTestId('terminal-news-alert-form'))
    const row = await screen.findByTestId('terminal-news-alert-row')
    expect(row.textContent).toContain('A headline that names ZZQB')
    expect(server.calls[0][2]).toEqual(ruleOf({ tickers: ['ZZQB'], tweets: false }))
  })

  it('inside the phone app it never speaks of posts on X', async () => {
    server.limits = { tweets: true }
    window.uctNative = PHONE
    try {
      show({ sym: 'ZZQA' })
      expect((await quick()).textContent).toBe('Alert me when a headline names ZZQA')
      fireEvent.click(screen.getByTestId('terminal-news-alerts-open'))
      expect(screen.queryByTestId('terminal-news-alert-posts')).toBeNull()
      expect(screen.getByTestId('terminal-news-alerts').textContent).not.toMatch(/on X/)
    } finally { delete window.uctNative }
  })

  it('the form adds an alert of its own, says what is wrong without sending it, and the list removes one', async () => {
    const { container } = show({})
    fireEvent.click(await screen.findByTestId('terminal-news-alerts-open'))
    expect(screen.getByText('You have no news alerts yet.')).toBeTruthy()
    fireEvent.submit(screen.getByTestId('terminal-news-alert-form'))
    expect(screen.getByTestId('terminal-news-alerts-status').textContent).toBe('Give at least one stock or one word.')
    expect(server.calls).toEqual([])
    type('terminal-news-alert-stocks', 'zzqa zzqb')
    type('terminal-news-alert-words', 'guidance')
    fireEvent.click(screen.getByTestId('terminal-news-alert-both'))
    fireEvent.submit(screen.getByTestId('terminal-news-alert-form'))
    const row = await screen.findByTestId('terminal-news-alert-row')
    expect(row.textContent).toContain('A headline that names ZZQA or ZZQB and says "guidance"')
    await waitFor(() => expect(screen.getByTestId('terminal-news-alert-stocks').value).toBe(''))
    await expectNoAxeViolations(container)
    fireEvent.click(within(row).getByRole('button'))
    await waitFor(() => expect(screen.queryByTestId('terminal-news-alert-row')).toBeNull())
  })

  it('a save that did not land changes nothing on screen and keeps what was typed', async () => {
    server.write = 500
    show({})
    fireEvent.click(await screen.findByTestId('terminal-news-alerts-open'))
    type('terminal-news-alert-words', 'halted')
    fireEvent.submit(screen.getByTestId('terminal-news-alert-form'))
    await waitFor(() => expect(screen.getByTestId('terminal-news-alerts-status').textContent).toMatch(/could not be saved/))
    expect(screen.getByTestId('terminal-news-alert-words').value).toBe('halted')
    expect(screen.queryByTestId('terminal-news-alert-row')).toBeNull()
  })

  it('switched off or signed out draws nothing; any other failed read is an error with a retry, never an empty list', async () => {
    for (const status of [404, 401]) {
      server.read = status
      const v = show({})
      await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
      await new Promise((r) => setTimeout(r, 20))
      expect(v.container.textContent).toBe('')
      v.unmount()
    }
    server.read = 500
    show({})
    const note = await screen.findByTestId('terminal-news-alerts-error')
    server.read = 200
    fireEvent.click(within(note).getByRole('button'))
    expect(await screen.findByTestId('terminal-news-alerts')).toBeTruthy()
  })
})
