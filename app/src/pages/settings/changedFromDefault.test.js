// "Changed from default" (Settings home, owner's pick B, 2026-12-06): what the member has changed, where it lives,
// and a one-click Reset where resetting is a plain value.
import { describe, it, expect } from 'vitest'
import { changedSettings } from './changedFromDefault'

const keys = (prefs) => changedSettings(prefs).map((c) => c.key)

describe('changedSettings', () => {
  it('nothing changed for a new member (the defaults the app fills in)', () => {
    expect(changedSettings({ theme: 'oled', default_chart_tf: 'D' })).toEqual([])
    expect(changedSettings({})).toEqual([])
  })
  it('lists each change with where it lives and what Reset writes', () => {
    const c = changedSettings({ theme: 'light', default_chart_tf: 'W', alert_sound: 'off', alert_sound_type: 'bell' })
    expect(c.map((x) => x.key)).toEqual(['theme', 'default_chart_tf', 'alert_sound', 'alert_sound_type'])
    expect(c[0]).toMatchObject({ section: 'appearance', card: 'appearance', reset: 'oled', now: 'Light' })
    expect(c[1]).toMatchObject({ section: 'charts', card: 'chartDefaults', reset: 'D', now: 'Weekly' })
    expect(c[2]).toMatchObject({ reset: 'on', now: 'Off' })
    expect(c[3]).toMatchObject({ reset: 'chime' })
  })
  it('chart look: a non-classic preset is a change, opened in Charts, not reset from here', () => {
    expect(keys({ chart_settings: JSON.stringify({ preset: 'classic' }) })).toEqual([])
    const [c] = changedSettings({ chart_settings: JSON.stringify({ preset: 'custom' }) })
    expect(c).toMatchObject({ key: 'chart_settings', section: 'charts', card: 'chartSettings', reset: null, now: 'Custom' })
    expect(keys({ chart_settings: 'not json' })).toEqual([])
  })
  it('custom shortcuts and the digest', () => {
    const c = changedSettings({ shortcut_overrides: '{"tool:fib":"Alt+K","tf:D":"Alt+1"}', watchlist_digest: '{"frequency":"daily"}' })
    expect(c.find((x) => x.key === 'shortcut_overrides')).toMatchObject({ now: '2 custom keys', reset: '{}' })
    expect(c.find((x) => x.key === 'watchlist_digest')).toMatchObject({ now: 'Daily', reset: null })
    expect(keys({ shortcut_overrides: '{}', watchlist_digest: '{"frequency":"off"}' })).toEqual([])
  })
})
