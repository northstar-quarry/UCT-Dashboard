import { describe, it, expect } from 'vitest'
import {
  STUDY_PARAM, STUDY_IDS, parseStudy, studySessions, studyUrl, prepareRows,
} from './studies'
import { VIEW_COMPONENTS } from '../views/viewRegistry'

describe('study ids', () => {
  it('the param is `study`', () => {
    expect(STUDY_PARAM).toBe('study')
  })

  it('every study id is a Views registry style (so ?view= maps 1:1)', () => {
    for (const id of STUDY_IDS) expect(VIEW_COMPONENTS[id]).toBeTruthy()
  })

  it('parses canonical ids and aliases, case-insensitively; rejects the rest', () => {
    expect(parseStudy('rotation')).toBe('rotation')
    expect(parseStudy('Divergence')).toBe('divergence')
    expect(parseStudy('regime-clock')).toBe('clock')
    expect(parseStudy('heat_ribbon')).toBe('ribbon')
    expect(parseStudy('treemap')).toBeNull()
    expect(parseStudy('')).toBeNull()
    expect(parseStudy(null)).toBeNull()
  })
})

describe('study window', () => {
  it('converts calendar days to sessions; Max asks for the ceiling', () => {
    expect(studySessions('clock', 365)).toBe(252)
    expect(studySessions('divergence', null)).toBe(8000)
  })

  it('caps the heat ribbon at a year of sessions', () => {
    expect(studySessions('ribbon', 1825)).toBe(252)
    expect(studySessions('ribbon', null)).toBe(252)
    expect(studySessions('ribbon', 90)).toBe(63)
  })

  it('builds the monitor URL, with `end` for a custom window', () => {
    expect(studyUrl('clock', { calendarDays: 90 })).toBe('/api/breadth-monitor?days=63')
    expect(studyUrl('clock', { calendarDays: 90, end: '2026-06-30' }))
      .toBe('/api/breadth-monitor?days=63&end=2026-06-30')
  })
})

describe('prepareRows', () => {
  const stored = [
    { date: '2026-01-05', naaim: 40 },
    { date: '2026-01-07', naaim: null },
    { date: '2026-01-06', naaim: null },
  ]

  it('sorts newest-first and carries weekly surveys forward', () => {
    const rows = prepareRows(stored, null)
    expect(rows.map(r => r.date)).toEqual(['2026-01-07', '2026-01-06', '2026-01-05'])
    expect(rows.map(r => r.naaim)).toEqual([40, 40, 40])
  })

  it('puts a newer live row on top, never one at or before the newest stored session', () => {
    expect(prepareRows(stored, { date: '2026-01-08', _live: true })[0]._live).toBe(true)
    expect(prepareRows(stored, { date: '2026-01-07', _live: true })[0]._live).toBeUndefined()
  })

  it('does not mutate its input', () => {
    const copy = JSON.parse(JSON.stringify(stored))
    prepareRows(stored, null)
    expect(stored).toEqual(copy)
  })
})
