// app/src/components/chart/builder/memberPane/decisiveReason.test.js
//
// ⭐⭐ ENGINE 130 (E) — THE SENTENCE NAMES WHAT WOULD ACTUALLY HAVE TO CHANGE.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { decisiveReasonOf } from './decisiveReason.js'
import { memberPaneDefinition } from './memberPaneDefinition.js'
import { __allowEveryRuntimeScriptForTests, __resetRuntimeAllowList, latchRuntimeAdmission, runtimeSourceHash,
  setRuntimeCapabilityAdmission } from '../../engine/runtimeKill.js'
import { paste, walk, openDoor, closeDoor } from '../../engine/runtime/__tests__/memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)

const refuse = (...lines) => {
  const r = paste(['//@version=5', 'indicator("d")', ...lines].join('\n'), { bars: walk(4, 30) })
  expect(r.ok).toBe(false)
  return r
}
const H = { hostGuard: 'pine:type', hostReason: '`upper.avg` is a user-defined type', code: 'runtime:array', why: 'runtime:array — a — `array.percentrank` is not held', line: 9 }

describe('through the door', () => {
  it('⭐ the correlation board\'s own case: an array\'s average is not blamed for another line', () => {
    const r = refuse('upper = array.from(close, open)', 'float x = 0', 'for i = 0 to 1', '    x += upper.nope(i)', 'plot(upper.avg() + x)')
    expect(r.declined.code).toBe('runtime:array')
    // (every list member Pine has is computed since engine 142, so the one that stops it is none of them)
    expect(r.reason).toContain('array.nope')
    expect(r.reason).not.toContain('user-defined type')
    expect(r.reason).not.toContain('upper.avg')
    // the verdict is what it was: the formula lane's guard, and where the other lane stopped beside it
    expect(r.guard).toMatch(/^pine:/)
    expect(r.built.hostReason).toContain('upper.avg')
  })
  it('a map changed while it is walked is told so, not that a name is reassigned', () => {
    const r = refuse('p = map.new<string, float>()', 'p.put("a", close)', 'float b = 0', 'for [k, v] in p', '    b := v', '    p.put(k + "x", v)', 'plot(b)')
    expect(r.reason).toContain('the map it walks')
    expect(r.reason).not.toMatch(/runtime:|pine:|this lane|this runtime/)
  })
  it('CONTROL: where both lanes stop at the same thing, the formula lane\'s sentence stands as it was', () => {
    const r = refuse('f(sym) => request.security(sym, timeframe.period, close)', 's = close > open ? "SPY" : "QQQ"', 'plot(f(s))')
    expect(r.built.decisive || null).toBe(null)
    expect(r.reason).toBe(r.built.hostReason || r.reason)
  })
})

describe('⭐ held by the admission gate before it was tried', () => {
  const SRC = ['//@version=5', 'indicator("g")', 'p = map.new<string, float>()', 'p.put("a", close)', 'float b = 0', 'for [k, v] in p', '    b := v', 'plot(b)'].join('\n')
  const build = (verdict) => {
    __resetRuntimeAllowList()
    setRuntimeCapabilityAdmission(true)
    try {
      if (verdict) latchRuntimeAdmission(runtimeSourceHash(SRC), verdict)
      return memberPaneDefinition({ source: SRC, id: 'u_gate', name: 'g' })
    } finally { setRuntimeCapabilityAdmission(false); __allowEveryRuntimeScriptForTests() }
  }
  it('the member reads which part of Pine waits for a comparison, never that a name is reassigned', () => {
    const r = build({ admitted: false, missing: ['collections:map'] })
    expect(r.ok).toBe(false)
    expect(r.runtimeDeclined.code).toBe('runtime:not-yet-graded')
    expect(r.reason).toContain('it uses maps, which UCT has not yet compared with TradingView')
    expect(r.reason).not.toContain('reassigned')
    expect(r.guard).toBe('pine:reassign') // the verdict is unchanged
  })
  it('two parts are both named, and one this table does not know is not given a name', () => {
    const say = (missing) => decisiveReasonOf({ ...H, code: 'runtime:not-yet-graded', missing }).reason
    expect(say(['collections:map', 'collections:matrix'])).toContain('it uses maps and matrices, which')
    expect(say(['collections:map', 'obj:new-thing'])).toContain('it uses maps and other parts of Pine, which')
    expect(say(['obj:new-thing'])).toContain('it uses a part of Pine, which')
    expect(say(['obj:new-thing'])).not.toContain('new-thing')
  })
  it('CONTROL: with no verdict yet, or a wall either lane has, the formula lane\'s sentence stands', () => {
    expect(build(null).decisive || null).toBe(null)
    expect(decisiveReasonOf({ ...H, hostGuard: 'pine:builtin', code: 'runtime:not-yet-graded', missing: ['collections:map'] })).toBe(null)
  })
})

describe('the rule', () => {
  it('a formula\'s own limit gives way to the other lane\'s reason, with its line', () => {
    const d = decisiveReasonOf(H)
    expect(d).toMatchObject({ guard: 'runtime:array', line: 9, replaces: true })
    expect(d.reason).toContain('`array.percentrank` is not held')
    expect(d.reason).toContain('(line 9)')
    expect(d.reason).not.toContain('user-defined type')
  })
  it('a reason either lane needs is kept and the other is added', () => {
    const d = decisiveReasonOf({ ...H, hostGuard: 'pine:unknown-builtin', hostReason: '`ta.nope` is not a built-in' })
    expect(d.replaces).toBe(false)
    expect(d.reason).toContain('ta.nope')
    expect(d.reason).toContain('array.percentrank')
  })
  it.each([
    ['the same code after the lane\'s name', { hostGuard: 'pine:loop', code: 'runtime:loop' }],
    ['the same construct quoted', { hostReason: 'x — `array.percentrank` is outside the grammar' }],
    ['a decline that is not in the script', { code: 'runtime:killed' }],
    ['a script held by a failed comparison with TradingView', { hostGuard: 'pine:known-divergence' }],
    ['a decline with nothing said', { why: '' }],
  ])('the formula lane\'s sentence stands: %s', (_n, over) => {
    expect(decisiveReasonOf({ ...H, ...over })).toBe(null)
  })
  it('two sentences are joined by one full stop, and no lane is named', () => {
    const d = decisiveReasonOf({ ...H, hostGuard: 'pine:unknown-builtin', hostReason: 'It ends here.',
      why: "it stops; the host lane's drawing of this script lost some of the drawings it makes, so it is not drawn in their place" })
    expect(d.reason).toBe('It ends here. Run bar by bar, it also stops here: it stops (line 9)')
  })
  // ENGINE 135 (#6128): a request of a value the script builds up is run on the requested bars (`requestBuiltUp.test.js`), so the
  // code is left only where that cannot be done, and the member is told that, never that such a request is refused as such
  it('a request of a value worked out bar by bar is refused only where UCT cannot work it out on those bars', () => {
    const d = decisiveReasonOf({ ...H, code: 'runtime:request-with-state',
      why: 'runtime:request-with-state — a data request whose argument is a mutable value — `request.security`: a list among its lines' })
    expect(d.reason).toMatch(/: it asks for another symbol’s or timeframe’s data with a value it works out bar by bar, in a way UCT cannot yet work out on those bars — `request\.security`: a list among its lines/)
    // CONTROL: a code with no plain sentence keeps the lane's own
    const c = decisiveReasonOf({ ...H, code: 'runtime:request-other-thing', why: 'runtime:request-other-thing — its own words — `request.security`' })
    expect(c.reason).not.toContain('in a way UCT cannot yet work out on those bars')
  })
  it('a work-note reference never reaches the member', () => {
    expect(decisiveReasonOf({ ...H, why: 'a walk over `m` is not yet captured (W6-F1) in this lane' }).reason).not.toMatch(/W6-F1|this lane/)
  })
})
