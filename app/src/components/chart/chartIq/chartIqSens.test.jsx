// Chart IQ v6.13 sensitivity rails (owner 12/08: "5 different levels ... to show more stuff or less stuff for each of the
// features"): the level control (Off, 1-5) in the panel, the filter (a mark shows when its area's level reaches its
// `sens`), the per-level caps, persistence under the new key and the migration of the old on/off switches.
// SYNTHETIC payload only: the committed fixture (__fixtures__/syntheticV6.json, made-up sessions) with `sens` stamped here.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import FIX from './__fixtures__/syntheticV6.json'
import {
  AREAS, AREAS_KEY, SENS_KEY, SENS_DEFAULT, BUDGET, defaultAreas, loadAreas, saveAreas, levelOf, sensOf, levelCap, globalCapAt,
  selectMarks, focusMarks, visibleIds,
} from './chartIqPlan'
import ChartIqPanel, { LEVEL_WORDS, LEVEL_OPTIONS, DETAIL, detailOf } from './ChartIqPanel'

const clone = () => JSON.parse(JSON.stringify(FIX))
const ids = (sel) => sel.map((x) => x.m.id)
const at = (lv, extra = {}) => ({ ...Object.fromEntries(AREAS.map((a) => [a.id, 0])), ...extra, sr: lv })

/** A payload whose S/R area holds 14 levels: sens 1, 1, 2, 2, 3, 3, then four at 4 and four at 5 (budget sr 4). */
function srLadder() {
  const p = clone()
  const base = p.areas.sr[0]
  const sens = [1, 1, 2, 2, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5]
  p.areas.sr = sens.map((s, i) => ({ ...base, id: `sr:${90 + i}.00`, label: `S ${90 + i}.00`, price: 90 + i, priority: 90 - i, sens: s }))
  p.budget = { ...BUDGET, desktop: { ...BUDGET.desktop, sr: 6, global: 40 }, phone: { ...BUDGET.phone, sr: 2, global: 20 } }
  return p
}

beforeEach(() => window.localStorage.clear())
afterEach(() => { vi.restoreAllMocks(); window.localStorage.clear() })

describe('levels', () => {
  it('every area starts at the default level 3; a layers value reads as a level 0-5 (true = 3, false = off)', () => {
    expect(SENS_DEFAULT).toBe(3)
    expect(Object.values(defaultAreas())).toEqual([3, 3, 3, 3, 3, 3, 3, 3])
    expect([true, false, 0, 1, 5, 9, -2, 2.6, 'x', undefined].map((v) => levelOf({ sr: v }, 'sr'))).toEqual([3, 0, 0, 1, 5, 5, 0, 3, 0, 0])
    expect(sensOf({})).toBe(3)                        // an older payload's mark (no sens) is a default-level mark
    expect(sensOf({ sens: 5 })).toBe(5)
  })
})

describe('the filter: a mark shows when its area\'s level reaches its sens', () => {
  it('level N draws exactly the marks with sens <= N (within the cap), and more at each step', () => {
    const p = srLadder()
    const n = [1, 2, 3, 4, 5].map((lv) => ids(selectMarks(p, at(lv))).length)
    expect(n).toEqual([2, 4, 6, 9, 14])                // the cap grows with the ladder above the default level
    for (let i = 1; i < n.length; i += 1) expect(n[i]).toBeGreaterThan(n[i - 1])
    expect(ids(selectMarks(p, at(1)))).toEqual(['sr:90.00', 'sr:91.00'])
    expect(ids(selectMarks(p, at(0)))).toEqual([])     // Off
    for (const m of selectMarks(p, at(2)).map((x) => x.m)) expect(m.sens).toBeLessThanOrEqual(2)
  })
  it('the default level is the pre-v6.13 read: a payload without sens draws the same at 3 as the old switch did at on', () => {
    const p = clone()                                  // no sens anywhere
    expect(ids(selectMarks(p, defaultAreas()))).toEqual(ids(selectMarks(p, Object.fromEntries(AREAS.map((a) => [a.id, true])))))
    // a mark without sens is a level-3 mark: gone at 2, back at 3
    expect(ids(selectMarks(p, { ...defaultAreas(), sr: 2 })).some((id) => id.startsWith('sr:'))).toBe(false)
    expect(ids(selectMarks(p, { ...defaultAreas(), sr: 3 })).some((id) => id.startsWith('sr:'))).toBe(true)
  })
  it('levels are per area: raising S/R leaves the other areas as they were', () => {
    const p = srLadder()
    const base = defaultAreas()
    const other = (sel) => ids(sel).filter((id) => !id.startsWith('sr:'))
    expect(other(selectMarks(p, { ...base, sr: 5 }))).toEqual(other(selectMarks(p, base)))
    expect(other(selectMarks(p, { ...base, sr: 1 }))).toEqual(other(selectMarks(p, base)))
  })
  it('the caps: the budget up to 3, the ladder above it; the phone gets half the growth; the global cap grows with them', () => {
    const p = srLadder()
    expect([1, 2, 3, 4, 5].map((lv) => levelCap(p.budget, 'sr', lv))).toEqual([6, 6, 6, 9, 14])
    expect([3, 4, 5].map((lv) => levelCap(p.budget, 'sr', lv, true))).toEqual([2, 4, 6])
    expect(globalCapAt(p.budget, at(5))).toBe(40 + 14 - 6)
    expect(globalCapAt(p.budget, at(3))).toBe(40)
    expect(ids(selectMarks(p, at(5), { phone: true })).length).toBe(6)
  })
  it('gaps: the key gaps at the low levels, the full set at the top; the Gaps view alone reads two levels higher (C13)', () => {
    const p = clone()
    const g = p.areas.gap[0]
    p.areas.gap = [{ ...g, sens: 1 }, { ...g, id: 'gap:2026-10-01', d0: '2026-10-01', sens: 4 }, { ...g, id: 'gap:2026-10-02', d0: '2026-10-02', sens: 5 }]
    const gaps = (areas) => ids(selectMarks(p, areas)).filter((id) => id.startsWith('gap:'))
    expect(gaps({ ...defaultAreas() })).toEqual(['gap:2026-11-10'])
    expect(gaps({ ...defaultAreas(), gap: 5 })).toHaveLength(3)
    const solo = (lv) => gaps({ ...Object.fromEntries(AREAS.map((a) => [a.id, 0])), gap: lv })
    expect(solo(3)).toHaveLength(3)                     // the Gaps view alone at the default: the full Deepvue set, as before
    expect(solo(1)).toEqual(['gap:2026-11-10'])
  })
  it('Focus reads the default level only (a sens 4-5 level never takes a Focus slot)', () => {
    const p = srLadder()
    const f = focusMarks(p, defaultAreas()).filter((m) => m.area === 'sr')
    for (const m of f) expect(m.sens).toBeLessThanOrEqual(3)
  })
})

describe('persistence and migration', () => {
  it('saves levels under the new key, and loads them back', () => {
    saveAreas({ ...defaultAreas(), sr: 5, cycle: 0, trend: true })
    expect(JSON.parse(window.localStorage.getItem(SENS_KEY))).toEqual({ sr: 5, trend: 3, pattern: 3, candle: 3, cycle: 0, gap: 3, ref: 3, concepts: 3 })
    expect(loadAreas()).toEqual({ sr: 5, trend: 3, pattern: 3, candle: 3, cycle: 0, gap: 3, ref: 3, concepts: 3 })
  })
  it('migrates the old on/off switches: off -> Off, on -> 3', () => {
    window.localStorage.setItem(AREAS_KEY, JSON.stringify({ sr: true, trend: false, pattern: true, candle: false, cycle: true, gap: false }))
    expect(loadAreas()).toEqual({ sr: 3, trend: 0, pattern: 3, candle: 0, cycle: 3, gap: 0, ref: 3, concepts: 3 })
  })
  it('the new key wins over the old one; a bad level falls back to the default for that area', () => {
    window.localStorage.setItem(AREAS_KEY, JSON.stringify({ sr: false }))
    window.localStorage.setItem(SENS_KEY, JSON.stringify({ sr: 4, trend: 9, pattern: 'x', candle: 1.5 }))
    expect(loadAreas()).toEqual({ sr: 4, trend: 3, pattern: 3, candle: 3, cycle: 3, gap: 3, ref: 3, concepts: 3 })
  })
  it('an unreadable new key falls back to the old switches', () => {
    window.localStorage.setItem(SENS_KEY, '{not json')
    window.localStorage.setItem(AREAS_KEY, JSON.stringify({ gap: false }))
    expect(loadAreas()).toMatchObject({ gap: 0, sr: 3 })
  })
})

describe('the level control', () => {
  it('Off and levels 1-5, as a dropdown (UCT Signature: no segmented control)', () => {
    expect(LEVEL_WORDS).toEqual(['Off', '1', '2', '3', '4', '5'])
    expect(LEVEL_OPTIONS.map((o) => [o.value, o.label])).toEqual(
      [[0, 'Off'], [1, 'Level 1'], [2, 'Level 2'], [3, 'Level 3'], [4, 'Level 4'], [5, 'Level 5']])
  })
  it('Detail names the shared level of the areas that are on, else Custom', () => {
    expect(DETAIL.map(([w, v]) => [w, v])).toEqual([['Clean', 1], ['Standard', 3], ['Detailed', 4], ['Everything', 5]])
    expect(detailOf(defaultAreas())).toBe(3)
    expect(detailOf({ ...defaultAreas(), candle: 0 })).toBe(3)              // an area that is off does not count
    expect(detailOf({ ...defaultAreas(), sr: 5 })).toBeNull()               // fine-tuned apart
    expect(detailOf(Object.fromEntries(AREAS.map((a) => [a.id, 2])))).toBeNull()   // level 2 is no Detail word
  })
  it('in the panel: Detail moves every area that is on to one level, leaves the off ones off, and persists', () => {
    const seen = []
    render(<ChartIqPanel data={FIX} layers={{ ...defaultAreas(), gap: 0 }} onLayer={(id, v) => seen.push([id, v])} onClose={() => {}} />)
    fireEvent.click(screen.getByTestId('chart-iq-strip'))
    fireEvent.click(screen.getByRole('button', { name: 'Detail: Standard' }))
    fireEvent.click(screen.getByRole('option', { name: 'Everything' }))
    expect(seen).toEqual(AREAS.filter((a) => a.id !== 'gap').map((a) => [a.id, 5]))
    const saved = loadAreas()
    expect(saved.gap).toBe(0)
    expect(AREAS.filter((a) => a.id !== 'gap').every((a) => saved[a.id] === 5)).toBe(true)
  })
  it('in the panel: turning an area back on uses the Detail level', () => {
    const seen = []
    const layers = { ...Object.fromEntries(AREAS.map((a) => [a.id, 4])), candle: 0 }
    render(<ChartIqPanel data={FIX} layers={layers} onLayer={(id, v) => seen.push([id, v])} onClose={() => {}} />)
    fireEvent.click(screen.getByTestId('chart-iq-strip'))
    expect(screen.getByRole('switch', { name: /Candlesticks/ }).getAttribute('aria-checked')).toBe('false')
    fireEvent.click(screen.getByRole('switch', { name: /Candlesticks/ }))
    expect(seen).toEqual([['candle', 4]])
  })
  it('in the panel: a pick goes to the host as a level and persists; the marks on screen follow the level', () => {
    const seen = []
    const p = srLadder()
    const { rerender } = render(<ChartIqPanel data={p} layers={defaultAreas()} onLayer={(id, v) => seen.push([id, v])} onClose={() => {}} />)
    fireEvent.click(screen.getByTestId('chart-iq-strip'))
    expect(screen.queryByTestId('chart-iq-levels-hint')).toBeNull()                 // Fine-tune is folded by default
    fireEvent.click(screen.getByTestId('chart-iq-finetune'))
    expect(screen.getByTestId('chart-iq-levels-hint').textContent).toMatch(/1 shows only the strongest/)
    fireEvent.click(screen.getByRole('button', { name: 'Support & resistance: Level 3' }))
    fireEvent.click(screen.getByRole('option', { name: 'Level 5' }))
    expect(seen).toEqual([['sr', 5]])
    expect(loadAreas().sr).toBe(5)
    rerender(<ChartIqPanel data={p} layers={{ ...defaultAreas(), sr: 5 }} onLayer={() => {}} onClose={() => {}} />)
    expect(document.querySelector('[data-testid="chart-iq-area"][data-area="sr"]').getAttribute('data-level')).toBe('5')
    expect(visibleIds(p, { ...defaultAreas(), sr: 5 }).filter((id) => id.startsWith('sr:')).length)
      .toBeGreaterThan(visibleIds(p, defaultAreas()).filter((id) => id.startsWith('sr:')).length)
  })
})
