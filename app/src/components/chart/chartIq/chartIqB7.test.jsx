// Chart IQ r19 B6 + B7 (engine v6.22): the "Setups & signals" switch. Its marks are amber (bull) / coral (bear) diamonds
// at their bar; each concept kind on the chart gets its own tick box (layers.off, saved with the levels); an unticked kind
// is never drawn; pattern level 5 has room for every shape the engine found. SYNTHETIC payloads only.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import FIX from './__fixtures__/syntheticV6.json'
import { KEY, ConceptToggles } from './ChartIqPanel'
import { AREAS, BUDGET, SENS_KEY, STYLE, conceptKinds, defaultAreas, loadAreas, offKinds, saveAreas, selectMarks,
  styleOf } from './chartIqPlan'

afterEach(() => { window.localStorage.clear() })

const bars = FIX.bars
const mk = (i, kind, label, role = 'bull', sens = 3) => ({
  id: `concepts:cx:${kind}:${bars[i].t}`, area: 'concepts', type: 'marker', role, label, tag: false, priority: 30 - i % 5,
  status: 'active', yields_to: [], sens, d0: bars[i].t, at: role === 'bull' ? 'low' : 'high',
  hover: { title: `${label} ${bars[i].t}`, text: 'A synthetic concept.' },
  detail: { kind, kind_label: { ma_pullback: 'MA pullback', power_trend: 'Power trend', stalling: 'Stalling' }[kind], concept: true },
})
const PB = mk(bars.length - 2, 'ma_pullback', '21 EMA pullback')
const PT = mk(bars.length - 30, 'power_trend', 'Power trend')
const ST = mk(bars.length - 40, 'stalling', 'Stalling', 'bear', 4)
const WITH = { ...FIX, areas: { ...FIX.areas, concepts: [PB, PT, ST] } }
const ids = (sel) => sel.map((x) => x.m.id)

describe('the Setups & signals switch', () => {
  it('is an area, on at the default level, after the reference lines', () => {
    const ids_ = AREAS.map((a) => a.id)
    expect(ids_.indexOf('concepts')).toBe(ids_.length - 1)
    expect(AREAS.find((a) => a.id === 'concepts').label).toBe('Setups & signals')
    expect(defaultAreas().concepts).toBe(3)
    expect(BUDGET.sens.concepts).toEqual([1, 3, 8, 20, 40])
  })

  it('pattern level 5 has room for the shapes level 5 adds (B6)', () => {
    expect(BUDGET.sens.pattern[4]).toBeGreaterThanOrEqual(16)
    expect(BUDGET.sens.pattern.slice(0, 4)).toEqual([1, 2, 3, 4])
  })

  it('draws a concept as a diamond in its role colour', () => {
    expect(styleOf(PB)).toMatchObject({ glyph: 'diamond', color: STYLE.concepts.bull })
    expect(styleOf(ST)).toMatchObject({ glyph: 'diamond', color: STYLE.concepts.bear })
  })

  it('shows the marks its level reaches, and none when off', () => {
    const at3 = ids(selectMarks(WITH, { ...defaultAreas() }))
    expect(at3).toEqual(expect.arrayContaining([PB.id, PT.id]))
    expect(at3).not.toContain(ST.id)                               // sens 4
    expect(ids(selectMarks(WITH, { ...defaultAreas(), concepts: 5 }))).toContain(ST.id)
    const off = ids(selectMarks(WITH, { ...defaultAreas(), concepts: 0 }))
    expect(off.some((id) => id.startsWith('concepts:'))).toBe(false)
  })

  it('an unticked kind is never drawn; the others stay', () => {
    const sel = ids(selectMarks(WITH, { ...defaultAreas(), concepts: 5, off: ['power_trend'] }))
    expect(sel).not.toContain(PT.id)
    expect(sel).toEqual(expect.arrayContaining([PB.id, ST.id]))
  })

  it('lists the kinds the chart has, plus the ones already off', () => {
    const k = conceptKinds(WITH, { off: ['launch_pad'] })
    expect(k.map((x) => x.kind).sort()).toEqual(['launch_pad', 'ma_pullback', 'power_trend', 'stalling'])
    expect(k.find((x) => x.kind === 'launch_pad')).toMatchObject({ on: false, label: 'launch pad' })
    expect(k.find((x) => x.kind === 'ma_pullback')).toMatchObject({ on: true, label: 'MA pullback' })
    expect(conceptKinds(FIX, {})).toEqual([])
  })

  it('saves the off set with the levels and reads it back; junk is dropped', () => {
    saveAreas({ ...defaultAreas(), off: ['stalling', 'stalling', 3, ''] })
    expect(JSON.parse(window.localStorage.getItem(SENS_KEY)).off).toEqual(['stalling'])
    expect(loadAreas().off).toEqual(['stalling'])
    saveAreas({ ...defaultAreas() })
    expect('off' in JSON.parse(window.localStorage.getItem(SENS_KEY))).toBe(false)
    expect(offKinds({ off: 'stalling' })).toEqual([])
  })

  it('a saved level set from before the switch keeps its levels and gets the new switch at the default', () => {
    window.localStorage.setItem(SENS_KEY, JSON.stringify({ sr: 5, trend: 0, pattern: 4, candle: 3, cycle: 3, gap: 3, ref: 2 }))
    expect(loadAreas()).toMatchObject({ sr: 5, trend: 0, pattern: 4, ref: 2, concepts: 3 })
  })

  it('the tick boxes flip one kind through the host and persist it', () => {
    const onLayer = vi.fn()
    render(<ConceptToggles data={WITH} layers={{ ...defaultAreas(), off: ['stalling'] }} onLayer={onLayer} />)
    const box = screen.getByTestId('chart-iq-concepts').querySelector('input[data-kind="power_trend"]')
    expect(box.checked).toBe(true)
    expect(screen.getByTestId('chart-iq-concepts').querySelector('input[data-kind="stalling"]').checked).toBe(false)
    fireEvent.click(box)
    expect(onLayer).toHaveBeenCalledWith('off', ['power_trend', 'stalling'])
    expect(loadAreas().off).toEqual(['power_trend', 'stalling'])
  })

  it('no tick boxes on a chart without concepts', () => {
    const { container } = render(<ConceptToggles data={FIX} layers={defaultAreas()} onLayer={() => {}} />)
    expect(container.innerHTML).toBe('')
  })

  it('the key names the new marks', () => {
    const text = KEY.join(' ')
    for (const w of ['Setups & signals', 'Power trend', 'Launch pad', 'MA pullback', 'Stalling', 'level 5']) {
      expect(text).toContain(w)
    }
    expect(text).not.toMatch(/\bEP\b/)
  })
})
