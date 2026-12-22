// app/src/lib/ratioSymbol.js — RATIO / SPREAD SYMBOLS (`QQQ/SPY`, `(XLK+XLC)/SPY`, `1/SPY`): the one reader.
//
// A ratio is not an instrument: no bars, no quote and no company of its own. Every value it shows is computed from its
// LEGS (ordinary symbols) by the same expression: candles in data/ratio/combine.js, quotes in lib/ratioQuote.js.
// ⛔ A ratio text never reaches a server door that takes a ticker (/api/bars, /api/live-prices, the streams): ask for the
// legs (`expandRatioTickers`). The server's twin, for alerts, is api/services/ratio_symbol.py; the shared table
// `ratioSymbol.cases.json` pins the two equal.
//
// GRAMMAR   + - * / ^, parentheses, decimal numbers, unary minus. `÷ × − –` are read as `/ * - -`.
//   * `-` IS ALSO A TICKER CHARACTER (BRK-B, BTC-USD). Unspaced, `X-Y` is ONE ticker only when Y is a share-class shape
//     (one letter, or USD / USDT / WS / WT / UN / RT, or a preferred's PA..PZ, or a delisted name's year / OLD); otherwise it subtracts (QQQ-SPY). With spaces it always subtracts.
//     A warrant's SERIES letter belongs to it too: `X-WS-A` / `X-WT-B` is ONE ticker (the universe lists NE-WS beside
//     NE-WS-A; read as `(NE-WS)-A`, A = Agilent, the chart drew a spread near -156, 2026-12-22). Only that shape takes a
//     second part (`X-B-C` still subtracts C from X-B); the spread is written `NE-WS-(A)`.
//   * `^` IS ALSO AN INDEX PREFIX (^VIX): a prefix where a value is expected, a power after one.
// CANONICAL  upper-case, no spaces, only the parentheses the meaning needs. One spelling is one symbol everywhere (the
//   drawings, the watchlist row, the link groups). A subtraction that would read back as a ticker keeps its parentheses
//   (`T - V` is `T-(V)`).

export const RATIO_MAX_LEGS = 10
export const RATIO_MAX_LENGTH = 120

const HAS_OP = /[/*+^()÷×−–-]/
const TICKER = /^[A-Z$][A-Z0-9.:$_&]*$/
// (P + a letter: a preferred share, `BAC-PL`. A year, or OLD: UCT's own names for a delisted company whose ticker was used again, `ANS-2008`, `BSC-OLD`)
const CLASS_SUFFIX = /^(?:[A-Z]|USDT?|WS|WT|UN|RT|P[A-Z]|OLD|(?:19|20)\d\d)$/
// the second part a warrant suffix takes: its series letter (`NE-WS-A`)
const SERIES_AFTER = /^(?:WS|WT)$/
const SERIES = /^[A-Z]$/
const NUMBER = /^(?:\d+\.?\d*|\.\d+)(?![A-Z0-9.:])/
const WORD = /^[A-Z0-9$][A-Z0-9.:$_&]*/

const PREC = { '+': 1, '-': 1, '*': 2, '/': 2, neg: 3, '^': 4 }

function tokenize(text) {
  const s = text.toUpperCase().replace(/÷/g, '/').replace(/×/g, '*').replace(/[−–]/g, '-')
  const out = []
  let i = 0
  let wantValue = true
  while (i < s.length) {
    const ch = s[i]
    if (/\s/.test(ch)) { i++; continue }
    if (ch === '(') { if (!wantValue) return null; out.push({ k: '(' }); i++; continue }
    if (ch === ')') { if (wantValue) return null; out.push({ k: ')' }); i++; continue }
    if (wantValue) {
      if (ch === '-') { out.push({ k: 'neg' }); i++; continue }
      const num = NUMBER.exec(s.slice(i))
      if (num) {
        const v = Number(num[0])
        if (!Number.isFinite(v) || num[0].length > 15 || /e/.test(String(v))) return null   // (1e-7 would not read back)
        out.push({ k: 'num', v }); i += num[0].length; wantValue = false; continue
      }
      const caret = ch === '^' ? '^' : ''
      const w = WORD.exec(s.slice(i + caret.length))
      if (!w) return null
      let sym = w[0]
      let end = i + caret.length + sym.length
      if (s[end] === '-') {
        const suffix = WORD.exec(s.slice(end + 1))
        if (suffix && CLASS_SUFFIX.test(suffix[0])) {
          sym += `-${suffix[0]}`; end += 1 + suffix[0].length
          const series = SERIES_AFTER.test(suffix[0]) && s[end] === '-' ? WORD.exec(s.slice(end + 1)) : null
          if (series && SERIES.test(series[0])) { sym += `-${series[0]}`; end += 1 + series[0].length }
        }
      }
      if (!TICKER.test(sym.split('-')[0]) && !/[A-Z]/.test(sym)) return null
      if (/[:.]$/.test(sym)) return null
      out.push({ k: 'sym', v: caret + sym }); i = end; wantValue = false; continue
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '^') { out.push({ k: ch }); i++; wantValue = true; continue }
    return null
  }
  return wantValue ? null : out
}

function toAst(tokens) {
  let p = 0
  const peek = () => tokens[p]?.k
  // the tree is at most one node per token, and tokens are bounded by RATIO_MAX_LENGTH: recursion is bounded with it
  function expr(min) {
    let left
    const t = tokens[p++]
    if (!t) return null
    if (t.k === 'neg') { const a = expr(PREC.neg); if (!a) return null; left = { op: 'neg', a } }
    else if (t.k === 'num') left = { num: t.v }
    else if (t.k === 'sym') left = { sym: t.v }
    else if (t.k === '(') { left = expr(0); if (!left || tokens[p++]?.k !== ')') return null }
    else return null
    for (;;) {
      const op = peek()
      const prec = op in PREC && op !== 'neg' ? PREC[op] : 0
      if (!prec || prec < min) return left
      p++
      const right = expr(op === '^' ? prec : prec + 1)      // ^ is right-associative
      if (!right) return null
      left = { op, a: left, b: right }
    }
  }
  const ast = expr(1)
  return ast && p === tokens.length ? ast : null
}

const precOf = (n) => (n.op ? PREC[n.op] : 9)
function print(n) {
  if (n.sym) return n.sym
  if (!n.op) return String(n.num)
  const wrap = (x, on) => (on ? `(${print(x)})` : print(x))
  if (n.op === 'neg') return `-${wrap(n.a, precOf(n.a) <= PREC.neg)}`
  const right = n.op === '^'
  const a = wrap(n.a, right ? precOf(n.a) <= PREC['^'] : precOf(n.a) < precOf(n))
  let onB = right ? precOf(n.b) < PREC['^'] : precOf(n.b) <= precOf(n)
  if (n.b.op === 'neg') onB = true
  let b = wrap(n.b, onB)
  // a subtraction whose text would read back as one share-class ticker keeps its parentheses
  if (n.op === '-' && !onB && /[A-Z]$/.test(a.replace(/[0-9.]+$/, '')) && CLASS_SUFFIX.test(/^[A-Z0-9.:$_&]+/.exec(b)?.[0] ?? '')) b = `(${b})`
  // ...and a power of an index never prints `^^`
  if (n.op === '^' && b[0] === '^') b = `(${b})`
  return `${a}${n.op}${b}`
}

function walk(n, f) { if (!n) return; f(n); walk(n.a, f); walk(n.b, f) }

/** An evaluator over an array of leg values (the order of `legs`). */
function compile(n, index) {
  if (n.sym) { const i = index.get(n.sym); return (v) => v[i] }
  if (!n.op) { const c = n.num; return () => c }
  const a = compile(n.a, index)
  if (n.op === 'neg') return (v) => -a(v)
  const b = compile(n.b, index)
  switch (n.op) {
    case '+': return (v) => a(v) + b(v)
    case '-': return (v) => a(v) - b(v)
    case '*': return (v) => a(v) * b(v)
    case '/': return (v) => a(v) / b(v)
    default: return (v) => a(v) ** b(v)
  }
}

const CACHE_MAX = 500
const _cache = new Map()

function read(text) {
  if (text.length > RATIO_MAX_LENGTH || !HAS_OP.test(text)) return null
  const tokens = tokenize(text)
  if (!tokens) return null
  const ast = toAst(tokens)
  if (!ast || !ast.op) return null                       // one ticker (or one number) is not a ratio
  const legs = []
  walk(ast, (n) => { if (n.sym && !legs.includes(n.sym)) legs.push(n.sym) })
  if (!legs.length || legs.length > RATIO_MAX_LEGS) return null
  // an economic series (ECON:) and a theme index ($IDX:) have no candle feed the legs could be read from
  if (legs.some((s) => s.startsWith('ECON:') || s.startsWith('$'))) return null
  const evaluate = compile(ast, new Map(legs.map((s, i) => [s, i])))
  let spread = false
  walk(ast, (n) => { if (n.op === '-' || n.op === 'neg') spread = true })
  return Object.freeze({ symbol: print(ast), legs: Object.freeze(legs), evaluate, ast, signed: spread })
}

/**
 * The ratio `text` names, or null (an ordinary ticker, a number, half-typed text, anything malformed).
 * `{ symbol, legs, evaluate(values), signed }`: the canonical spelling, its leg symbols in order of first use, the math
 * over the legs' values, and whether a result may be zero or negative.
 */
export function parseRatio(text) {
  if (typeof text !== 'string' || !HAS_OP.test(text)) return null
  const hit = _cache.get(text)
  if (hit !== undefined) return hit
  const r = read(text)
  if (_cache.size >= CACHE_MAX) _cache.delete(_cache.keys().next().value)
  _cache.set(text, r)
  return r
}

export const isRatioSymbol = (sym) => parseRatio(sym) !== null

/** The ratio with every leg renamed by `rename(leg)` (a breadth spelling to its canonical id), canonical, or null. */
export function mapRatioLegs(text, rename) {
  const r = parseRatio(text)
  if (!r) return null
  const go = (n) => (n.sym ? { sym: String(rename(n.sym) || n.sym) } : n.op ? { op: n.op, a: go(n.a), ...(n.b ? { b: go(n.b) } : {}) } : n)
  return parseRatio(print(go(r.ast)))
}

/** The inverse: `QQQ/SPY` gives `SPY/QQQ`, `1/SPY` gives null (one symbol is not a ratio), anything else `1/(...)`. */
export function flipRatio(text) {
  const r = parseRatio(text)
  if (!r) return null
  const { ast } = r
  if (ast.op === '/' && ast.a.num === 1) return null
  return parseRatio(print(ast.op === '/' ? { op: '/', a: ast.b, b: ast.a } : { op: '/', a: { num: 1 }, b: ast }))?.symbol ?? null
}

/** `tickers` with every ratio replaced by its legs, each once. The SAME array when it holds no ratio. */
export function expandRatioTickers(tickers) {
  if (!Array.isArray(tickers) || !tickers.some(isRatioSymbol)) return tickers
  const out = new Set()
  for (const t of tickers) { const r = parseRatio(t); if (r) r.legs.forEach((l) => out.add(l)); else out.add(t) }
  return [...out]
}

/** The part of a half-typed search text after its last operator (the leg being typed), and what stands before it. */
export function typedLeg(text) {
  const s = String(text ?? '')
  const m = /^(.*[/*+()÷×−–^\s]|.*[A-Z0-9)]-(?=[A-Z0-9^$]{2,}$|$))?(.*)$/is.exec(s)
  let head = m?.[1] ?? ''
  let leg = m?.[2] ?? s
  // an index's own prefix belongs to the leg (`SPY/^VI`), a power's to the head (`SPY^2`)
  if (/(?:^|[/*+(÷×−–-])\s*\^$/.test(head)) { head = head.slice(0, -1); leg = `^${leg}` }
  if (!/[/*+()÷×−–^-]/.test(head)) return { head: '', leg: s }
  return { head, leg }
}
