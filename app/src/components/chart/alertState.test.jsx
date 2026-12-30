// app/src/components/chart/alertState.test.jsx — what a member reads under an alert that is not firing
// (UX audit 2026-12-27, finding 2). The sweep's sentence is shown as it is when it is in plain words; a sentence
// carrying engine text is kept from a member, who reads one of two fixed lines; an admin still reads the server's own
// text, whole. The sentences below are the service's own shapes (api/services/indicator_alert_service.py `diagnose`,
// alert_user_series.py `withheld_alert_detail`, pine_runtime_client.py guards), not invented ones.
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AuthContext } from '../../context/AuthContext'
import AlertStateLine, { FAULT_NOT_FIRING, FAULT_PAUSED, PLAIN_DETAIL_MAX, isEngineText, memberFaultLine } from './alertState'

// what the audit photographed under a member's alert
const MISMATCH = 'Withheld: runtime:server-engine-mismatch — the server engine is not the one this indicator was saved with '
  + '(a deploy is in progress), so nothing is computed) [gate:server-run]. This alert resumes when the value is computable.'
const ENGINE = [
  MISMATCH,
  'runtime:server-unavailable',
  'ZoneInfoNotFoundError: No time zone found with key America/New_York',
  'u_88083e00787b.value has no value on the bars stored for this timeframe yet — not enough history',
  'this formula repaints on the forming bar, so an alert on it could fire and un-fire [gate:repaint]',
  'RS Rating has no stored rating for NVDA on 2026-12-24 — the nightly rs_rating_history table holds no row for that session',
  'Withheld: ta.valuewhen at line 12 — skipped on bar 40. This alert resumes when the value is computable.',
]
const PLAIN = [
  'No stored bars for AMD on 1h.',
  'no stored bars for AAPL on D',
  'No stored bars for this timeframe.',
  'no bars are stored for this symbol and timeframe yet, so nothing can be computed',
  'RSI on SPY: the benchmark is the symbol itself',
]

const line = (alert, user) => {
  const view = render(
    <AuthContext.Provider value={{ user }}><AlertStateLine alert={alert} className="x" /></AuthContext.Provider>)
  return { view, el: screen.queryByTestId('alert-state-detail') }
}
const fault = (state_detail, state = 'needs_attention') => ({ id: 1, state, state_detail })
const MEMBER = { id: 7, role: 'member' }
const ADMIN = { id: 1, role: 'admin' }

describe('what counts as engine text', () => {
  it.each(ENGINE)('engine text, kept from a member: %s', (detail) => {
    expect(isEngineText(detail)).toBe(true)
    expect([FAULT_PAUSED, FAULT_NOT_FIRING]).toContain(memberFaultLine(detail))
  })
  it.each(PLAIN)('plain words, shown as the sweep wrote them: %s', (detail) => {
    expect(isEngineText(detail)).toBe(false)
    expect(memberFaultLine(detail)).toBe(detail)
  })
  it('an operator-length account is not a line under a row', () => {
    const long = 'The newest closed bar never has a number on it. '.repeat(4).trim()
    expect(long.length).toBeGreaterThan(PLAIN_DETAIL_MAX)
    expect(memberFaultLine(long)).toBe(FAULT_NOT_FIRING)
  })
  it('the server said it resumes: the member reads "paused"; any other engine text: "not firing"', () => {
    expect(memberFaultLine(MISMATCH)).toBe(FAULT_PAUSED)
    expect(memberFaultLine('runtime:server-unavailable')).toBe(FAULT_PAUSED)
    expect(memberFaultLine(ENGINE[6])).toBe(FAULT_PAUSED)
    expect(memberFaultLine(ENGINE[2])).toBe(FAULT_NOT_FIRING)
    expect(memberFaultLine(ENGINE[4])).toBe(FAULT_NOT_FIRING)
    expect(memberFaultLine(null)).toBe(FAULT_NOT_FIRING)
    expect(memberFaultLine('   ')).toBe(FAULT_NOT_FIRING)
  })
  it('the two fixed lines are plain words themselves', () => {
    for (const s of [FAULT_PAUSED, FAULT_NOT_FIRING]) expect(isEngineText(s)).toBe(false)
  })
})

describe('AlertStateLine', () => {
  it('a member never reads engine text: no code, no gate, no id', () => {
    const { el } = line(fault(MISMATCH), MEMBER)
    expect(el.textContent).toBe(FAULT_PAUSED)
    expect(el.textContent).not.toMatch(/runtime:|gate:|Withheld|u_[0-9a-f]{12}/)
    expect(screen.queryByTestId('alert-state-raw')).toBeNull()
    expect(el.getAttribute('data-state')).toBe('needs_attention')
  })
  it('signed out, or with no provider at all, it reads as a member does', () => {
    render(<AlertStateLine alert={fault(ENGINE[2], 'error')} />)
    expect(screen.getByTestId('alert-state-detail').textContent).toBe(FAULT_NOT_FIRING)
  })
  it('an admin reads the same line AND the server text, whole', () => {
    const { el } = line(fault(MISMATCH), ADMIN)
    expect(el.firstChild.textContent).toBe(FAULT_PAUSED)
    expect(screen.getByTestId('alert-state-raw').textContent).toBe(MISMATCH)
  })
  it('a plain sentence is shown once, to a member and to an admin alike', () => {
    for (const user of [MEMBER, ADMIN]) {
      const { view, el } = line(fault(PLAIN[0], 'error'), user)
      expect(el.textContent).toBe(PLAIN[0])
      expect(screen.queryByTestId('alert-state-raw')).toBeNull()
      view.unmount()
    }
  })
  it('a fault with no recorded sentence is still told; the state name is for the admin only', () => {
    const member = line(fault(null), MEMBER)
    expect(member.el.textContent).toBe(FAULT_NOT_FIRING)
    expect(member.el.textContent).not.toMatch(/needs_attention/)
    member.view.unmount()
    line(fault(null), ADMIN)
    expect(screen.getByTestId('alert-state-raw').textContent).toBe('state: needs_attention')
  })
  it('CONTROL: a healthy row draws nothing, even when it carries a detail', () => {
    const { el } = line({ id: 2, state: 'snoozed', state_detail: 'snoozed for 60 min' }, ADMIN)
    expect(el).toBeNull()
  })
})
