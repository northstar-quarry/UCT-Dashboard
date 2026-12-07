/**
 * (owner 2026-12-05) A lower-is-better custom metric reads the other way (fewer stocks at their low is good news), a
 * day-range line says "since 9:35", and every universe's lines end at the 2-second tip. Synthetic values only.
 */
import { describe, it, expect, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { customDefOf, defaultColor, changeTone, changeToneOf, PANEL_BY_ID } from './intradayPanels'
import { meterRow } from './todayMeters'

const feeds = vi.hoisted(() => ({ value: {} }))
vi.mock('./useIntradaySession', () => ({ useUniverseFeeds: () => feeds.value }))
vi.mock('./useCustomMetrics', () => ({ useCustomPaths: () => [] }))
const { default: usePanelFeeds } = await import('./usePanelFeeds')

const m = (better, late) => ({ key: 'custom:0123456789ab', name: 'At low of day', measure: 'count', readback: 'x',
  better, late_start: late })

describe('which way is good', () => {
  it('a lower-is-better line falling is green and a gain; a rising one red and a loss', () => {
    const s = customDefOf(m('lower', true)).series[0]
    expect(defaultColor(s, 0, -5)).toBe('var(--br-up)')
    expect(defaultColor(s, 0, 5)).toBe('var(--br-down)')
    expect(changeTone(-5, changeToneOf(s))).toBe('gain')
    expect(changeTone(5, changeToneOf(s))).toBe('loss')
  })

  it('a higher-is-better metric is unchanged, and the late start is on the def', () => {
    const def = customDefOf(m('higher', false))
    expect(defaultColor(def.series[0], 0, -5)).toBe('var(--br-down)')
    expect(changeTone(5, changeToneOf(def.series[0]))).toBe('gain')
    expect(def.lateStart).toBeUndefined()
    expect(customDefOf(m('lower', true)).lateStart).toBe(true)
  })

  it('the meter row tones a falling lower-is-better reading as a gain', () => {
    const def = customDefOf(m('lower', true))
    PANEL_BY_ID[def.id] = def
    try {
      const row = meterRow({ id: def.id }, { now: 10, base: 20, change: -10, range: 10, baseIsPrior: false }, [])
      expect(row.tone).toBe('gain')
    } finally { delete PANEL_BY_ID[def.id] }
  })
})

describe('every universe ticks', () => {
  it("a universe's lines end at the tip; a universe the tip does not carry keeps its minute points", () => {
    feeds.value = {
      us: { ok: true, loaded: true, path: { advancing: [[100, 1], [160, 2]] }, prior: {} },
      nyse: { ok: true, loaded: true, path: { advancing: [[100, 1], [160, 2]] }, prior: {} },
    }
    const panels = [{ id: 'adv_dec', universe: 'us' }, { id: 'adv_dec', universe: 'nyse' }]
    const session = { date: '2026-12-07', live: true, path: { advancing: [[100, 5], [160, 6]] } }
    const tip = { ok: true, session_date: '2026-12-07', t: 175, row: { advancing: 7 }, custom: {},
      universes: { us: { advancing: 3 } } }
    const { result } = renderHook(() => usePanelFeeds(panels, session, [], true, tip))
    expect(result.current.sessionFor({ id: 'adv_dec', universe: 'us' }).path.advancing.at(-1)).toEqual([175, 3])
    expect(result.current.sessionFor({ id: 'adv_dec', universe: 'nyse' }).path.advancing.at(-1)).toEqual([160, 2])
    expect(result.current.sessionFor({ id: 'adv_dec' }).path.advancing.at(-1)).toEqual([175, 7])
  })

  it('a closed market draws the minute points only', () => {
    const { result } = renderHook(() => usePanelFeeds([{ id: 'adv_dec', universe: 'us' }],
      { date: '2026-12-07', live: true, path: {} }, [], false,
      { ok: true, session_date: '2026-12-07', t: 175, row: {}, custom: {}, universes: { us: { advancing: 3 } } }))
    expect(result.current.sessionFor({ id: 'adv_dec', universe: 'us' }).path.advancing.at(-1)).toEqual([160, 2])
  })
})
