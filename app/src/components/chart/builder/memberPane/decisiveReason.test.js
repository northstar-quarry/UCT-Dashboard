// app/src/components/chart/builder/memberPane/decisiveReason.test.js
//
// ⭐⭐ ENGINE 130 (E) — THE SENTENCE NAMES WHAT WOULD ACTUALLY HAVE TO CHANGE.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { decisiveReasonOf, requestInPlainWords, NOTHING_TO_DRAW } from './decisiveReason.js'
import { DOOR_NOTHING_TO_DRAW } from '../editorStatus.js'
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
  it.each([
    ['pine:enum-unreadable', 'this script has no plot or alert condition, and the table it draws at line 4 is withheld: the style, size or position of this drawing is a value this door cannot read'],
    ['pine:object-removal-lost', 'This script\'s drawing can\'t be shown yet. It removes drawings as it runs'],
    ['pine:strategy-call', 'a strategy order or `strategy.*` value comes from the simulated broker TradingView runs for a strategy'],
    ['budget:lookback', 'this script is not drawn: one of its plots needs 5271 bars of history'],
  ])('⭐ %s: what the bar-by-bar lane stopped on is the whole reason (engine 157)', (hostGuard, hostReason) => {
    const r = decisiveReasonOf({ hostGuard, hostReason, code: 'pine:request', line: 7,
      why: 'This indicator reads `CME_MINI:ES1!`: other-symbol:venue-foreign — `CME_MINI:ES1!` names the exchange `CME_MINI`, outside the US stock listings our bar store holds, so what this indicator draws from it is not computed.' })
    expect(r.replaces).toBe(true)
    expect(r.reason).toMatch(/^UCT runs this script bar by bar, and what stops it there is this: This indicator reads `CME_MINI:ES1!`/)
    expect(r.reason).not.toMatch(/withheld|removes drawings|simulated broker|5271/)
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

describe('⭐ ENGINE 153 — a script the formula lane found nothing to draw in', () => {
  const N = { hostGuard: null, hostReason: NOTHING_TO_DRAW }
  it('reads what stops its drawing, not that it declares nothing', () => {
    const r = decisiveReasonOf({ ...N, code: 'pine:type', why: 'pine:type — a user-defined type — `a.b`', line: 7 })
    expect(r.replaces).toBe(true)
    expect(r.reason).toContain('a field or method of a type of its own')
    expect(r.reason).toContain('(line 7)')
    expect(r.reason).not.toContain('declares nothing')
    expect(decisiveReasonOf({ ...N, code: 'runtime:object-op', why: 'runtime:object-op — a — `line.x`' }).reason).toContain('draws with an operation')
  })
  it('CONTROL: a decline that is not about the script leaves the sentence, and so does another reason with no guard', () => {
    for (const code of ['runtime:killed', 'runtime:nothing-drawn', 'runtime:build']) expect(decisiveReasonOf({ ...N, code, why: 'x' })).toBe(null)
    expect(decisiveReasonOf({ hostGuard: null, hostReason: 'another reason', code: 'pine:type', why: 'x' })).toBe(null)
    expect(decisiveReasonOf({ ...H, code: 'runtime:object-op', why: 'runtime:object-op — a — `line.x`' })).toBe(null)
  })
  it('smaller bars in a member\'s words: their size, and why, with no code and no file of ours', () => {
    const say = (code, why) => decisiveReasonOf({ ...N, code, why }).reason
    const plain = say('lower-tf:store-unmeasured', '`60` is below this chart\'s timeframe (`storeIntradayAgreement`)')
    expect(plain).toContain('it reads 60-minute bars inside each bar of the chart. UCT is still checking its intraday bars')
    expect(say('lower-tf:store-unmeasured', '`1` is below')).toContain('1-minute bars')
    expect(say('lower-tf:lookahead', 'look-ahead on at `120`')).toMatch(/120-minute bars .* with look-ahead on/)
    expect(say('lower-tf:unwitnessed', '`tf` is not settled')).toContain('bars smaller than the chart\'s own')
    for (const s of [plain]) expect(s).not.toMatch(/lower-tf|vw-|storeIntraday/)
  })
  it('a request\'s refusal inside another sentence is put the same way; every other sentence is left as it is', () => {
    expect(requestInPlainWords('this request could not be read: lower-tf:store-unmeasured: `15` is below (`vw-x`)'))
      .toBe('this script reads 15-minute bars inside each bar of the chart. UCT is still checking its intraday bars against TradingView\'s, so it does not read them yet')
    expect(requestInPlainWords('This indicator reads `A:B`: other-symbol:venue-foreign — `A:B` names an exchange')).toBe('This indicator reads `A:B`: `A:B` names an exchange')
    expect(requestInPlainWords('`x` is reassigned')).toBe('`x` is reassigned')
  })
  it('a table sentence with a dash of its own is not read back to the member', () => {
    const why = 'runtime:history-expression — history over an EXPRESSION — `(a + b)[1]` needs its own series, and it is only right when nothing inside carries state'
    expect(decisiveReasonOf({ ...N, code: 'runtime:history-expression', why }).reason).not.toContain('(a + b)')
    expect(decisiveReasonOf({ ...N, code: 'runtime:history-expression', why: `${why} — \`ta.change\` over it` }).reason).toContain('`ta.change` over it')
  })
  it('⭐ through the door: a script of boxes built on 60-minute bars', () => {
    const r = refuse('h = request.security_lower_tf(syminfo.tickerid, "60", high)', 'if barstate.islast', '    box.new(bar_index - 3, array.max(h), bar_index, low)')
    expect(r.reason).not.toContain('declares nothing')
    expect(r.reason).not.toMatch(/lower-tf:|vw-/)
  })
  it('the editor reads the same sentence', () => { expect(DOOR_NOTHING_TO_DRAW).toBe(NOTHING_TO_DRAW) })
})
