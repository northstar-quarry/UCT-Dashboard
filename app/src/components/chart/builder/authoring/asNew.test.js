// (2026-12-12) what goes on the wire for "Make this a separate indicator instead", and what comes back.
import { describe, expect, it, vi } from 'vitest'
import { converseTurn } from './converseClient'
import { initialConversationState } from './authoringSession'

const state = initialConversationState()
const answer = (body) => vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, disposition: 'answer', turn: 'script', reply: 'x',
  envelope: { ops: [] }, script: { pine: '//@version=6\nindicator("a")\nplot(close)\n', name: 'a', round: 1 }, ...body }) }))
const sent = (f) => JSON.parse(f.mock.calls[0][1].body)
const script = { lane: 'js', source: 'indicator({})', name: 'Old' }

describe('as_new', () => {
  it('is sent with the words and no script; the mark that it could be new is read off the answer', async () => {
    const f = answer({ could_be_new: true })
    const out = await converseTurn({ message: 'mark the gaps', state, gateCtx: { showsScripts: true }, script, asNew: true, fetchImpl: f })
    expect(sent(f)).toMatchObject({ message: 'mark the gaps', as_new: true })
    expect(sent(f).script).toBeUndefined()
    expect(out.couldBeNew).toBe(true)
  })
  it('CONTROL: an ordinary follow-up carries its script and neither mark', async () => {
    const f = answer({})
    const out = await converseTurn({ message: 'mark the gaps', state, gateCtx: { showsScripts: true }, script, fetchImpl: f })
    expect(sent(f).script).toMatchObject({ source: 'indicator({})' })
    expect('as_new' in sent(f)).toBe(false)
    expect('couldBeNew' in out).toBe(false)
  })
})
