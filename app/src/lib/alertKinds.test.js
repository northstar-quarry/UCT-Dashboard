// Lane R1 (2026-12-22): the one model of a price alert's options, read by the phone sheet and the desktop surfaces.
import { describe, it, expect } from 'vitest'
import {
  alertState, expiryFor, levelOk, moveText, newAlertBody, optionTags, EXPIRY_CHOICES, KIND_CHOICES, REPEAT_CHOICES,
} from './alertKinds'
import { EXPIRY_CHOICES as SHEET_CHOICES, expiryFor as sheetExpiryFor } from '../pages/charts/mobile/alertSheetModel'

const NOW = new Date('2026-12-22T15:00:00Z')

describe('alertKinds', () => {
  it('the phone sheet and the desktop read ONE list of choices, in the same words', () => {
    expect(SHEET_CHOICES).toBe(EXPIRY_CHOICES)
    expect(sheetExpiryFor).toBe(expiryFor)
    expect(KIND_CHOICES.map(([, l]) => l)).toEqual(['Price', '% move today'])
    expect(REPEAT_CHOICES.map(([, l]) => l)).toEqual(['Once', 'Every time'])
    expect(EXPIRY_CHOICES.map(([, l]) => l)).toEqual(['Never expires', 'Ends today', 'Ends in 1 week', 'Ends in 1 month'])
  })

  it('alertState: armed, fired, and expired (an armed row past its expiry is expired already)', () => {
    expect(alertState({ is_active: 1 }, NOW)).toBe('armed')
    expect(alertState({ is_active: 1, expires_at: '2026-12-23T00:00:00Z' }, NOW)).toBe('armed')
    expect(alertState({ is_active: 1, expires_at: '2026-12-22T14:00:00Z' }, NOW)).toBe('expired')
    expect(alertState({ is_active: 0, expires_at: '2026-12-22T14:00:00Z' }, NOW)).toBe('expired')
    expect(alertState({ is_active: 0, triggered_at: '2026-12-22T13:00:00Z', expires_at: '2026-12-22T14:00:00Z' }, NOW)).toBe('fired')
    expect(alertState({ is_active: 0 }, NOW)).toBe('fired')
    expect(alertState(null)).toBeNull()
  })

  it('newAlertBody: a plain alert is the old three keys; each option adds only its own', () => {
    expect(newAlertBody({ sym: 'NVDA', value: '189', direction: 'above' }, NOW))
      .toEqual({ sym: 'NVDA', target_price: 189, direction: 'above' })
    const full = newAlertBody({ sym: 'NVDA', kind: 'pct_move', value: '5', direction: 'below', repeat: true, expiry: 'week' }, NOW)
    expect(full).toEqual({
      sym: 'NVDA', target_price: 5, direction: 'below', alert_type: 'pct_move', repeat: true,
      expires_at: expiryFor('week', NOW),
    })
  })

  it('levelOk: a positive level; a move percent above 0, below 100 for a drop', () => {
    expect(levelOk('price', '189.5', 'above')).toBe(true)
    expect(levelOk('price', '0', 'above')).toBe(false)
    expect(levelOk('price', 'x', 'above')).toBe(false)
    expect(levelOk('pct_move', '100', 'above')).toBe(true)
    expect(levelOk('pct_move', '100', 'below')).toBe(false)
    expect(levelOk('pct_move', '150', 'above')).toBe(false)
  })

  it('the words: tags and a move', () => {
    expect(optionTags({ repeat: 1, expires_at: '2026-12-29T12:00:00Z' })).toBe(' · every time · until Dec 29')
    expect(optionTags({})).toBe('')
    expect(moveText({ target_price: 5, direction: 'above' })).toBe('+5% on the day')
    expect(moveText({ target_price: 2.5, direction: 'below' })).toBe('−2.5% on the day')
  })
})
