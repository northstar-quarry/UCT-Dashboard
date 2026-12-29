// (2026-12-29) The prefill ask and what it hands on when the server refuses: the real function over a stood-in fetch.
// `IndicatorAlertPopover`'s own tests mock this module, so what the function does with a 400 is held here.
import { describe, it, expect, vi, afterEach } from 'vitest'

vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }))

import { fetchCurrentValue } from './useIndicatorAlerts'

const ASK = { sym: 'SPY', tf: 'D', indicator: 'u_0123456789ab.h' }
const SAID = "'u_0123456789ab' reads |60|open: An alert on it would arm and never fire. [gate:withheld]"
const answer = (status, body) => {
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: status >= 200 && status < 300, status,
    json: async () => { if (body === undefined) throw new Error('not JSON'); return body },
  })))
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('fetchCurrentValue: a 400 is the create path\'s refusal, handed on', () => {
  it('a number is answered as a number, and nothing is handed on', async () => {
    answer(200, { value: 722.96 })
    const onRefused = vi.fn()
    expect(await fetchCurrentValue(ASK, { onRefused })).toBe(722.96)
    expect(onRefused).not.toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledWith('/api/indicator-alerts/current-value?sym=SPY&tf=D&indicator=u_0123456789ab.h', { credentials: 'include' })
  })

  it('⭐ a 400 answers no number and hands on the server\'s sentence, whole', async () => {
    answer(400, { detail: `  ${SAID}  ` })
    const onRefused = vi.fn()
    expect(await fetchCurrentValue(ASK, { onRefused })).toBeNull()
    expect(onRefused).toHaveBeenCalledTimes(1)
    expect(onRefused).toHaveBeenCalledWith(SAID)
  })

  it('⛔ CONTROL: only a stated refusal is one: a 500, a 400 with no sentence, a 400 that is not JSON and a dropped request hand on nothing', async () => {
    const onRefused = vi.fn()
    answer(500, { detail: SAID })
    expect(await fetchCurrentValue(ASK, { onRefused })).toBeNull()
    answer(400, { detail: '   ' })
    expect(await fetchCurrentValue(ASK, { onRefused })).toBeNull()
    answer(400, { detail: [{ msg: 'field required' }] })
    expect(await fetchCurrentValue(ASK, { onRefused })).toBeNull()
    answer(400, undefined)
    expect(await fetchCurrentValue(ASK, { onRefused })).toBeNull()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    expect(await fetchCurrentValue(ASK, { onRefused })).toBeNull()
    expect(onRefused).not.toHaveBeenCalled()
  })

  it('CONTROL: a caller that gives no handler gets what it always got (null on a 400, no throw)', async () => {
    answer(400, { detail: SAID })
    expect(await fetchCurrentValue(ASK)).toBeNull()
    answer(200, { value: null })
    expect(await fetchCurrentValue(ASK)).toBeNull()
    expect(await fetchCurrentValue({ sym: '', tf: 'D', indicator: 'x' })).toBeNull()
  })
})
