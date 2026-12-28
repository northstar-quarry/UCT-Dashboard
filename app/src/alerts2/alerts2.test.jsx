// app/src/alerts2/alerts2.test.jsx — Alerts v2: settings, quiet hours, sound choice, templates, the feed → card map,
// and the center alert itself (Test alert → a small card; Dismiss; stacking).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { normalizeSettings, inQuietHours, soundFor, DEFAULTS, DEFAULT_TEMPLATES } from './alertSettings'
import { bodyFor, rememberTemplate, templateOf, templateSummary } from './alertTemplates'
import { popFromFeedRow, popSampleAlert, POP_EVENT } from './popBus'

vi.mock('./alertSounds', () => ({ playSound: vi.fn(), NO_SOUND: 'none' }))
vi.mock('../hooks/usePreferences', () => ({
  default: () => ({ prefs: {}, setPref: vi.fn(), setPrefMerged: vi.fn() }),
  parsePref: (raw, fb) => (raw == null ? fb : raw),
}))
import { playSound } from './alertSounds'
import AlertPopHost from './AlertPopHost'

describe('alert settings', () => {
  it('fills a missing or broken blob with the defaults', () => {
    expect(normalizeSettings(null)).toEqual(DEFAULTS)
    const s = normalizeSettings({ volume: 7, templates: [], defaultTemplate: 'gone' })
    expect(s.volume).toBe(1)
    expect(s.templates).toEqual(DEFAULT_TEMPLATES)
    expect(s.defaultTemplate).toBe('default')
  })
  it('keeps a template whose name is being retyped (empty name)', () => {
    const s = normalizeSettings({ templates: [{ id: 'a', name: '' }], defaultTemplate: 'a' })
    expect(s.templates).toHaveLength(1)
    expect(s.templates[0].name).toBe('')
  })
  it('quiet hours: off, market closed (New York clock), custom across midnight', () => {
    const sat = new Date('2026-12-26T17:00:00Z')            // Saturday noon ET
    const monOpen = new Date('2026-12-28T16:00:00Z')        // Monday 11:00 ET
    const monNight = new Date('2026-12-29T03:00:00Z')       // Monday 22:00 ET
    expect(inQuietHours({ quiet: 'off' }, sat)).toBe(false)
    expect(inQuietHours({ quiet: 'closed' }, sat)).toBe(true)
    expect(inQuietHours({ quiet: 'closed' }, monOpen)).toBe(false)
    expect(inQuietHours({ quiet: 'closed' }, monNight)).toBe(true)
    const late = new Date(2026, 11, 28, 23, 30), noon = new Date(2026, 11, 28, 12, 0)
    expect(inQuietHours({ quiet: 'custom', quietFrom: '22:00', quietTo: '07:00' }, late)).toBe(true)
    expect(inQuietHours({ quiet: 'custom', quietFrom: '22:00', quietTo: '07:00' }, noon)).toBe(false)
  })
  it('sound: the template’s own, else up / down, else the recorded default, else the built-in default', () => {
    const s = { ...DEFAULTS, upSound: 'bell', downSound: 'radar' }
    expect(soundFor(s, { template: { sound: 'urgent' }, direction: 'above' }, 'chime')).toBe('urgent')
    expect(soundFor(s, { direction: 'above' }, 'chime')).toBe('bell')
    expect(soundFor(s, { direction: 'below' }, 'chime')).toBe('radar')
    expect(soundFor({ ...DEFAULTS, customDefault: 'mine:x' }, {}, 'chime')).toBe('mine:x')
    expect(soundFor(DEFAULTS, {}, 'ding')).toBe('ding')
  })
})

describe('templates', () => {
  beforeEach(() => localStorage.clear())
  it('a template sets once / every time and the expiry on the server body', () => {
    expect(bodyFor({ sym: 'NVDA', price: 140, direction: 'above' }, { fires: 'once', expires: 'never' }))
      .toEqual({ sym: 'NVDA', target_price: 140, direction: 'above' })
    const b = bodyFor({ sym: 'NVDA', price: 140, direction: 'below' }, { fires: 'every', expires: 'week' })
    expect(b.repeat).toBe(true)
    expect(typeof b.expires_at).toBe('string')
  })
  it('remembers which template an alert used', () => {
    const settings = normalizeSettings(null)
    rememberTemplate('al1', 'urgent')
    expect(templateOf(settings, 'al1').name).toBe('Intraday urgent')
    expect(templateOf(settings, 'nope')).toBeNull()
  })
  it('says what a template does in one line', () => {
    expect(templateSummary(DEFAULT_TEMPLATES[3], 'no sound')).toBe('Once · bell only · no sound · never expires')
  })
})

describe('feed row → center alert', () => {
  it('reads symbol, side and the alert id from the bell row', () => {
    const a = popFromFeedRow({ id: 9, type: 'price_alert', title: 'Alert: NVDA', message: 'NVDA crossed **above** 140',
      data: { symbol: 'nvda', direction: 'above', research_url: '/charts?sym=NVDA&alert=abc' } })
    expect(a).toMatchObject({ sym: 'NVDA', tone: 'up', alertId: 'abc', feedId: 9, href: '/charts?sym=NVDA&alert=abc', what: 'NVDA crossed above 140' })
  })
})

describe('the center alert', () => {
  const mount = () => render(<MemoryRouter><AlertPopHost /></MemoryRouter>)
  it('Test alert shows a small card with a sample label; Dismiss closes it', () => {
    mount()
    act(() => popSampleAlert())
    const card = screen.getByTestId('alert-pop')
    expect(card.textContent).toMatch(/sample/)
    expect(screen.getByRole('button', { name: 'Open chart' })).toBeTruthy()
    expect(playSound).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByTestId('alert-pop')).toBeNull()
  })
  it('stacks: a second alert while one shows reads "1 more"', () => {
    mount()
    act(() => { popSampleAlert(); popSampleAlert() })
    expect(screen.getByText('1 more')).toBeTruthy()
  })
  it('ignores an event with no alert', () => {
    mount()
    act(() => { window.dispatchEvent(new CustomEvent(POP_EVENT, { detail: null })) })
    expect(screen.queryByTestId('alert-pop')).toBeNull()
  })
})
