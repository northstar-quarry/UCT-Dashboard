// The colour-blind up/down option: the pure palette helpers, the app-wide host that puts the member's choice on
// <html>, and the Settings card that writes it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const auth = { loading: false, user: { id: 'u1' } }
const store = { prefs: {} }
const setPref = vi.fn((k, v) => { store.prefs = { ...store.prefs, [k]: v } })
vi.mock('../../context/AuthContext', () => ({ useAuth: () => auth }))
vi.mock('../../hooks/usePreferences', () => ({ default: () => ({ prefs: store.prefs, setPref }) }))

const { UPDOWN_PALETTES, UPDOWN_DEFAULT, upDownPalette, applyUpDown } = await import('../../lib/displayPrefs')
const { default: DisplayPrefsHost, DISPLAY_PREF_KEYS } = await import('./DisplayPrefsHost')
const { default: DisplayCard } = await import('../../pages/settings/DisplayCard')

const html = () => document.documentElement
const SRC = join(process.cwd(), 'src')

beforeEach(() => { store.prefs = {}; auth.loading = false; auth.user = { id: 'u1' }; setPref.mockClear(); delete html().dataset.updown })
afterEach(() => { cleanup(); delete html().dataset.updown })

describe('lib/displayPrefs', () => {
  it('offers green/red (the default), blue/orange and red/green, and reads anything unknown as the default', () => {
    expect(UPDOWN_PALETTES.map((p) => p.id)).toEqual(['green-red', 'blue-orange', 'red-green'])
    expect(UPDOWN_DEFAULT).toBe('green-red')
    expect(upDownPalette('blue-orange')).toBe('blue-orange')
    expect(upDownPalette('red-green')).toBe('red-green')
    for (const v of [undefined, null, '', 'purple', 42, {}]) expect(upDownPalette(v)).toBe('green-red')
  })

  it('the default sets no attribute at all, so a member who never picks sees exactly today', () => {
    applyUpDown(html(), 'blue-orange')
    expect(html().dataset.updown).toBe('blue-orange')
    applyUpDown(html(), 'green-red')
    expect(html().hasAttribute('data-updown')).toBe(false)
    applyUpDown(html(), 'nonsense')
    expect(html().hasAttribute('data-updown')).toBe(false)
  })
})

describe('DisplayPrefsHost (app root)', () => {
  it("puts the member's choice on <html>, and follows a change", () => {
    store.prefs = { updown_colors: 'blue-orange' }
    const { rerender } = render(<DisplayPrefsHost />)
    expect(html().dataset.updown).toBe('blue-orange')
    store.prefs = { updown_colors: 'green-red' }
    rerender(<DisplayPrefsHost />)
    expect(html().hasAttribute('data-updown')).toBe(false)
  })

  it('signing out takes the choice off the page, so it never paints the next person', () => {
    store.prefs = { updown_colors: 'blue-orange' }
    const { rerender } = render(<DisplayPrefsHost />)
    expect(html().dataset.updown).toBe('blue-orange')
    auth.user = null
    rerender(<DisplayPrefsHost />)
    expect(html().hasAttribute('data-updown')).toBe(false)
  })

  it('a visitor (signed out) gets nothing', () => {
    auth.user = null
    store.prefs = { updown_colors: 'blue-orange' }
    render(<DisplayPrefsHost />)
    expect(html().hasAttribute('data-updown')).toBe(false)
  })

  it('reads only its own keys (a keyed reader: another preference write does not re-render it)', () => {
    expect(DISPLAY_PREF_KEYS).toEqual(['updown_colors', 'privacy_mode'])
  })

  it('rides the lazy MemberSync leaf at the app root, so the entry bundle pays nothing for it', () => {
    const app = readFileSync(join(SRC, 'App.jsx'), 'utf8')
    expect(app).toMatch(/const MemberSync = plainLazy\(\(\) => import\('\.\/components\/MemberSync'\)/)
    expect(app).toMatch(/<Suspense fallback=\{null\}><MemberSync \/><\/Suspense>/)
    expect(app).not.toMatch(/DisplayPrefsHost/)
    const leaf = readFileSync(join(SRC, 'components', 'MemberSync.jsx'), 'utf8')
    expect(leaf).toMatch(/import DisplayPrefsHost from '\.\/a11y\/DisplayPrefsHost'/)
    expect(leaf).toMatch(/return <DisplayPrefsHost \/>/)
  })
})

describe('Settings > Appearance > Up and down colours', () => {
  it('shows the current choice and saves a new one to the account', async () => {
    store.prefs = {}
    render(<DisplayCard />)
    const btn = screen.getByRole('button', { name: /Up and down colours/i })
    expect(btn.textContent).toMatch(/Green up, red down/)
    await act(async () => { fireEvent.click(btn) })
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: /Blue up, orange down/i })) })
    expect(setPref).toHaveBeenCalledWith('updown_colors', 'blue-orange')
  })

  it('says that chart candles keep their own colours', () => {
    render(<DisplayCard />)
    expect(screen.getByTestId('updown-row').textContent).toMatch(/Chart candles keep their own colours/)
  })

  it('is mounted in Settings > Appearance through the lazy door, and found by search', () => {
    const s = readFileSync(join(SRC, 'pages', 'Settings.jsx'), 'utf8')
    expect(s).toMatch(/card\('display', <DisplayCardLazy \/>\)/)
    expect(s).toMatch(/\{ card: 'display',\s+section: 'appearance'/)
    const door = readFileSync(join(SRC, 'pages', 'settings', 'DisplayCardLazy.jsx'), 'utf8')
    expect(door).toMatch(/lazy\(\(\) => import\('\.\/DisplayCard'\)\)/)
  })
})
