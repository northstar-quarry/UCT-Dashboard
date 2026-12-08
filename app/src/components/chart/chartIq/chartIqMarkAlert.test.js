// The alert path from a Chart IQ mark (roadmap item 8) and the per-mark "This is wrong" body (item 9). Pure: no DOM, no fetch.
// ⛔ The geometry must be the drawing-alert path's own answer (anchorsForDrawing), and frozen: never a drawing_id.
import { describe, it, expect } from 'vitest'
import { alertTargets, alertBody, levelNow, markFacts, wrongBody, findMark, shortDay } from './chartIqMarkAlert'
import { anchorsForDrawing } from '../drawingAlertAnchors'

const level = { id: 'sr:104.00', area: 'sr', kind: 'level', price: 104, dots: [{}, {}, {}] }
const pivot = { id: 'pattern:p', area: 'pattern', kind: 'pivot', price: 110, buyZone: [110, 115.5] }
const zone = { id: 'sr:112.00', area: 'sr', kind: 'zone', lo: 112, hi: 113.5, dots: [] }
const gap = { id: 'gap:1', area: 'gap', kind: 'gap', lo: 105, hi: 106.2, t0: '2026-11-10', state: 'untagged' }
const trend = { id: 'trend:1', area: 'trend', kind: 'line', broken: false, end: null,
  pts: [{ t: '2026-09-03', p: 90 }, { t: '2026-10-13', p: 98.4 }], touches: ['2026-09-03', '2026-09-24', '2026-10-13'] }
const L = (m) => ({ group: 'line', m })
const B = (m) => ({ group: 'band', m })
const noon = (y, mo, d) => Date.UTC(y, mo - 1, d, 16) / 1000

describe('alertTargets: only levels, zone and gap edges, the pivot and an unbroken running trend line', () => {
  it('a level and the pivot: one flat target each', () => {
    expect(alertTargets(L(level)).map((t) => t.drawing)).toEqual([{ type: 'horizontal', points: [{ price: 104 }] }])
    expect(alertTargets(L(pivot)).map((t) => t.label)).toEqual(['Set alert at the pivot 110.00'])
  })
  it('a zone and a gap: both edges', () => {
    expect(alertTargets(B(zone)).map((t) => t.drawing.points[0].price)).toEqual([113.5, 112])
    expect(alertTargets(B(gap)).map((t) => t.key)).toEqual(['top', 'bottom'])
  })
  it('a trend line: one sloped target on its last two points', () => {
    const [t] = alertTargets(L(trend))
    expect(t.drawing).toEqual({ type: 'trendline', points: [{ time: '2026-09-03', price: 90 }, { time: '2026-10-13', price: 98.4 }] })
  })
  it('none for a broken or ended trend line, a channel, a pattern drawing, a glyph or the ribbon', () => {
    expect(alertTargets(L({ ...trend, broken: true }))).toEqual([])
    expect(alertTargets(L({ ...trend, end: '2026-11-01' }))).toEqual([])
    expect(alertTargets(L({ ...trend, kind: 'channel', pts2: trend.pts }))).toEqual([])
    expect(alertTargets({ group: 'shape', m: { id: 's', kind: 'box' } })).toEqual([])
    expect(alertTargets({ group: 'marker', m: { id: 'c', kind: 'candle', t: '2026-11-20' } })).toEqual([])
    expect(alertTargets({ group: 'ribbon', m: { id: 'r' } })).toEqual([])
    expect(alertTargets(null)).toEqual([])
  })
})

describe('alertBody: the drawing-alert geometry, frozen, with the side from the last close', () => {
  it('a flat level is the drawing path\'s own line body; above the close fires on a cross above, below on a cross below', () => {
    const [t] = alertTargets(L(level))
    expect(alertBody(t, { sym: 'test', lastClose: 100 })).toEqual({ sym: 'TEST', direction: 'above', alert_type: 'line', target_price: 104 })
    expect(alertBody(t, { sym: 'TEST', lastClose: 107.7 }).direction).toBe('below')
    expect(alertBody(t, { sym: 'TEST' }).direction).toBe('above')          // no close: a level is reached from below
  })
  it('a trend line is EXACTLY anchorsForDrawing of the same two points (one authority), anchored at noon ET', () => {
    const [t] = alertTargets(L(trend))
    const body = alertBody(t, { sym: 'TEST', lastClose: 107.7, lastT: '2026-11-23' })
    const { sym, direction, ...geom } = body
    expect(geom).toEqual(anchorsForDrawing(t.drawing, { tf: 'D', etOffset: 0 }))
    expect(geom).toMatchObject({ alert_type: 'trendline', anchor_t1: noon(2026, 9, 3), anchor_p1: 90, anchor_t2: noon(2026, 10, 13), anchor_p2: 98.4 })
    expect(sym).toBe('TEST')
    expect(direction).toBe('below')
  })
  it('never binds to the mark: no drawing_id, so a refit cannot move the alert', () => {
    for (const ref of [L(level), L(pivot), B(zone), B(gap), L(trend)]) {
      for (const t of alertTargets(ref)) expect(alertBody(t, { sym: 'TEST', lastClose: 100, lastT: '2026-11-23' })).not.toHaveProperty('drawing_id')
    }
  })
  it('levelNow reads the frozen line on the last session; a flat level is its price', () => {
    const geom = anchorsForDrawing(alertTargets(L(trend))[0].drawing, { tf: 'D' })
    expect(levelNow(geom, '2026-10-13')).toBeCloseTo(98.4, 6)
    expect(levelNow(geom, '2026-11-22')).toBeCloseTo(90 + 8.4 * 80 / 40, 6)
    expect(levelNow({ alert_type: 'line', target_price: 104 }, '2026-11-23')).toBe(104)
  })
  it('no symbol or no geometry: no body', () => {
    expect(alertBody(alertTargets(L(level))[0], { sym: '' })).toBeNull()
    expect(alertBody({ key: 'x', drawing: { type: 'circle', points: [] } }, { sym: 'TEST' })).toBeNull()
  })
})

describe('markFacts and findMark', () => {
  it('numbers the chart already draws, no odds', () => {
    expect(markFacts(L(level))).toEqual([{ k: 'Price', v: '104.00' }, { k: 'Tests', v: '3' }])
    expect(markFacts(L(pivot))).toEqual([{ k: 'Price', v: '110.00' }, { k: 'Buy zone', v: '110.00-115.50' }])
    expect(markFacts(B(gap)).map((r) => r.k)).toEqual(['Gap', 'Gap day', 'State'])
    expect(markFacts(L(trend))).toEqual([{ k: 'From', v: '90.00 (Sep 3)' }, { k: 'To', v: '98.40 (Oct 13)' }, { k: 'Touches', v: '3' }])
    expect(shortDay('2026-11-23')).toBe('Nov 23')
  })
  it('findMark looks the id up across the plan\'s groups', () => {
    const plan = { lines: [level], bands: [gap], shapes: [], markers: [{ id: 'c' }], ribbon: [] }
    expect(findMark(plan, 'gap:1')).toEqual({ group: 'band', m: gap })
    expect(findMark(plan, 'c').group).toBe('marker')
    expect(findMark(plan, 'nope')).toBeNull()
  })
})

describe('wrongBody: per-mark "This is wrong" without throwing away what the member said', () => {
  const src = { ticker: 'TEST', asof: '2026-11-23', version: 'v6.11', mine: null }
  it('names the mark and the optional reason; a fresh chart votes Partly', () => {
    expect(wrongBody('sr:104.00', 'level', src)).toEqual({ asof: '2026-11-23', vote: 'partly', note: 'Wrong mark sr:104.00: wrong level',
      version: 'v6.11', mark_ids: ['sr:104.00'] })
    expect(wrongBody('sr:104.00', '', src).note).toBe('Wrong mark sr:104.00')
  })
  it('keeps the member\'s note and a No stays No; the same line is not appended twice', () => {
    const b = wrongBody('gap:1', 'missing', { ...src, mine: { vote: 'noise', note: 'levels too busy' } })
    expect(b.vote).toBe('noise')
    expect(b.note).toBe('levels too busy\nWrong mark gap:1: missing something')
    expect(wrongBody('gap:1', 'missing', { ...src, mine: { vote: 'useful', note: b.note } }).note).toBe(b.note)
  })
  it('no as-of day or no mark: nothing to post', () => {
    expect(wrongBody('x', '', { ...src, asof: '' })).toBeNull()
    expect(wrongBody('', '', src)).toBeNull()
  })
})
