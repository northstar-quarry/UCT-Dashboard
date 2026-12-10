// Chart IQ r19 B2 (engine v6.19): holding the stock + state over time. Health marks (cycle area, detail.kind 'health') are
// their own glyph and never paint the cycle ribbon; the pivot card carries the pattern's dated life; an S/R card says when a
// level was last touched; the legend names every new mark and stays clean. SYNTHETIC payloads only.
import { describe, it, expect } from 'vitest'
import FIX from './__fixtures__/syntheticV6.json'
import { KEY } from './ChartIqPanel'
import { buildPlan, defaultAreas, isHealth, styleOf, STYLE } from './chartIqPlan'
import { agoWords, lifeWords, markFacts } from './chartIqMarkAlert'

const barTimes = FIX.bars.map((b) => b.t)
const day = FIX.bars[FIX.bars.length - 5].t
const HEALTH = {
  id: `cycle:${day}:health:down`, area: 'cycle', type: 'marker', role: 'bear', label: 'Largest down day', tag: false,
  priority: 70, status: 'confirmed', yields_to: [], d0: day, at: 'high', price: FIX.bars[FIX.bars.length - 5].h, sens: 3,
  hover: { title: 'Largest down day 11/17', text: 'Largest down day since the 10/6 breakout: -6.2% on 1.8x the 50-day volume.' },
  detail: { kind: 'health', fam: 'down', live: true },
}
const WITH = { ...FIX, areas: { ...FIX.areas, cycle: [...FIX.areas.cycle, HEALTH] } }

describe('health marks', () => {
  it('are recognised by detail.kind and drawn as a hollow bear diamond, never a cycle dot', () => {
    expect(isHealth(HEALTH)).toBe(true)
    expect(isHealth(FIX.areas.cycle[0])).toBe(false)
    expect(isHealth({ ...HEALTH, area: 'pattern' })).toBe(false)
    const st = styleOf(HEALTH)
    expect(st.glyph).toBe('diamond')
    expect(st.hollow).toBe(true)
    expect(st.color).toBe(STYLE.cycle.bear)
    expect(styleOf(FIX.areas.cycle[0]).glyph).toBe('dot')
  })
  it('are drawn as a marker over the bar and never colour the cycle ribbon', () => {
    const plan = buildPlan(WITH, barTimes, defaultAreas())
    const mk = plan.markers.find((x) => x.id === HEALTH.id)
    expect(mk).toBeTruthy()
    expect(mk.at).toBe('high')
    expect(mk.glyph).toBe('diamond')
    expect(plan.ribbon.some((r) => r.id === HEALTH.id)).toBe(false)
    // the ribbon is the same with and without the health mark
    const base = buildPlan(FIX, barTimes, defaultAreas())
    expect(plan.ribbon.map((r) => [r.id, r.t0, r.t1])).toEqual(base.ribbon.map((r) => [r.id, r.t0, r.t1]))
  })
  it('respect the level: a level-5 health mark is not drawn at the default level', () => {
    const hidden = { ...WITH, areas: { ...WITH.areas, cycle: [...FIX.areas.cycle, { ...HEALTH, sens: 5 }] } }
    const plan = buildPlan(hidden, barTimes, defaultAreas())
    expect(plan.markers.some((x) => x.id === HEALTH.id)).toBe(false)
  })
})

describe('the pivot life and the S/R last touch on the card', () => {
  const LIFE = { stage: 'extended', since: '2026-12-03', path: [
    { stage: 'forming', d: '2026-10-01' }, { stage: 'triggered', d: '2026-11-24' }, { stage: 'working', d: '2026-11-26' },
    { stage: 'extended', d: '2026-12-03' }] }
  it('says each step with its day, in order', () => {
    expect(lifeWords(LIFE)).toBe('forming Oct 1 → triggered Nov 24 → working Nov 26 → extended Dec 3')
    expect(lifeWords({ path: [{ stage: 'triggered', d: '2026-11-24' }, { stage: 'extended', d: null }] })).toBe('triggered Nov 24 → extended')
    expect(lifeWords({ path: [{ stage: 'bogus', d: '2026-11-24' }] })).toBe('')
    expect(lifeWords(null)).toBe('')
  })
  it('puts Life on the pivot card after its state', () => {
    const rows = markFacts({ group: 'line', m: { kind: 'pivot', price: 100, buyZone: [100, 105],
      pivotState: { state: 'extended', since: '2026-12-03' }, life: LIFE } })
    expect(rows.map((r) => r.k)).toEqual(['Price', 'Buy zone', 'State', 'Life'])
  })
  it('says when a level was last touched, in sessions', () => {
    expect(agoWords(41)).toBe('41 sessions ago')
    expect(agoWords(1)).toBe('1 session ago')
    expect(agoWords(0)).toBe('today')
    expect(agoWords(null)).toBe('')
    const rows = markFacts({ group: 'line', m: { kind: 'level', price: 50, dots: [1, 2, 3], lastAgo: 41 } })
    expect(rows).toEqual([{ k: 'Price', v: '50.00' }, { k: 'Tests', v: '3' }, { k: 'Last touch', v: '41 sessions ago' }])
    const zone = markFacts({ group: 'band', m: { kind: 'zone', lo: 49, hi: 51, dots: [1, 2], lastAgo: 3 } })
    expect(zone.map((r) => r.k)).toEqual(['Zone', 'Tests', 'Last touch'])
  })
  it('carries the engine life and last touch into the plan', () => {
    const piv = FIX.areas.pattern.find((m) => m.type === 'pivot')
    const sr = FIX.areas.sr.find((m) => m.type === 'level')
    const p = { ...FIX, areas: { ...FIX.areas,
      pattern: FIX.areas.pattern.map((m) => (m === piv ? { ...m, detail: { ...(m.detail || {}), life: LIFE } } : m)),
      sr: FIX.areas.sr.map((m) => (m === sr ? { ...m, detail: { ...(m.detail || {}), last_ago: 7 } } : m)) } }
    const plan = buildPlan(p, barTimes, defaultAreas())
    if (piv) expect(plan.lines.find((l) => l.id === piv.id).life).toBe(LIFE)
    if (sr) expect(plan.lines.find((l) => l.id === sr.id).lastAgo).toBe(7)
  })
})

describe('the legend', () => {
  it('names every new mark', () => {
    const text = KEY.join(' ')
    for (const w of ['50-day break', '10-week break', 'Climax run', 'Largest down day', 'Far over 200-day',
      'Late-stage base', 'Life', 'actionable', 'expired', 'last touched']) expect(text).toContain(w)
  })
  it('never gives advice', () => {
    const text = KEY.join(' ')
    expect(text).not.toMatch(/\bsell\b|\bexit\b|\bEPs?\b|episodic|odds|win ?rate|probabilit|\bstop\b|target|score/i)
  })
})
