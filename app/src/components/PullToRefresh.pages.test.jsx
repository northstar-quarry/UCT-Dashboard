// Which pages pull to refresh on a phone, and what a pull re-reads (lane A1, 2026-12-22): Today, Morning Wire,
// Dashboard, UCT 20, Alerts and Breadth's Daily tab. A pull re-reads the page's DATA in place (SWR), never reloads it,
// and a chart surface never carries one (its vertical drags are the chart's own).
import fs from 'node:fs'
import path from 'node:path'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import useSWR, { SWRConfig } from 'swr'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const SRC = path.resolve(globalThis.process.cwd(), 'src')
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8')

let calls
beforeEach(() => {
  calls = []
  window.ontouchstart = null // a touch device: PullToRefresh decides this at import, so each test imports fresh
  vi.resetModules()
  globalThis.fetch = vi.fn(async (url) => {
    calls.push(String(url))
    const body = String(url).startsWith('/api/watchlist-alerts')
      ? [{ id: 'a1', sym: 'NVDA', target_price: 140, direction: 'above', is_active: 1 }]
      : []
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  })
})
afterEach(() => { delete window.ontouchstart; delete globalThis.fetch })

const count = (prefix) => calls.filter((u) => u.startsWith(prefix)).length

async function pull(el) {
  fireEvent.touchStart(el, { touches: [{ clientY: 100, clientX: 0 }] })
  fireEvent.touchMove(el, { touches: [{ clientY: 180, clientX: 0 }] })
  fireEvent.touchMove(el, { touches: [{ clientY: 400, clientX: 0 }] })
  await act(async () => { fireEvent.touchEnd(el) })
}

/** The bell, as AlertBell keys its feed: `[url, userId]`. */
function Bell() {
  const { data } = useSWR(['/api/alerts?limit=20', 7], ([u]) => fetch(u).then((r) => r.json()))
  return <span data-testid="bell">{Array.isArray(data) ? 'bell' : ''}</span>
}

describe('Alerts (/alerts)', () => {
  it('a pull re-reads the alert list and the bell, in place', async () => {
    const { default: AlertsCenter } = await import('../pages/AlertsCenter')
    render(
      <MemoryRouter>
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <Bell />
          <AlertsCenter />
        </SWRConfig>
      </MemoryRouter>,
    )
    const row = await screen.findByRole('link', { name: /NVDA/ })
    await screen.findByText('bell')
    expect(row.closest('[data-pull-to-refresh]')).toBeTruthy()
    const list0 = count('/api/watchlist-alerts?active_only=false')
    const bell0 = count('/api/alerts?limit=20')
    await pull(row)
    await waitFor(() => expect(count('/api/watchlist-alerts?active_only=false')).toBe(list0 + 1))
    await waitFor(() => expect(count('/api/alerts?limit=20')).toBe(bell0 + 1))
    expect(screen.getByTestId('alerts-center')).toBeTruthy() // the same page, never reloaded
  })
})

describe('Today', () => {
  it('re-reads every widget, including the watchlist, alerts and UCT 20 cards', async () => {
    const { TODAY_REFRESH_KEYS } = await import('../pages/today/Today')
    const { USER_LISTS_URL } = await import('../hooks/useUserTickerSet')
    for (const k of ['/api/rundown', '/api/leadership', '/api/watchlist-alerts', '/api/uct20/portfolio', USER_LISTS_URL]) {
      expect(TODAY_REFRESH_KEYS).toContain(k)
    }
    // and the alerts card's feed, keyed [url, userId], by its url
    const src = read('pages/today/Today.jsx')
    expect(src).toMatch(/mutate\(\(k\) => Array\.isArray\(k\)[^\n]*'\/api\/alerts\?'/)
    expect(src).toMatch(/<PullToRefresh onRefresh=\{refresh\}>/)
  })
})

describe('Breadth', () => {
  it("the phone's landing tab (Daily) pulls, through the same breadth revalidation as the refresh icon", () => {
    const src = read('pages/Breadth.jsx')
    const overview = src.slice(src.indexOf("if (activeTab === 'overview') {"), src.indexOf("if (activeTab === 'cot') {"))
    expect(overview).toMatch(/<PullToRefresh onRefresh=\{onPullRefresh\}>[\s\S]*<TodayTabBody[\s\S]*<\/TodayTabBody>\s*<\/PullToRefresh>/)
    const cb = src.slice(src.indexOf('const onPullRefresh'), src.indexOf('const onPullRefresh') + 400)
    expect(cb).toMatch(/startsWith\('\/api\/breadth-monitor'\)/)
    expect(cb).toMatch(/grid\.refresh/)
  })
})

describe('where it never is', () => {
  it('no chart surface carries a pull (the Charts workspace, the phone chart shell, a chart widget)', () => {
    const files = []
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name)
        if (e.isDirectory()) walk(full)
        else if (/\.jsx?$/.test(e.name) && !/\.test\./.test(e.name)) files.push(full)
      }
    }
    walk(path.join(SRC, 'pages', 'charts'))
    expect(files.length).toBeGreaterThan(10) // the walk saw the chart pages (control)
    const carriers = files.filter((f) => /import PullToRefresh\b/.test(fs.readFileSync(f, 'utf8')))
    expect(carriers.map((f) => path.relative(SRC, f))).toEqual([])
    expect(read('components/StockChart.jsx')).not.toMatch(/PullToRefresh/)
  })

  it('every page that pulls is one of the reviewed set', () => {
    const found = []
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name)
        if (e.isDirectory()) walk(full)
        else if (/\.jsx$/.test(e.name) && !/\.test\./.test(e.name)) {
          if (/^import PullToRefresh from /m.test(fs.readFileSync(full, 'utf8'))) found.push(path.relative(SRC, full).split(path.sep).join('/'))
        }
      }
    }
    walk(path.join(SRC, 'pages'))
    expect(found.sort()).toEqual([
      'pages/AlertsCenter.jsx', 'pages/Breadth.jsx', 'pages/Dashboard.jsx', 'pages/MorningWire.jsx', 'pages/UCT20.jsx',
      'pages/today/Today.jsx',
    ])
  })
})
