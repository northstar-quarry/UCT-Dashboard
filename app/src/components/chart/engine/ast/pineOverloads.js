// app/src/components/chart/engine/ast/pineOverloads.js
//
// ⭐⭐⭐ ENGINE 153 — TWO FUNCTIONS OF ONE NAME, TOLD APART BY WHAT A CALL HANDS THEM.
//
// Pine lets a script (a library above all) write `averageAtTime(float, int, bool, bool = true)` beside
// `averageAtTime(float, int, string, bool = true)`: a call runs the one whose parameters take its arguments. Each definition
// after the first takes a name of its own here, before anything is compiled, and so does every call that means it, so every
// reader below sees plain single functions. (Those a COUNT tells apart are named by `pineSpelling.js`; methods by their
// receiver, `resolveMethod`.)
//
// ⭐ WHICH OF SEVERAL THAT FIT (`hist-check-528` / `-530`, the same answers in either order of writing): a whole number runs the
// one that takes an `int`, and between two that take the same things, the one with no default left to fill runs.
//
// ⛔ ALL OR NOTHING, PER NAME. Unless every call of the name is settled by exactly one definition, nothing is renamed and the
// front end's own refusal ("defined twice") stands. A kind is read only where it is written: a literal, a declared type, an
// input, a comparison, a built-in of one kind. Anything else is unknown and fits every parameter.

const isP = (t, v) => !!t && t.kind === 'punct' && t.value === v
const TYPE_KIND = Object.freeze({ int: 'int', float: 'float', bool: 'bool', string: 'text', color: 'colour' })
const QUALIFIERS = new Set(['series', 'simple', 'input', 'const', 'var', 'varip'])
const PRICES = new Set(['open', 'high', 'low', 'close', 'volume', 'hl2', 'hlc3', 'ohlc4', 'hlcc4'])
const COUNTS = new Set(['bar_index', 'time', 'time_close', 'timenow', 'last_bar_index', 'last_bar_time'])
/** A number is `int`, `float`, or `num`: one whose word is not shown. */
const NUMBERS = new Set(['int', 'float', 'num'])
const INPUT_KIND = Object.freeze({ int: 'int', float: 'float', price: 'float', time: 'int', source: 'float', bool: 'bool', string: 'text',
  text_area: 'text', symbol: 'text', timeframe: 'text', session: 'text', color: 'colour' })
const TEXT_CALL = /^(str\.(tostring|format|format_time|replace|replace_all|upper|lower|substring|trim|repeat|match)|syminfo\.(ticker|prefix)|ticker\.\w+)$/
const BOOL_CALL = /^(na|ta\.(crossover|crossunder|cross|rising|falling)|str\.(contains|startswith|endswith)|timeframe\.change)$/
const INT_CALL = /^(str\.(length|pos)|timeframe\.in_seconds|time|time_close|timestamp|hour|minute|second|year|month|dayofmonth|dayofweek|math\.(floor|ceil)|ta\.(highestbars|lowestbars|barssince)|int)$/
const FLOAT_CALL = /^(ta\.(sma|ema|rma|wma|hma|vwma|swma|alma|linreg|atr|rsi|cci|mfi|stdev|variance|dev)|math\.(avg|sqrt|log|log10|exp|pow)|float)$/
const NUM_CALL = /^(math\.\w+|ta\.(highest|lowest|sum|cum|mom|roc|median|percentrank)|str\.tonumber)$/
const TEXT_NAME = /^(timeframe\.(period|main_period)|syminfo\.(ticker|tickerid|prefix|root|currency|basecurrency|timezone|session|type|description))$/
const BOOL_NAME = /^(barstate\.\w+|timeframe\.is\w+|session\.is\w+)$/

/** The tokens between a bracket at `at` and its partner, split at its own commas: `{ args, close }`, or null. */
function argsOf(toks, at) {
  const args = [[]]
  let depth = 0
  for (let j = at; j < toks.length; j += 1) {
    const t = toks[j]
    if (isP(t, '(') || isP(t, '[')) { depth += 1; if (depth === 1) continue }
    if (isP(t, ')') || isP(t, ']')) { depth -= 1; if (depth === 0) return { args: args.length === 1 && !args[0].length ? [] : args, close: j } }
    if (depth === 1 && isP(t, ',')) { args.push([]); continue }
    args[args.length - 1].push(t)
  }
  return null
}

/** `name(params) =>` at the start of a line: `{ name, at, params: [{ name, kind, optional }] }`, or null. */
function definitionOf(toks, kindOfWord) {
  let k = 0
  while (toks[k] && toks[k].kind === 'ident' && toks[k].value === 'export') k += 1
  if (!toks[k] || toks[k].kind !== 'ident' || toks[k].value === 'method' || !isP(toks[k + 1], '(')) return null
  const call = argsOf(toks, k + 1)
  if (!call || !isP(toks[call.close + 1], '=>')) return null
  const params = call.args.map((a) => {
    const eq = a.findIndex((t) => isP(t, '='))
    const head = eq < 0 ? a : a.slice(0, eq)
    const words = head.filter((t) => t.kind === 'ident')
    const type = words.length > 1 ? words[words.length - 2] : null
    return { name: words.length ? words[words.length - 1].value : null, optional: eq >= 0,
      kind: type && !QUALIFIERS.has(type.value) ? (type.typeArgs || head.some((t) => isP(t, '[')) ? 'list' : kindOfWord(type.value)) : null }
  })
  return { name: toks[k].value, at: k, tok: toks[k], params }
}

/** The kind an argument is written as, or null: read off its tokens, and off the names known around it. */
function kindOf(toks, known) {
  if (!toks.length) return null
  if (isP(toks[0], '(') ) { const c = argsOf(toks, 0); if (c && c.close === toks.length - 1) return kindOf(toks.slice(1, -1), known) }
  let depth = 0
  const parts = [[]]
  const signs = []
  const at = { ask: -1, or: -1, is: false }
  toks.forEach((t, i) => {
    if (isP(t, '(') || isP(t, '[')) depth += 1
    else if (isP(t, ')') || isP(t, ']')) depth -= 1
    else if (depth === 0) {
      if (isP(t, '?') && at.ask < 0) at.ask = i
      else if (isP(t, ':') && at.or < 0) at.or = i
      else if ((t.kind === 'ident' && ['and', 'or', 'not'].includes(t.value)) || (t.kind === 'punct' && ['==', '!=', '<', '>', '<=', '>='].includes(t.value))) at.is = true
      else if (t.kind === 'punct' && ['*', '/', '-', '%', '+'].includes(t.value)) { signs.push(t.value); parts.push([]); return }
    }
    parts[parts.length - 1].push(t)
  })
  // `c ? a : b` is what its arms are
  if (at.ask >= 0) return at.or > at.ask ? kindOf(toks.slice(at.ask + 1, at.or), known) || kindOf(toks.slice(at.or + 1), known) : null
  if (at.is) return 'bool'
  if (signs.length) {
    const words = parts.filter((x) => x.length).map((x) => kindOf(x, known))
    if (words.includes('text')) return 'text'
    if (signs.every((x) => x === '+') && words.some((w) => !NUMBERS.has(w))) return null
    if (words.includes('float')) return 'float'
    // (two written numbers divided are a `float` in version 6 alone: not told apart here)
    return words.every((w) => w === 'int') && !(signs.includes('/') && toks.every((x) => x.kind !== 'ident')) ? 'int' : 'num'
  }
  const t = toks[0]
  if (toks.length === 1) {
    if (t.kind === 'string') return 'text'
    if (t.kind === 'number') return /[.eE]/.test(String(t.raw !== undefined ? t.raw : t.value)) ? 'float' : t.raw !== undefined ? 'int' : 'num'
    if (t.kind === 'colour' || t.kind === 'color') return 'colour'
    if (t.kind !== 'ident') return null
    if (t.value === 'true' || t.value === 'false') return 'bool'
  }
  if (t.kind !== 'ident') return null
  const past = isP(toks[1], '[')
  if (toks.length === 1 || past) {
    if (known.has(t.value)) return known.get(t.value)
    if (PRICES.has(t.value)) return 'float'
    if (COUNTS.has(t.value)) return 'int'
    if (TEXT_NAME.test(t.value)) return 'text'
    if (BOOL_NAME.test(t.value)) return 'bool'
    if (/^color\.\w+$/.test(t.value)) return 'colour'
    const dot = String(t.value).lastIndexOf('.')
    return dot > 0 ? known.enums.get(t.value.slice(0, dot)) || null : null
  }
  if (isP(toks[1], '(')) {
    const c = argsOf(toks, 1)
    if (!c || c.close !== toks.length - 1) return null
    if (t.value.startsWith('input.')) return t.value === 'input.enum' ? kindOf(c.args[0] || [], known) : INPUT_KIND[t.value.slice(6)] || null
    if (t.value === 'input') return kindOf(c.args.find((a) => !isP(a[1], '=')) || [], known)
    if (TEXT_CALL.test(t.value)) return 'text'
    if (BOOL_CALL.test(t.value)) return 'bool'
    if (INT_CALL.test(t.value)) return 'int'
    if (FLOAT_CALL.test(t.value)) return 'float'
    if (NUM_CALL.test(t.value)) return 'num'
    if (t.value === 'nz' || t.value === 'fixnan') return kindOf(c.args[0] || [], known)
    return /^color\.(new|rgb|from_gradient)$/.test(t.value) ? 'colour' : null
  }
  return null
}

/** Does a value of kind `given` go into a parameter of kind `takes`? (`int` into `float`, never the other way.) */
const goesInto = (given, takes) => !given || !takes || given === takes
  || (NUMBERS.has(given) && NUMBERS.has(takes) && !(given === 'float' && takes === 'int'))

/** Statements in, statements out: the same ones where no name is written twice, or where a call is not settled. */
export function overloadsByKind(stmts) {
  const enums = new Map()
  const types = new Set()
  const heads = (stmts || []).map((s) => s.header || [])
  for (const h of heads) {
    const k = h[0] && h[0].kind === 'ident' && h[0].value === 'export' ? 1 : 0
    if (!h[k] || h[k].kind !== 'ident' || !h[k + 1] || h[k + 1].kind !== 'ident') continue
    if (h[k].value === 'enum') enums.set(h[k + 1].value, `enum ${h[k + 1].value}`)
    if (h[k].value === 'type') types.add(h[k + 1].value)
  }
  const kindOfWord = (w) => TYPE_KIND[w] || enums.get(w) || (types.has(w) ? `type ${w}` : null)
  const defs = new Map()
  for (const h of heads) {
    const d = definitionOf(h, kindOfWord)
    if (d) defs.set(d.name, [...(defs.get(d.name) || []), d])
  }
  const many = new Map([...defs].filter(([, l]) => l.length > 1))
  if (!many.size) return stmts

  const put = new Map()          // token → its new name
  const open = new Set()         // names with a call no one definition settles
  const known = () => { const m = new Map(); m.enums = enums; return m }
  /** The one definition of `list` this call runs, or -1. */
  const chosen = (list, args, names) => {
    const fits = []
    list.forEach(({ params }, k) => {
      const taken = new Map()
      let at = 0
      for (const a of args) {
        const named = a[0] && a[0].kind === 'ident' && isP(a[1], '=')
        const i = named ? params.findIndex((p) => p.name === a[0].value) : at++
        if (i < 0 || i >= params.length || taken.has(i)) return
        const given = kindOf(named ? a.slice(2) : a, names)
        if (!goesInto(given, params[i].kind)) return
        taken.set(i, { given, takes: params[i].kind })
      }
      if (params.every((p, i) => p.optional || taken.has(i))) fits.push({ k, taken: [...taken.values()], left: params.length - taken.size })
    })
    if (fits.length < 2) return fits.length ? fits[0].k : -1
    // the same argument going into different kinds: only a number into `int` or `float` can still be told, by its own word
    let best = fits
    for (let j = 0; j < args.length; j += 1) {
      const kinds = new Set(fits.map((f) => f.taken[j].takes))
      if (kinds.size === 1) continue
      const word = fits[0].taken[j].given
      // (a parameter with no type written takes anything: beside one that has a type, an argument whose kind shows fits both)
      if (kinds.delete(null) && kinds.size === 1 && word) continue
      if (![...kinds].every((x) => x === 'int' || x === 'float') || (word !== 'int' && word !== 'float')) return -1
      best = best.filter((f) => f.taken[j].takes === word)
    }
    const least = Math.min(...best.map((f) => f.left))
    const last = best.filter((f) => f.left === least)
    // (a nearer kind AND more defaults to fill was not asked of TradingView)
    return last.length === 1 && fits.every((f) => f.left >= least) ? last[0].k : -1
  }
  const readCalls = (toks, names, skip) => {
    toks.forEach((t, k) => {
      if (t === skip || t.kind !== 'ident' || !many.has(t.value) || !isP(toks[k + 1], '(')) return
      const call = argsOf(toks, k + 1)
      const at = call ? chosen(many.get(t.value), call.args, names) : -1
      if (at < 0) open.add(t.value)
      else if (at > 0) put.set(t, `${t.value}__kind${at}`)
    })
  }
  const bind = (h, names) => {
    const eq = h.findIndex((t) => isP(t, '='))
    if (eq < 1 || h[eq - 1].kind !== 'ident' || h.slice(0, eq).some((t) => t.kind !== 'ident')) return
    const type = eq > 1 && !QUALIFIERS.has(h[eq - 2].value) ? h[eq - 2] : null
    const kind = type ? (type.typeArgs ? 'list' : kindOfWord(type.value)) : kindOf(h.slice(eq + 1), names)
    names.set(h[eq - 1].value, kind)
  }
  // the main program's names first: a function may read one written further down
  const top = known()
  for (const h of heads) if (!definitionOf(h, kindOfWord)) bind(h, top)
  const walk = (list, names) => {
    for (const st of list || []) {
      const h = st.header || []
      const def = definitionOf(h, kindOfWord)
      if (def) {
        const own = known()
        for (const [n, v] of names) own.set(n, v)
        for (const p of def.params) if (p.name) own.set(p.name, p.kind)
        if (many.has(def.name)) {
          const at = many.get(def.name).findIndex((d) => d.tok === def.tok)
          if (at > 0) put.set(def.tok, `${def.name}__kind${at}`)
        }
        readCalls(h, own, def.tok)
        walk(st.sub, own)
        continue
      }
      readCalls(h, names, null)
      bind(h, names)
      walk(st.sub, names)
    }
  }
  walk(stmts, top)
  const keep = (t) => (put.has(t) && !open.has(t.value) ? { ...t, value: put.get(t) } : t)
  if (![...put.keys()].some((t) => !open.has(t.value))) return stmts
  const all = (list) => (list || []).map((s) => ({ ...s, header: (s.header || []).map(keep), ...(s.body ? { body: s.body.map(keep) } : {}), ...(s.sub ? { sub: all(s.sub) } : {}) }))
  return all(stmts)
}
