// Lane BY (2026-12-23): the More sheet is a lazy door, off the Notebook's first open (docs/notebook/perf-budgets.json,
// whose byte budget gates promotion). Rails: no source file imports MoreSheet statically (that would pull it back into
// the entry), the shell runs no idle scheduler of its own (the idle warm is lib/idleWarm.js's one queue, lane SP), the
// More tab's press warms it, and More still opens it.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import process from 'node:process'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AuthContext } from '../context/AuthContext'

const sheetLoaded = vi.hoisted(() => ({ n: 0 }))
vi.mock('./NavBar', async (importOriginal) => ({ ...(await importOriginal()), default: () => null }))
vi.mock('./MobileNav', () => ({ default: () => null }))
vi.mock('./FeedbackWidget', () => ({ default: () => null }))
vi.mock('./mobile/MoreSheet', () => {
  sheetLoaded.n += 1
  return { default: ({ open }) => (open ? <div data-testid="more-sheet" /> : null) }
})
vi.mock('./mobile/TickerHubSheet', () => ({ default: () => null }))
vi.mock('../hooks/usePreferences', () => ({ default: () => ({ prefs: {} }), parsePref: (raw, fallback) => raw ?? fallback }))
vi.mock('../lib/barsPackClient', () => ({ initBarsPack: () => {} }))
import Layout from './Layout'

// vitest runs from app/ (vite.config.js), like components/screener/reachable.test.js
const SRC = join(process.cwd(), 'src')
function sources(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) { if (name !== 'node_modules' && name !== '__tests__') sources(p, out) }
    else if (/\.(jsx?|tsx?)$/.test(name) && !/\.(test|spec)\./.test(name)) out.push(p)
  }
  return out
}

test('no source file imports MoreSheet statically (it would land back in the entry chunk)', () => {
  const offenders = sources(SRC).filter((p) =>
    /(?:^|\n)\s*import\s[^;]*?from\s+['"][^'"]*\/MoreSheet(?:\.jsx)?['"]/.test(readFileSync(p, 'utf8')))
    .map((p) => relative(SRC, p))
  expect(offenders).toEqual([])
  expect(readFileSync(join(SRC, 'components/mobile/moreSheetDoor.js'), 'utf8')).toMatch(/lazyDoor\(\(\) => import\('\.\/MoreSheet'\)\)/)
})

const real = window.matchMedia
const realRic = window.requestIdleCallback
const wide = (px) => {
  window.matchMedia = (q) => {
    const max = /max-width:\s*(\d+)px/.exec(q), min = /min-width:\s*(\d+)px/.exec(q)
    return { matches: (!max || px <= +max[1]) && (!min || px >= +min[1]), media: q, addEventListener: () => {}, removeEventListener: () => {} }
  }
}
beforeEach(() => { globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) })); localStorage.clear() })
afterEach(() => { window.matchMedia = real; window.requestIdleCallback = realRic })

test('touch: the shell schedules no idle warm of its own; the More press warms the sheet, and More opens it', async () => {
  wide(390)
  const idle = []
  window.requestIdleCallback = (fn) => { idle.push(fn); return idle.length }
  render(
    <AuthContext.Provider value={{ user: { id: 'u' } }}><MemoryRouter initialEntries={['/today']}><Routes><Route element={<Layout />}>
      <Route path="*" element={<div>page</div>} />
    </Route></Routes></MemoryRouter></AuthContext.Provider>)
  expect(screen.queryByTestId('more-sheet')).toBeNull()
  act(() => { idle.forEach((fn) => fn()) })
  // long enough for a started import of the (mocked) sheet to land: a shell that warmed it here would show n = 1
  await act(async () => { await new Promise((r) => setTimeout(r, 150)) })
  expect(sheetLoaded.n).toBe(0)                   // nothing fetched by the shell itself: one idle queue (lib/idleWarm.js)
  const more = document.querySelector('[data-tab="more"]')
  act(() => { fireEvent.pointerDown(more) })       // the press, before the click
  await vi.waitFor(() => expect(sheetLoaded.n).toBe(1))
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  // warmed: the first tap draws the sheet in the same commit, no fallback frame (lazyDoor resolves synchronously)
  act(() => { fireEvent.click(more) })
  expect(screen.getByTestId('more-sheet')).toBeTruthy()
  act(() => { fireEvent.click(more) })
  expect(screen.queryByTestId('more-sheet')).toBeNull()
})
