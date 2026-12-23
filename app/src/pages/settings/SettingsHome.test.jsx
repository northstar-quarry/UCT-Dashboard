// The Settings overview home (owner's pick B, 2026-12-06): tiles that show each area's current state, and a short
// "Needs you" list of the few things worth fixing, each one click from its page.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import SettingsHome from './SettingsHome'
import { homeStatus, needsYou } from './homeStatus'

const SECTIONS = [
  { id: 'account', group: 'you', label: 'Account & security', icon: 'user' },
  { id: 'billing', group: 'you', label: 'Plan & billing', icon: 'dollar' },
  { id: 'notifications', group: 'you', label: 'Notifications', icon: 'bell' },
  { id: 'appearance', group: 'tools', label: 'Appearance', icon: 'sparkle' },
  { id: 'charts', group: 'tools', label: 'Charts', icon: 'chart' },
  { id: 'connections', group: 'connected', label: 'Connections', icon: 'link' },
]

const base = {
  user: { display_name: 'Pat Smith', email: 'p@example.com', email_verified: true },
  plan: 'pro',
  subscription: { status: 'active', current_period_end: '2027-01-01T00:00:00Z', interval: 'year' },
  prefs: { theme: 'oled', default_chart_tf: 'D', alert_sound: 'on', alert_sound_type: 'chime', watchlist_digest: 'daily' },
  twoFactor: true,
  push: 'granted',
}

describe('homeStatus: each tile says what is set now', () => {
  it('reads the real values', () => {
    const s = homeStatus(base)
    expect(s.appearance).toContain('OLED Black')
    expect(s.charts.join(' ')).toMatch(/Daily/)
    expect(s.notifications.join(' ')).toMatch(/Chime/)
    expect(s.account.join(' ')).toMatch(/Two-factor on/)
  })
  it('a UCT theme shows its own name', () => {
    expect(homeStatus({ ...base, prefs: { ...base.prefs, theme: 'uct:nord' } }).appearance.join(' ')).toMatch(/Nord/)
  })
  it('sound off says so', () => {
    expect(homeStatus({ ...base, prefs: { ...base.prefs, alert_sound: 'off' } }).notifications.join(' ')).toMatch(/Sound off/)
  })  // Lane E2 (owner decision 2026-12-22): in the phone apps the plan tile names no invoices or referral rewards.
  it('the plan tile: renewal date when known; with none, the web points at invoices and the app does not', () => {
    expect(homeStatus(base).billing[1]).toMatch(/^Renews /)
    expect(homeStatus({ ...base, subscription: null }).billing[1]).toBe('Invoices and referrals')
    const app = homeStatus({ ...base, subscription: null, sells: false }).billing.join(' ')
    expect(app).not.toMatch(/invoice|referr|billing|\$|upgrade|subscri/i)
    expect(homeStatus({ ...base, sells: false }).billing[1]).toMatch(/^Renews /)
  })
})

describe('needsYou: only real problems, never promotion', () => {
  it('all good: nothing', () => {
    expect(needsYou(base)).toEqual([])
  })
  it('two-factor off and alerts not allowed on this browser: both, each pointing at its page', () => {
    const n = needsYou({ ...base, twoFactor: false, push: 'default' })
    expect(n.map((x) => x.section)).toEqual(['account', 'notifications'])
  })
  it('unknown two-factor state (still loading) is not reported as a problem', () => {
    expect(needsYou({ ...base, twoFactor: null })).toEqual([])
  })
  it('a browser that blocked notifications is not nagged (only the member can undo that, in the browser)', () => {
    expect(needsYou({ ...base, push: 'denied' })).toEqual([])
  })
})

describe('<SettingsHome>', () => {
  it('greets the member, groups the tiles, and a tile opens its page', () => {
    const onGo = vi.fn()
    render(<SettingsHome sections={SECTIONS} status={homeStatus(base)} needs={[]} user={base.user} planLine="Pro" onGo={onGo} />)
    expect(screen.getByText('Pat Smith')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'You' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Tools' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Charts/ }))
    expect(onGo).toHaveBeenCalledWith('charts')
  })
  it('"Needs you" lists each item with its fix, and says all clear when there are none', () => {
    const onGo = vi.fn()
    const needs = needsYou({ ...base, twoFactor: false })
    const { rerender } = render(<SettingsHome sections={SECTIONS} status={homeStatus(base)} needs={needs} user={base.user} planLine="Pro" onGo={onGo} />)
    fireEvent.click(screen.getByRole('button', { name: needs[0].action }))
    expect(onGo).toHaveBeenCalledWith('account', needs[0].card)
    rerender(<SettingsHome sections={SECTIONS} status={homeStatus(base)} needs={[]} user={base.user} planLine="Pro" onGo={onGo} />)
    expect(screen.getByText(/All set/)).toBeTruthy()
  })
})

describe('<SettingsHome> changed from default', () => {
  it('lists changes with Open and Reset; Reset writes the default; nothing changed shows no section', async () => {
    const { vi } = await import('vitest')
    const onGo = vi.fn(); const onReset = vi.fn()
    const base = { sections: [], status: {}, needs: [], user: { display_name: 'A' }, planLine: 'Pro', onGo }
    const { rerender } = render(<SettingsHome {...base} />)
    expect(screen.queryByText('Changed from default')).toBeNull()
    rerender(<SettingsHome {...base} onReset={onReset} changed={[
      { key: 'theme', label: 'Theme', now: 'Light', section: 'appearance', card: 'appearance', reset: 'oled' },
      { key: 'chart_settings', label: 'Chart look', now: 'Custom', section: 'charts', card: 'chartSettings', reset: null },
    ]} />)
    expect(screen.getByText('Changed from default')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Reset Theme' }))
    expect(onReset).toHaveBeenCalledWith('theme', 'oled')
    expect(screen.queryByRole('button', { name: 'Reset Chart look' })).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[1])
    expect(onGo).toHaveBeenCalledWith('charts', 'chartSettings')
  })
})

// QA pass 1 (2026-12-20): a long address broke mid-word on a phone ('appreview@uctintelligence.interna' / 'l').
// It is one line with an ellipsis, and the whole address stays readable in its title.
describe('the identity card email', () => {
  it('is one ellipsised line that carries the full address', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const user = { ...base.user, email: 'appreview@uctintelligence.internal' }
    render(<SettingsHome sections={SECTIONS} status={homeStatus(base)} needs={[]} user={user} planLine="Pro" onGo={() => {}} />)
    expect(screen.getByText(user.email)).toHaveAttribute('title', user.email)
    const css = readFileSync(join(process.cwd(), 'src/pages/settings/SettingsHome.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).toMatch(/\.email \{ white-space: nowrap; overflow: hidden; text-overflow: ellipsis;/)
    expect(screen.getByText(user.email).className).toMatch(/email/)
  })

  // The nowrap line must not widen its card: a bare `fr` track floors at min-content, so at 390 px the card grew to
  // 413 px and <main> panned 42 px sideways. Every hero track needs a zero floor, at every width.
  it('cannot widen the hero card past the screen', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const css = readFileSync(join(process.cwd(), 'src/pages/settings/SettingsHome.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const heroRules = [...css.matchAll(/\.hero \{[^}]*grid-template-columns:([^;]*);/g)].map((m) => m[1].trim())
    expect(heroRules.length).toBeGreaterThanOrEqual(2)
    for (const cols of heroRules) {
      for (const track of cols.split(/\s+(?![^(]*\))/)) expect(track).toMatch(/^minmax\(0,/)
    }
  })
})

// QA pass 1 (2026-12-20): account deletion is one tap from the Settings home (More, Settings, Delete account in the app).
describe('the Delete account door', () => {
  it('is a link to /account/delete at the foot of the home, with or without a router', async () => {
    const { MemoryRouter } = await import('react-router-dom')
    const { unmount } = render(<SettingsHome sections={SECTIONS} status={homeStatus(base)} needs={[]} user={base.user} planLine="Pro" onGo={() => {}} />)
    expect(screen.getByRole('link', { name: 'Delete account' })).toHaveAttribute('href', '/account/delete')
    unmount()
    render(<MemoryRouter><SettingsHome sections={SECTIONS} status={homeStatus(base)} needs={[]} user={base.user} planLine="Pro" onGo={() => {}} /></MemoryRouter>)
    expect(screen.getByRole('link', { name: 'Delete account' })).toHaveAttribute('href', '/account/delete')
  })
})
