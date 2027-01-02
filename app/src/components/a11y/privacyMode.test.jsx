// Privacy mode (lib/privacyMode.js): the member's own money masked as "••••" on screen. The pure helpers, the host
// that applies the account's answer (and never unmasks a page before that answer is in), the eye, the Settings row,
// the CSS mask itself, the first-paint snippet, and the surfaces that carry the mark.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const auth = { loading: false, user: { id: 'u1' } }
const store = { prefs: {}, loading: false }
const setPref = vi.fn((k, v) => { store.prefs = { ...store.prefs, [k]: v } })
vi.mock('../../context/AuthContext', () => ({ useAuth: () => auth }))
vi.mock('../../hooks/usePreferences', () => ({ default: () => ({ prefs: store.prefs, loading: store.loading, setPref }) }))

const { PRIVACY_PREF, PRIVACY_CACHE_KEY, PRIVACY_MASK, privacyOn, applyPrivacy, cachePrivacy, privacyShowing } = await import('../../lib/privacyMode')
const { default: DisplayPrefsHost } = await import('./DisplayPrefsHost')
const { default: PrivacyToggle } = await import('./PrivacyToggle')
const { default: usePrivacyOn } = await import('./usePrivacyOn')
const { default: DisplayCard } = await import('../../pages/settings/DisplayCard')

const html = () => document.documentElement
const SRC = join(process.cwd(), 'src')
const read = (...p) => readFileSync(join(SRC, ...p), 'utf8')

beforeEach(() => {
  store.prefs = {}; store.loading = false; auth.loading = false; auth.user = { id: 'u1' }
  setPref.mockClear(); delete html().dataset.privacy; localStorage.removeItem(PRIVACY_CACHE_KEY)
})
afterEach(() => { cleanup(); delete html().dataset.privacy; localStorage.removeItem(PRIVACY_CACHE_KEY) })

describe('lib/privacyMode', () => {
  it('is on only when the preference says "on"', () => {
    expect(PRIVACY_PREF).toBe('privacy_mode')
    expect(PRIVACY_MASK).toBe('\u2022\u2022\u2022\u2022')
    expect(privacyOn('on')).toBe(true)
    for (const v of ['off', '', undefined, null, 'true', true, 1]) expect(privacyOn(v)).toBe(false)
  })

  it('puts the mode on <html> and keeps this device copy', () => {
    applyPrivacy(html(), true); cachePrivacy(true)
    expect(html().dataset.privacy).toBe('on')
    expect(privacyShowing()).toBe(true)
    expect(localStorage.getItem(PRIVACY_CACHE_KEY)).toBe('on')
    applyPrivacy(html(), false); cachePrivacy(false)
    expect(html().hasAttribute('data-privacy')).toBe(false)
    expect(localStorage.getItem(PRIVACY_CACHE_KEY)).toBeNull()
  })
})

describe('the host applies the account answer', () => {
  it('masks the page when the account says on, and writes the device copy', () => {
    store.prefs = { privacy_mode: 'on' }
    render(<DisplayPrefsHost />)
    expect(html().dataset.privacy).toBe('on')
    expect(localStorage.getItem(PRIVACY_CACHE_KEY)).toBe('on')
  })

  it('NEVER unmasks a page before the preferences have loaded (index.html masked it from the device copy)', () => {
    html().dataset.privacy = 'on'                   // what index.html does from the device copy
    localStorage.setItem(PRIVACY_CACHE_KEY, 'on')
    store.loading = true; store.prefs = {}          // the account has not answered yet
    const { rerender } = render(<DisplayPrefsHost />)
    expect(html().dataset.privacy).toBe('on')
    expect(localStorage.getItem(PRIVACY_CACHE_KEY)).toBe('on')
    store.loading = false; store.prefs = { privacy_mode: 'off' }   // the answer lands: off
    rerender(<DisplayPrefsHost />)
    expect(html().hasAttribute('data-privacy')).toBe(false)
    expect(localStorage.getItem(PRIVACY_CACHE_KEY)).toBeNull()
  })

  it('signing out takes the mask off (a visitor page has no member money)', () => {
    store.prefs = { privacy_mode: 'on' }
    const { rerender } = render(<DisplayPrefsHost />)
    expect(html().dataset.privacy).toBe('on')
    auth.user = null
    rerender(<DisplayPrefsHost />)
    expect(html().hasAttribute('data-privacy')).toBe(false)
  })
})

describe('the eye and the Settings row', () => {
  it('the eye is a toggle button: pressed while hidden, and it writes the account preference', async () => {
    const { rerender } = render(<PrivacyToggle />)
    const eye = screen.getByRole('button', { name: 'Hide amounts' })
    expect(eye.getAttribute('aria-pressed')).toBe('false')
    await act(async () => { fireEvent.click(eye) })
    expect(setPref).toHaveBeenLastCalledWith('privacy_mode', 'on')
    rerender(<PrivacyToggle />)
    expect(screen.getByRole('button', { name: 'Hide amounts' }).getAttribute('aria-pressed')).toBe('true')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Hide amounts' })) })
    expect(setPref).toHaveBeenLastCalledWith('privacy_mode', 'off')
  })

  it('Settings > Appearance > Privacy mode is the same switch', async () => {
    render(<DisplayCard />)
    const box = screen.getByRole('checkbox', { name: 'Hide my amounts' })
    expect(box.getAttribute('aria-checked')).toBe('false')
    await act(async () => { fireEvent.click(box) })
    expect(setPref).toHaveBeenCalledWith('privacy_mode', 'on')
  })

  it('usePrivacyOn follows the page (for labels the CSS mask cannot reach)', async () => {
    function Probe() { return <span data-testid="p">{usePrivacyOn() ? 'hidden' : 'shown'}</span> }
    render(<Probe />)
    expect(screen.getByTestId('p').textContent).toBe('shown')
    await act(async () => { html().dataset.privacy = 'on'; await Promise.resolve() })
    expect(screen.getByTestId('p').textContent).toBe('hidden')
  })
})

describe('the mask itself (styles/tokens.css) and the first paint (index.html)', () => {
  const css = read('styles', 'tokens.css').replace(/\/\*[\s\S]*?\*\//g, '')

  it('a chart of the member\'s money is blurred without its colours: a green or a red bar gives the day away', () => {
    const rule = /\[data-privacy="on"\] \[data-private-chart\] \{([^}]*)\}/.exec(css)?.[1] || ''
    expect(rule).toMatch(/filter:[^;]*blur\(\d+px\)[^;]*grayscale\(1\)/)
  })
  const rule = (sel) => {
    const at = css.indexOf(`${sel} {`)
    expect(at, sel).toBeGreaterThan(-1)
    return css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at))
  }

  it('hides the number (visibility: no reflow, and not read aloud) and draws the dots in a NEUTRAL ink', () => {
    expect(rule(':root[data-privacy="on"] [data-private]')).toMatch(/visibility:\s*hidden/)
    const after = rule(':root[data-privacy="on"] [data-private]::after')
    expect(after).toMatch(/visibility:\s*visible/)
    expect(after).toMatch(/content:\s*'\\2022\\2022\\2022\\2022'\s*\/\s*'hidden'/)
    // a gain's green or a loss's red on the dots would give the sign away
    expect(after).toMatch(/color:\s*var\(--text-muted\)/)
  })

  // "1 contract" read "••••ontract" until 2026-12-31: the dots of a short figure lay on the word behind it.
  it('a short figure in running text gets the room its dots need, and every share count with words behind it says that it is one', () => {
    const short = rule(':root[data-privacy="on"] [data-private="short"]')
    expect(short).toMatch(/display:\s*inline-block/)
    expect(Number(/min-width:\s*([\d.]+)em/.exec(short)[1])).toBeGreaterThanOrEqual(1.5)
    const COUNT = /<span data-private(?:="")?>\{(?:(?!<\/span>)[^])*?(?:\bshares|\bqty|\bunits)\b(?:(?!<\/span>)[^])*?<\/span>(?=\s*(?:·|@|\w|\{[^}]*(?:contract|share)))/g
    const found = []
    for (const dir of ['pages/journal-2-0', 'components/mobile', 'components/tiles', 'pages/charts/widgets/portfolio']) {
      for (const p of readdirSync(join(SRC, dir), { recursive: true })) {
        if (!/\.jsx$/.test(p) || /\.test\.|zz_|__/.test(p)) continue
        for (const m of readFileSync(join(SRC, dir, p), 'utf8').matchAll(COUNT)) found.push(`${p}: ${m[0]}`)
      }
    }
    expect('<span data-private>{o.shares}</span> shares').toMatch(COUNT)      // CONTROL: the search finds one
    expect(found).toEqual([])
  })

  it('jsdom applies it: a marked element is hidden only while the mode is on', () => {
    const style = document.createElement('style')
    style.textContent = ':root[data-privacy="on"] [data-private] { visibility: hidden; }'
    document.head.appendChild(style)
    const el = document.createElement('span'); el.setAttribute('data-private', ''); el.textContent = '$12,345.67'
    document.body.appendChild(el)
    expect(getComputedStyle(el).visibility).not.toBe('hidden')
    html().dataset.privacy = 'on'
    expect(getComputedStyle(el).visibility).toBe('hidden')
    el.remove(); style.remove()
  })

  it('index.html masks the first paint from this device copy, with the same key the app writes', () => {
    const page = readFileSync(join(process.cwd(), 'index.html'), 'utf8')
    expect(page).toContain(`localStorage.getItem('${PRIVACY_CACHE_KEY}') === 'on'`)
    expect(page).toMatch(/setAttribute\('data-privacy', 'on'\)/)
  })
})

describe('the surfaces carry the mark', () => {
  it('the account value, its changes and its money metrics; the eye beside the value', () => {
    const src = read('pages', 'journal-2-0', 'components', 'BrokerAccountHero.jsx')
    expect(src).toMatch(/<div className=\{styles\.value\} data-private>\{money\(shownValue\)\}<\/div>/)
    expect((src.match(/^.*\$\{styles\.change\}.*data-private>$/gm) || []).length).toBe(3)
    for (const label of ['Open P&L', 'Cash', 'Buying power', 'Margin used']) {
      expect(src).toMatch(new RegExp(`<Metric label="${label}"[^\\n]*money\\b`))
    }
    expect(src).toMatch(/<PrivacyToggle \/>/)
  })

  it('open positions and closed trades mask size and dollars, never prices', async () => {
    const { PRIVATE_POSITIONS_COLUMNS: pos } = await import('../../pages/journal-2-0/lib/positionColumns')
    const { PRIVATE_TRADE_COLUMNS: trades } = await import('../../pages/journal-2-0/lib/tradeLog')
    expect([...pos].sort()).toEqual(['beSell', 'heat', 'pnlDollar', 'riskDollar', 'sharesCol'])
    expect([...trades].sort()).toEqual(['fees', 'pnlDollar', 'pnlDollarNet', 'shares'])
    for (const p of [pos, trades]) for (const price of ['entry', 'entryPrice', 'current', 'exitPrice', 'stop']) expect(p.has(price)).toBe(false)
  })

  it('a label that spells out a day P&L says "hidden" instead', () => {
    for (const f of [['components', 'calendar', 'DayCell.jsx'], ['surfaces', 'today', 'TodayWeekStrip.jsx']]) {
      const src = read('pages', 'journal-2-0', ...f)
      expect(src, f.join('/')).toMatch(/privacy \? ', P&L hidden'/)
    }
  })
  it('no chart marks data-private: the dots set visibility visible, which a kept chart board must never contain', () => {
    const { readdirSync } = require('node:fs')
    const walk = (d, out = []) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name)
        if (e.isDirectory()) walk(p, out); else if (/\.(jsx?|tsx?)$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p)
      }
      return out
    }
    const src = join(process.cwd(), 'src')
    const chart = [...walk(join(src, 'components', 'chart')), ...walk(join(src, 'pages', 'charts'))]
    expect(chart.length).toBeGreaterThan(50)
    expect(chart.filter((p) => /data-private/.test(readFileSync(p, 'utf8')))).toEqual([])
  })
})
