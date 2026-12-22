// app/src/components/chart/engine/__tests__/generatedParity/jsGen.js
//
// Small JavaScript indicators from a seed, over the `bar.ta` helpers, `bar.set` / `bar.past` series, `bar.state` and plain
// JavaScript. A program is a TREE (`{steps, outs}`; an expression is `{t: [text or expression, ...], y: type}`), so the
// shrinker cuts it without parsing JavaScript. The chart (`jsSandbox.js`) and the server (`script_server_lane.py`) run
// the same text: `generatedJs.test.js` asks the chart's two questions, `tests/test_generated_script_parity.py` holds the
// server to it, digit for digit.
//
// ⛔ `marketCycle`, `eventStats`, `divergence` and `bar.earnings` are left out: they are being changed elsewhere.
import { rngOf } from './rng.js'

const SRC = ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'volume']
/** helper -> its arguments: s source, l length, n small whole number, e an event series, and what it gives */
const TA = {
  sma: 'sl', ema: 'sl', rma: 'sl', wma: 'sl', hma: 'sl', vwma: 'sl', sum: 'sl', highest: 'sl', lowest: 'sl', stdev: 'sl', median: 'sl',
  percentrank: 'sl', linreg: 'sln', correlation: 'ssl', change: 'sl', roc: 'sl', rsi: 'sl', tr: '', atr: 'l', adr: 'l', rvol: 'l', stoch: 'l',
  wpr: 'l', cci: 'l', mfi: 'l', obv: '', vwap: '', cum: 's', sumSince: 'es', highestSince: 'es', lowestSince: 'es', barssince: 'e',
  valuewhen: 'esn', pivothigh: 'PP', pivotlow: 'PP', support: 'l', resistance: 'l', alma: 'sl', mom: 'sl', dev: 'sl', variance: 'sl', cmo: 'sl',
  tsi: 'sll', swma: 's', cog: 'sl', range: 'sl', highestbars: 'sl', lowestbars: 'sl', kcw: 'sl', bbw: 'sl', zscore: 'sl',
}
const TA_BOOL = { crossover: 'ss', crossunder: 'ss', cross: 'ss', rising: 'sl', falling: 'sl' }
const TA_PART = {
  'supertrend(3, 7)': ['value', 'dir'], 'dmi(7, 7)': ['plus', 'minus', 'adx'], "macd('close', 5, 9, 4)": ['macd', 'signal', 'hist'], "bb('close', 10, 2)": ['basis', 'upper', 'lower'],
  'sar()': ['value', 'dir'], 'ichimoku(3, 5, 10)': ['conversion', 'base', 'spanA', 'spanB'], "kc('close', 10, 2)": ['basis', 'upper', 'lower'], 'zigzag(3)': ['price', 'prevPrice'],
  'structure(3, 3)': ['trend', 'swingHigh', 'swingLow'], "pivotPoints('traditional', 'W')": ['p', 'r1', 's1'], 'volumeProfile(20, 8)': ['poc', 'vah', 'val'], 'fvg()': ['open.length'], 'orderBlocks(3)': ['open.length'],
}
/** Helpers whose answer reaches back past any window (a total, an average with a memory, an anchor). */
const REMEMBERS = /ema\(|rma\(|rsi\(|atr\(|obv|vwap|cum\(|Since|barssince|valuewhen|supertrend|dmi|macd|sar|zigzag|structure|tsi|kc|fvg|orderBlocks|bar\.state|bar\.index|support|resistance/

/** Math's functions both hosts answer to the last bit. ⛔ `log`, `exp`, `tanh` and `cbrt` are not among them: the chart's
 *  WebAssembly carries its own maths library and the server uses the machine's, and they part in the last binary digit
 *  (`tests/test_generated_script_parity.py::test_the_maths_library_parts_only_in_the_last_digit` holds how far). */
const MATHS = ['abs', 'sqrt', 'round', 'floor', 'ceil', 'trunc', 'sign']
export const LIBM = ['log', 'exp', 'tanh', 'cbrt']

const e = (y, ...t) => ({ t, y })
class Gen {
  constructor(seed) { this.r = rngOf(seed ^ 0x5bd1e995); this.series = []; this.events = []; this.vars = []; this.n = 0 }
  src() { return `'${this.series.length && this.r.chance(0.45) ? this.r.pick(this.series) : this.r.pick(SRC)}'` }
  args(spec) {
    const { r } = this
    return [...spec].map((a) => (a === 's' ? this.src() : a === 'l' ? String(r.pick([1, 2, 3, 5, 9, 14, 20])) : a === 'n' ? String(r.int(0, 3)) : a === 'P' ? String(r.int(1, 4)) : `'${r.pick(this.events)}'`)).join(', ')
  }
  num(d = 0) {
    const { r } = this
    if (d >= 3 || r.chance(0.2)) return this.vars.length && r.chance(0.6) ? e('num', r.pick(this.vars)) : e('num', `bar.${r.pick(['close', 'open', 'high', 'low', 'volume'])}`)
    switch (r.weighted({ ta: 40, part: 10, arith: 24, pick: 14, past: 12, math: 10, nz: 8, tern: 10, lit: 4 })) {
      case 'ta': { const k = r.pick(Object.keys(TA).filter((n) => this.events.length || !TA[n].includes('e'))); return e('num', `bar.ta.${k}(${this.args(TA[k])})`) }
      case 'part': { const k = r.pick(Object.keys(TA_PART)); return e('num', `bar.ta.${k}.${r.pick(TA_PART[k])}`) }
      case 'arith': return e('num', '(', this.num(d + 1), ` ${r.pick(['+', '-', '*', '/', '%'])} `, this.num(d + 1), ')')
      case 'pick': return e('num', `Math.${r.pick(['max', 'min'])}(`, this.num(d + 1), ', ', this.num(d + 1), ')')
      case 'past': return e('num', `bar.past(${this.src()}, ${r.int(0, 9)})`)
      case 'math': return e('num', `Math.${r.pick(MATHS)}(`, this.num(d + 1), ')')
      case 'nz': return e('num', '(', this.num(d + 1), ' ?? ', this.num(d + 1), ')')
      case 'tern': return e('num', '(', this.bool(d + 1), ' ? ', this.num(d + 1), ' : ', this.num(d + 1), ')')
      default: return e('num', String(r.pick([0, 1, 2, 0.5, 100])))
    }
  }
  bool(d = 0) {
    const { r } = this
    if (r.chance(0.2)) { const k = r.pick(Object.keys(TA_BOOL)); return e('bool', `bar.ta.${k}(${this.args(TA_BOOL[k])})`) }
    if (d < 2 && r.chance(0.25)) return e('bool', '(', this.bool(d + 1), r.pick([' && ', ' || ']), this.bool(d + 1), ')')
    if (r.chance(0.2)) return e('bool', `bar.index % ${r.int(2, 6)} === ${r.int(0, 1)}`)
    return e('bool', '(', this.num(d + 1), ` ${r.pick(['>', '<', '>=', '<='])} `, this.num(d + 1), ')')
  }
  program() {
    const { r } = this
    const steps = []
    const count = r.int(2, 9)
    for (let i = 0; i < count; i += 1) {
      this.n += 1
      const kind = r.weighted({ set: 34, event: 20, let: 24, state: 16, reset: 10, loop: 8 })
      if (kind === 'set') { const n = `s${this.n}`; steps.push(e('step', `bar.set('${n}', `, this.num(), ')')); this.series.push(n) }
      else if (kind === 'event') { const n = `e${this.n}`; steps.push(e('step', `bar.set('${n}', `, this.bool(), ')')); this.events.push(n) }
      else if (kind === 'let') { const n = `v${this.n}`; steps.push(e('step', `const ${n} = `, this.num())); this.vars.push(n) }
      else if (kind === 'state') { const n = `v${this.n}`; steps.push(e('step', `const ${n} = bar.state.${n} = `, r.chance(0.5) ? `(bar.state.${n} ?? 0) * 0.5 + ` : `(bar.state.${n} ?? 0) + `, this.num())); this.vars.push(n) }
      else if (kind === 'reset') { const n = `v${this.n}`; steps.push(e('step', `const ${n} = bar.state.${n} = `, this.bool(), ` ? 0 : (bar.state.${n} ?? 0) + 1`)); this.vars.push(n) }
      else { const n = `v${this.n}`; steps.push(e('step', `let ${n} = 0; for (let k = 0; k < ${r.int(2, 8)}; k++) ${n} += bar.past(${this.src()}, k) ?? 0`)); this.vars.push(n) }
    }
    const outs = Array.from({ length: r.int(1, 4) }, (_, i) => ({ n: `o${i}`, e: i === 0 && this.vars.length ? e('num', this.vars[this.vars.length - 1]) : r.chance(0.2) ? this.bool() : this.num() }))
    return { steps, outs }
  }
}
export const generateJs = (seed) => ({ seed, ...new Gen(seed).program() })
const text = (x) => (typeof x === 'string' ? x : x.t.map(text).join(''))
export function printJs(p) {
  return `indicator({\n  name: 'generated', pane: 'own',\n  outputs: { ${p.outs.map((o) => `${o.n}: { type: '${o.e.y === 'bool' ? 'marker' : 'line'}' }`).join(', ')} },\n  compute(bar) {\n${
    p.steps.map((s) => `    ${text(s)}\n`).join('')}    return { ${p.outs.map((o) => `${o.n}: ${text(o.e)}`).join(', ')} }\n  },\n})\n`
}
export const jsRemembers = (p) => REMEMBERS.test(printJs(p))

/** The smallest program that still `shows` the finding. */
export function shrinkJs(p, shows, maxTries = 400) {
  let best = p
  let tries = 0
  const clone = (x) => JSON.parse(JSON.stringify(x))
  const size = (q) => printJs(q).length
  function* smaller(q) {
    for (let i = 0; i < q.outs.length && q.outs.length > 1; i += 1) { const c = clone(q); c.outs.splice(i, 1); yield c }
    for (let i = q.steps.length - 1; i >= 0; i -= 1) { const c = clone(q); c.steps.splice(i, 1); yield c }
    const at = []
    const visit = (node, path) => { if (typeof node === 'string') return; if (node.y !== 'step') at.push(path); node.t.forEach((k, i) => visit(k, [...path, 't', i])) }
    q.steps.forEach((s, i) => visit(s, ['steps', i])); q.outs.forEach((o, i) => visit(o.e, ['outs', i, 'e']))
    for (const path of at) {
      const node = path.reduce((o, k) => o[k], q)
      const kids = node.t.filter((k) => typeof k !== 'string' && k.y === node.y)
      for (const k of [...kids, e(node.y, node.y === 'bool' ? 'bar.close > bar.open' : 'bar.close'), e(node.y, node.y === 'bool' ? 'true' : '1')]) {
        const c = clone(q); path.slice(0, -1).reduce((o, x) => o[x], c)[path[path.length - 1]] = clone(k); yield c
      }
    }
  }
  for (let moved = true; moved && tries < maxTries;) {
    moved = false
    for (const c of smaller(best)) {
      if (tries >= maxTries) break
      if (size(c) >= size(best)) continue
      tries += 1
      let yes = false
      try { yes = shows(c) } catch { yes = false }
      if (yes) { best = c; moved = true; break }
    }
  }
  return best
}
