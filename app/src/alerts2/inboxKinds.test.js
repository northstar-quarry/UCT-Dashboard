import { describe, it, expect } from 'vitest'
import { INBOX_KINDS, inboxKindOf, cleanMuted, isMutedRow } from './inboxKinds'
import { normalizeSettings } from './alertSettings'

describe('Show in Inbox groups', () => {
  it('sorts the feed types members get into their groups', () => {
    expect(inboxKindOf({ type: 'price_alert' })).toBe('alerts')
    expect(inboxKindOf({ type: 'indicator_alert' })).toBe('alerts')
    expect(inboxKindOf({ sample: true, type: 'x' })).toBe('alerts')
    expect(inboxKindOf({ type: 'catalyst_alert' })).toBe('catalysts')
    expect(inboxKindOf({ type: 'catalyst_digest' })).toBe('catalysts')
    expect(inboxKindOf({ type: 'catalyst_mustknow' })).toBe('catalysts')
    expect(inboxKindOf({ type: 'morning_wire_published' })).toBe('morning_wire')
    expect(inboxKindOf({ type: 'uct20_change' })).toBe('uct20')
    expect(inboxKindOf({ type: 'regime_change' })).toBe('market')
    expect(inboxKindOf({ type: 'exposure_shift' })).toBe('market')
    expect(inboxKindOf({ type: 'something_new' })).toBe('other')
  })
  it('every group the sorter answers is offered as a choice', () => {
    const ids = INBOX_KINDS.map((k) => k.id)
    for (const t of ['price_alert', 'catalyst_alert', 'morning_wire_published', 'uct20_change', 'regime_change', 'zzz']) {
      expect(ids).toContain(inboxKindOf({ type: t }))
    }
  })
  it('keeps only known groups, once each, and the settings carry them', () => {
    expect(cleanMuted(['catalysts', 'catalysts', 'bogus', 3])).toEqual(['catalysts'])
    expect(cleanMuted('catalysts')).toEqual([])
    expect(normalizeSettings({ inboxMuted: ['morning_wire', 'nope'] }).inboxMuted).toEqual(['morning_wire'])
    expect(normalizeSettings({}).inboxMuted).toEqual([])
  })
  it('a muted group hides its rows and nothing else', () => {
    expect(isMutedRow(['catalysts'], { type: 'catalyst_alert' })).toBe(true)
    expect(isMutedRow(['catalysts'], { type: 'price_alert' })).toBe(false)
    expect(isMutedRow([], { type: 'catalyst_alert' })).toBe(false)
  })
})
