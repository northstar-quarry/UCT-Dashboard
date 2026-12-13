// app/src/components/chart/builder/pineTranslate/pineSourceFacts.js
//
// ⭐⭐ WHAT A PINE SCRIPT DECLARES, AND WHAT A PEEL CAN HAVE CHANGED (2026-12-12, "beat Deepvue" item 1).
//
// The proven translation (`pineTranslateProof.js`) holds a model's JavaScript program to the bar-by-bar engine's own
// values. For a script the engine refuses, the engine computes a PARTIAL run: the refused statements are neutralised
// (`tools/pine_coverage/census_peel.mjs`, the census's own rule: a binding becomes `x = 0.0`, anything else is blanked)
// until it compiles. A partial run's output is a reference ONLY when nothing neutralised can reach it. This module says
// which outputs that is, from the ORIGINAL source, with the engine's own statement grouping (`blockStatements`):
//
//   * every name a peeled statement assigns (at any depth), every function a peel touched, and every name assigned by a
//     statement that ENCLOSES a peeled one, is TAINTED;
//   * taint flows through every statement (an assignment whose right side, body or enclosing condition reads a tainted
//     name; a statement with no assignment taints every user name it mentions, since `array.push(a, x)` changes `a`);
//   * a function is tainted when its body mentions a tainted name; a call of it taints like a name.
//
// ⛔ CONSERVATIVE BY DESIGN: names are matched without scopes, so a local that shares a name with a tainted global is
// tainted too. Over-tainting only refuses a reference (the output then needs a TradingView capture or is not served);
// under-tainting could hand a wrong reference to the proof, so every doubt goes to "tainted".
// ⛔ NEVER THROWS: a source the lexer cannot read is `{ok: false}`, and the caller treats every output as tainted.
import { lexPine, blockStatements } from '../../engine/ast/pine.js'

/** Pine's output calls, each drawn by the chart (`alertcondition` is not an output a member sees). */
export const OUTPUT_CALLS = Object.freeze(['plot', 'plotshape', 'plotchar', 'plotarrow', 'plotcandle', 'plotbar',
  'bgcolor', 'barcolor', 'fill', 'hline'])
const OUTPUT_SET = new Set(OUTPUT_CALLS)
const ASSIGN = new Set(['=', ':=', '+=', '-=', '*=', '/=', '%='])
const TYPE_WORDS = new Set(['var', 'varip', 'const', 'simple', 'series', 'float', 'int', 'bool', 'string', 'color',
  'line', 'label', 'box', 'table', 'linefill', 'polyline', 'array', 'matrix', 'map', 'chart.point', 'export', 'method'])
/** Named arguments that colour an output, never its value. */
const COLOUR_ARGS = new Set(['color', 'textcolor', 'bordercolor', 'wickcolor', 'colorup', 'colordown', 'title',
  'editable', 'display', 'linewidth', 'style', 'trackprice', 'histbase', 'join', 'show_last', 'transp', 'force_overlay',
  'precision', 'format', 'size', 'text', 'shape', 'char', 'location', 'linestyle', 'fillgaps', 'minheight', 'maxheight'])

const isP = (t, v) => !!t && t.kind === 'punct' && t.value === v
const head = (name) => String(name).split('.')[0]

/** `{stmts, lines}` for `source`, or null when the lexer refuses it. */
export function statementsOf(source) {
  try {
    const lx = lexPine(String(source == null ? '' : source))
    return { stmts: blockStatements(lx.tokens, lx.indents, 0), lines: String(source).split(/\r?\n/), version: lx.version }
  } catch {
    return null
  }
}

/** Every statement, depth first, with its ancestors: `cb(st, ancestors)`. */
export function walk(stmts, cb, ancestors = []) {
  for (const st of stmts || []) {
    if (!st || !Array.isArray(st.header) || !st.header.length) continue
    cb(st, ancestors)
    if (Array.isArray(st.sub) && st.sub.length) walk(st.sub, cb, [...ancestors, st])
  }
}

const firstLine = (st) => st.header[0].line
function lastLine(st) {
  let n = st.header[st.header.length - 1].line
  for (const t of st.body || []) if (t.line > n) n = t.line
  return n
}

/** The tokens of a statement and everything beneath it. */
const allTokens = (st) => [...st.header, ...(st.body || [])]

/** Is `st` a function (or method) definition: `f(a) =>` at depth 0 of its header? */
export function functionNameOf(st) {
  let depth = 0
  let arrow = false
  for (const t of st.header) {
    if (isP(t, '(') || isP(t, '[')) depth += 1
    else if (isP(t, ')') || isP(t, ']')) depth = Math.max(0, depth - 1)
    else if (depth === 0 && isP(t, '=>')) { arrow = true; break }
  }
  if (!arrow) return null
  const name = st.header.find((t) => t.kind === 'ident' && !TYPE_WORDS.has(t.value))
  return name ? name.value : null
}

/** The names a statement's header assigns (`x = ...`, `x := ...`, `[a, b] = ...`, `var float x = ...`), or []. */
export function assignedNamesOf(st) {
  if (functionNameOf(st)) return []
  let depth = 0
  for (let i = 0; i < st.header.length; i++) {
    const t = st.header[i]
    if (isP(t, '(') || isP(t, '[')) depth += 1
    else if (isP(t, ')') || isP(t, ']')) depth = Math.max(0, depth - 1)
    else if (depth === 0 && t.kind === 'punct' && ASSIGN.has(t.value)) {
      const left = st.header.slice(0, i)
      const names = left.filter((x) => x.kind === 'ident' && !TYPE_WORDS.has(x.value) && !x.value.includes('<'))
        .map((x) => x.value)
      // a typed binding names its type first (`float x`, `array<float> a`, `MyType t`): the bound name is the LAST ident
      // outside a tuple; a tuple binds every ident inside its brackets
      if (left.some((x) => isP(x, '['))) return [...new Set(names.map(head))]
      return names.length ? [head(names[names.length - 1])] : []
    }
  }
  return []
}

/** Every identifier a list of tokens mentions, by its head (`arr.push` -> `arr`, `ta.sma` -> `ta`). */
const identsOf = (toks) => new Set(toks.filter((t) => t.kind === 'ident').map((t) => head(t.value)))

const isOutputCall = (st) => st.header[0] && st.header[0].kind === 'ident' && OUTPUT_SET.has(st.header[0].value)

/** The user's own names: everything the script assigns or defines as a function (at any depth). */
export function userNamesOf(stmts) {
  const names = new Set()
  walk(stmts, (st) => {
    for (const n of assignedNamesOf(st)) names.add(n)
    const fn = functionNameOf(st)
    if (fn) names.add(head(fn))
  })
  return names
}

/** Split a call's argument tokens at depth 1: `[{name|null, toks}]`, for the call whose `(` is at `open`. */
export function callArgs(toks, open) {
  const args = []
  let depth = 0
  let cur = []
  let i = open
  for (; i < toks.length; i++) {
    const t = toks[i]
    if (isP(t, '(') || isP(t, '[')) { depth += 1; if (depth === 1) continue }
    if (isP(t, ')') || isP(t, ']')) { depth -= 1; if (depth === 0) break }
    if (depth === 1 && isP(t, ',')) { args.push(cur); cur = []; continue }
    cur.push(t)
  }
  if (cur.length) args.push(cur)
  return args.map((a) => (a.length >= 2 && a[0].kind === 'ident' && isP(a[1], '=')
    ? { name: a[0].value, toks: a.slice(2) } : { name: null, toks: a }))
}

const TITLE_POSITION = Object.freeze({ plot: 1, plotshape: 1, plotchar: 1, plotarrow: 1, hline: 1, plotcandle: 4,
  plotbar: 4, fill: 3, bgcolor: 4, barcolor: 4 })

/** A lone identifier's name, or null. */
const nameOf = (toks) => (toks && toks.length === 1 && toks[0].kind === 'ident' ? toks[0].value : null)

/** A literal token's value: a number (a leading minus included), a string, a bool, or null. */
function literalOf(toks) {
  if (!toks || !toks.length) return null
  if (toks.length === 2 && isP(toks[0], '-') && toks[1].kind === 'number') return -Number(toks[1].value)
  if (toks.length !== 1) return null
  const t = toks[0]
  if (t.kind === 'number') return Number(t.value)
  if (t.kind === 'string') return String(t.value)
  if (t.kind === 'ident' && (t.value === 'true' || t.value === 'false')) return t.value === 'true'
  return null
}

/**
 * The script's OUTPUTS in source order: `{ordinal, kind, line, title, assigned, valueNames, allNames}`.
 * `valueNames` are the user-relevant names its VALUE reads (every argument but the colour and style ones), `allNames`
 * every name it reads.
 */
export function outputsOf(source) {
  const s = statementsOf(source)
  if (!s) return { ok: false, outputs: [] }
  const outputs = []
  walk(s.stmts, (st, anc) => {
    const toks = st.header
    for (let i = 0; i < toks.length - 1; i++) {
      const t = toks[i]
      if (t.kind !== 'ident' || !OUTPUT_SET.has(t.value) || !isP(toks[i + 1], '(')) continue
      if (i > 0 && isP(toks[i - 1], '.')) continue
      const args = callArgs(toks, i + 1)
      const named = Object.fromEntries(args.filter((a) => a.name).map((a) => [a.name, a.toks]))
      const pos = args.filter((a) => !a.name)
      const tPos = TITLE_POSITION[t.value]
      const titleToks = named.title || (pos[tPos] ? pos[tPos].toks : null)
      const title = titleToks ? literalOf(titleToks) : null
      const valueToks = args.filter((a) => !a.name || !COLOUR_ARGS.has(a.name.toLowerCase())).flatMap((a) => a.toks)
      // a positional argument after the value can be a colour (`plot(x, 'X', color.red)`): every positional counts as
      // value input here, on purpose (more names read = more conservative)
      const ctx = anc.flatMap((a) => a.header)
      outputs.push({ ordinal: outputs.length, kind: t.value, line: t.line, title: typeof title === 'string' ? title : null,
        assigned: assignedNamesOf(st), valueNames: [...identsOf([...valueToks, ...ctx])],
        allNames: [...identsOf([...toks, ...ctx])],
        hlinePrice: t.value === 'hline' ? literalOf((named.price) || (pos[0] && pos[0].toks)) : null,
        // a level at a setting (`hline(obLevel)`): the name, so the level is the setting's own
        // a fill's two edges, as the plot handles it names (`fill(p1, p2, ...)`)
        edgeNames: t.value === 'fill' ? pos.slice(0, 2).map((a) => nameOf(a.toks)).filter(Boolean) : [],
        hlineName: t.value === 'hline' ? nameOf((named.price) || (pos[0] && pos[0].toks)) : null })
      break
    }
  })
  return { ok: true, outputs }
}

const INPUT_KIND = Object.freeze({ 'input.int': 'int', 'input.float': 'float', 'input.bool': 'bool', 'input.string': 'string',
  'input.source': 'source', 'input.color': 'color', 'input.timeframe': 'timeframe', 'input.symbol': 'symbol',
  'input.session': 'session', 'input.time': 'time', 'input.price': 'float', 'input.text_area': 'string', 'input.enum': 'enum',
  input: null, 'input.integer': 'int' })
const V4_TYPES = Object.freeze({ 'input.integer': 'int', integer: 'int', 'input.float': 'float', float: 'float',
  'input.bool': 'bool', bool: 'bool', 'input.string': 'string', string: 'string', 'input.source': 'source',
  source: 'source', 'input.resolution': 'timeframe', resolution: 'timeframe', 'input.session': 'session',
  'input.symbol': 'symbol', 'input.color': 'color', 'input.time': 'time' })

/**
 * The script's INPUTS: `{name, kind, default, title, min, max, step, options, line}`. `default` is the literal (a number,
 * a bool, a string) or, for a non-literal default (a source such as `close`, a colour), its source text in `defaultText`.
 * Only inputs bound to a name are listed (an inline `input()` inside an expression has no setting name to keep).
 */
export function inputsOf(source) {
  const s = statementsOf(source)
  if (!s) return { ok: false, inputs: [] }
  const inputs = []
  walk(s.stmts, (st) => {
    const names = assignedNamesOf(st)
    if (names.length !== 1) return
    const toks = st.header
    const at = toks.findIndex((t, i) => t.kind === 'ident' && Object.prototype.hasOwnProperty.call(INPUT_KIND, t.value)
      && isP(toks[i + 1], '('))
    if (at < 0) return
    // the input call must be the whole right side (`len = input.int(14)`), never one operand of an expression
    const eq = toks.findIndex((t) => t.kind === 'punct' && ASSIGN.has(t.value))
    if (eq < 0 || at !== eq + 1) return
    const args = callArgs(toks, at + 1)
    const named = Object.fromEntries(args.filter((a) => a.name).map((a) => [a.name, a.toks]))
    const pos = args.filter((a) => !a.name)
    const defToks = named.defval || (pos[0] && pos[0].toks) || []
    let kind = INPUT_KIND[toks[at].value]
    if (kind === null) {
      const typeToks = named.type
      const typeName = typeToks && typeToks.length === 1 ? typeToks[0].value : null
      const lit = literalOf(defToks)
      kind = typeName ? (V4_TYPES[typeName] || 'other')
        : typeof lit === 'boolean' ? 'bool' : typeof lit === 'string' ? 'string'
          : typeof lit === 'number' ? (defToks.some((t) => t.kind === 'number' && /[.eE]/.test(String(t.raw ?? t.value))) ? 'float' : 'int')
            : 'source'
    }
    const titleToks = named.title || (pos[1] && pos[1].toks)
    const num = (k) => (named[k] ? literalOf(named[k]) : null)
    const optToks = named.options
    let options = null
    if (optToks && optToks.length) {
      options = optToks.filter((t) => t.kind === 'string' || t.kind === 'number').map((t) => t.value)
    }
    const lit = literalOf(defToks)
    inputs.push({ name: names[0], kind, line: toks[at].line, title: titleToks ? literalOf(titleToks) : null,
      default: lit, defaultText: defToks.map((t) => String(t.raw ?? t.value)).join(' '),
      min: typeof num('minval') === 'number' ? num('minval') : null, max: typeof num('maxval') === 'number' ? num('maxval') : null,
      step: typeof num('step') === 'number' ? num('step') : null, options,
      defaultArg: named.defval ? 'named' : 'positional' })
  })
  return { ok: true, inputs }
}

/**
 * THE TAINT: the user names a peel can have changed, given the peeled line spans (`[{start, end}]`, 1-based, inclusive,
 * on the ORIGINAL source). `{ok, tainted: Set}`; `ok: false` when the source cannot be read (then nothing is a reference).
 */
export function taintOf(source, spans) {
  const s = statementsOf(source)
  if (!s) return { ok: false, tainted: new Set() }
  const users = userNamesOf(s.stmts)
  const inSpan = (line) => (spans || []).some((p) => line >= p.start && line <= p.end)
  const overlaps = (st) => (spans || []).some((p) => !(lastLine(st) < p.start || firstLine(st) > p.end))
  const T = new Set()
  const flat = []
  walk(s.stmts, (st, anc) => flat.push({ st, anc }))
  // seeds: what a peeled statement assigns or defines, and every enclosing statement's names
  for (const { st, anc } of flat) {
    const touched = st.header.some((t) => inSpan(t.line)) || (st.body || []).some((t) => inSpan(t.line))
    if (!touched) continue
    if (st.header.some((t) => inSpan(t.line))) {
      for (const n of assignedNamesOf(st)) T.add(n)
      const fn = functionNameOf(st)
      if (fn) T.add(head(fn))
    }
    for (const a of anc) {
      for (const n of assignedNamesOf(a)) T.add(n)
      const fn = functionNameOf(a)
      if (fn) T.add(head(fn))
    }
    // a peeled block's every assignment (a blanked `if` takes its body with it)
    if (st.header.some((t) => inSpan(t.line))) {
      walk(st.sub || [], (inner) => { for (const n of assignedNamesOf(inner)) T.add(n) })
    }
  }
  // a function whose definition overlaps a span at all
  for (const { st } of flat) {
    const fn = functionNameOf(st)
    if (fn && overlaps(st)) T.add(head(fn))
  }
  // the fixed point
  for (let pass = 0; pass < 200; pass++) {
    const before = T.size
    for (const { st, anc } of flat) {
      const ctx = identsOf(anc.flatMap((a) => a.header))
      const fn = functionNameOf(st)
      if (fn) {
        const reads = identsOf(allTokens(st))
        if ([...reads].some((n) => T.has(n) && n !== head(fn))) T.add(head(fn))
        continue
      }
      const assigned = assignedNamesOf(st)
      const reads = identsOf(assigned.length && st.body && st.body.length ? allTokens(st) : st.header)
      const hit = [...reads, ...ctx].some((n) => T.has(n))
      if (!hit) continue
      if (assigned.length) for (const n of assigned) T.add(n)
      // a statement with no assignment changes something only as a CALL (`array.push(a, x)`, `m.put(k, v)`): every user
      // name it mentions is tainted. A block's own header (`if c > a`) changes nothing: its body is read with it as context
      else if (!(st.body && st.body.length) && !isOutputCall(st)) for (const n of reads) if (users.has(n)) T.add(n)
    }
    if (T.size === before) break
  }
  return { ok: true, tainted: T }
}

/** A drawing call: `label.new`, `line.set_xy1`, `box.delete`, `table.cell`, ... (Pine's object namespaces). */
export const DRAWING_CALL = /^(?:label|line|box|table|polyline|linefill)\.[a-z_0-9]+$/

/** The statements that draw: `{lines: [first line of each], names: [user names they and their context read]}`. */
export function drawingStatementsOf(source) {
  const s = statementsOf(source)
  if (!s) return { ok: false, lines: [], names: [] }
  const lines = []
  const names = new Set()
  walk(s.stmts, (st, anc) => {
    if (!st.header.some((t) => t.kind === 'ident' && DRAWING_CALL.test(t.value))) return
    lines.push(st.header[0].line)
    for (const n of identsOf([...st.header, ...anc.flatMap((a) => a.header)])) names.add(n)
  })
  return { ok: true, lines, names: [...names] }
}
