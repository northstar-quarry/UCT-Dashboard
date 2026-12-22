// app/src/components/chart/engine/__tests__/generatedParity/pineReference.js
//
// ─── A THIRD ANSWER: THE GENERATED TREE, WALKED BAR BY BAR BY PINE'S WRITTEN RULES ──────────
//
// Most scripts with a loop, an array, a `switch` or a function's own state are drawn by ONE engine in production (the
// bar-by-bar lane), so there is no second engine to disagree. This walks the generator's own tree. It shares no code
// with either engine: no parser, no table, no operator.
//
// ⛔⛔ IT ANSWERS ONLY WHAT PINE'S REFERENCE STATES, and says UNSURE for the rest: an `==` with `na`, a remainder of a
// negative number, a division by zero, a window holding `na`, a stateful call skipped on some bar, a tie in a pivot.
// UNSURE spreads through whatever reads it, a branch decided by it ends the walk, and an UNSURE bar is never compared.
// So a difference here is a documented rule broken, or a mistake in this file; it is never a guess about TradingView.
export const UNSURE = Symbol('unsure')
class Stop extends Error {}
const BREAK = Symbol('break')
const CONTINUE = Symbol('continue')
const isNa = (v) => typeof v === 'number' && Number.isNaN(v)
const field = {
  close: (b) => b.c, open: (b) => b.o, high: (b) => b.h, low: (b) => b.l, volume: (b) => (typeof b.v === 'number' ? b.v : UNSURE),
  hl2: (b) => (b.h + b.l) / 2, hlc3: (b) => (b.h + b.l + b.c) / 3,
}
const finite = (v) => (v === UNSURE || isNa(v) || Number.isFinite(v) ? v : UNSURE)

/** @returns {{plots: Record<string, Array<number|symbol>>, until: number}} */
const nearWhole = (x) => !Number.isInteger(x) && Math.abs(x - Math.round(x)) <= 1e-9 * Math.max(1, Math.abs(x))

export function referenceAnswer(tree, bars) {
  const v6 = tree.version >= 6
  const funcs = new Map(tree.body.filter((s) => s.k === 'func').map((f) => [f.name, f]))
  const plots = {}
  const sites = new Map()      // call-site path -> its memory
  let bar = 0
  let until = bars.length

  const site = (path) => { if (!sites.has(path)) sites.set(path, { last: -1, broken: false, src: [], out: [] }); return sites.get(path) }
  /** The memory of a stateful call, or null once the call has missed a bar (Pine's answer then is a per-site question). */
  const step = (path) => {
    const s = site(path)
    if (s.last !== bar - 1) s.broken = true
    s.last = bar
    return s
  }
  const decide = (v) => { if (v === UNSURE) throw new Stop(); return isNa(v) ? false : !!v }

  // ─── a frame: the names of one scope chain; columns are kept per frame path, so history is per call site ───
  const columns = new Map()
  const colOf = (path, n) => { const k = `${path}|${n}`; if (!columns.has(k)) columns.set(k, []); return columns.get(k) }
  const frame = (path, parent = null, always = true) => ({ path, parent, names: new Map(), always })
  const find = (fr, n) => { for (let f = fr; f; f = f.parent) if (f.names.has(n)) return f; return null }
  const read = (fr, n) => {
    if (n === 'bar_index') return bar
    if (field[n]) return field[n](bars[bar])
    const f = find(fr, n)
    if (!f) throw new Error(`reference: ${n} is not declared`)
    return f.names.get(n)
  }
  const readBack = (fr, n, k) => {
    if (n === 'bar_index') return bar - k >= 0 ? bar - k : NaN
    if (bar - k < 0) return NaN
    if (field[n]) return field[n](bars[bar - k])
    const f = find(fr, n)
    if (k === 0) return f.names.get(n)
    const col = colOf(f.path, n)
    return bar - k in col ? col[bar - k] : UNSURE
  }
  const write = (fr, n, v) => { const f = find(fr, n); f.names.set(n, v); colOf(f.path, n)[bar] = v }
  const declare = (fr, n, v) => { fr.names.set(n, v); colOf(fr.path, n)[bar] = v }

  const num2 = (a, b, op) => {
    if (a === UNSURE || b === UNSURE) return UNSURE
    if (op === '==' || op === '!=') { if (isNa(a) || isNa(b)) return UNSURE; if (a !== b && Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b))) return UNSURE; return op === '==' ? a === b : a !== b }
    if (isNa(a) || isNa(b)) return '<>='.includes(op[0]) ? false : NaN
    // two values a rounding apart: which is larger is a question of the order the engine added them in, not of the rule
    if ('<>='.includes(op[0]) && a !== b && Math.abs(a - b) <= 1e-12 * Math.max(Math.abs(a), Math.abs(b))) return UNSURE
    switch (op) {
      case '+': return finite(a + b)
      case '-': return finite(a - b)
      case '*': return finite(a * b)
      case '/': return b === 0 ? UNSURE : finite(a / b)
      case '%': {
        const m = a % b
        // …and so is a remainder a rounding away from nothing, or from the whole divisor
        return a < 0 || b <= 0 || (m !== 0 && (m < 1e-9 * a || b - m < 1e-9 * a)) ? UNSURE : m
      }
      case '>': return a > b
      case '<': return a < b
      case '>=': return a >= b
      default: return a <= b
    }
  }

  const ev = (e, fr, path) => {
    switch (e.k) {
      case 'num': case 'bool': case 'str': return e.v
      case 'na': return NaN
      case 'name': return read(fr, e.n)
      case 'islast': return bar === bars.length - 1
      case 'un': { const v = ev(e.e, fr, `${path}u`); if (v === UNSURE) return v; return e.op === 'not' ? !decide(v) : -v }
      case 'cond': {
        const c = decide(ev(e.c, fr, `${path}c`))
        return c ? ev(e.a, fr, `${path}a`) : ev(e.b, fr, `${path}b`)
      }
      case 'bin': {
        if (e.op === 'and' || e.op === 'or') {
          const a = ev(e.a, fr, `${path}l`)
          if (v6 && a !== UNSURE && decide(a) === (e.op === 'or')) return e.op === 'or'
          const b = ev(e.b, fr, `${path}r`)
          if (a === UNSURE || b === UNSURE) return UNSURE
          return e.op === 'and' ? decide(a) && decide(b) : decide(a) || decide(b)
        }
        // `const int / const int` is a whole number before v6
        if (e.op === '/' && !v6 && [e.a, e.b].every((x) => x.k === 'num' && Number.isInteger(x.v))) return UNSURE
        return num2(ev(e.a, fr, `${path}l`), ev(e.b, fr, `${path}r`), e.op)
      }
      case 'hist': {
        const o = ev(e.o, fr, `${path}o`)
        if (e.e.k === 'name') {
          if (o === UNSURE || isNa(o) || o < 0) return UNSURE
          const v = readBack(fr, e.e.n, o)
          return typeof v === 'boolean' || !isNa(v) || !isBoolName(e.e.n) ? v : UNSURE
        }
        const v = ev(e.e, fr, `${path}h`)
        const s = step(`${path}H`)
        s.src.push(v)
        if (s.broken || o === UNSURE || isNa(o) || o < 0) return UNSURE
        return bar - o >= 0 ? s.src[bar - o] : NaN
      }
      case 'ufn': return callUser(e, fr, path)
      case 'call': return builtin(e, fr, path)
      default: throw new Error(`reference: ${e.k}`)
    }
  }
  const boolNames = new Set()
  const isBoolName = (n) => boolNames.has(n)

  const callUser = (e, fr, path) => {
    const f = funcs.get(e.f)
    const args = e.args.map((a, i) => ev(a, fr, `${path}(${i}`))
    const p = `${path}@${e.f}`
    const s = step(p)
    const inner = frame(p)
    f.params.forEach((n, i) => declare(inner, n, args[i]))
    f.body.forEach((b, i) => run(b, inner, `${p}/${i}`))
    const out = f.ret.map((r, i) => ev(r, inner, `${p}=${i}`))
    if (s.broken && usesHistory(f)) return out.length > 1 ? out.map(() => UNSURE) : UNSURE
    return out.length > 1 ? out : out[0]
  }

  // ─── builtins ───
  const win = (s, len, at = 0) => {
    if (len === UNSURE || isNa(len) || len < 1 || !Number.isInteger(len)) return UNSURE
    const end = s.length - at
    if (end - len < 0) return NaN
    const w = s.slice(end - len, end)
    return w.some((v) => v === UNSURE || isNa(v)) ? UNSURE : w
  }
  const over = (s, len, fn) => { const w = win(s, len); return Array.isArray(w) ? finite(fn(w)) : w }
  const mean = (w) => w.reduce((a, b) => a + b, 0) / w.length
  /** `ema` / `rma`: seeded by the average of the first `len` values, then recursive. A source that starts late starts it late. */
  const recursive = (s, key, x, len, alpha) => {
    const m = (s[key] = s[key] || { seed: [], v: NaN, bad: false })
    if (x === UNSURE) m.bad = true
    if (m.bad) return UNSURE
    if (isNa(x)) { if (m.seed.length) { m.bad = true; return UNSURE } return NaN }
    if (m.seed.length < len) { m.seed.push(x); m.v = m.seed.length === len ? mean(m.seed) : NaN; return m.v }
    m.v = alpha * x + (1 - alpha) * m.v
    return m.v
  }
  const builtin = (e, fr, path) => {
    const a = e.args.map((x, i) => ev(x, fr, `${path},${i}`))
    const f = e.f
    if (f === 'na') return a[0] === UNSURE ? UNSURE : isNa(a[0])
    if (f === 'nz') return a[0] === UNSURE ? UNSURE : isNa(a[0]) ? (a.length > 1 ? a[1] : 0) : a[0]
    if (f.startsWith('math.') && f !== 'math.sum') {
      if (a.some((v) => v === UNSURE)) return UNSURE
      if (a.some(isNa)) return f === 'math.max' || f === 'math.min' || f === 'math.avg' ? UNSURE : NaN
      switch (f) {
        case 'math.max': return Math.max(...a)
        case 'math.min': return Math.min(...a)
        case 'math.avg': return mean(a)
        case 'math.abs': return Math.abs(a[0])
        case 'math.sign': return Math.sign(a[0])
        case 'math.sqrt': return a[0] < 0 ? UNSURE : Math.sqrt(a[0])
        case 'math.log': return a[0] <= 0 ? UNSURE : Math.log(a[0])
        case 'math.exp': return finite(Math.exp(a[0]))
        case 'math.pow': return a[0] <= 0 ? UNSURE : finite(a[0] ** a[1])
        // a value within rounding of a whole number: which side it falls is the arithmetic's order, which Pine does not state
        case 'math.floor': return nearWhole(a[0]) ? UNSURE : Math.floor(a[0])
        case 'math.ceil': return nearWhole(a[0]) ? UNSURE : Math.ceil(a[0])
        case 'math.round': {
          const unit = 10 ** (a[1] || 0)
          const scaled = Math.abs(a[0]) * unit
          // a half is a question of binary digits, not of the rule
          if (Math.abs((scaled % 1) - 0.5) < 1e-6 || scaled > 1e14) return UNSURE
          return (Math.sign(a[0]) * Math.round(scaled)) / unit
        }
        default: return UNSURE
      }
    }
    if (f === 'int') return a[0] === UNSURE || isNa(a[0]) ? a[0] : Math.trunc(a[0])
    if (f === 'str.tostring') return UNSURE
    const s = step(path)
    if (s.broken) return UNSURE
    const x = a[0]
    const len = a[1]
    if (f !== 'ta.atr' && f !== 'ta.tr') s.src.push(x)
    switch (f) {
      case 'fixnan': if (x === UNSURE) return UNSURE; if (!isNa(x)) s.v = x; return s.v === undefined ? NaN : s.v
      case 'math.sum': return over(s.src, len, (w) => w.reduce((p, q) => p + q, 0))
      case 'ta.sma': return over(s.src, len, mean)
      case 'ta.highest': return over(s.src, len, (w) => Math.max(...w))
      case 'ta.lowest': return over(s.src, len, (w) => Math.min(...w))
      case 'ta.stdev': case 'ta.variance': return over(s.src, len, (w) => { const m = mean(w); const q = mean(w.map((v) => (v - m) ** 2)); return q < 1e-9 * m * m ? UNSURE : f === 'ta.stdev' ? Math.sqrt(q) : q })
      case 'ta.dev': return over(s.src, len, (w) => { const m = mean(w); return mean(w.map((v) => Math.abs(v - m))) })
      case 'ta.cci': return over(s.src, len, (w) => { const m = mean(w); const q = mean(w.map((v) => Math.abs(v - m))); return q < 1e-9 * Math.abs(m) ? UNSURE : (x - m) / (0.015 * q) })
      case 'ta.wma': return over(s.src, len, (w) => w.reduce((p, q, i) => p + q * (i + 1), 0) / ((w.length * (w.length + 1)) / 2))
      case 'ta.swma': return over(s.src, 4, (w) => w[0] / 6 + (w[1] * 2) / 6 + (w[2] * 2) / 6 + w[3] / 6)
      case 'ta.linreg': return over(s.src, len, (w) => {
        const n = w.length
        const mx = (n - 1) / 2
        const my = mean(w)
        const sxx = w.reduce((p, _, i) => p + (i - mx) ** 2, 0)
        if (!sxx) return NaN
        const slope = w.reduce((p, q, i) => p + (i - mx) * (q - my), 0) / sxx
        return my + slope * (n - 1 - a[2] - mx)
      })
      case 'ta.change': case 'ta.mom': case 'ta.roc': {
        if (len === UNSURE) return UNSURE
        const back = s.src.length - 1 - len
        if (back < 0) return NaN
        const y = s.src[back]
        if (x === UNSURE || y === UNSURE) return UNSURE
        return f === 'ta.roc' ? (y === 0 ? UNSURE : finite((100 * (x - y)) / y)) : x - y
      }
      case 'ta.ema': return recursive(s, 'm', x, len, 2 / (len + 1))
      case 'ta.rma': return recursive(s, 'm', x, len, 1 / len)
      case 'ta.tr': case 'ta.atr': {
        const b = bars[bar]
        const p = bars[bar - 1]
        const tr = p ? Math.max(b.h - b.l, Math.abs(b.h - p.c), Math.abs(b.l - p.c)) : f === 'ta.tr' && !x ? NaN : b.h - b.l
        return f === 'ta.tr' ? tr : recursive(s, 'm', tr, x, 1 / x)
      }
      case 'ta.rsi': {
        const y = s.src[s.src.length - 2]
        if (x === UNSURE || y === UNSURE) s.bad = true
        if (s.bad) return UNSURE
        const c = y === undefined ? NaN : x - y
        const up = recursive(s, 'u', isNa(c) ? NaN : Math.max(c, 0), len, 1 / len)
        const dn = recursive(s, 'd', isNa(c) ? NaN : Math.max(-c, 0), len, 1 / len)
        if (up === UNSURE || dn === UNSURE) return UNSURE
        if (isNa(up)) return NaN
        return dn < 1e-12 || up < 1e-12 ? UNSURE : 100 - 100 / (1 + up / dn)
      }
      case 'ta.cum': if (x === UNSURE || isNa(x)) s.bad = true; if (s.bad) return UNSURE; s.v = (s.v || 0) + x; return s.v
      case 'ta.crossover': case 'ta.crossunder': case 'ta.cross': {
        s.out.push(a[1])
        const [p, q] = [s.src[s.src.length - 2], s.out[s.out.length - 2]]
        if ([x, a[1], p, q].some((v) => v === UNSURE)) return UNSURE
        if (p === undefined || [x, a[1], p, q].some(isNa)) return false
        const over_ = x > a[1] && p <= q
        const under = x < a[1] && p >= q
        return f === 'ta.crossover' ? over_ : f === 'ta.crossunder' ? under : UNSURE
      }
      case 'ta.barssince': if (x === UNSURE) s.bad = true; if (s.bad) return UNSURE; if (decide(x)) s.at = bar; return s.at === undefined ? NaN : bar - s.at
      case 'ta.valuewhen': if (x === UNSURE) s.bad = true; if (s.bad) return UNSURE; if (decide(x)) s.out.unshift(a[1]); return s.out.length > a[2] ? s.out[a[2]] : NaN
      case 'ta.stoch': {
        s.hi = s.hi || []; s.lo = s.lo || []
        s.hi.push(a[1]); s.lo.push(a[2])
        const h = over(s.hi, a[3], (w) => Math.max(...w))
        const l = over(s.lo, a[3], (w) => Math.min(...w))
        if (h === UNSURE || l === UNSURE || x === UNSURE) return UNSURE
        if (isNa(h) || isNa(l) || isNa(x)) return NaN
        return h === l ? UNSURE : (100 * (x - l)) / (h - l)
      }
      default: return f === 'ta.macd' || f === 'ta.bb' ? [UNSURE, UNSURE, UNSURE] : f === 'ta.dmi' ? [UNSURE, UNSURE, UNSURE] : f === 'ta.supertrend' ? [UNSURE, UNSURE] : UNSURE
    }
  }

  // ─── statements ───
  const blockOf = (list, fr, path) => {
    const inner = frame(path, fr, false)
    for (let i = 0; i < list.length; i += 1) { const r = run(list[i], inner, `${path}/${i}`); if (r) return r }
    return null
  }
  const first = new Set()
  const run = (s, fr, path) => {
    switch (s.k) {
      case 'func': return null
      case 'input': declare(fr, s.n, s.v); return null
      case 'many': for (let i = 0; i < s.body.length; i += 1) run(s.body[i], fr, `${path}.${i}`); return null
      case 'decl': {
        if (s.type === 'bool') boolNames.add(s.n)
        if (s.mode) {
          // a state in a function belongs to its call site; the first bar initialises it, every later one keeps it
          if (!first.has(path)) { first.add(path); declare(fr, s.n, ev(s.e, fr, path)); return null }
          const col = colOf(fr.path, s.n)
          declare(fr, s.n, bar - 1 in col ? col[bar - 1] : UNSURE)
          return null
        }
        declare(fr, s.n, ev(s.e, fr, path)); return null
      }
      case 'set': {
        const v = ev(s.e, fr, path)
        write(fr, s.n, s.op === ':=' ? v : num2(read(fr, s.n), v, s.op[0])); return null
      }
      case 'if': {
        if (decide(ev(s.c, fr, `${path}?`))) return blockOf(s.then, fr, `${path}t`)
        if (s.elif && decide(ev(s.elif.c, fr, `${path}?e`))) return blockOf(s.elif.then, fr, `${path}i`)
        return s.els ? blockOf(s.els, fr, `${path}e`) : null
      }
      case 'ifValue': declare(fr, s.n, decide(ev(s.c, fr, `${path}?`)) ? ev(s.a, fr, `${path}t`) : s.b ? ev(s.b, fr, `${path}e`) : NaN); return null
      case 'switch': {
        const on = s.subject ? ev(s.subject, fr, `${path}s`) : null
        if (on === UNSURE) throw new Stop()
        for (let i = 0; i < s.arms.length; i += 1) {
          const c = ev(s.arms[i].c, fr, `${path}c${i}`)
          if (s.subject ? c === on : decide(c)) { declare(fr, s.n, ev(s.arms[i].e, fr, `${path}a${i}`)); return null }
        }
        declare(fr, s.n, s.def ? ev(s.def, fr, `${path}d`) : NaN); return null
      }
      case 'for': {
        const a = ev(s.a, fr, path)
        const b = ev(s.b, fr, path)
        const by = s.by ? ev(s.by, fr, path) : 1
        for (let i = a; a <= b ? i <= b : i >= b; i += a <= b ? by : -by) {
          const inner = frame(`${path}L`, fr, false)
          inner.names.set(s.v, i)
          if (blockOf(s.body, inner, `${path}l`) === BREAK) break
        }
        return null
      }
      case 'while': {
        for (let guard = 0; decide(ev(s.c, fr, `${path}?`)); guard += 1) {
          if (guard > 1000) throw new Stop()
          if (blockOf(s.body, fr, `${path}l`) === BREAK) break
        }
        return null
      }
      case 'break': return BREAK
      case 'continue': return CONTINUE
      case 'tuple': { const v = ev(s.e, fr, path); s.names.forEach((n, i) => declare(fr, n, v[i])); return null }
      case 'array': {
        const m = site(`${path}A`)
        m.list = m.list || []
        if (!s.when || decide(ev(s.when, fr, `${path}?`))) { const v = ev(s.e, fr, path); if (s.front) m.list.unshift(v); else m.list.push(v) }
        if (m.list.length > s.cap) { if (s.front) m.list.pop(); else m.list.shift() }
        const L = m.list
        const known = !L.some((v) => v === UNSURE || isNa(v))
        let v = UNSURE
        if (s.use === 'size') v = L.length
        else if (s.use === 'get0') v = L.length ? L[0] : NaN
        else if (s.use === 'getLast') v = L.length ? L[L.length - 1] : NaN
        else if (s.use === 'loop') v = L.some((q) => q === UNSURE) ? UNSURE : L.reduce((p, q) => p + (isNa(q) ? 0 : q), 0)
        else if (known && L.length) v = { sum: () => L.reduce((p, q) => p + q, 0), avg: () => mean(L), max: () => Math.max(...L), min: () => Math.min(...L) }[s.use]?.() ?? UNSURE
        declare(fr, s.out, v); return null
      }
      case 'security': declare(fr, s.n, ['', 'D'].includes(s.tf) && !s.look ? ev(s.e, fr, path) : UNSURE); return null
      case 'plot': { (plots[s.title] = plots[s.title] || [])[bar] = ev(s.e, fr, path); return null }
      case 'draw': return null
      default: throw new Error(`reference: statement ${s.k}`)
    }
  }
  const top = tree.body
  try {
    for (bar = 0; bar < bars.length; bar += 1) {
      const fr = frame('')
      for (let i = 0; i < top.length; i += 1) run(top[i], fr, `${i}`)
    }
  } catch (err) { if (!(err instanceof Stop)) throw err; until = bar }
  return { plots, until }
}

/** Does a function read anything of an earlier bar? (One that does not is the same on every call.) */
function usesHistory(f) {
  let yes = false
  const look = (n) => {
    if (Array.isArray(n)) { n.forEach(look); return }
    if (!n || typeof n !== 'object') return
    if (n.k === 'hist' || n.k === 'ufn' || (n.k === 'decl' && n.mode) || (n.k === 'call' && /^(ta\.|fixnan|math\.sum)/.test(n.f))) yes = true
    Object.values(n).forEach(look)
  }
  look(f.body); look(f.ret)
  return yes
}

/** The first bar where an engine's plot is not the reference's, per plot; UNSURE bars are not asked. */
export function referenceDifferences(ref, answer, same) {
  const out = []
  let bars = 0
  for (const [title, col] of Object.entries(ref.plots)) {
    const p = answer.plots[title]
    if (!p) continue
    const known = []
    let scale = 0
    for (let i = 0; i < ref.until; i += 1) {
      const v = col[i] === true ? 1 : col[i] === false ? 0 : col[i]
      known.push(v)
      if (typeof v === 'number' && Number.isFinite(v)) scale = Math.max(scale, Math.abs(v))
    }
    let first = -1
    let count = 0
    known.forEach((v, i) => {
      if (v === UNSURE || v === undefined || p.skip[i]) return
      bars += 1
      if (!same(v, p.values[i], scale)) { count += 1; if (first < 0) first = i }
    })
    if (first >= 0) out.push({ plot: title, bar: first, count, a: known[first], b: p.values[first], reference: true })
  }
  return { differences: out, bars }
}
