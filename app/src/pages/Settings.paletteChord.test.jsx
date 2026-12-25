// S14 (audit 2026-11-05, "Settings shows ⌘K on Windows"): the header's "Jump to…" chip named the Mac chord on
// every machine. It names this machine's.
import { describe, it, expect, afterEach } from 'vitest'
import { cardHiddenOnPhone, paletteChordLabel } from './Settings'

const real = Object.getOwnPropertyDescriptor(Navigator.prototype, 'platform')
const setPlatform = (v) => Object.defineProperty(navigator, 'platform', { value: v, configurable: true })
afterEach(() => { delete navigator.platform; if (real) Object.defineProperty(Navigator.prototype, 'platform', real) })

describe('the Settings palette chip', () => {
  it('Windows reads Ctrl K, never ⌘', () => {
    setPlatform('Win32')
    expect(paletteChordLabel()).toBe('Ctrl K')
  })
  it('a Mac reads ⌘K (CONTROL: the label really depends on the platform)', () => {
    setPlatform('MacIntel')
    expect(paletteChordLabel()).toBe('⌘K')
  })
})

// QA L6: a phone has no keyboard, so the "Keyboard shortcuts" editor is not offered there, and nothing points at it.
describe('a keyboard-only card on a phone', () => {
  it('the shortcuts card is hidden on a phone only; every other card is untouched (CONTROL)', () => {
    expect(cardHiddenOnPhone('shortcuts', true)).toBe(true)
    expect(cardHiddenOnPhone('shortcuts', false)).toBe(false)
    expect(cardHiddenOnPhone('chartSettings', true)).toBe(false)
    expect(cardHiddenOnPhone('joystick', true)).toBe(false)
  })
  it('the card, the search index (rail search and palette) and "Changed from default" all ask the same question', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const src = readFileSync(join(process.cwd(), 'src', 'pages', 'Settings.jsx'), 'utf8')
    expect(src).toMatch(/const isPhone = useIsPhone\(\)/)
    expect(src).toMatch(/const hiddenCard = \(id\) => cardHiddenOnPhone\(id, isPhone\)/)
    expect(src).toMatch(/const card = \(id, node\) => \(hiddenCard\(id\) \? null : \(/)
    expect(src).toMatch(/&& !cardHiddenOnPhone\(e\.card, isPhone\)\), \[isAdmin, isPhone\]\)/)
    expect(src).toMatch(/changedSettings\(prefs\)\.filter\(\(c\) => !hiddenCard\(c\.card\)\)/)
    // one index feeds both searches, so one filter covers both
    expect(src).toMatch(/<CommandPalette index=\{searchIndex\}/)
  })
})

// Tier 2 fix round 1 (review minors 15 and 16). Settings is a page with many cards and reads; these are read from its
// source (the rendered Help menu is railed in components/help/HelpMenu.test.jsx and HelpHost.test.jsx, the Journal's
// own "?" in JournalLayout.test.jsx).
describe('Settings has ONE "?" and ONE "is this a Mac?"', () => {
  it('its "?" is THE Help button: it registers as the help host and the shortcuts host, and opens the one menu', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const src = readFileSync(join(process.cwd(), 'src', 'pages', 'Settings.jsx'), 'utf8')
    expect(src).toMatch(/useEffect\(\(\) => registerHelpHost\(\), \[\]\)/)
    expect(src).toMatch(/useEffect\(\(\) => registerShortcutsHost\(\(\) => setHelpOpen\(true\)\), \[\]\)/)
    expect(src).toMatch(/openFeedback\('menu', helpBtnRef\.current, \{ toggle: true \}\)/)
    expect(src).not.toMatch(/aria-label="Show keyboard shortcuts"/)
    // review minor 16: no second Mac regex
    expect(src).not.toMatch(/\/Mac\|iPhone/)
    expect(src).toMatch(/import \{ isMacPlatform \} from '\.\/journal-2-0\/lib\/platform'/)
  })
})
