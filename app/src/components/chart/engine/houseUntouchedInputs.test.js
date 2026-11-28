// A Fred RS copy added BEFORE the owner's TradingView settings became UCT's defaults (#2942, 2026-11-27) kept the script's
// own four values (4200 / 80 / 'RS New Highs' / 250): its RS line sat at about half the price, far under the candles, and once
// the price scale fit the candles only (#3046) it was off the pane (owner, 2026-11-28: "far too low away from the candles").
// A house copy whose four values are ALL still the script's (stored that way or not stored) reads as the owner's; one the member
// moved keeps every value it holds. Read-time only: the stored inputs are never rewritten.
import { describe, it, expect } from 'vitest'
import { inputsAsRead } from './legacyInputs'
import { withHouseCreateInputs } from '../house/houseNames'

const SHA = 'caa94fe31a8788c0f52ca571dbb1b3f8a7499dae913ed5e710720fc8662c5af0'
const fredDef = () => withHouseCreateInputs({
  id: 'u_fred', meta: { name: 'Fred RS', pineSourceSha256: SHA },
  compute: { paramManifest: { param1005: { sourceName: 'SpxValue' } } },
  inputs: [
    { key: 'param1005', type: 'number', default: 4200, fromParam: 'param1005' },
    { key: 'offset', type: 'number', default: 80 },
    { key: 'rsNewHigh', type: 'select', default: 'RS New Highs' },
    { key: 'lookback', type: 'number', default: 250 },
    { key: 'colorRS', type: 'color', default: '#0000ff' },
  ],
})
const OWNER = { param1005: 7200, offset: 90, rsNewHigh: 'Historical RS New Highs', lookback: 30 }

describe("an untouched Fred RS copy reads the owner's TradingView values", () => {
  it('the four script values stored as they were read as the owner values; other inputs are kept', () => {
    const def = fredDef()
    const stored = { param1005: 4200, offset: 80, rsNewHigh: 'RS New Highs', lookback: 250, colorRS: '#123456' }
    expect(inputsAsRead(def, stored)).toEqual({ ...stored, ...OWNER })
    expect(stored.param1005).toBe(4200)   // never written
  })

  it('a copy that stored none of them (or only some, at the script values) reads them too', () => {
    const def = fredDef()
    expect(inputsAsRead(def, {})).toEqual(OWNER)
    expect(inputsAsRead(def, { offset: 80 })).toEqual(OWNER)
  })

  it('a copy the member moved keeps every value it holds', () => {
    const def = fredDef()
    const moved = { param1005: 5000, offset: 80, rsNewHigh: 'RS New Highs', lookback: 250 }
    expect(inputsAsRead(def, moved)).toBe(moved)
    const mine = { ...OWNER, offset: 95 }
    expect(inputsAsRead(def, mine)).toBe(mine)
  })

  it('a definition that is not a house copy is untouched, even with createInputs of its own', () => {
    const native = { id: 'stoch', meta: { createInputs: { smoothK: 3 } }, inputs: [{ key: 'smoothK', type: 'number', default: 1 }] }
    const stored = { smoothK: 1 }
    expect(inputsAsRead(native, stored)).toBe(stored)
  })
})
