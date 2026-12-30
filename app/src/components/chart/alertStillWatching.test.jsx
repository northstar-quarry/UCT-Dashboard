// An alert whose indicator was taken off the chart is still running, and both alert lists say so as plain text
// (member-experience audit 2026-12-21, item 17). Red on these lists means an alert that can NEVER fire.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const H = vi.hoisted(() => ({ catalog: { catalog: [], isLoading: false, error: null }, alerts: [] }))
vi.mock('../../hooks/useIndicatorAlerts', () => ({
  useIndicatorAlerts: () => ({ alerts: H.alerts, isLoading: false, refresh: () => {} }),
  useIndicatorAlertCatalog: () => H.catalog,
  createIndicatorAlert: () => Promise.resolve({ ok: true, id: 1 }),
  deleteIndicatorAlert: () => {},
  toggleIndicatorAlert: () => {},
  fetchCurrentValue: () => Promise.resolve(null),
}))

import IndicatorAlertPopover from './IndicatorAlertPopover'
import popoverStyles from './IndicatorAlertPopover.module.css'
import managerStyles from './IndicatorAlertManager.module.css'
import { stillWatchingWords } from './alertStillWatching'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const css = (name) => fs.readFileSync(path.join(HERE, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
/** The declarations of one class's own rule (`.name { ... }`), or null when the file has no such rule. */
function ruleOf(sheet, name) {
  const m = new RegExp(`(^|\\n)\\.${name}\\s*\\{([^}]*)\\}`).exec(sheet)
  return m ? m[2] : null
}

const RSI = [{ indicator: 'rsi', label: 'RSI', conditions: [{ value: 'above', label: 'Above threshold', needs_threshold: true }], default_threshold: 70 }]
const row = (over = {}) => ({ id: 1, sym: 'AAPL', indicator: 'rsi', condition: 'above', threshold: 70, tf: 'D', active: true,
  trigger_count: 0, created_at: 1, instance_label: 'RSI(7)', instance_missing: false, last_value: null, triggered_at: null,
  state: 'armed', state_detail: null, scope: null, ...over })

beforeEach(() => { H.catalog = { catalog: RSI, isLoading: false, error: null }; H.alerts = [] })
afterEach(cleanup)

describe('the sentence', () => {
  it('leads with what is true of the alert, then says what happened to the indicator', () => {
    expect(stillWatchingWords('RSI(7)')).toBe('Still watching RSI(7). The indicator it was set from was removed from the chart, and the alert runs without it.')
    expect(stillWatchingWords()).toBe('Still watching. The indicator it was set from was removed from the chart, and the alert runs without it.')
  })

  it.each([[null], [undefined], [''], ['   '], [7], [{}]])('a label that is not a name (%s) is left out, never printed', (label) => {
    expect(stillWatchingWords(label)).toBe(stillWatchingWords())
  })

  it('does not read as a fault', () => {
    expect(stillWatchingWords('RSI(7)')).not.toMatch(/cannot|can.t|no longer evaluated|error|broken|—/i)
  })
})

describe('the alert form on a chart', () => {
  it('an alert whose indicator was removed says it is still watching, as plain text', async () => {
    H.alerts = [row({ instance_missing: true })]
    render(<IndicatorAlertPopover sym="AAPL" onClose={() => {}} />)
    const line = await screen.findByTestId('alert-still-watching')
    expect(line.textContent).toBe(stillWatchingWords('RSI(7)'))
    expect(line.className).toBe(popoverStyles.stillWatching)
    expect(line.className).not.toContain(popoverStyles.cannotFire)
    // and it is not what the guide points at for "why can't this alert fire": this one fires
    expect(document.querySelector('[data-guide="alert.cannotFire"]')).toBeNull()
    expect(screen.queryByText(/no longer evaluated/)).toBeNull()
  })

  it('CONTROL an alert that really cannot fire keeps its red line and its guide target', async () => {
    H.alerts = [row({ indicator: 'retired_thing', instance_label: 'Retired' })]
    render(<IndicatorAlertPopover sym="AAPL" onClose={() => {}} />)
    const dead = await screen.findByText(/no longer evaluated/)
    expect(dead.className).toBe(popoverStyles.cannotFire)
    expect(dead.getAttribute('data-guide')).toBe('alert.cannotFire')
    expect(screen.queryByTestId('alert-still-watching')).toBeNull()
  })

  it('CONTROL an alert whose indicator is on the chart says neither', async () => {
    H.alerts = [row()]
    render(<IndicatorAlertPopover sym="AAPL" onClose={() => {}} />)
    await screen.findByText(/RSI\(7\)/)
    expect(screen.queryByTestId('alert-still-watching')).toBeNull()
    expect(screen.queryByText(/no longer evaluated/)).toBeNull()
  })
})

describe('the two style sheets', () => {
  it.each([['IndicatorAlertPopover.module.css'], ['IndicatorAlertManager.module.css']])('%s: the line has no colour of its own and wraps; red stays the cannot-fire line', (file) => {
    const sheet = css(file)
    const still = ruleOf(sheet, 'stillWatching')
    expect(still).not.toBeNull()
    expect(still).not.toMatch(/(^|[;\s])(color|background)\s*:/)
    expect(still).toMatch(/white-space:\s*normal/)
    // the red of a failure: the pop-over's on the chart menus' panel (styles/signature.css), the manager's on the page
    expect(ruleOf(sheet, 'cannotFire')).toMatch(/color:\s*var\(--(loss|signature-down)\b/)
    // CONTROL the reader can tell a coloured rule
    expect(ruleOf('\n.stillWatching { color: var(--loss, #f55); }', 'stillWatching')).toMatch(/(^|[;\s])(color|background)\s*:/)
  })

  it('the two class names are real in both modules (a missing class is undefined, and would style nothing)', () => {
    for (const s of [popoverStyles, managerStyles]) {
      expect(typeof s.stillWatching).toBe('string')
      expect(s.stillWatching).not.toBe('')
      expect(s.stillWatching).not.toBe(s.cannotFire)
    }
  })
})
