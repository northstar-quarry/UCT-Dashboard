// Chart IQ r19 B3 (engine v6.20): reference lines. The anchored VWAP is a curve in its own colours (never an MA's), drawn
// point by point and never projected; a weekly level is long-dashed, tagged "W R" / "W S"; an S/R tag says "· POC" / "· VP"
// for a volume shelf and "· W" for a weekly level it holds; the new switch migrates a member's saved levels; the plan card
// names the AVWAP reclaim; the legend names every new mark. SYNTHETIC payloads only.
import { describe, it, expect, afterEach } from 'vitest'
import FIX from './__fixtures__/syntheticV6.json'
import { KEY } from './ChartIqPanel'
import { AREAS, SENS_KEY, buildPlan, defaultAreas, loadAreas, planRows, saveAreas, styleOf, tagSuffix, STYLE } from './chartIqPlan'

afterEach(() => { window.localStorage.clear() })

const bars = FIX.bars
const barTimes = bars.map((b) => b.t)
const anchor = bars.length - 20
const AVWAP = {
  id: `ref:avwap:${bars[anchor].t}`, area: 'ref', type: 'line', role: 'support', label: 'AVWAP PEG', tag: false, priority: 90,
  status: 'active', yields_to: [], sens: 1,
  pts: bars.slice(anchor).map((b, i) => ({ d: b.t, p: Math.round((b.l + 0.1 * i) * 100) / 100 })),
  hover: { title: `AVWAP from the PEG of Nov 2`, text: 'Volume-weighted average price of every session since the PEG.' },
  detail: { kind: 'avwap', slot: 'event', anchor: 'peg', anchor_d: bars[anchor].t, now: 100 },
}
const LOW = { ...AVWAP, id: `ref:avwap:${bars[anchor + 3].t}`, label: 'AVWAP base low', priority: 80, sens: 2,
  pts: AVWAP.pts.slice(3), detail: { ...AVWAP.detail, slot: 'anchor', anchor: 'base-low' } }
const W = {
  id: `ref:w:${bars[10].t}`, area: 'ref', type: 'level', role: 'resistance', label: 'W R 130.50', tag: true, priority: 70,
  status: 'active', yields_to: [], sens: 3, price: 130.5, d0: bars[10].t,
  hover: { title: 'Weekly resistance 130.50', text: 'Weekly swing high, made Oct 12. No weekly close over it since.' },
  detail: { tf: 'W', kind: 'high', d: bars[10].t },
}
const WITH = { ...FIX, areas: { ...FIX.areas, ref: [AVWAP, LOW, W] } }

describe('the switch', () => {
  it('is a seventh area, on at the default level', () => {
    expect(AREAS.map((a) => a.id)).toContain('ref')
    expect(defaultAreas().ref).toBe(3)
  })
  it('migrates a member\'s saved levels from before it: every saved level kept, the new switch at the default', () => {
    window.localStorage.setItem(SENS_KEY, JSON.stringify({ sr: 5, trend: 0, pattern: 2, candle: 1, cycle: 0, gap: 4 }))
    expect(loadAreas()).toEqual({ sr: 5, trend: 0, pattern: 2, candle: 1, cycle: 0, gap: 4, ref: 3, concepts: 3 })
    saveAreas({ ...loadAreas(), ref: 0 })
    expect(loadAreas().ref).toBe(0)
  })
})

describe('anchored VWAP', () => {
  it('is pink (event) or teal (high / low), never an MA colour', () => {
    const mas = Object.values(STYLE.ma).map((m) => m.color)
    expect(styleOf(AVWAP).color).toBe(STYLE.ref.avwap_event)
    expect(styleOf(LOW).color).toBe(STYLE.ref.avwap_anchor)
    expect(mas).not.toContain(styleOf(AVWAP).color)
    expect(mas).not.toContain(styleOf(LOW).color)
    expect(styleOf(AVWAP).dash).toBeNull()
  })
  it('is drawn through every point and never projected; its name is written once', () => {
    const plan = buildPlan(WITH, barTimes, defaultAreas())
    const l = plan.lines.find((x) => x.id === AVWAP.id)
    expect(l.pts).toHaveLength(AVWAP.pts.length)
    expect(l.extend).toBe(false)
    expect(l.curve).toBe(true)
    expect(plan.tags.some((t) => t.id === AVWAP.id)).toBe(false)
    expect(plan.labels.filter((x) => x.id === AVWAP.id).length).toBeLessThanOrEqual(1)
  })
  it('follows its level and its switch', () => {
    expect(buildPlan(WITH, barTimes, { ...defaultAreas(), ref: 1 }).lines.map((x) => x.id)).toEqual(
      expect.arrayContaining([AVWAP.id]))
    expect(buildPlan(WITH, barTimes, { ...defaultAreas(), ref: 1 }).lines.some((x) => x.id === LOW.id)).toBe(false)
    expect(buildPlan(WITH, barTimes, { ...defaultAreas(), ref: 0 }).lines.some((x) => x.area === 'ref')).toBe(false)
  })
  it('the plan card names the AVWAP reclaim', () => {
    const rows = planRows({ status: 'trigger', trigger: { price: 100, source: 'avwap', label: 'AVWAP reclaim', state: 'waiting' }, stops: [] })
    expect(rows.rows[0]).toMatchObject({ k: 'Trigger', v: '100.00', note: 'AVWAP reclaim' })
    const bare = planRows({ status: 'trigger', trigger: { price: 100, source: 'avwap', state: 'waiting' }, stops: [] })
    expect(bare.rows[0].note).toBe('AVWAP reclaim')
  })
})

describe('weekly levels and shelves', () => {
  it('a weekly level is long-dashed in its side\'s colour and tagged W', () => {
    const st = styleOf(W)
    expect(st.dash).toEqual(STYLE.ref.weekly_dash)
    expect(st.dash).not.toEqual(STYLE.sr.broken_dash)
    expect(st.color).toBe(STYLE.sr.resistance)
    const plan = buildPlan(WITH, barTimes, defaultAreas())
    expect(plan.tags.find((t) => t.id === W.id).text).toBe('W R 130.50')
    expect(plan.lines.find((x) => x.id === W.id).dash).toEqual(STYLE.ref.weekly_dash)
  })
  it('an S/R tag says the shelf and the weekly level it holds', () => {
    const sr = FIX.areas.sr.find((m) => m.type === 'level')
    expect(tagSuffix({ ...sr, detail: { shelf: 'poc' } })).toBe(' · POC')
    expect(tagSuffix({ ...sr, detail: { shelf: 'node', weekly: { kind: 'high', d: bars[3].t } } })).toBe(' · VP · W')
    expect(tagSuffix(W)).toBe('')
    expect(tagSuffix({ ...sr, detail: {} })).toBe('')
    const p = { ...FIX, areas: { ...FIX.areas, sr: FIX.areas.sr.map((m) => (m === sr ? { ...m, detail: { ...(m.detail || {}), shelf: 'poc' } } : m)) } }
    const tag = buildPlan(p, barTimes, defaultAreas()).tags.find((t) => t.id === sr.id)
    if (tag) expect(tag.text.endsWith(' · POC')).toBe(true)
  })
})

describe('the legend', () => {
  it('names every new mark', () => {
    const text = KEY.join(' ')
    for (const w of ['anchored VWAP', 'PEG / ER Gapper / HVE', '52-week high', 'AVWAP reclaim', 'W R', 'weekly', 'POC', 'VP'])
      expect(text).toContain(w)
  })
  it('never gives advice or says EP', () => {
    expect(KEY.join(' ')).not.toMatch(/\bsell\b|\bexit\b|\bEPs?\b|episodic|odds|win ?rate|probabilit|\bstop\b|target|score/i)
  })
})
