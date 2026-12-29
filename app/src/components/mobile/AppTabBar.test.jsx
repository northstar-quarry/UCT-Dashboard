import { describe, expect, test, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { AuthContext } from '../../context/AuthContext'
import AppTabBar, { APP_TABS, activeTabFor } from './AppTabBar'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (rel) => readFileSync(resolve(HERE, rel), 'utf8')

function Where() { return <div data-testid="where">{useLocation().pathname}</div> }

function renderBar({ at = '/charts', user = { id: 'u1', role: 'member' }, isPaid = true, community = true, onMore } = {}) {
  global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ enabled: community }) }))
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <AuthContext.Provider value={{ user, isPaid }}>
        <MemoryRouter initialEntries={[at]}>
          <AppTabBar onMore={onMore} />
          <Routes><Route path="*" element={<Where />} /></Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    </SWRConfig>,
  )
}

describe('AppTabBar — the owner\'s five tabs (2026-12-19)', () => {
  test('the order is Charts · Journal · Community · Options Flow, then More', async () => {
    renderBar()
    await screen.findByText('Community')
    const labels = screen.getAllByRole('button').map((b) => b.textContent)
    expect(labels).toEqual(['Charts', 'Journal', 'Community', 'Options Flow', 'More'])
    expect(APP_TABS.map((t) => t.to)).toEqual(['/charts', '/journal', '/community', '/options-flow'])
  })

  test('More opens the menu (it does not navigate)', () => {
    const onMore = vi.fn()
    renderBar({ onMore })
    fireEvent.click(screen.getByText('More'))
    expect(onMore).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('where').textContent).toBe('/charts')
  })

  test('a tab navigates, and the tab you are on is marked current', () => {
    renderBar({ at: '/journal/notebook' })
    expect(screen.getByText('Journal').closest('button')).toHaveAttribute('aria-current', 'page')
    fireEvent.click(screen.getByText('Options Flow'))
    expect(screen.getByTestId('where').textContent).toBe('/options-flow')
  })

  test('a locked member is sent to /subscribe, like the menu', () => {
    renderBar({ isPaid: false })
    fireEvent.click(screen.getByText('Journal'))
    expect(screen.getByTestId('where').textContent).toBe('/subscribe')
  })

  test('Community is dark until COMMUNITY_ENABLED, like NavBar and MoreSheet', async () => {
    renderBar({ community: false })
    await new Promise((r) => setTimeout(r, 0))
    expect(screen.queryByText('Community')).toBeNull()
  })

  test('signed out: no bar', () => {
    const { container } = renderBar({ user: null })
    expect(container.querySelector('[data-app-tabbar]')).toBeNull()
  })

  test('every route the menu reaches lights More; legacy chart routes light Charts', () => {
    expect(activeTabFor('/morning-wire')).toBe('more')
    expect(activeTabFor('/settings')).toBe('more')
    expect(activeTabFor('/watchlists')).toBe('charts')
    expect(activeTabFor('/research/NVDA')).toBe('charts')
    expect(activeTabFor('/community/123')).toBe('community')
    expect(activeTabFor('/options-flowx')).toBe('more')
  })
})

describe('AppTabBar — the two reasons the old bar was removed stay answered (CSS contract)', () => {
  const barCss = read('AppTabBar.module.css')
  const tokens = read('../../styles/mobileTokens.css')
  const layout = read('../Layout.module.css')
  const nav = read('../MobileNav.jsx')

  test('never drawn on the full-screen chart, and its token is 0 there', () => {
    expect(barCss).toMatch(/html\[data-mobile-chart-shell\]\)\s*\.bar\s*\{\s*display:\s*none/)
    expect(tokens).toMatch(/:root\[data-mobile-chart-shell\]\s*\{[^}]*--m-tabbar-h:\s*0px/)
  })

  test('desktop never draws it (display none outside the touch query)', () => {
    expect(barCss.slice(0, barCss.indexOf('@media'))).toMatch(/\.bar\s*\{\s*display:\s*none/)
  })

  test('it is IN FLOW (not fixed), so no page content can be buried under it', () => {
    const touch = barCss.slice(barCss.indexOf('@media (max-width: 1024px)'))
    const body = touch.slice(touch.indexOf('.bar {'), touch.indexOf('}', touch.indexOf('.bar {')))
    expect(body).toMatch(/position:\s*relative/)
    expect(body).not.toMatch(/position:\s*fixed/)
    expect(body).toMatch(/height:\s*var\(--m-tabbar-h\)/)
  })

  test('Layout reserves the bottom inset only where the bar does not cover it', () => {
    expect(layout).toMatch(/padding-bottom:\s*max\(0px,\s*calc\(env\(safe-area-inset-bottom, 0px\) - var\(--m-tabbar-h, 0px\)\)\)/)
  })

  // A graphite plate with fixed inks stood under every tinted theme, and in a light one the open tab was dark gold on
  // near-black (2.9:1); the top bar was olive over every tinted dark theme (2026-12-28).
  test('both bars stand on the theme\'s own surface with the theme\'s own inks', () => {
    const plain = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '')
    const bar = plain(barCss).slice(plain(barCss).indexOf('@media (max-width: 1024px)'))
    const body = bar.slice(bar.indexOf('.bar {'), bar.indexOf('}', bar.indexOf('.bar {')))
    expect(body).toMatch(/background: var\(--bg-surface\);/)
    expect(body).toMatch(/--m-ink: var\(--text-bright\);/)
    expect(body).toMatch(/--m-ink-2: var\(--text-muted\);/)
    const top = [...plain(read('../MobileNav.module.css')).matchAll(/\.topBar \{([^}]*)\}/g)].map((m) => m[1])
    expect(top.length).toBeGreaterThanOrEqual(2)                      // the plain one, and the one with the blur
    const grounds = top.flatMap((r) => [...r.matchAll(/background: ([^;]+);/g)].map((m) => m[1]))
    expect(grounds).toEqual(['var(--bg-surface)', 'color-mix(in srgb, var(--bg-surface) 96%, transparent)'])
    for (const rule of [body, ...top]) expect(rule).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i)
  })

  test('no duplicate door: the top bar has no menu button', () => {
    expect(nav).not.toMatch(/aria-label="Open menu"/)
    expect(nav).not.toMatch(/onMenu/)
  })
})
