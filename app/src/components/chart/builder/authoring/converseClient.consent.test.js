// (2026-12-20, found pasting the owner's Deepvue script and choosing "Not now" on the AI consent sheet) the member read
// "The UCT Agent could not answer (428)." The consent refusal's detail is an object, so the client fell through to the
// bare status. Now the member is told AI features are off and how to turn them on.
import { describe, it, expect } from 'vitest'
import { converseTurn, AI_CONSENT_OFF, OPEN_PASTE_ENDPOINT, CONVERSE_ENDPOINT } from './converseClient'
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

// ⭐⭐ (2026-12-20, owner's ruling) with AI features off, a BARE pasted script is opened by `/open-paste` (no model call)
describe('a pasted script with AI features off', () => {
  const CONSENT = resp(428, { detail: { code: 'ai_consent_required', providers: [] } })
  const OPENED = { ok: true, disposition: 'answer', turn: 'js', reply: 'Your Deepvue indicator, as written.',
    script: { name: 'ATR% Multiple Cloud', source: 'indicator({ compute(bar) { return {} } })', data: [], round: 0 },
    envelope: { contract: 'uct.authoring.patch/1', baseRevision: 0, ops: [], disposition: 'answer', reply: 'x' },
    not_understood: [], unavailable: [] }
  const run = (answers) => {
    const asked = []
    const fetchImpl = async (url, init) => {
      asked.push({ url, body: init.body })
      const a = answers[url]
      if (a instanceof Error) throw a
      return a
    }
    return { asked, go: () => converseTurn({ message: 'globalThis.indicator = {...}', state: newAuthoringState(), fetchImpl, sleep: async () => {} }) }
  }

  it('the consent refusal sends the same turn to open-paste, and an opened paste is the answer', async () => {
    const { asked, go } = run({ [CONVERSE_ENDPOINT]: CONSENT, [OPEN_PASTE_ENDPOINT]: resp(200, OPENED) })
    const r = await go()
    expect(asked.map((a) => a.url)).toEqual([CONVERSE_ENDPOINT, OPEN_PASTE_ENDPOINT])
    expect(asked[1].body).toBe(asked[0].body)
    expect(r.ok).toBe(true)
    expect(r.reply).toBe('Your Deepvue indicator, as written.')
    expect(r.envelope.ops).toEqual([])
  })

  it('a paste open-paste does not open (words with it, chat) is told AI features are off', async () => {
    const { go } = run({ [CONVERSE_ENDPOINT]: CONSENT,
      [OPEN_PASTE_ENDPOINT]: resp(200, { ok: false, gate: 'paste:needs-agent', reason: '' }) })
    const r = await go()
    expect(r.ok).toBe(false)
    expect(r.reason).toBe(AI_CONSENT_OFF)
  })

  it('open-paste failing or unreachable is told AI features are off, never its own error', async () => {
    for (const bad of [resp(500, { detail: 'boom' }), new Error('offline')]) {
      const r = await run({ [CONVERSE_ENDPOINT]: CONSENT, [OPEN_PASTE_ENDPOINT]: bad }).go()
      expect(r.reason).toBe(AI_CONSENT_OFF)
    }
  })

  it('CONTROL: a 428 that is not the consent refusal, and any other answer, never ask open-paste', async () => {
    for (const first of [resp(428, { detail: { code: 'something_else' } }), resp(429, {}), resp(200, OPENED)]) {
      const { asked, go } = run({ [CONVERSE_ENDPOINT]: first, [OPEN_PASTE_ENDPOINT]: resp(200, OPENED) })
      await go()
      expect(asked.map((a) => a.url)).toEqual([CONVERSE_ENDPOINT])
    }
  })
})
