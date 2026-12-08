// 2026-12-08 -- self-verify for FORMULA EDITS (the browser half; the door half: tests/test_door_verify_lanes.py).
// An edit used to reach the door with only the compact view, so the door could not run it. Every request path now
// carries the WHOLE working formula (`converseClient.workingBlock`), bounded by `WORKING_MAX_CHARS`, and the door's
// engine entry applies the patch to it (`doorVerifyEntry.formulaDefinition`).
import { describe, expect, it } from 'vitest'
import { converseBody, workingBlock, WORKING_MAX_CHARS } from './converseClient'
import { newAuthoringState, applyTurn } from './index'
import { modelTurn } from './authoringSession'
import { answer, formulaDefinition } from '../../engine/doorVerify/doorVerifyEntry.js'

const CLOSE = { type: 'series', name: 'close' }
const ema = (n) => ({ type: 'call', name: 'ema', args: [CLOSE, { type: 'num', value: n }] })
const CREATE = { contract: 'uct.authoring.patch/1', baseRevision: 0, disposition: 'change', reply: '', assumptions: [],
  ops: [{ op: 'create', name: 'Average', placement: 'price', outputs: [{ key: 'ema', label: 'EMA', tree: ema(10) }] }] }
const built = () => applyTurn(newAuthoringState(), CREATE, { gateCtx: {} }).state
const EDIT = { contract: 'uct.authoring.patch/1', baseRevision: 1, disposition: 'change', reply: 'Now 30 bars.', assumptions: [],
  ops: [{ op: 'set_output_tree', output: 'ema', tree: ema(30) }] }

const BARS = Array.from({ length: 120 }, (_, i) => {
  const c = 100 + 10 * Math.sin(i / 9) + i * 0.05
  const d = new Date(Date.UTC(2025, 5, 2 + i)).toISOString().slice(0, 10)
  return { t: d, o: c, h: c + 1, l: c - 1, c, v: 1e6 }
})

describe('the request carries the whole working formula with an edit', () => {
  it('an edit carries it, exactly as the bench holds it', () => {
    const st = built()
    expect(st.working).toBeTruthy()
    const body = converseBody({ message: 'make it 30 bars', state: st })
    expect(body.working).toEqual(JSON.parse(JSON.stringify(st.working)))
    expect(body.view.empty).toBe(false)
  })
  it('a new build carries none (the door applies its patch to an empty copy)', () => {
    expect('working' in converseBody({ message: 'an ema', state: newAuthoringState() })).toBe(false)
  })
  it('over the cap it is not sent at all (never cut), and the cap is the door\'s', () => {
    const big = { plots: [], note: 'x'.repeat(WORKING_MAX_CHARS) }
    expect(workingBlock(big)).toBeNull()
    expect('working' in converseBody({ message: 'x', state: { ...built(), working: big } })).toBe(false)
    const fits = { plots: [], note: 'x'.repeat(WORKING_MAX_CHARS - 40) }
    expect(JSON.stringify(fits).length).toBeLessThanOrEqual(WORKING_MAX_CHARS)
    expect(workingBlock(fits)).toEqual(fits)
    expect(WORKING_MAX_CHARS).toBe(48_000)                    // = door_self_verify.WORKING_MAX_CHARS
    for (const nothing of [null, undefined, 'x', 7, []]) expect(workingBlock(nothing)).toBeNull()
  })
  it('the dock and the agent draft (both `modelTurn`) send it on the turn', async () => {
    const st = built()
    const sent = []
    const converse = async (args) => { sent.push(converseBody(args)); return { ok: false, gate: 'test:stop', reason: 'stop' } }
    await modelTurn(st, () => st, 'make it 30 bars', { converse })
    expect(sent.length).toBeGreaterThan(0)
    for (const b of sent) expect(b.working).toEqual(JSON.parse(JSON.stringify(st.working)))
  })
  it('every request path hands the conversation state to `converse`, whose body is `converseBody`', async () => {
    const box = (await import('../ConverseBox.jsx?raw')).default
    const calls = box.split('converse({').slice(1).map((rest) => rest.slice(0, 120))
    expect(calls.length).toBeGreaterThanOrEqual(5)
    for (const c of calls) expect(c).toMatch(/^ message: [\w.]+, state: (before|base)\b/)
    const dock = (await import('../studio/useIndicatorConversation.js?raw')).default
    expect(dock).toMatch(/modelTurn\(before, /)
    const draft = (await import('../agentAuthoring.js?raw')).default
    expect(draft).toMatch(/modelTurn\(before, /)
    const client = (await import('./converseClient.js?raw')).default
    expect(client).toMatch(/body: JSON\.stringify\(converseBody\(\{ message, state,/)
  })
})

describe('the door\'s engine entry applies an edit to the working formula it was sent', () => {
  it('the patch lands on the sent definition, as the browser applies it', () => {
    const st = built()
    const out = formulaDefinition(EDIT, { sym: 'TEST', tf: 'D' }, { working: st.working, revision: st.revision })
    expect(out.skip).toBeUndefined()
    expect(JSON.stringify(out.definition)).toContain('"value":30')
    expect(JSON.stringify(out.definition)).not.toContain('"value":10')
  })
  it('CONTROL: without it the edit has nothing to land on and is skipped', () => {
    expect(formulaDefinition(EDIT, { sym: 'TEST', tf: 'D' }).skip).toMatch(/^patch-/)
    expect(formulaDefinition(EDIT, {}, { working: 'nope' }).skip).toBe('bad-working')
  })
  it('the run computes the EDITED line on the bars (not the line before the edit)', () => {
    const st = built()
    const req = { lane: 'formula', bars: BARS, sym: 'TEST', tf: 'D', cut: 0 }
    const before = answer({ ...req, envelope: CREATE })
    const after = answer({ ...req, envelope: EDIT, working: st.working, revision: st.revision })
    expect(before.ok && after.ok).toBe(true)
    const b = before.columns.ema, a = after.columns.ema
    expect(a.length).toBe(BARS.length)
    expect(a.filter((x) => x !== null).length).toBeGreaterThan(50)
    expect(a.some((x, i) => x !== null && b[i] !== null && Math.abs(x - b[i]) > 1e-6)).toBe(true)
  })
})
