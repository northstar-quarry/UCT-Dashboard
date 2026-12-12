// 2026-12-07 diag 614fe0d: a browser-refused change with no repair. When the repair cannot fit the turn, the member is
// told what this engine refused and ONE concrete next step, and the turn's reply is that deterministic sentence: the
// model's "built" text is never shown or stored as the reply of a turn that changed nothing.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { newAuthoringState } from './index'
import { modelTurn, NOTHING_CHANGED, refusalNextStep, refusalReply } from './authoringSession'

const num = (value) => ({ type: 'num', value })
const EMA = { type: 'call', name: 'ema', args: [{ type: 'series', name: 'close' }, num(10)] }
const BUILT = 'I built the 10 EMA with green candles.'
const env = (ops) => ({ contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change', reply: BUILT, ops })
const change = (ops) => ({ ok: true, disposition: 'change', reply: BUILT, turn: 'patch', envelope: env(ops), notUnderstood: [], unavailable: [] })
const BAD = [{ op: 'create', name: 'Average', placement: 'price', outputs: [{ key: 'ema', tree: EMA }] },
  { op: 'set_paint', output: 'ema', channel: 'barcolor', color: '#089981' }]
const CTX = { symbol: 'TEST', tf: 'D' }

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

describe('diag 614fe0d: a refusal no repair follows', () => {
  it('says what was refused and one next step, and the model\'s "built" text is never the reply', async () => {
    const st = newAuthoringState()
    const d = slowDoor(65_000)
    const out = await modelTurn(st, () => st, 'A 10 EMA, candles green', { gateCtx: CTX, converse: d.converse })
    expect(d.asked).toHaveLength(1)
    const entry = out.entries[0]
    expect(entry.kind).toBe('refusal')
    expect(entry.lines.at(-1)).toBe(NOTHING_CHANGED)
    expect(entry.lines.some((l) => l.startsWith('Next step:'))).toBe(true)
    expect(entry.reply).toMatch(/Next step:/)
    expect(out.reply).toBe(entry.reply)
    expect(JSON.stringify(out)).not.toContain(BUILT)
  })
  it('the next step is read off the refusal codes', () => {
    expect(refusalNextStep([{ code: 'budget:series' }])).toMatch(/fewer separate/)
    expect(refusalNextStep([{ code: 'calc-tf:declared' }])).toMatch(/chart’s own timeframe/)
    expect(refusalNextStep([{ code: 'budget:lookback' }])).toMatch(/shorter look-back/)
    expect(refusalNextStep([{ code: 'paint:x' }])).toMatch(/^Next step:/)
  })
  it('the reply names what the engine refused, in its own words', () => {
    const e = { code: 'budget:series', message: 'exceeds the series-reference budget — this formula measures 10 and the cap is 8' }
    const r = refusalReply([e])
    expect(r).toContain('measures 10 and the cap is 8')
    expect(r).toMatch(/Next step: ask for fewer separate/)
  })
})
