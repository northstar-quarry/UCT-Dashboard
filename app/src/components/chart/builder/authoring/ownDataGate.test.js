// app/src/components/chart/builder/authoring/ownDataGate.test.js
//
// ⭐⭐ (2026-11-30) THE BROWSER'S PATCH GATE AND THE MEMBER'S OWN JOURNAL SERIES (G14). The Create Indicator door may
// now write `sym('MY:OWN_ENTRIES', close)` (its prompt lists them, derived from `member_own_data.CATALOG`): admitted as
// its value (`close`) on a DAILY chart only, the same rule the server holds (`definition_conversation._check_scopes` /
// `check_data_reads`, railed in tests/test_door_vocabulary_derived.py). Anything else keeps the refusal it had.
import { describe, it, expect } from 'vitest'
import { gateTree } from './applyPatch'
import { isOwnDataReadTicker } from '../../engine/memberSeries'

const S = (name) => ({ type: 'series', name })
const OWN = (ticker, child = S('close')) => ({ type: 'sym', value: ticker, args: [child] })
const codeOf = (fn) => { try { fn(); return null } catch (e) { return e && e.code } }

describe('an own-data read at the patch gate', () => {
  it('⭐ is admitted on a daily chart, the setup form included', () => {
    for (const t of ['MY:OWN_ENTRIES', 'MY:OWN_EXITS', 'MY:OWN_SHARES', 'MY:OWN_ALERTS', 'MY:OWN_AVG_R', 'MY:OWN_AVG_R_VCP']) {
      expect(isOwnDataReadTicker(t), t).toBe(true)
      expect(codeOf(() => gateTree(OWN(t), {}, 'value', { tf: 'D', symbol: 'AAPL' })), t).toBe(null)
    }
    // read back as the member's own, by its closed name
    expect(gateTree(OWN('MY:OWN_ENTRIES'), {}, 'value', { tf: 'D' }).readback).toContain('your own series MY:OWN_ENTRIES')
  })
  it('⛔ is refused on any chart but a daily one, and where the chart is not said', () => {
    for (const ctx of [{ tf: 'W' }, { tf: '15' }, {}, null]) {
      expect(codeOf(() => gateTree(OWN('MY:OWN_ENTRIES'), {}, 'value', ctx)), JSON.stringify(ctx)).toBe('tree:data-read')
    }
  })
  it('⛔ is refused as any field but its value', () => {
    expect(codeOf(() => gateTree(OWN('MY:OWN_AVG_R', S('high')), {}, 'value', { tf: 'D' }))).toBe('tree:data-read')
  })
  it('⛔ CONTROL: a name outside the catalogue keeps the refusal it had', () => {
    for (const t of ['MY:OWN_FOO', 'MY:OWN_AVG_R_vcp', 'MY:VIX_TERM']) {
      expect(isOwnDataReadTicker(t), t).toBe(false)
      expect(codeOf(() => gateTree(OWN(t), {}, 'value', { tf: 'D' })), t).toBe('tree:symbol-spelling')
    }
  })
})
