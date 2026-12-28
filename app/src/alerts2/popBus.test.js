// app/src/alerts2/popBus.test.js — a notification row becomes a center alert: the note the server added to the
// sentence ("… · from the base") is shown on its own line, and the alert's template rides along.
import { describe, it, expect } from 'vitest'
import { popFromFeedRow, openBell, OPEN_BELL_EVENT } from './popBus'

describe('popFromFeedRow', () => {
  it('takes the note off the sentence and keeps the template and alert id', () => {
    const p = popFromFeedRow({ id: 7, type: 'price_alert', title: 'Alert: NVDA 141', message: 'NVDA crossed above 140 (now 141) · from the base',
      data: { symbol: 'NVDA', direction: 'above', note: 'from the base', template_id: 'swing', research_url: '/charts?sym=NVDA&alert=a9' } })
    expect(p.what).toBe('NVDA crossed above 140 (now 141)')
    expect(p.note).toBe('from the base')
    expect(p.templateId).toBe('swing')
    expect(p.alertId).toBe('a9')
  })
  it('a row with no note is unchanged', () => {
    const p = popFromFeedRow({ id: 8, type: 'price_alert', title: 't', message: 'AAPL dropped below 180 (now 179)', data: { symbol: 'AAPL' } })
    expect(p.what).toBe('AAPL dropped below 180 (now 179)')
    expect(p.note).toBe('')
    expect(p.templateId).toBe(null)
  })
})

describe('openBell', () => {
  it('reports whether a bell took it', () => {
    expect(openBell('inbox')).toBe(false)
    const on = (e) => { e.detail.claimed = true }
    window.addEventListener(OPEN_BELL_EVENT, on)
    expect(openBell('inbox')).toBe(true)
    window.removeEventListener(OPEN_BELL_EVENT, on)
  })
})
