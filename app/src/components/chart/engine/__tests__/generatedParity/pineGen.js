// app/src/components/chart/engine/__tests__/generatedParity/pineGen.js
//
// ─── SMALL VALID PINE SCRIPTS, FROM A SEED ──────────────────────────────────────────────────
//
// `generatePine(seed)` is a TREE (statements and typed expressions); `printPine(tree)` is the script. The tree is what
// the shrinker cuts, what the renamer renames and what `pineReference.js` walks, so none of them parses Pine.
//
// ⭐ THE WEIGHTS are how many of the 266 scripts in `corpus/committed` use each construct (`CORPUS_COUNTS`, counted by
// `tools/generated_script_parity.mjs --census`), so the mix is what members paste and not what is easy to write.
// Rare constructs are kept at a floor: a bug in `varip` is still a wrong number.
import { rngOf } from './rng.js'

/** Scripts of `corpus/committed` (of 266) using each construct, 2026-12-22. */
export const CORPUS_COUNTS = Object.freeze({
  ternary: 243, if: 222, reassign: 220, udf: 200, histFixed: 200, var: 194, inputInt: 193, inputBool: 160, label: 130,
  for: 122, line: 118, inputFloat: 101, tuple: 104, histDynamic: 104, nz: 122, tostring: 124, array: 78, switch: 70,
  compound: 70, security: 91, box: 66, table: 68, modulo: 47, while: 25, varip: 3, ifValue: 22,
})
const FLOOR = 12
const W = Object.fromEntries(Object.entries(CORPUS_COUNTS).map(([k, n]) => [k, Math.max(FLOOR, n)]))
const P = (k) => W[k] / 266

/** Float-valued `ta.*`: weight = corpus scripts, `len` how its length may be written ('any' takes a changing one). */
const TA_FLOAT = {
  highest: { w: 74, args: 'sl', len: 'any' }, lowest: { w: 67, args: 'sl', len: 'any' }, sma: { w: 76, args: 'sl', len: 'any' },
  ema: { w: 63, args: 'sl', len: 'simple' }, atr: { w: 73, args: 'l', len: 'simple' }, change: { w: 59, args: 'sl', len: 'any' },
  rsi: { w: 32, args: 'sl', len: 'simple' }, valuewhen: { w: 39, args: 'bso' }, rma: { w: 21, args: 'sl', len: 'simple' },
  stdev: { w: 22, args: 'sl', len: 'any' }, wma: { w: 22, args: 'sl', len: 'any' }, vwma: { w: 16, args: 'sl', len: 'any' },
  hma: { w: 14, args: 'sl', len: 'simple' }, cum: { w: 14, args: 's' }, linreg: { w: 15, args: 'slo', len: 'any' },
  pivothigh: { w: 45, args: 'spp' }, pivotlow: { w: 45, args: 'spp' }, cci: { w: 12, args: 'sl', len: 'any' },
  mom: { w: 12, args: 'sl', len: 'any' }, roc: { w: 12, args: 'sl', len: 'any' }, tr: { w: 12, args: 't' },
  median: { w: 12, args: 'sl', len: 'any' }, percentrank: { w: 12, args: 'sl', len: 'any' }, swma: { w: 12, args: 's' },
  variance: { w: 12, args: 'sl', len: 'any' }, dev: { w: 12, args: 'sl', len: 'any' }, stoch: { w: 12, args: 'sssl', len: 'any' },
}
const TA_INT = { barssince: { w: 22, args: 'b' }, highestbars: { w: 12, args: 'sl' }, lowestbars: { w: 12, args: 'sl' } }
const TA_BOOL = { crossover: { w: 77, args: 'ss' }, crossunder: { w: 76, args: 'ss' }, cross: { w: 12, args: 'ss' },
  rising: { w: 12, args: 'sl' }, falling: { w: 12, args: 'sl' } }
const MATH = { max: 105, min: 94, abs: 94, round: 70, pow: 36, avg: 30, sqrt: 33, floor: 29, sign: 21, exp: 19, log: 14, ceil: 12, sum: 19, round2: 40 }

export const SOURCES = Object.freeze(['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'volume'])

const num = (v) => ({ k: 'num', v })
const name = (n) => ({ k: 'name', n })
const bin = (op, a, b) => ({ k: 'bin', op, a, b })
const call = (f, ...args) => ({ k: 'call', f, args })

class Gen {
  constructor(seed) {
    this.r = rngOf(seed)
    this.version = Number(this.r.weighted({ 4: 71, 5: 119, 6: 76 }))
    this.next = 0
    this.scopes = [[]]       // [{name, type, mutable, simple}]
    this.funcs = []
    this.depthInBlock = 0
    this.noTa = 0            // inside a loop, or a place where a stateful call changes the question asked
    this.plots = 0
    // ⭐ half of the scripts keep to what BOTH engines read (no loop, array, `switch` or value block), so the two-engine
    // question is asked often; the other half use everything
    this.both = this.r.chance(0.5)
  }

  fresh(prefix) { this.next += 1; return `${prefix}${this.next}` }
  declare(n, type, extra = {}) { this.scopes[this.scopes.length - 1].push({ name: n, type, ...extra }); return n }
  visible(type, test = () => true) { return this.scopes.flat().filter((v) => v.type === type && test(v)) }
  within(fn) { this.scopes.push([]); try { return fn() } finally { this.scopes.pop() } }

  // ─── expressions, by type ───
  float(d = 0) {
    const { r } = this
    const vars = this.visible('float')
    if (d >= 3 || r.chance(0.18 + d * 0.16)) {
      if (vars.length && r.chance(0.6)) return name(r.pick(vars).name)
      if (r.chance(0.12)) return num(r.pick([0.5, 1.5, 2.0, 0.1, 100.0, 3.0]))
      return name(r.pick(SOURCES))
    }
    const kind = r.weighted({
      arith: 260, ta: this.noTa ? 0 : 230, math: 110, ternary: W.ternary, hist: W.histFixed, histDyn: W.histDynamic,
      nz: W.nz, na: 8, fn: this.funcs.some((f) => f.type === 'float') && !this.noTa ? W.udf : 0, ofInt: 30, neg: 14, fixnan: 12,
    })
    switch (kind) {
      case 'arith': return bin(r.weighted({ '+': 5, '-': 6, '*': 4, '/': 4, '%': 1 }), this.float(d + 1), r.chance(0.3) ? num(r.pick([2, 3, 100, 0.5, 0])) : this.float(d + 1))
      case 'ta': return this.ta(TA_FLOAT, d)
      case 'math': return this.math(d)
      case 'ternary': return { k: 'cond', c: this.bool(d + 1), a: this.float(d + 1), b: r.chance(0.2) ? { k: 'na', t: 'float' } : this.float(d + 1) }
      case 'hist': return this.hist('float', num(r.pick([1, 1, 1, 2, 3, 5, 10])), d)
      case 'histDyn': return this.hist('float', this.offset(), d)
      case 'nz': return r.chance(0.6) ? call('nz', this.float(d + 1)) : call('nz', this.float(d + 1), this.float(d + 1))
      case 'fn': { const f = r.pick(this.funcs.filter((x) => x.type === 'float')); return { k: 'ufn', f: f.name, args: f.params.map(() => this.float(d + 1)) } }
      case 'ofInt': return bin('*', this.int(d + 1), this.float(d + 1))
      case 'neg': return { k: 'un', op: '-', e: this.float(d + 1) }
      case 'fixnan': return this.noTa ? name('close') : call('fixnan', this.float(d + 1))
      default: return { k: 'na', t: 'float' }
    }
  }

  /** A history read of a NAME or a call, as Pine allows (never of a literal). */
  hist(type, off, d) {
    const vars = this.visible(type)
    if (type === 'float' && !this.noTa && this.r.chance(0.12)) return { k: 'hist', e: this.ta(TA_FLOAT, d + 1), o: off }
    const e = vars.length && this.r.chance(0.65) ? name(this.r.pick(vars).name) : name(type === 'bool' ? null : this.r.pick(SOURCES))
    if (e.n === null) return this.compare(2)
    return { k: 'hist', e, o: off }
  }

  /** A changing offset that is never negative and never far: what `max_bars_back` never has to be told. */
  offset() {
    const ints = this.visible('int', (v) => v.small)
    if (ints.length && this.r.chance(0.5)) return name(this.r.pick(ints).name)
    return this.r.chance(0.5) ? bin('%', name('bar_index'), num(this.r.int(2, 7)))
      : { k: 'cond', c: this.compare(2), a: num(this.r.int(1, 4)), b: num(this.r.int(0, 6)) }
  }

  length(kind) {
    const { r } = this
    const fixed = this.visible('int', (v) => v.simple)
    if (fixed.length && r.chance(0.45)) return name(r.pick(fixed).name)
    if (kind === 'any' && this.version >= 5 && r.chance(0.2)) {
      return r.chance(0.5) ? bin('+', bin('%', name('bar_index'), num(r.int(2, 9))), num(r.int(1, 4)))
        : { k: 'cond', c: this.compare(2), a: num(r.int(2, 5)), b: num(r.int(6, 14)) }
    }
    return num(r.pick([1, 2, 3, 5, 7, 10, 14, 20]))
  }

  ta(table, d) {
    const f = this.r.weighted(Object.fromEntries(Object.entries(table).map(([k, v]) => [k, v.w])))
    const spec = table[f]
    const args = [...spec.args].map((a) => {
      if (a === 's') return this.r.chance(0.55) ? name(this.r.pick(SOURCES)) : this.float(d + 1)
      if (a === 'l') return this.length(spec.len)
      if (a === 'b') return this.bool(d + 1)
      if (a === 'o') return num(this.r.pick([0, 0, 1, 2]))
      if (a === 'p') return num(this.r.pick([1, 2, 3, 5]))
      return { k: 'bool', v: this.r.chance(0.6) }
    })
    return call(`ta.${f}`, ...args)
  }

  math(d) {
    const f = this.r.weighted(MATH)
    const x = () => this.float(d + 1)
    if (f === 'max' || f === 'min' || f === 'avg') return call(`math.${f}`, x(), x(), ...(this.r.chance(0.2) ? [x()] : []))
    if (f === 'pow') return call('math.pow', x(), num(this.r.pick([2, 3, 0.5, -1])))
    if (f === 'round2') return call('math.round', x(), num(this.r.int(0, 4)))
    if (f === 'sum') return this.noTa ? call('math.abs', x()) : call('math.sum', x(), this.length('any'))
    if (f === 'sqrt' || f === 'log') return call(`math.${f}`, this.r.chance(0.7) ? call('math.abs', x()) : x())
    if (f === 'exp') return call('math.exp', bin('/', x(), num(1000)))
    return call(`math.${f}`, x())
  }

  int(d = 0) {
    const { r } = this
    const vars = this.visible('int')
    if (d >= 3 || r.chance(0.35)) return vars.length && r.chance(0.6) ? name(r.pick(vars).name) : (r.chance(0.6) ? name('bar_index') : num(r.int(0, 9)))
    const kind = r.weighted({ arith: 40, mod: W.modulo, ternary: 60, ta: this.noTa ? 0 : 40, round: 12, toInt: 12, hist: 30, div: 12 })
    if (kind === 'arith') return bin(r.pick(['+', '-', '*']), this.int(d + 1), num(r.int(1, 5)))
    if (kind === 'mod') return bin('%', this.int(d + 1), num(r.int(2, 6)))
    if (kind === 'ternary') return { k: 'cond', c: this.bool(d + 1), a: this.int(d + 1), b: this.int(d + 1) }
    if (kind === 'ta') return this.ta(TA_INT, d)
    if (kind === 'round') return call(r.pick(['math.round', 'math.floor', 'math.ceil']), this.float(d + 1))
    if (kind === 'toInt') return call('int', this.float(d + 1))
    if (kind === 'div') return call('int', bin('/', this.int(d + 1), num(r.int(2, 5))))
    return vars.length ? { k: 'hist', e: name(r.pick(vars).name), o: num(r.int(1, 3)) } : name('bar_index')
  }

  compare(d) {
    const { r } = this
    if (r.chance(0.2)) return bin(r.pick(['==', '!=', '>', '<']), bin('%', name('bar_index'), num(r.int(2, 6))), num(r.int(0, 3)))
    return bin(r.weighted({ '>': 5, '<': 5, '>=': 2, '<=': 2, '==': 1, '!=': 1 }), this.float(d + 1), r.chance(0.25) ? num(r.pick([0, 50, 100])) : this.float(d + 1))
  }

  bool(d = 0) {
    const { r } = this
    const vars = this.visible('bool')
    if (vars.length && r.chance(0.3)) return name(r.pick(vars).name)
    if (d >= 3) return this.compare(3)
    const kind = r.weighted({ compare: 200, and: 50, or: 30, not: 20, ta: this.noTa ? 0 : 60, na: 113, hist: vars.length ? 25 : 0 })
    if (kind === 'and' || kind === 'or') return bin(kind, this.bool(d + 1), this.bool(d + 1))
    if (kind === 'not') return { k: 'un', op: 'not', e: this.bool(d + 1) }
    if (kind === 'ta') return this.ta(TA_BOOL, d)
    if (kind === 'na') return call('na', this.float(d + 1))
    if (kind === 'hist') return { k: 'hist', e: name(r.pick(vars).name), o: num(r.int(1, 3)) }
    return this.compare(d)
  }

  text(d = 1) {
    const { r } = this
    if (r.chance(0.25)) return call('str.tostring', this.int(d + 1))
    const v = call('str.tostring', this.float(d + 1), ...(r.chance(0.6) ? [{ k: 'str', v: r.pick(['#.##', '0.00', '#', '#.####', '0.0', '#,###.##']) }] : []))
    return r.chance(0.3) ? bin('+', { k: 'str', v: r.pick(['v ', 'P: ', 'x=']) }, v) : v
  }

  of(type, d = 0) { return type === 'float' ? this.float(d) : type === 'int' ? this.int(d) : this.bool(d) }

  // ─── statements ───
  assignment(d = 0) {
    const targets = this.scopes.flat().filter((v) => v.mutable)
    if (!targets.length) return null
    const t = this.r.pick(targets)
    if (t.type !== 'bool' && this.version >= 5 && this.r.chance(P('compound'))) return { k: 'set', op: this.r.pick(['+=', '-=', '+=', '*=']), n: t.name, e: t.type === 'int' ? num(this.r.int(1, 3)) : this.float(d + 1) }
    if (t.type === 'int') return { k: 'set', op: ':=', n: t.name, e: this.r.chance(0.5) ? bin('+', name(t.name), num(1)) : this.int(d + 1) }
    // half of what a member writes into a state reads that state
    const e = t.type === 'float' && this.r.chance(0.45) ? bin(this.r.pick(['+', '-']), this.r.chance(0.3) ? call('nz', { k: 'hist', e: name(t.name), o: num(1) }) : name(t.name), this.float(d + 1)) : this.of(t.type, d + 1)
    return { k: 'set', op: ':=', n: t.name, e }
  }

  block(size, inLoop = false) {
    return this.within(() => {
      const out = []
      for (let i = 0; i < size; i += 1) {
        if (!inLoop && this.r.chance(0.2)) out.push(this.declaration(''))
        else out.push(this.assignment() || this.declaration(''))
      }
      if (!out.some((s) => s.k === 'set')) { const a = this.assignment(); if (a) out.push(a) }
      return out
    })
  }

  declaration(mode, type = this.r.weighted({ float: 70, int: 18, bool: 18 })) {
    const init = mode ? (type === 'float' ? this.r.pick([num(0.0), { k: 'na', t: 'float' }, name('close')]) : type === 'int' ? num(0) : { k: 'bool', v: false }) : this.of(type)
    const n = this.fresh({ float: 'f', int: 'i', bool: 'b' }[type])
    this.declare(n, type, { mutable: !!mode || this.r.chance(0.35) })
    return { k: 'decl', mode, type, n, e: init }
  }

  statement() {
    const { r, version } = this
    const kind = r.weighted({
      decl: 330, if: this.both ? W.if / 2 : W.if, assign: this.both ? 40 : 120, tuple: W.tuple, security: W.security / 2,
      ...(this.both ? {} : { ifValue: W.ifValue + 20, switch: version >= 5 ? W.switch : 0, for: W.for, while: version >= 5 ? W.while : 0, array: W.array }),
    })
    if (kind === 'if') {
      const c = this.bool()
      const then = this.block(r.int(1, 2))
      return { k: 'if', c, then, els: r.chance(0.5) ? this.block(r.int(1, 2)) : null, elif: r.chance(0.25) ? { c: this.bool(), then: this.block(1) } : null }
    }
    if (kind === 'assign') return this.assignment() || this.declaration('')
    if (kind === 'ifValue') {
      const s = { k: 'ifValue', type: 'float', c: this.bool(), a: this.float(1), b: r.chance(0.7) ? this.float(1) : null, n: this.fresh('f') }
      this.declare(s.n, 'float', { mutable: r.chance(0.3) })
      return s
    }
    if (kind === 'switch') {
      const subject = r.chance(0.5) ? bin('%', name('bar_index'), num(r.int(3, 5))) : null
      const arms = Array.from({ length: r.int(2, 3) }, (_, i) => ({ c: subject ? num(i) : this.bool(1), e: this.float(1) }))
      const s = { k: 'switch', type: 'float', subject, arms, def: r.chance(0.75) ? this.float(1) : null, n: this.fresh('f') }
      this.declare(s.n, 'float')
      return s
    }
    if (kind === 'for' || kind === 'while') return this.loop(kind)
    if (kind === 'tuple') return this.tuple()
    if (kind === 'array') return this.array()
    if (kind === 'security') return this.security()
    return this.declaration('')
  }

  loop(kind) {
    const { r } = this
    const acc = this.fresh('f')
    this.declare(acc, 'float', { mutable: true })
    const v = this.fresh(kind === 'for' ? 'k' : 'w')
    const to = num(r.int(1, 6))
    this.noTa += 1
    const body = this.within(() => {
      this.declare(v, 'int', { small: true })
      const read = r.chance(0.6) ? { k: 'hist', e: name(r.pick(SOURCES)), o: name(v) } : this.float(1)
      const out = [{ k: 'set', op: ':=', n: acc, e: bin('+', name(acc), read) }]
      if (r.chance(0.35)) out.unshift({ k: 'if', c: this.compare(1), then: [{ k: r.chance(0.5) ? 'break' : 'continue' }], els: null, elif: null })
      return out
    })
    this.noTa -= 1
    if (kind === 'while') body.unshift({ k: 'set', op: ':=', n: v, e: bin('+', name(v), num(1)) })
    const init = { k: 'decl', mode: '', type: 'float', n: acc, e: num(0.0) }
    return kind === 'for' ? { k: 'many', body: [init, { k: 'for', v, a: num(r.pick([0, 0, 1])), b: to, by: r.chance(0.2) ? num(2) : null, body }] }
      : { k: 'many', body: [init, { k: 'decl', mode: '', type: 'int', n: v, e: num(0) }, { k: 'while', c: bin('<', name(v), to), body }] }
  }

  tuple() {
    const { r } = this
    const fns = this.funcs.filter((f) => f.type === 'tuple')
    const a = this.fresh('f')
    const b = this.fresh('f')
    let e
    let names = [a, b]
    if (fns.length && r.chance(0.7)) { const f = r.pick(fns); e = { k: 'ufn', f: f.name, args: f.params.map(() => this.float(1)) } }
    else {
      const which = r.pick(['macd', 'bb', 'dmi', 'supertrend'])
      if (which === 'macd') { names = [a, b, this.fresh('f')]; e = call('ta.macd', name('close'), num(5), num(9), num(4)) }
      else if (which === 'bb') { names = [a, b, this.fresh('f')]; e = call('ta.bb', name(r.pick(['close', 'hl2'])), num(r.pick([5, 20])), num(2)) }
      else if (which === 'dmi') { names = [a, b, this.fresh('f')]; e = call('ta.dmi', num(7), num(7)) }
      else e = this.version >= 4 ? call('ta.supertrend', num(3), num(7)) : null
    }
    names.forEach((n) => this.declare(n, 'float'))
    return { k: 'tuple', names, e }
  }

  array() {
    const { r } = this
    const n = this.fresh('a')
    const cap = r.int(2, 6)
    const out = this.fresh('f')
    const e = this.float(1)
    const use = r.pick(['avg', 'sum', 'max', 'min', 'get0', 'getLast', 'size', 'loop', 'median', 'stdev'])
    const when = r.chance(0.35) ? this.compare(1) : null
    this.declare(out, 'float')
    return { k: 'array', n, cap, e, use, out, front: r.chance(0.4), when }
  }

  security() {
    const { r } = this
    const n = this.fresh('f')
    const tf = r.pick(['', 'D', 'W', 'M'])
    const e = r.chance(0.5) ? name(r.pick(['close', 'high', 'low', 'open'])) : r.chance(0.5) ? call(`ta.${r.pick(['sma', 'ema', 'highest'])}`, name('close'), num(r.pick([3, 5]))) : { k: 'hist', e: name('close'), o: num(1) }
    this.declare(n, 'float')
    return { k: 'security', n, tf, e, look: r.chance(0.25) && e.k === 'hist' }
  }

  func(i) {
    const { r } = this
    const f = { k: 'func', name: `g${i}`, params: ['p', 'q'].slice(0, r.int(1, 2)).map((p) => `${p}${i}`), type: r.chance(0.3) ? 'tuple' : 'float', body: [] }
    const outer = this.scopes
    this.scopes = [[]]
    f.params.forEach((p) => this.declare(p, 'float'))
    const n = r.int(0, 3)
    for (let k = 0; k < n; k += 1) {
      const which = r.weighted({ var: W.var, decl: 120, if: 60, ifv: 20 })
      if (which === 'var') { f.body.push(this.declaration('var', 'float')); const a = this.assignment(); if (a) f.body.push(a) }
      else if (which === 'if') { const c = this.bool(1); f.body.push({ k: 'if', c, then: this.block(1), els: null, elif: null }) }
      else f.body.push(this.declaration('', 'float'))
    }
    f.ret = f.type === 'tuple' ? [this.float(1), this.float(1)] : [this.float(1)]
    this.scopes = outer
    this.funcs.push(f)
    return f
  }

  drawing() {
    const { r } = this
    const kind = r.weighted({ label: W.label, line: W.line, box: W.box, table: W.table, trail: 60 })
    const c = kind === 'table' ? { k: 'islast' } : r.chance(0.25) ? { k: 'islast' } : this.bool(1)
    const y = () => (r.chance(0.5) ? name(r.pick(['high', 'low', 'close'])) : this.float(2))
    const x = bin('-', name('bar_index'), num(r.int(1, 6)))
    if (kind === 'label') return { k: 'draw', kind, c, y: y(), text: this.text() }
    if (kind === 'line') return { k: 'draw', kind, c, x, y: y(), y2: y() }
    if (kind === 'box') return { k: 'draw', kind, c, x, y: name('high'), y2: name('low') }
    if (kind === 'trail') return { k: 'draw', kind, c, n: this.fresh('h'), y: y(), text: this.text() }
    return { k: 'draw', kind, c, n: this.fresh('t'), text: this.text(), text2: this.text() }
  }

  script() {
    const { r } = this
    const body = []
    const inputs = r.int(0, 3)
    for (let i = 0; i < inputs; i += 1) {
      const t = r.weighted({ int: W.inputInt, float: W.inputFloat, bool: W.inputBool })
      const n = this.fresh('in')
      const v = t === 'int' ? r.pick([2, 3, 5, 9, 14]) : t === 'float' ? r.pick([0.5, 1.5, 2.0]) : r.chance(0.5)
      this.declare(n, t, t === 'int' ? { simple: true, small: true } : {})
      body.push({ k: 'input', t, n, v })
    }
    if (r.chance(P('udf'))) { const n = r.int(1, 2); for (let i = 0; i < n; i += 1) body.push(this.func(i)) }
    if (r.chance(P('var'))) { const n = r.int(1, 2); for (let i = 0; i < n; i += 1) body.push(this.declaration(this.version >= 5 && r.chance(0.08) ? 'varip' : 'var')) }
    const lines = r.int(2, 7)
    for (let i = 0; i < lines; i += 1) body.push(this.statement())
    const seen = this.scopes[0].filter((v) => !v.name.startsWith('in'))
    const want = r.int(1, 3)
    // the newest names first: a plot of the last thing computed reaches the most of the script
    for (const v of seen.slice(-want).reverse()) body.push({ k: 'plot', e: v.type === 'bool' ? { k: 'cond', c: name(v.name), a: num(1), b: num(0) } : name(v.name), title: `p${this.plots++}` })
    if (r.chance(0.6)) body.push({ k: 'plot', e: this.float(0), title: `p${this.plots++}` })
    if (r.chance(0.4)) body.push(this.drawing())
    return { version: this.version, body }
  }
}

export function generatePine(seed) { return { seed, ...new Gen(seed).script() } }

// ─── the printer ──────────────────────────────────────────────────────────────────────────
const V4 = { 'str.tostring': 'tostring', 'math.round': 'round' }
const fname = (f, v) => (v >= 5 ? f : V4[f] || f.replace(/^(ta|math)\./, ''))
const PREC = { or: 1, and: 2, '==': 3, '!=': 3, '>': 4, '<': 4, '>=': 4, '<=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6 }
const numText = (n) => (Number.isInteger(n.v) && n.f ? `${n.v}.0` : String(n.v))

export function exprText(e, v, m = (n) => n) {
  const go = (x, p = 0) => {
    switch (x.k) {
      case 'num': return x.v < 0 ? `(${numText(x)})` : numText(x)
      case 'str': return `"${x.v}"`
      case 'bool': return String(x.v)
      case 'na': return 'na'
      case 'name': return m(x.n)
      case 'islast': return 'barstate.islast'
      case 'un': return x.op === 'not' ? `(not ${go(x.e, 9)})` : `(-${go(x.e, 9)})`
      case 'cond': return `(${go(x.c, 1)} ? ${go(x.a, 1)} : ${go(x.b, 1)})`
      case 'hist': return x.e.k === 'name' || x.e.k === 'call' ? `${go(x.e, 9)}[${go(x.o)}]` : `(${go(x.e)})[${go(x.o)}]`
      case 'ufn': return `${m(x.f)}(${x.args.map((a) => go(a)).join(', ')})`
      case 'call':
        if (x.f === 'ta.tr') return `${fname('ta.tr', v)}(${go(x.args[0])})`
        return `${fname(x.f, v)}(${x.args.map((a) => go(a)).join(', ')})`
      case 'bin': { const q = PREC[x.op]; const s = `${go(x.a, q)} ${x.op} ${go(x.b, q + 1)}`; return q < p ? `(${s})` : s }
      default: throw new Error(`printer: ${x.k}`)
    }
  }
  return go(e)
}

/** @param {{rename?: (n: string) => string, spaced?: boolean}} o `rename` maps every name the script declares; `spaced`
 *  puts a blank line and a comment before every top-level statement. */
export function printPine(tree, { rename = (n) => n, spaced = false } = {}) {
  const v = tree.version
  const own = declaredNames(tree)
  const m = (n) => (own.has(n) ? rename(n) : n)
  const x = (e) => exprText(e, v, m)
  const out = []
  const w = (d, s) => out.push('    '.repeat(d) + s)
  const init = (e) => (e.k === 'num' && Number.isInteger(e.v) ? `${e.v}.0` : x(e))
  const st = (s, d) => {
    switch (s.k) {
      case 'input':
        if (v >= 5) w(d, `${m(s.n)} = input.${s.t}(${s.t === 'float' && Number.isInteger(s.v) ? `${s.v}.0` : s.v}, "${s.n}")`)
        else w(d, `${m(s.n)} = input(${s.v}, "${s.n}", type = input.${{ int: 'integer', float: 'float', bool: 'bool' }[s.t]})`)
        break
      case 'func':
        w(d, `${m(s.name)}(${s.params.map(m).join(', ')}) =>`)
        s.body.forEach((b) => st(b, d + 1))
        w(d + 1, s.ret.length > 1 ? `[${s.ret.map(x).join(', ')}]` : x(s.ret[0]))
        break
      case 'decl': w(d, `${s.mode ? `${s.mode} ` : ''}${s.mode || s.e.k === 'na' || s.typed ? `${s.type} ` : ''}${m(s.n)} = ${s.type === 'float' ? init(s.e) : x(s.e)}`); break
      case 'set': w(d, `${m(s.n)} ${s.op} ${x(s.e)}`); break
      case 'if':
        w(d, `if ${x(s.c)}`); s.then.forEach((b) => st(b, d + 1))
        if (s.elif) { w(d, `else if ${x(s.elif.c)}`); s.elif.then.forEach((b) => st(b, d + 1)) }
        if (s.els) { w(d, 'else'); s.els.forEach((b) => st(b, d + 1)) }
        break
      case 'ifValue': w(d, `float ${m(s.n)} = if ${x(s.c)}`); w(d + 1, x(s.a)); if (s.b) { w(d, 'else'); w(d + 1, x(s.b)) } break
      case 'switch':
        w(d, `float ${m(s.n)} = switch${s.subject ? ` ${x(s.subject)}` : ''}`)
        s.arms.forEach((a) => w(d + 1, `${x(a.c)} => ${x(a.e)}`)); if (s.def) w(d + 1, `=> ${x(s.def)}`)
        break
      case 'many': s.body.forEach((b) => st(b, d)); break
      case 'for': w(d, `for ${m(s.v)} = ${x(s.a)} to ${x(s.b)}${s.by ? ` by ${x(s.by)}` : ''}`); s.body.forEach((b) => st(b, d + 1)); break
      case 'while': w(d, `while ${x(s.c)}`); s.body.forEach((b) => st(b, d + 1)); break
      case 'break': case 'continue': w(d, s.k); break
      case 'tuple': w(d, `[${s.names.map(m).join(', ')}] = ${x(s.e)}`); break
      case 'array': {
        const a = m(s.n)
        w(d, `var ${a} = ${v >= 5 ? 'array.new_float(0)' : 'array.new_float(0)'}`)
        const e = s.when ? d + 1 : d
        if (s.when) w(d, `if ${x(s.when)}`)
        w(e, `array.${s.front ? 'unshift' : 'push'}(${a}, ${x(s.e)})`)
        w(d, `if array.size(${a}) > ${s.cap}`); w(d + 1, `array.${s.front ? 'pop' : 'shift'}(${a})`)
        const some = (t) => `array.size(${a}) > 0 ? ${t} : na`
        const o = m(s.out)
        if (s.use === 'size') w(d, `${o} = array.size(${a}) * 1.0`)
        else if (s.use === 'get0') w(d, `${o} = ${some(`array.get(${a}, 0)`)}`)
        else if (s.use === 'getLast') w(d, `${o} = ${some(`array.get(${a}, array.size(${a}) - 1)`)}`)
        else if (s.use === 'loop') {
          w(d, `${o} = 0.0`); w(d, `if array.size(${a}) > 0`)
          w(d + 1, `for j = 0 to array.size(${a}) - 1`); w(d + 2, `${o} := ${o} + nz(array.get(${a}, j))`)
        } else w(d, `${o} = array.${s.use}(${a})`)
        break
      }
      case 'security': w(d, `${m(s.n)} = ${v >= 5 ? 'request.security' : 'security'}(syminfo.tickerid, "${s.tf}", ${x(s.e)}${s.look ? `, lookahead = barmerge.lookahead_on` : ''})`); break
      case 'plot': w(d, `plot(${x(s.e)}, "${s.title}")`); break
      case 'draw': {
        const t = s.text ? x(s.text) : ''
        if (s.kind === 'trail') w(d, `var label ${m(s.n)} = na`)
        if (s.kind === 'table') w(d, `var table ${m(s.n)} = table.new(position.top_right, 2, 2)`)
        w(d, `if ${x(s.c)}`)
        if (s.kind === 'label') w(d + 1, `label.new(bar_index, ${x(s.y)}, ${t})`)
        if (s.kind === 'line') w(d + 1, `line.new(${x(s.x)}, ${x(s.y)}, bar_index, ${x(s.y2)})`)
        if (s.kind === 'box') w(d + 1, `box.new(${x(s.x)}, ${x(s.y)}, bar_index, ${x(s.y2)})`)
        if (s.kind === 'trail') { w(d + 1, `label.delete(${m(s.n)})`); w(d + 1, `${m(s.n)} := label.new(bar_index, ${x(s.y)}, ${t})`) }
        if (s.kind === 'table') { w(d + 1, `table.cell(${m(s.n)}, 0, 0, ${t})`); w(d + 1, `table.cell(${m(s.n)}, 1, 1, ${x(s.text2)})`) }
        break
      }
      default: throw new Error(`printer: statement ${s.k}`)
    }
  }
  w(0, `//@version=${v}`)
  w(0, `${v >= 5 ? 'indicator' : 'study'}("generated", overlay = true)`)
  tree.body.forEach((s, i) => { if (spaced) { out.push(''); w(0, `// step ${i}`) } st(s, 0) })
  return `${out.join('\n')}\n`
}

/** Every name the script itself declares. */
export function declaredNames(tree) {
  const own = new Set()
  walk(tree.body, (s) => {
    if (typeof s.n === 'string' && s.k !== 'name' && s.k !== 'num') own.add(s.n)
    if (s.k === 'func') { own.add(s.name); s.params.forEach((p) => own.add(p)) }
    if (s.k === 'for') own.add(s.v)
    if (s.k === 'tuple') s.names.forEach((n) => own.add(n))
    if (s.k === 'array') own.add(s.out)
  })
  return own
}
/** Visit every node of a tree (statements and expressions). */
export function walk(node, visit) {
  if (Array.isArray(node)) { node.forEach((x) => walk(x, visit)); return }
  if (!node || typeof node !== 'object') return
  if (typeof node.k === 'string') visit(node)
  for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v, visit)
}
/** Does the answer of this script depend on where its history starts, by what it is written with? A window forgets;
 *  a running total, a recursive average, a state or a bar number does not. */
export function dependsOnStart(tree) {
  let yes = false
  walk(tree.body, (s) => {
    if (s.k === 'decl' && s.mode) yes = true
    if (s.k === 'array' || s.k === 'security' || s.k === 'draw') yes = true
    if (s.k === 'name' && s.n === 'bar_index') yes = true
    if (s.k === 'set' || (s.k === 'hist' && s.e.k === 'call')) yes = true
    if (s.k === 'call' && /^(ta\.(ema|rma|atr|rsi|cum|valuewhen|barssince|macd|dmi|supertrend)|fixnan)$/.test(s.f)) yes = true
  })
  return yes
}
