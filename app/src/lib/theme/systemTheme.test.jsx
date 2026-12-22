// The System app theme (owner approved 2026-12-22, top-tier audit #12).
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SYSTEM_THEME, resolveSystemTheme, resolveThemePrefs, useDeviceIsLight } from './systemTheme'
import { writeThemeCache, THEME_CACHE_KEY } from '../../styles/appThemes'
import { syncThemeColor, _resetThemeColorForTests } from '../statusBar'
import AppThemePicker from '../../components/AppThemePicker'
import { themeLabel } from '../../agent/capabilities/settings'

// A device whose light/dark the test flips, with live `change` events.
let light = false
const listeners = new Set()
const realMatchMedia = window.matchMedia
beforeEach(() => {
  light = false
  listeners.clear()
  window.matchMedia = (q) => ({
    get matches() { return q.includes('prefers-color-scheme: light') ? light : false },
    media: q,
    addEventListener: (_t, f) => listeners.add(f),
    removeEventListener: (_t, f) => listeners.delete(f),
    addListener: () => {}, removeListener: () => {},
  })
  localStorage.clear()
})
afterEach(() => { window.matchMedia = realMatchMedia; _resetThemeColorForTests() })
const flip = (v) => act(() => { light = v; for (const f of [...listeners]) f() })

describe('System theme', () => {
  it("is stored as 'auto'; the retired 'system' value is NOT it and keeps resolving as before", () => {
    expect(SYSTEM_THEME).toBe('auto')
    expect(resolveSystemTheme('system', true)).toBe('system')
    expect(resolveThemePrefs({ theme: 'system' }, true)).toEqual({ theme: 'system' })
  })

  it('resolves to Light on a light device and OLED Black on a dark one; the choice is kept beside it', () => {
    expect(resolveThemePrefs({ theme: 'auto', x: 1 }, true)).toEqual({ theme: 'light', theme_choice: 'auto', x: 1 })
    expect(resolveThemePrefs({ theme: 'auto' }, false)).toEqual({ theme: 'oled', theme_choice: 'auto' })
    const p = { theme: 'light' }
    expect(resolveThemePrefs(p, false)).toBe(p) // every other theme: the same object
  })

  it('follows the device live, and listens only while a member is on System', () => {
    function Probe({ on }) { return <p>{String(useDeviceIsLight(on))}</p> }
    const { rerender } = render(<Probe on={false} />)
    expect(listeners.size).toBe(0)
    rerender(<Probe on />)
    expect(screen.getByText('false')).toBeInTheDocument()
    flip(true)
    expect(screen.getByText('true')).toBeInTheDocument()
    rerender(<Probe on={false} />)
    expect(listeners.size).toBe(0)
  })

  it('the first-paint cache marks System so the head script resolves it against the device at load', () => {
    light = true
    writeThemeCache('auto')
    expect(JSON.parse(localStorage.getItem(THEME_CACHE_KEY))).toMatchObject({ dataTheme: 'light', auto: true })
    writeThemeCache('light')
    expect(JSON.parse(localStorage.getItem(THEME_CACHE_KEY)).auto).toBeUndefined()
  })

  it("the UCT Agent names a member's System choice as System", () => {
    expect(themeLabel('auto')).toBe('System')
    expect(themeLabel('light')).toBe('Light')
  })

  it('the picker offers System and marks it chosen from theme_choice', () => {
    const onChange = vi.fn()
    render(<AppThemePicker value="auto" onChange={onChange} />)
    const card = screen.getByRole('button', { name: /System/ })
    expect(card.textContent).toMatch('✓')
    act(() => { card.click() })
    expect(onChange).toHaveBeenCalledWith('auto')
  })
})

describe('theme-color follows the applied theme', () => {
  it("writes the page's own --bg into <meta name=theme-color>, creating it if missing", () => {
    document.head.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.remove())
    const el = document.documentElement
    el.style.setProperty('--bg', '#ffffff')
    el.dataset.theme = 'light'
    expect(syncThemeColor(el)).toBe('#ffffff')
    expect(document.querySelector('meta[name="theme-color"]').getAttribute('content')).toBe('#ffffff')
    el.style.setProperty('--bg', '#000000')
    el.dataset.theme = 'oled'
    syncThemeColor(el)
    expect(document.querySelector('meta[name="theme-color"]').getAttribute('content')).toBe('#000000')
    el.style.removeProperty('--bg')
  })

  it('keeps the colour beside the cached theme it was measured on (for the next first paint)', () => {
    const el = document.documentElement
    writeThemeCache('light')
    el.dataset.theme = 'light'
    el.style.setProperty('--bg', '#fefefe')
    syncThemeColor(el)
    expect(JSON.parse(localStorage.getItem(THEME_CACHE_KEY)).bg).toBe('#fefefe')
    el.style.removeProperty('--bg')
  })
})
