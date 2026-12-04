// A SECOND INDICATOR BESIDE THE ONE BEING BUILT (2026-12-03, frontier set; review of #3851).
//
// One indicator draws in one place. When a request also asks for a line that belongs in the OTHER place (an
// oscillator in its own pane beside lines of price), the door writes that part as a Pine script of its own
// (`definition_conversation.with_second_indicator`). This file holds the browser half:
//   * the script carries the request it was written from (`script.request`), and a refusal of it echoes that request
//     back (`scriptRefusal.request`), so its repair is written from it, never from the member's whole message;
//   * a CHANGE may carry such a script beside it (`second_indicator`): the change is applied, then the script is
//     checked on this chart and offered on an entry of its own, and its repair is asked against the changed indicator.

import { describe, it, expect, vi } from 'vitest'
import { parseFormula } from '../../engine/ast/parse'
import { newAuthoringState } from './index'
import { modelTurn } from './authoringSession'
import { scriptOf, scriptRefusalBlock, secondIndicatorOf } from './converseClient'
import { settleScript } from './scriptAnswer'

const P = (src) => {
  const r = parseFormula(src)
  if (!r.ok) throw new Error(`${src}: ${JSON.stringify(r)}`)
  return r.ast
}
const ASK = 'RSI of the close, length 14, in its own pane'
const BROKEN = '//@version=5\nindicator("RSI 14")\nplot(ta.not_a_function(close, 14))\n'
const FIXED = '//@version=5\nindicator("RSI 14")\nplot(ta.rsi(close, 14))\n'
const runs = { runs: true, attaches: true, state: 'runs', lane: 'host', headline: 'Runs on the chart', withheld: [], notes: [], errors: [] }
const refused = (e) => ({ runs: false, attaches: false, state: 'not-yet', lane: 'host', headline: 'Not yet', withheld: [], notes: [], errors: [e] })

describe('the request a second indicator was written from travels with it', () => {
  it('kept on the script whole, and echoed on the wire with a refusal', () => {
    expect(scriptOf({ script: { pine: FIXED, request: `  ${ASK} ` } }).script.request).toBe(ASK)
    expect(scriptOf({ script: { pine: FIXED, request: 42 } }).script.request).toBeUndefined()
    // never shortened in the window (the door bounds what it reads back)
    expect(scriptOf({ script: { pine: FIXED, request: 'x'.repeat(5000) } }).script.request).toHaveLength(5000)
    expect(scriptRefusalBlock({ pine: BROKEN, errors: ['line 3'], round: 1, request: ASK }).request).toBe(ASK)
    // control: an ordinary script's refusal carries no request
    expect(scriptRefusalBlock({ pine: BROKEN, errors: ['line 3'], round: 1 })).toEqual({ pine: BROKEN, errors: ['line 3'], round: 1 })
  })

  it('a refusal of a second indicator goes back with its request; an ordinary one does not', async () => {
    const verdicts = [refused('line 3: not a built-in here'), runs]
    const repair = vi.fn(async () => ({ ok: true, reply: 'Fixed.', script: { name: 'RSI', pine: FIXED, request: ASK } }))
    await settleScript({ ok: true, reply: 'An RSI.', script: { name: 'RSI', pine: BROKEN, request: ASK } }, repair,
      { check: async () => verdicts.shift() })
    expect(repair.mock.calls[0][0]).toEqual({ pine: BROKEN, errors: ['line 3: not a built-in here'], round: 1, request: ASK })
    const plain = vi.fn(async () => ({ ok: true, reply: 'Fixed.', script: { name: 'RSI', pine: FIXED } }))
    const again = [refused('line 3: not a built-in here'), runs]
    await settleScript({ ok: true, reply: 'An RSI.', script: { name: 'RSI', pine: BROKEN } }, plain, { check: async () => again.shift() })
    expect(plain.mock.calls[0][0]).not.toHaveProperty('request')
  })
})

describe('a change with a second indicator beside it', () => {
  const SMA = {
    contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change', reply: 'Added a 50 SMA.',
    ops: [{ op: 'create', name: 'SMA 50', placement: 'price', outputs: [{ key: 'sma', label: 'SMA 50', tree: P('sma(close, 50)') }] }],
  }
  const second = { ok: true, turn: 'script', disposition: 'answer', reply: 'An RSI in its own pane.', script: { name: 'RSI', pine: BROKEN, round: 0, request: ASK } }

  it('is read only off a change', () => {
    const body = { disposition: 'change', second_indicator: { reply: 'An RSI.', script: { pine: FIXED, request: ASK } } }
    expect(secondIndicatorOf(body).secondIndicator.script.request).toBe(ASK)
    expect(secondIndicatorOf({ ...body, disposition: 'answer' })).toEqual({})
    expect(secondIndicatorOf({ disposition: 'change', second_indicator: { script: { pine: '  ' } } })).toEqual({})
  })

  it('the change is applied, the script is offered on its own entry, and its repair is asked against the changed indicator from its own request', async () => {
    const st = newAuthoringState({ lineage: 'auth_000000000000' })
    const sent = []
    const converse = async (args) => {
      sent.push(args)
      if (sent.length === 1) return { ok: true, disposition: 'change', reply: SMA.reply, turn: 'patch', envelope: SMA, secondIndicator: second, notUnderstood: [], unavailable: [] }
      return { ok: true, disposition: 'answer', reply: 'Fixed.', turn: 'script', envelope: { ...SMA, ops: [], disposition: 'answer' },
        script: { name: 'RSI', pine: FIXED, round: 1, request: ASK }, notUnderstood: [], unavailable: [] }
    }
    const verdicts = [refused('line 3: not a built-in here'), runs]
    const out = await modelTurn(st, () => st, 'add a 50 SMA and an RSI 14 under it', { converse, gateCtx: { tf: 'D', symbol: 'SPY' },
      checkScript: async () => verdicts.shift() })
    expect(out.ok).toBe(true)
    expect(out.changed).toBe(true)                                         // the SMA is kept
    expect(out.state.working).toBeTruthy()
    expect(out.entries.map((e) => e.kind)).toEqual(['created', 'script'])
    expect(out.entries[1].script.pine).toBe(FIXED)
    expect(sent).toHaveLength(2)
    expect(sent[1].scriptRefusal.request).toBe(ASK)                         // the repair is written from ITS request
    expect(sent[1].state.working).toBeTruthy()                              // ...against the changed indicator
  })

  it('control: a change without one is one entry, as before', async () => {
    const st = newAuthoringState({ lineage: 'auth_000000000000' })
    const out = await modelTurn(st, () => st, 'add a 50 SMA', { gateCtx: { tf: 'D', symbol: 'SPY' },
      converse: async () => ({ ok: true, disposition: 'change', reply: SMA.reply, turn: 'patch', envelope: SMA, notUnderstood: [], unavailable: [] }) })
    expect(out.entries.map((e) => e.kind)).toEqual(['created'])
  })
})
