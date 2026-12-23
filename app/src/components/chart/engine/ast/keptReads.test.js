// app/src/components/chart/engine/ast/keptReads.test.js
//
// ─── KEPT READS — A NAME READ AGAIN IN EXACTLY THE SAME STATE IS NOT RESOLVED AGAIN (`Resolver.resolveBinding`) ──
//
// 82 to 95% of the name reads of six slow community scripts repeated a read the same Resolver had made in the same scope.
// The kept answer may change nothing but the time: the answer, the settings' ids, the notes and every counter are what
// the read itself would have left. Each rail below compares with the reads switched off (`__keptReadsForTests`).
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { translatePine, Resolver, __keptReadsForTests } from './pine.js'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../..')
afterEach(() => __keptReadsForTests(true))

/** `fn()` with the kept reads on or off: its answer as text, the reads really made, those answered from a kept one, and
 *  what every Resolver's counters ended on. (One that met the depth stop says only that: on a cold host the stack runs out
 *  before the 400th level, so its counts differ between two runs of the same code: 286, 298 and 400 measured.) */
function run(on, fn) {
  __keptReadsForTests(on)
  const P = Resolver.prototype
  const held = { checkBudget: P.checkBudget, readBinding: P.readBinding, replayRead: P.replayRead }
  const all = new Set()
  let real = 0
  let replayed = 0
  P.checkBudget = function (tok) { all.add(this); return held.checkBudget.call(this, tok) }
  P.readBinding = function (...a) { real += 1; return held.readBinding.apply(this, a) }
  P.replayRead = function (...a) { replayed += 1; return held.replayRead.apply(this, a) }
  let answer
  try { answer = fn() } finally { Object.assign(P, held) }
  return { text: JSON.stringify(answer), answer, real, replayed, counters: [...all].map((r) => (r.depthTripped ? 'depth stop' : [r.budgetSteps, r.peakDepth, r.pastReads])) }
}
const both = (source, opts = {}) => {
  const fn = () => translatePine(source, { strict: true, paramManifest: true, budgetMs: 0, ...opts })
  return { off: run(false, fn), on: run(true, fn) }
}
const head = '//@version=6\nindicator("kept")\n'
/** `n` names, each reading the one before it twice: 2^n reads written out, n kept. */
const doubled = (n, first = 'ta.ema(close, 9)') => [`a0 = ${first}`,
  ...Array.from({ length: n }, (_, i) => `a${i + 1} = a${i} * 0.5 + nz(a${i}, 1)`)].join('\n') + '\n'

describe('kept reads: the same answer and the same counters, in fewer reads', () => {
  it('⭐ a name read twice at each of twelve levels is resolved a few dozen times, not thousands', () => {
    const { off, on } = both(`${head}${doubled(12)}plot(a12)\n`)
    expect(on.text).toBe(off.text)
    expect(on.counters).toEqual(off.counters)
    expect(off.real).toBeGreaterThan(8000)
    expect(on.real, 'a name is resolved again in a state it was already read in').toBeLessThan(120)
  })

  it('⭐ every committed script keeps its answer, byte for byte, and every counter of every Resolver', () => {
    const dirs = ['corpus/committed', 'tests/fixtures/pine_community', 'tests/fixtures/pine_blind', 'tests/fixtures/pine_oos']
    const files = dirs.flatMap((d) => fs.readdirSync(path.join(REPO, d)).filter((f) => f.endsWith('.pine')).sort()
      .map((f) => path.join(REPO, d, f))).filter((_, i) => i % 5 === 0)
    expect(files.length).toBeGreaterThan(40)
    let replayed = 0
    for (const f of files) {
      const { off, on } = both(fs.readFileSync(f, 'utf8'), { declareInputs: 'all' })
      expect(on.text === off.text, `${path.basename(f)}: another answer`).toBe(true)
      expect(on.counters, `${path.basename(f)}: another count`).toEqual(off.counters)
      replayed += on.replayed
    }
    expect(replayed, 'nothing was answered from a kept read').toBeGreaterThan(1000)
  }, 600000)
})

describe('kept reads: what must not be answered from another state', () => {
  it('⛔ a helper read with another argument is another read', () => {
    const { off, on } = both(`${head}f(x) =>\n    y = x * 2\n    y + y\nplot(f(close) + f(open) + f(close))\n`)
    expect(on.text).toBe(off.text)
    expect(on.answer.outputs[0].formula).toMatch(/close/)
    expect(on.answer.outputs[0].formula).toMatch(/open/)
  })

  it('⛔ a name set again below its first read keeps both its values', () => {
    const { off, on } = both(`${head}x = close\na = x + x\nx := open\nb = x + x\nplot(a + a - b - b)\n`)
    expect(on.text).toBe(off.text)
    expect(on.counters).toEqual(off.counters)
  })

  it('⛔ two settings that fold to one named number keep their own ids', () => {
    const src = `${head}base = 14\na = input.int(base, "A")\nb = input.int(base, "B")\n`
      + 'plot(ta.sma(close, a) + ta.sma(close, a) + ta.ema(close, b) + ta.ema(close, b) + base)\n'
    const { off, on } = both(src)
    expect(on.text).toBe(off.text)
    expect(on.replayed).toBeGreaterThan(0)
    const ids = (r) => { const out = []; const walk = (n) => { if (!n || typeof n !== 'object') return; if (n.type === 'num') out.push([n.value, n.__uctParamId || null]); for (const c of n.args || []) walk(c) }; walk(r.answer.outputs[0].ast); return out }
    expect(ids(on)).toEqual(ids(off))
  })

  it('⛔ a refused name refuses again with its own words and place, once per reader', () => {
    const { off, on } = both(`${head}bad = ta.nosuch(close, 3)\nc = bad + bad\nplot(c)\nplot(close > bad ? bad : 1)\nplot(c * 2)\n`)
    expect(on.text).toBe(off.text)
    expect(on.answer.outputs.every((o) => o.refusal)).toBe(true)
  })

  it('⛔ a step limit is met at the same step, with the same words', () => {
    const source = `${head}${doubled(12)}plot(a12)\n`
    for (const maxSteps of [500, 5000, 20000]) {
      const { off, on } = both(source, { maxSteps })
      expect(on.text, `at ${maxSteps} steps`).toBe(off.text)
      expect(on.text).toMatch(/resolution steps/)
      expect(on.counters).toEqual(off.counters)
    }
  })

  it('⛔ a depth limit is met at the same depth, by a name first read where it still fitted', () => {
    const nested = `${head}${doubled(4)}plot(a4 + (1 - (2 - (3 - (4 - (5 - (6 - a4)))))))\n`
    const named = `${head}${doubled(3)}b = 1 - (2 - (3 - (4 - a3)))\nplot(a3 + b)\n`
    for (const source of [nested, named]) {
      const met = new Set()
      for (let maxDepth = 2; maxDepth <= 20; maxDepth += 1) {
        const { off, on } = both(source, { maxDepth })
        expect(on.text, `at ${maxDepth} levels`).toBe(off.text)
        expect(on.counters, `at ${maxDepth} levels`).toEqual(off.counters)
        met.add(/nested past/.test(on.text))
      }
      expect([...met].sort(), 'both sides of the limit were tried').toEqual([false, true])
    }
  })

  /** A Resolver caught at its read of `name`, and a way to ask it again and see whether a kept read answered. */
  function caught(source, name) {
    let seen = null
    const init = Resolver.prototype.readBinding
    Resolver.prototype.readBinding = function (bound, tok, n) {
      if (n === name && !seen) seen = { r: this, bound, tok, env: this.env }
      return init.call(this, bound, tok, n)
    }
    try { translatePine(source, { strict: true, budgetMs: 0 }) } finally { Resolver.prototype.readBinding = init }
    const { r, bound, tok, env } = seen
    const ask = (at = tok) => {
      const replay = Resolver.prototype.replayRead
      let served = 0
      Resolver.prototype.replayRead = function (...a) { served += 1; return replay.apply(this, a) }
      const was = r.env
      r.env = env
      let tree = null
      let error = null
      try { tree = r.resolveBinding(bound, at, name) } catch (err) { error = err } finally { Resolver.prototype.replayRead = replay; r.env = was }
      return { served, tree, error }
    }
    return { ask, tok, forget: () => { r.keptReads = new WeakMap(); r.keptFields = null } }
  }

  it('⛔ a kept number is nobody\'s own: an id written on one reader\'s copy reaches no other reader', () => {
    const { ask } = caught(`${head}base = 14\nplot(close + base)\n`, 'base')
    const stamp = (n, id) => Object.defineProperty(n, '__uctParamId', { value: id, enumerable: false, configurable: true })
    ask()
    const first = ask()
    expect([first.tree.type, first.tree.value]).toEqual(['num', 14])
    stamp(first.tree, 'one')
    const second = ask()
    expect(second.served, 'control: the second is a kept read').toBe(1)
    expect(second.tree.__uctParamId).toBe(undefined)
    stamp(second.tree, 'two')
    expect(ask().tree.__uctParamId).toBe(undefined)
  })

  it('⛔ the number the first reader got is not the one that is kept', () => {
    const { ask, forget } = caught(`${head}base = 14\nplot(close + base)\n`, 'base')
    forget() // the translation above kept it already
    const r = ask()
    expect(r.served, 'control: the first is really read').toBe(0)
    Object.defineProperty(r.tree, '__uctParamId', { value: 'one', enumerable: false, configurable: true })
    const next = ask()
    expect(next.served, 'control: the second is a kept read').toBe(1)
    expect(next.tree.__uctParamId).toBe(undefined)
  })

  it('⛔ a refusal is kept for the place it was read at, and each reader gets its own', () => {
    const { ask, tok } = caught(`${head}bad = ta.nosuch(close, 3)\nplot(bad)\n`, 'bad')
    ask()
    const again = ask()
    expect(again.served, 'control: the same place is answered from the kept refusal').toBe(1)
    const other = ask({ ...tok, line: tok.line + 1 })
    expect(other.served).toBe(0)
    expect(other.error.guard).toBe(again.error.guard)
    ask()
    expect(ask().error).not.toBe(again.error)
  })

  it('⭐⛔ every field a Resolver has is in the key: move any one and the kept read is not served', () => {
    let seen = null
    const init = Resolver.prototype.readBinding
    Resolver.prototype.readBinding = function (bound, tok, name) {
      const out = init.call(this, bound, tok, name)
      if (name === 'mid') seen = { r: this, bound, tok, env: this.env }
      return out
    }
    try { translatePine(`${head}mid = close * 2\nplot(mid + 1)\n`, { strict: true, budgetMs: 0 }) } finally { Resolver.prototype.readBinding = init }
    const { r, bound, tok } = seen
    let served = 0
    const replay = Resolver.prototype.replayRead
    Resolver.prototype.replayRead = function (...a) { served += 1; return replay.apply(this, a) }
    try {
      const ask = () => { served = 0; try { r.resolveBinding(bound, tok, 'mid') } catch { /* a field moved to nonsense may refuse */ } return served }
      ask()
      expect(ask(), 'control: nothing moved, so the kept read is served').toBe(1)
      // moved exactly by a replay, or compared by what they hold (the rails above); the budgets below are the limits
      const counters = ['budgetSteps', 'depth', 'peakDepth', 'pastReads', 'cycleReads', 'touchedReads', 'keptReads', 'keptFields']
      const fields = Object.keys(r).filter((k) => !counters.includes(k))
      expect(fields.length).toBeGreaterThan(70)
      for (const k of fields) {
        // only a dozen answers are kept per name, so each field starts from a fresh one: without this the thirteenth
        // field finds the first answer gone and passes whatever the key holds
        r.keptReads = new WeakMap()
        r.keptFields = null
        ask()
        expect(ask(), `control before \`${k}\`: the kept read is served`).toBe(1)
        const was = r[k]
        // another value of the same kind, so the read itself can still run
        r[k] = was instanceof Map ? new Map(was) : was instanceof Set ? new Set(was) : Array.isArray(was) ? [...was, { seed: 1 }]
          : typeof was === 'number' ? (Number.isFinite(was) ? was + 1 : 1e15) : typeof was === 'boolean' ? !was : typeof was === 'function' ? (...a) => was(...a) : { other: k }
        const got = k === 'frames' ? (r[k] = [[{ kind: 'expr', node: {}, env: r.env }]], ask()) : ask()
        r[k] = was
        r.keptFields = null
        if (k === 'stack') continue // an empty cycle stack in place of an empty one is the same state
        expect(got, `\`${k}\` moved and the kept read was still served`).toBe(0)
      }
    } finally { Resolver.prototype.replayRead = replay }
  })
})
