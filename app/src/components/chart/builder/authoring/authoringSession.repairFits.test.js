// 2026-12-07 diag 262168a: no stacked second near-bound call. A browser-refusal repair is asked only when the first
// call plus a repair as long as it ends inside the door's turn ceiling with a margin (the server half:
// tests/test_diag_262168a_stack.py). Otherwise this engine's own refusal is the answer, said now.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { newAuthoringState } from './index'
import { modelTurn, NOTHING_CHANGED, repairFitsTurn, REPAIR_MS, TURN_CEILING_MS, TURN_MARGIN_MS } from './authoringSession'

const num = (value) => ({ type: 'num', value })
const EMA = { type: 'call', name: 'ema', args: [{ type: 'series', name: 'close' }, num(10)] }
const env = (ops) => ({ contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change', reply: 'Done.', ops })
const change = (ops) => ({ ok: true, disposition: 'change', reply: 'Done.', turn: 'patch', envelope: env(ops), notUnderstood: [], unavailable: [] })
const BAD = [{ op: 'create', name: 'Average', placement: 'price', outputs: [{ key: 'ema', tree: EMA }] },
  { op: 'set_paint', output: 'ema', channel: 'barcolor', color: '#089981' }]
const CTX = { symbol: 'TEST', tf: 'D' }

/** A door whose first answer takes `firstMs` on the clock `Date.now` reads. */
function slowDoor(firstMs) {
  const asked = []
  let now = 1_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const converse = async (args) => {
    asked.push(args)
    if (asked.length === 1) now += firstMs
    return change(BAD)
  }
  return { converse, asked }
}

afterEach(() => vi.restoreAllMocks())

describe('diag 262168a: the browser-refusal repair fits the turn or is not asked', () => {
  it('a first call that leaves no room for a repair is not followed by a repair: the refusal is said', async () => {
    const st = newAuthoringState()
    const d = slowDoor(65_000)
    const out = await modelTurn(st, () => st, 'A 10 EMA, candles green', { gateCtx: CTX, converse: d.converse })
    expect(d.asked).toHaveLength(1)
    expect(out.entries[0].kind).toBe('refusal')
    expect(out.entries[0].lines.at(-1)).toBe(NOTHING_CHANGED)
  })
  it('CONTROL: a quick first call is repaired once', async () => {
    const st = newAuthoringState()
    const d = slowDoor(8_000)
    await modelTurn(st, () => st, 'A 10 EMA, candles green', { gateCtx: CTX, converse: d.converse })
    expect(d.asked).toHaveLength(2)
  })
  it('the rule: elapsed plus a repair of its measured length, inside the ceiling less the margin', () => {
    const edge = TURN_CEILING_MS - TURN_MARGIN_MS - REPAIR_MS
    expect(edge).toBeGreaterThan(43_000)                    // refused unrepaired under the old rule (2x the first call)
    expect(repairFitsTurn(edge)).toBe(true)
    expect(repairFitsTurn(edge + 1)).toBe(false)
    expect(repairFitsTurn(0)).toBe(true)
  })
})
