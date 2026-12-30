// "What's new" inside the phone apps, through the real hook and the real list (whatsNewInApp.js is the rule itself):
// the weeks a member there is given, which week counts as the newest, and what the dot and the stored "opened" week
// follow. A browser and the desktop app are the control: every week, every line, the server's own newest week.
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import { SWRConfig, mutate as globalMutate } from 'swr'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetRevisionStateForTests } from '../../hooks/usePreferences'
import { __resetPrefsSessionForTests } from '../../lib/prefsSession'
import useWhatsNew, { WHATS_NEW_KEY } from './useWhatsNew'
import WhatsNewView from './WhatsNewView'

const IOS = { platform: 'ios', bridgeVersion: 13, capabilities: [], billingMode: 'none' }
const ANDROID = { ...IOS, platform: 'android' }
const DESKTOP = { bridgeVersion: 1, capabilities: [] }

const item = (line, credit = false) => ({ line, credit })
// The newest week (December 21) is ALL lines an iPhone member is not shown. December 14 keeps one line of four there.
const NEWS = {
  latest: '2026-12-21',
  weeks: [
    { week: '2026-12-21', label: 'Week of December 21', groups: [
      { key: 'new', label: 'New', items: [item('The Android app has a Home Screen widget.')] },
      { key: 'fixed', label: 'Fixed', items: [item('The checkout page loads faster.')] },
    ] },
    { week: '2026-12-14', label: 'Week of December 14', groups: [
      { key: 'new', label: 'New', items: [item('Save $20 on the annual plan.'), item('Fixed a crash on Windows 11.')] },
      { key: 'improved', label: 'Improved', items: [item('Price alerts now fire in under a second.'), item('The desktop app opens in half the time.')] },
    ] },
    { week: '2026-12-07', label: 'Week of December 7', groups: [
      { key: 'fixed', label: 'Fixed', items: [item('The watchlist keeps its order.')] },
    ] },
  ],
}
const PREFS_URL = '/api/auth/preferences'
const ok = (json) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => json })

let server, posts, news
beforeEach(async () => {
  __resetRevisionStateForTests(); __resetPrefsSessionForTests()
  await globalMutate(() => true, undefined, { revalidate: false })
  server = {}; posts = []; news = NEWS
  globalThis.fetch = vi.fn(async (url, init) => {
    const u = String(url)
    if (init && init.method === 'POST') {
      const body = JSON.parse(init.body)
      posts.push({ url: u, body })
      server[body.key] = body.value
      return ok({ ok: true })
    }
    if (u === WHATS_NEW_KEY) return ok(news)
    if (u === PREFS_URL) return ok({ ...server })
    return ok({})
  })
})
afterEach(() => {
  cleanup()
  delete window.uctNative
  delete window.uctDesktop
  vi.restoreAllMocks()
})

const wrapper = ({ children }) => (
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>{children}</SWRConfig>
)
const flush = async (n = 12) => { for (let i = 0; i < n; i += 1) await act(async () => { await Promise.resolve() }) }
async function ready() {
  const hook = renderHook(() => useWhatsNew(), { wrapper })
  await waitFor(() => expect(hook.result.current.state).toBe('ready'))
  await flush()
  return hook.result
}
const lines = (weeks) => weeks.flatMap((w) => w.groups.flatMap((g) => g.items.map((it) => it.line)))
const opened = () => posts.filter((p) => p.body.key === 'whats_new_seen').map((p) => p.body.value)
const EVERY_LINE = lines(NEWS.weeks)

describe('CONTROL: a browser and the desktop app are given every week and every line', () => {
  it.each([['a browser', null], ['the desktop app', { uctDesktop: DESKTOP }]])('%s', async (_name, bridge) => {
    if (bridge) Object.assign(window, bridge)
    const result = await ready()
    expect(result.current.weeks.map((w) => w.week)).toEqual(['2026-12-21', '2026-12-14', '2026-12-07'])
    expect(lines(result.current.weeks)).toEqual(EVERY_LINE)
    expect(result.current.latest).toBe('2026-12-21')
    expect(result.current.unread).toBe(true)
    act(() => { result.current.markSeen() })
    await flush()
    expect(opened()).toEqual(['2026-12-21'])
  })

  it('a browser: a member who opened December 14 has the dot for December 21', async () => {
    server.whats_new_seen = '2026-12-14'
    expect((await ready()).current.unread).toBe(true)
  })
})

describe('inside the iPhone app', () => {
  beforeEach(() => { window.uctNative = IOS })

  it('the weeks without the lines that name another platform or are about buying; an emptied week is gone', async () => {
    const result = await ready()
    expect(result.current.weeks.map((w) => w.week)).toEqual(['2026-12-14', '2026-12-07'])
    expect(lines(result.current.weeks)).toEqual(['Price alerts now fire in under a second.', 'The watchlist keeps its order.'])
    expect(result.current.weeks[0].groups.map((g) => g.key)).toEqual(['improved'])
  })

  it('the newest week is the newest one the member is shown, and that is the week stored as opened', async () => {
    const result = await ready()
    expect(result.current.latest).toBe('2026-12-14')
    expect(result.current.unread).toBe(true)
    act(() => { result.current.markSeen() })
    await flush()
    expect(opened()).toEqual(['2026-12-14'])
  })

  it('no dot for a week the member cannot see: December 14 was opened, December 21 is all left out', async () => {
    server.whats_new_seen = '2026-12-14'
    const result = await ready()
    expect(result.current.unread).toBe(false)
    expect(result.current.markSeen()).toBe(false)
    expect(opened()).toEqual([])
  })

  it('every line left out: no weeks, no newest week, no dot, and the list says so plainly', async () => {
    news = { latest: '2026-12-21', weeks: [NEWS.weeks[0]] }
    const result = await ready()
    expect(result.current.weeks).toEqual([])
    expect(result.current.latest).toBeNull()
    expect(result.current.unread).toBe(false)
    render(<WhatsNewView weeks={result.current.weeks} state={result.current.state} thisYear={2026} />)
    expect(screen.getByText('Nothing new yet.')).toBeTruthy()
    expect(document.querySelectorAll('[data-whats-new-week]')).toHaveLength(0)
  })

  it('the list draws no heading for a week or a group that was emptied', async () => {
    const result = await ready()
    render(<WhatsNewView weeks={result.current.weeks} state="ready" thisYear={2026} />)
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Week of December 14', 'Week of December 7'])
    expect(screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual(['Improved', 'Fixed'])
    const text = document.querySelector('[data-whats-new-scroll]').textContent
    for (const gone of ['Android', 'checkout', '$20', 'Windows', 'desktop app', 'December 21']) expect(text).not.toContain(gone)
    expect(text).toContain('Price alerts now fire in under a second.')
  })
})

describe('inside the Android app', () => {
  beforeEach(() => { window.uctNative = ANDROID })

  it('its own platform stays, so December 21 is its newest week; the buying and desktop lines are still gone', async () => {
    const result = await ready()
    expect(result.current.weeks.map((w) => w.week)).toEqual(['2026-12-21', '2026-12-14', '2026-12-07'])
    expect(lines(result.current.weeks)).toEqual([
      'The Android app has a Home Screen widget.', 'Price alerts now fire in under a second.', 'The watchlist keeps its order.',
    ])
    expect(result.current.latest).toBe('2026-12-21')
    expect(result.current.unread).toBe(true)
  })
})

describe('CONTROL: the same list in a browser draws every heading', () => {
  it('three weeks, and each group that has a line', async () => {
    const result = await ready()
    render(<WhatsNewView weeks={result.current.weeks} state="ready" thisYear={2026} />)
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Week of December 21', 'Week of December 14', 'Week of December 7'])
    expect(screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual(['New', 'Fixed', 'New', 'Improved', 'Fixed'])
    for (const line of EVERY_LINE) expect(screen.getByText(line)).toBeTruthy()
  })
})
