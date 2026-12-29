// O1b (setSetting ceiling, 12-07: C:/w/pl-notes/SETSETTING-CEILING-1207.md). chart.setSetting's hints list every enum setting's
// options, and sat at 989 of the manifest's 1000-char cap: any further enum row broke it. The hints now leave out an option
// list a member's own words already say (SELF_DESCRIBING_OPTIONS: ticker|company|both, low|medium|high, 1|2|3|4,
// solid|dashed|dotted, solid|gradient, left|center|right, dark|light); a wrong value is refused naming the setting's options.
// RAIL: the hints stay ≤ 1000; every eligible enum row is either listed in the hints or self-describing; a self-describing row's
// refusal names its options. OUTCOME (the real panel): a self-describing row still lands, and a wrong value is refused with the
// list, nothing written.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, ONE } from './testing/panelHarness'
import { getCapability, MANIFEST_CONTRACT } from './capabilities'
import { mergeChartSettings } from '../components/chart/chartDefaults'
import { ELIGIBLE_SETTINGS, coerceSettingValue } from '../components/chart/chartSettingsDescriptors'
import { SELF_DESCRIBING_OPTIONS, settingOptionKey } from './capabilities/chart'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

const SHAPE_ONLY = new Set(['grid.lines', 'scaleTime.rightMargin', 'scaleTime.priceDecimals', 'scaleTime.timeFormat', 'scaleTime.timeZone'])
const hints = () => getCapability('chart.setSetting').hints

describe('chart.setSetting hints: the rail', () => {
  it('stay under the manifest\'s hints cap', () => {
    expect(hints().length).toBeLessThanOrEqual(MANIFEST_CONTRACT.limits.maxHints)
    expect(MANIFEST_CONTRACT.limits.maxHints).toBe(1000)
  })
  it('every eligible enum row is listed (its option list in the hints) or self-describing — none falls through', () => {
    const missing = ELIGIBLE_SETTINGS.filter(d => d.type === 'enum' && !SHAPE_ONLY.has(d.id))
      .filter(d => !SELF_DESCRIBING_OPTIONS.has(settingOptionKey(d)) && !hints().includes(`: ${settingOptionKey(d)}`))
      .map(d => d.id)
    expect(missing).toEqual([])
  })
  it('a self-describing list is not spelled out; the hints say how such a value is chosen', () => {
    for (const key of ['solid|dashed|dotted', 'ticker|company|both', 'solid|gradient']) expect(hints()).not.toContain(`: ${key}`)
    expect(hints()).toMatch(/Other enum settings take their own named option; a wrong one is refused with the list\./)
  })
  it('a self-describing row\'s refusal names its options (what the model learns from on a wrong value)', () => {
    const rows = ELIGIBLE_SETTINGS.filter(d => d.type === 'enum' && SELF_DESCRIBING_OPTIONS.has(settingOptionKey(d)))
    expect(rows.length).toBeGreaterThan(0)
    for (const d of rows) {
      const r = coerceSettingValue(d, 'zz-not-an-option')
      expect(r.ok, d.id).toBe(false)
      const named = d.labels ? Object.keys(d.labels) : d.options.map(String)
      for (const o of named) expect(r.why, d.id).toContain(o)
    }
  })
  it('the non-obvious lists stay listed', () => {
    for (const key of ['always|hold|off', 'onecolor|netchange|openclose']) expect(hints()).toContain(key)
  })
})

describe('the real panel: a self-describing row still lands; a wrong value is refused with its options', () => {
  let p
  beforeEach(() => { p = setupPanel() })
  afterEach(() => { vi.restoreAllMocks(); cleanup() })
  const csOf = (b, id) => { const raw = b.state.widgets.find(x => x.id === id)?.opts?.settings; return mergeChartSettings(raw ? (typeof raw === 'string' ? raw : JSON.stringify(raw)) : null) }
  const plan = (value) => (body) => p.env('apply', [{ action: 'chart.setSetting', target: body.context.charts[0].ref, args: { setting: 'header.titleMode', value } }])

  it('header.titleMode = company (its list no longer in the hints) is written; Undo restores', async () => {
    const { say, board: b } = p.mount(...ONE('NVDA'))
    const before = csOf(b, 'c').header?.titleMode
    p.st.envelopes.push(plan('company'))
    const out = await say('show the company name in the title')
    expect(csOf(b, 'c').header?.titleMode, out).toBe('company')
    await say('undo that')
    expect(csOf(b, 'c').header?.titleMode).toBe(before)
  }, 40000)

  it('NEGATIVE a value that is not one of its options: refused naming ticker, company, both; nothing written', async () => {
    const { say, board: b } = p.mount(...ONE('NVDA'))
    const before = JSON.stringify(csOf(b, 'c'))
    p.st.envelopes.push(plan('nickname'))
    const out = await say('show the nickname in the title')
    expect(out).toMatch(/ticker, company, both/)
    expect(JSON.stringify(csOf(b, 'c'))).toBe(before)
  }, 40000)
})
