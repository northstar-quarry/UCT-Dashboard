// (2026-12-20, found pasting the owner's Deepvue script and choosing "Not now" on the AI consent sheet) the member read
// "The UCT Agent could not answer (428)." The consent refusal's detail is an object, so the client fell through to the
// bare status. Now the member is told AI features are off and how to turn them on.
import { describe, it, expect } from 'vitest'
import { converseTurn, AI_CONSENT_OFF } from './converseClient'
import { newAuthoringState } from './authoringState'

function resp(status, body = {}) {
  return { status, ok: status >= 200 && status < 300, headers: { get: () => null }, json: async () => body }
}
const turn = (r) => converseTurn({ message: 'RSI 14', state: newAuthoringState(), fetchImpl: async () => r, sleep: async () => {} })

describe('the AI consent refusal, said plainly', () => {
  it('428 ai_consent_required says AI features are off and where to turn them on, never the status code', async () => {
    const r = await turn(resp(428, { detail: { code: 'ai_consent_required', providers: [] } }))
    expect(r.ok).toBe(false)
    expect(r.reason).toBe(AI_CONSENT_OFF)
    expect(r.reason).not.toMatch(/428/)
    expect(r.reason).toMatch(/Settings > Privacy & data/)
  })

  it('CONTROL: another 428, a string detail and a 402 keep their own words', async () => {
    expect((await turn(resp(428, { detail: { code: 'something_else' } }))).reason).toBe('The UCT Agent could not answer (428).')
    expect((await turn(resp(400, { detail: 'That is too long.' }))).reason).toBe('That is too long.')
    expect((await turn(resp(402, {}))).reason).toBe('Custom indicators require a paid plan.')
  })
})
