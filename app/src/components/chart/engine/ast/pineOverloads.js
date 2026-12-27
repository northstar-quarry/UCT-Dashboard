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
//
// ⭐⭐ ENGINE 154 — A LIST AND A DRAWING HAVE A KIND TOO (`pop(line[] arr)` beside `pop(float[] arr)`), and a parameter with no type
// written has, in each call, the kind of what that call hands it (Pine v6 User Manual, *User-defined functions*). So a helper of
// that sort that calls an overloaded name (`add(arr, val, most) => … pop(arr)`) is one function for each set of kinds it is handed.
// A function nothing reaches settles nothing and unsettles nothing.

const isP = (t, v) => !!t && t.kind === 'punct' && t.value === v
const DRAWN = ['line', 'label', 'box', 'table', 'linefill', 'polyline']
const TYPE_KIND = Object.freeze({ int: 'int', float: 'float', bool: 'bool', string: 'text', color: 'colour', ...Object.fromEntries(DRAWN.map((w) => [w, w])) })
const QUALIFIERS = new Set(['series', 'simple', 'input', 'const', 'var', 'varip'])
const PRICES = new Set(['open', 'high', 'low', 'close', 'volume', 'hl2', 'hlc3', 'ohlc4', 'hlcc4'])
const COUNTS = new Set(['bar_index', 'time', 'time_close', 'timenow', 'last_bar_index', 'last_bar_time'])
const ALL_DRAWN = new RegExp(`^(${DRAWN.join('|')})\\.all$`)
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

/** The kind a written type says (`float`, `array<line>`, `line[]`); a map or a matrix is one of its own, unlike any other. */
function writtenKind(type, head, kindOfWord) {
  if (head.some((t) => isP(t, '['))) return `list ${kindOfWord(type.value)}`
  if (!type.typeArgs) return kindOfWord(type.value)
  const of = type.typeArgs.map(kindOfWord)
  return type.value === 'array' && of.length === 1 ? `list ${of[0]}` : `${type.value} ${of.join('|')}`
}

/** What a member of a value of this kind hands back (`lines.shift()`, `grid.remove_row(0)`), or null where it is not read here. */
function memberKind(kind, name) {
  const [family, rest] = [String(kind).split(' ')[0], String(kind).slice(String(kind).indexOf(' ') + 1)]
  const known = (k) => (k === 'null' || !k ? null : k)
  if (name === 'copy') return known(kind)
  if (['size', 'rows', 'columns', 'indexof', 'lastindexof', 'elements_count'].includes(name)) return 'int'
  if (family === 'list') {
    if (['get', 'pop', 'shift', 'remove', 'first', 'last', 'min', 'max'].includes(name)) return known(rest)
    if (['slice', 'concat'].includes(name)) return kind
    return name === 'includes' ? 'bool' : name === 'join' ? 'text' : name === 'avg' ? 'float' : name === 'sort_indices' ? 'list int' : null
  }
  if (family === 'matrix') return name === 'get' ? known(rest) : ['row', 'col', 'remove_row', 'remove_col'].includes(name) ? `list ${rest}` : name === 'transpose' ? kind : null
  if (family === 'map') {
    const [k, v] = rest.split('|')
    return name === 'get' || name === 'remove' ? known(v) : name === 'keys' ? `list ${k}` : name === 'values' ? `list ${v}` : name === 'contains' ? 'bool' : null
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
      kind: type && !QUALIFIERS.has(type.value) ? writtenKind(type, head, kindOfWord) : null }
  })
  return { name: toks[k].value, at: k, tok: toks[k], params, arrow: call.close + 1 }
}

/** `method name(params) =>` at the start of a line, read as `definitionOf` reads a function. */
function methodOf(h, kindOfWord) {
  const at = h[0] && h[0].kind === 'ident' && h[0].value === 'export' ? 1 : 0
  return h[at] && h[at].kind === 'ident' && h[at].value === 'method' && h[at + 1] && h[at + 1].kind === 'ident' ? definitionOf(h.slice(at + 1), kindOfWord) : null
}

/** The kind of a list of these: theirs where it is one, `float` where whole numbers stand beside others. */
function listOf(kinds) {
  if (!kinds.length || kinds.some((k) => !k)) return null
  if (new Set(kinds).size === 1) return `list ${kinds[0]}`
  return kinds.every((k) => NUMBERS.has(k)) ? `list ${kinds.includes('float') ? 'float' : 'num'}` : null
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
  // `lines.shift().copy()`: the member of what stands before it
  const lastCall = isP(toks[toks.length - 1], ')') ? toks.findLastIndex((x, i) => x.member && isP(toks[i - 1], '.') && isP(toks[i + 1], '(') && (argsOf(toks, i + 1) || {}).close === toks.length - 1) : -1
  if (lastCall > 1) return memberKind(kindOf(toks.slice(0, lastCall - 1), known), toks[lastCall].value)
  const past = isP(toks[1], '[')
  if (toks.length === 1 || past) {
    if (known.has(t.value)) return known.get(t.value)
    if (PRICES.has(t.value)) return 'float'
    if (COUNTS.has(t.value)) return 'int'
    if (TEXT_NAME.test(t.value)) return 'text'
    if (BOOL_NAME.test(t.value)) return 'bool'
    if (/^color\.\w+$/.test(t.value)) return 'colour'
    if (ALL_DRAWN.test(t.value)) return `list ${t.value.slice(0, -4)}`
    const dot = String(t.value).lastIndexOf('.')
    if (dot <= 0) return null
    const held = known.get(t.value.slice(0, dot))
    return known.enums.get(t.value.slice(0, dot)) || (held && known.fields.get(held) || new Map()).get(t.value.slice(dot + 1)) || null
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
    if (t.value === 'array.new' && t.typeArgs && t.typeArgs.length === 1) return `list ${known.kindOfWord(t.typeArgs[0])}`
    if (/^array\.new_\w+$/.test(t.value)) return `list ${known.kindOfWord(t.value.slice(10))}`
    if (t.value === 'array.copy') return kindOf(c.args[0] || [], known)
    if (t.value === 'array.from') return listOf(c.args.map((a) => kindOf(a, known)))
    if (/^\w+\.new$/.test(t.value) && known.kindOfWord(t.value.slice(0, -4))) return known.kindOfWord(t.value.slice(0, -4))
    if (t.value === 'matrix.new' && t.typeArgs && t.typeArgs.length === 1) return `matrix ${known.kindOfWord(t.typeArgs[0])}`
    if (t.value === 'map.new' && t.typeArgs && t.typeArgs.length === 2) return `map ${t.typeArgs.map(known.kindOfWord).join('|')}`
    const [of, member] = [t.value.slice(0, t.value.lastIndexOf('.')), t.value.slice(t.value.lastIndexOf('.') + 1)]
    if (['array', 'matrix', 'map'].includes(of)) return memberKind(kindOf(c.args[0] || [], known), member)
    if (known.has(of) || known.has(of.split('.')[0]) || ALL_DRAWN.test(of)) return memberKind(kindOf([{ kind: 'ident', value: of }], known), member)
    if (known.answers && known.answers.has(t.value)) return known.answers.get(t.value)(c.args.map((a) => kindOf(isP(a[1], '=') ? a.slice(2) : a, known)))
    return /^color\.(new|rgb|from_gradient)$/.test(t.value) ? 'colour' : null
  }
  return null
}

/** a number's word, or that of what a list of numbers holds */
const wordOf = (kind) => { const w = String(kind).replace(/^list /, ''); return NUMBERS.has(w) ? w : null }
const isList = (kind) => String(kind).startsWith('list ')
/** Does a value of kind `given` go into a parameter of kind `takes`? (`int` into `float`, never the other way; a list of whole numbers
 *  into a list of any, `vw-w6-receivers-pick-int` U08.) */
const goesInto = (given, takes) => !given || !takes || given === takes || given === 'list null' && isList(takes) || takes === 'list null' && isList(given)
  || (isList(given) === isList(takes) && !!wordOf(given) && !!wordOf(takes) && !(wordOf(given) === 'float' && wordOf(takes) === 'int'))

/** Statements in, statements out: the same ones where no name is written twice, or where a call is not settled. */
export function overloadsByKind(stmts, builtin = () => null) {
  const enums = new Map()
  const types = new Set()
  const heads = (stmts || []).map((s) => s.header || [])
  heads.forEach((h) => {
    const k = h[0] && h[0].kind === 'ident' && h[0].value === 'export' ? 1 : 0
    if (!h[k] || h[k].kind !== 'ident' || !h[k + 1] || h[k + 1].kind !== 'ident') return
    if (h[k].value === 'enum') enums.set(h[k + 1].value, `enum ${h[k + 1].value}`)
    if (h[k].value === 'type') types.add(h[k + 1].value)
  })
  const kindOfWord = (w) => TYPE_KIND[w] || enums.get(w) || (types.has(w) ? `type ${w}` : null)
  const defs = new Map()
  heads.forEach((h, at) => {
    const d = definitionOf(h, kindOfWord)
    if (d) defs.set(d.name, [...(defs.get(d.name) || []), { ...d, st: stmts[at] }])
  })
  const many = new Map([...defs].filter(([, l]) => l.length > 1))
  // ⭐ METHODS WHOSE RECEIVERS DIFFER BY THE WORD ALONE (`method shifter(array<float> arr, …)` beside `(array<int> arr, …)`): the readers
  // below know one kind of number, so the one that takes whole numbers has a name of its own.
  const whole = new Map()        // the method's name → what its declarations take
  heads.forEach((h) => {
    const m = methodOf(h, kindOfWord)
    if (m) whole.set(m.name, [...(whole.get(m.name) || []), { tok: m.tok, takes: m.params.length ? m.params[0].kind : null,
      least: m.params.filter((p) => !p.optional).length, most: m.params.length }])
  })
  for (const [name, list] of whole) {
    const pairs = ['', 'list '].filter((k) => list.some((d) => d.takes === `${k}int`))
    // (two that take the same thing are told apart by their number of arguments, after this)
    const twice = list.some((d, i) => list.some((e, j) => j > i && e.takes === d.takes && e.least <= d.most && d.least <= e.most))
    // ⭐ …and one named as a list's own member is (`method push(array<string> a, string v)`): a call on a list it does not take is the
    // built-in's, so the script's own has a name of its own
    const b = builtin(name)
    if (defs.has(name) || twice || list.some((d) => !d.takes)) whole.delete(name)
    else if (b && list.some((d) => d.least <= b.most && b.least <= d.most)) whole.set(name, Object.assign(list, { beside: true }))
    else if (!pairs.length || !pairs.every((k) => list.some((d) => d.takes === `${k}float`))) whole.delete(name)
  }
  if (!many.size && !whole.size) return stmts

  // what the fields of the script's own types hold
  const fields = new Map()
  stmts.forEach((st) => {
    const h = (st.header || []).filter((t) => t.kind !== 'ident' || t.value !== 'export')
    if (!h[0] || h[0].kind !== 'ident' || h[0].value !== 'type' || !h[1]) return
    const own = new Map()
    // (a type's fields are kept on its own statement: one to a written line)
    const lines = new Map()
    for (const t of h.slice(2)) lines.set(t.line, [...(lines.get(t.line) || []), t])
    for (const fh of [...lines.values(), ...(st.sub || []).map((f) => f.header || [])]) {
      const eq = fh.findIndex((t) => isP(t, '='))
      const head = eq < 0 ? fh : fh.slice(0, eq)
      const words = head.filter((t) => t.kind === 'ident')
      if (words.length > 1) own.set(words[words.length - 1].value, writtenKind(words[words.length - 2], head, kindOfWord))
    }
    fields.set(`type ${h[1].value}`, own)
  })

  const put = new Map()          // token → its new name
  const open = new Set()         // names with a call no one definition settles
  const answers = new Map()      // the script's own function → the kind it hands back
  const known = (from = []) => {
    const m = new Map(from)
    return Object.assign(m, { enums, fields, kindOfWord, answers })
  }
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
      const word = wordOf(fits[0].taken[j].given)
      // (a parameter with no type written takes anything: beside one that has a type, an argument whose kind shows fits both)
      if (kinds.delete(null) && kinds.size === 1 && fits[0].taken[j].given) continue
      if (![...kinds].every((x) => wordOf(x) === 'int' || wordOf(x) === 'float') || (word !== 'int' && word !== 'float')) return -1
      best = best.filter((f) => wordOf(f.taken[j].takes) === word)
    }
    const least = Math.min(...best.map((f) => f.left))
    const last = best.filter((f) => f.left === least)
    // (a nearer kind AND more defaults to fill was not asked of TradingView)
    return last.length === 1 && fits.every((f) => f.left >= least) ? last[0].k : -1
  }
  /** ⭐ ENGINE 155 — the kinds several names take at once, in order: a list written out, what a request asks for (each a list of its bars
   *  where bars below this chart's are asked for), what the script's own function hands back, or what every arm of a `switch` gives. */
  let within = 0
  const partsOf = (toks, sub, names) => {
    if (!toks.length || within > 5) return []
    within += 1
    try {
      if (isP(toks[0], '[')) {
        const c = argsOf(toks, 0)
        return c && c.close === toks.length - 1 ? c.args.map((a) => kindOf(a, names)) : []
      }
      if (toks[0].kind !== 'ident') return []
      if (toks[0].value === 'switch') {
        const arms = (sub || []).map((st) => {
          const h = st.header || []
          const own = known(names)
          for (const l of st.sub || []) if (!(l.sub && l.sub.length)) bind(l.header || [], own)
          const last = (st.sub || [])[(st.sub || []).length - 1]
          return last ? (last.sub && last.sub.length ? [] : partsOf(last.header || [], null, own)) : partsOf(h.slice(h.findIndex((t) => isP(t, '=>')) + 1), null, own)
        })
        return arms.length ? arms[0].map((_, i) => {
          const kinds = arms.map((a) => a[i] || null)
          return kinds.every((k) => k === kinds[0]) ? kinds[0] : kinds.every((k) => k === 'int' || k === 'float') ? 'float' : null
        }) : []
      }
      const c = isP(toks[1], '(') ? argsOf(toks, 1) : null
      if (!c || c.close !== toks.length - 1) return []
      const below = toks[0].value === 'request.security_lower_tf'
      if (below || toks[0].value === 'request.security' || toks[0].value === 'security') {
        const given = c.args.find((a) => a[0] && a[0].value === 'expression' && isP(a[1], '='))
        const asked = partsOf(given ? given.slice(2) : (c.args[2] || []), null, names)
        return below ? asked.map((k) => `list ${k}`) : asked
      }
      const own = defs.get(toks[0].value)
      if (!own || own.length !== 1) return []
      const [d] = own
      const lines = d.st.sub || []
      const args = known(top)
      d.params.forEach((p, i) => {
        const a = c.args[i]
        if (p.name) args.set(p.name, p.kind || (a && !isP(a[1], '=') ? kindOf(a, names) : null))
      })
      if (!lines.length) return partsOf(d.st.header.slice(d.arrow + 1), null, args)
      for (const l of lines) if (!(l.sub && l.sub.length)) bind(l.header || [], args)
      const last = lines[lines.length - 1]
      return last.sub && last.sub.length ? [] : partsOf(last.header || [], null, args)
    } finally { within -= 1 }
  }
  const bind = (h, names, sub = null) => {
    if (isP(h[0], '[')) {
      const end = h.findIndex((t) => isP(t, ']'))
      const kinds = isP(h[end + 1], '=') ? partsOf(h.slice(end + 2), sub, names) : []
      h.slice(1, end).filter((t) => t.kind === 'ident').forEach((t, i) => names.set(t.value, kinds[i] || null))
      return
    }
    const loop = h[0] && h[0].kind === 'ident' && h[0].value === 'for'
    if (loop) {
      const of = h.findIndex((t) => t.kind === 'ident' && t.value === 'in')
      const list = of > 0 ? kindOf(h.slice(of + 1), names) : null
      if (of > 0) {
        const word = isP(h[of - 1], ']') ? h[of - 2] : h[of - 1]
        if (isP(h[of - 1], ']') && h[2]) names.set(h[2].value, 'int')
        names.set(word.value, isList(list) && list !== 'list null' ? list.slice(5) : null)
      } else {
        // a counter is a whole number where it says so, or where it counts from one to one by one
        const eq = h.findIndex((t) => isP(t, '='))
        const says = h.slice(1, eq).filter((t) => t.kind === 'ident')
        const to = h.findIndex((t) => t.kind === 'ident' && t.value === 'to')
        const by = h.findIndex((t) => t.kind === 'ident' && t.value === 'by')
        const ends = eq > 0 && to > eq ? [h.slice(eq + 1, to), h.slice(to + 1, by > to ? by : undefined), ...(by > to ? [h.slice(by + 1)] : [])] : []
        if (says.length) names.set(says[says.length - 1].value, says.length > 1 ? kindOfWord(says[0].value) : ends.length && ends.every((e) => kindOf(e, names) === 'int') ? 'int' : null)
      }
      return
    }
    const eq = h.findIndex((t) => isP(t, '='))
    if (eq < 1 || h[eq - 1].kind !== 'ident') return
    const head = h.slice(0, eq).filter((t) => t.kind === 'ident')
    if (h.slice(0, eq).some((t) => t.kind !== 'ident' && !isP(t, '[') && !isP(t, ']'))) return
    const type = head.length > 1 && !QUALIFIERS.has(head[head.length - 2].value) ? head[head.length - 2] : null
    names.set(h[eq - 1].value, type ? writtenKind(type, h.slice(0, eq), kindOfWord) : kindOf(h.slice(eq + 1), names))
  }
  // the main program's names first: a function may read one written further down
  const top = known()
  /** what a function's lines hand back, its parameters being of these kinds */
  let deep = 0
  const answerOf = (d, kinds) => {
    if (deep > 5) return null
    deep += 1
    try {
      const names = known(top)
      d.params.forEach((p, i) => { if (p.name) names.set(p.name, p.kind || kinds[i] || null) })
      const h = d.st.header
      const sub = d.st.sub || []
      if (!sub.length) return kindOf(h.slice(d.arrow + 1), names)
      for (const l of sub) if (!(l.sub && l.sub.length)) bind(l.header || [], names)
      const last = sub[sub.length - 1]
      if (last.sub && last.sub.length) return null
      const lh = last.header || []
      const eq = lh.findIndex((t) => isP(t, '=') || isP(t, ':='))
      return eq === 1 ? names.get(lh[0].value) || kindOf(lh.slice(2), names) : kindOf(lh, names)
    } finally { deep -= 1 }
  }
  for (const [name, list] of defs) if (list.length === 1) answers.set(name, (kinds) => answerOf(list[0], kinds))
  heads.forEach((h, k) => { if (!definitionOf(h, kindOfWord)) bind(h, top, stmts[k].sub) })

  // the helpers that have to be read once for each set of kinds: a parameter of no written type, and an overloaded name called inside
  const callsIn = (st, out = new Set()) => {
    ;(st.header || []).forEach((t, k, h) => { if (t.kind === 'ident' && isP(h[k + 1], '(')) out.add(t.value).add(`.${t.value.slice(t.value.lastIndexOf('.') + 1)}`) })
    for (const s of st.sub || []) callsIn(s, out)
    return out
  }
  const reaches = new Map()
  const reachesMany = (name, on = new Set()) => {
    if (many.has(name) || name[0] === '.') return true
    if (reaches.has(name)) return reaches.get(name)
    if (on.has(name) || !defs.has(name)) return false
    const is = [...callsIn(defs.get(name)[0].st)].some((n) => (n[0] === '.' ? whole.has(n.slice(1)) : n !== name) && reachesMany(n, new Set([...on, name])))
    reaches.set(name, is)
    return is
  }
  const copies = new Map()       // the statement a helper is written in → its copies, to stand after it
  const made = new Map()         // name and kinds → the copy's name
  const read = new Set()         // the definitions whose lines were read as they stand
  const copyOf = (st) => {
    const twin = new Map()
    const tok = (t) => { if (!twin.has(t)) twin.set(t, { ...t }); return twin.get(t) }
    const one = (x) => ({ ...x, header: (x.header || []).map(tok), ...(x.body ? { body: x.body.map(tok) } : {}), ...(x.sub ? { sub: x.sub.map(one) } : {}) })
    return { st: one(st), tok }
  }
  const readDefinition = (d, st, kinds) => {
    const own = known(top)
    d.params.forEach((p, i) => { if (p.name) own.set(p.name, p.kind || kinds[i] || null) })
    readCalls(st.header, own, d.at)
    walk(st.sub, own)
  }
  /** ⭐ ENGINE 159 — the one method whose lines are being read: a name is declared by the end of its line, so `l.last()` in the script's own `last` is the list's */
  let inBodyOf = null
  /** a method told apart by the word of its number: the call that hands a whole one takes that one's name */
  const wholeCall = (toks, k, names) => {
    const t = toks[k]
    const dot = t.value.lastIndexOf('.')
    const name = t.value.slice(dot + 1)
    if (!whole.has(name)) return
    // (a number of arguments none of them takes is a built-in's call: `list.unshift(x)` beside a script's own of three)
    const call = argsOf(toks, k + 1)
    const count = call ? call.args.length + (t.member || dot > 0 ? 1 : 0) : 0
    if (!whole.get(name).some((d) => d.least <= count && count <= d.most)) return
    let given = null
    if (t.member) {
      // the value it stands after: back to the start of its chain
      let i = k - 2
      let depth = 0
      for (; i >= 0; i -= 1) {
        if (isP(toks[i], ')') || isP(toks[i], ']')) depth += 1
        else if (isP(toks[i], '(') || isP(toks[i], '[')) { if (depth === 0) break; depth -= 1; if (depth === 0 && !(toks[i - 1] && toks[i - 1].kind === 'ident')) { i -= 1; break } }
        else if (depth === 0 && !isP(toks[i], '.') && toks[i].kind === 'ident' && !toks[i].member) { i -= 1; break }
        else if (depth === 0 && !isP(toks[i], '.') && !toks[i].member) break
      }
      given = kindOf(toks.slice(i + 1, k - 1), names)
    } else if (dot > 0) given = kindOf([{ kind: 'ident', value: t.value.slice(0, dot) }], names)
    else { const c = argsOf(toks, k + 1); given = c && c.args[0] ? kindOf(c.args[0], names) : null }
    const word = given && wordOf(given)
    if (whole.get(name).beside) {
      if (inBodyOf === name && whole.get(name).length === 1) return
      if (!given || String(given).endsWith('null')) open.add(name)
      else if (whole.get(name).some((d) => goesInto(given, d.takes))) put.set(t, { from: name, to: `${t.value}__own` })
      return
    }
    if (!given || String(given).endsWith('null') || word === 'num') open.add(name)
    else if (word === 'int' && whole.get(name).some((d) => d.takes === given)) put.set(t, { from: name, to: `${t.value}__whole${isList(given) ? 's' : ''}` })
  }
  const readCalls = (toks, names, skip = -1) => {
    toks.forEach((t, k) => {
      if (k !== skip && t.kind === 'ident' && isP(toks[k + 1], '(')) wholeCall(toks, k, names)
      if (k === skip || t.kind !== 'ident' || !defs.has(t.value) || !isP(toks[k + 1], '(')) return
      const call = argsOf(toks, k + 1)
      const list = defs.get(t.value)
      let at = 0
      if (list.length > 1) {
        at = call ? chosen(list, call.args, names) : -1
        if (at < 0) { open.add(t.value); return }
        if (at > 0) put.set(t, `${t.value}__kind${at}`)
      }
      const d = list[at]
      const free = d.params.some((p) => !p.kind)
      if (list.length === 1 && free && call) {
        const kinds = d.params.map((p, i) => {
          const a = call.args.find((x) => x[0] && x[0].kind === 'ident' && x[0].value === p.name && isP(x[1], '='))
            || (call.args[i] && !isP(call.args[i][1], '=') ? call.args[i] : null)
          return p.kind || (a ? kindOf(a === call.args[i] && !isP(a[1], '=') ? a : a.slice(2), names) : null)
        })
        // (one that hands back the list it was handed, or a part of it, is told apart too: what it hands back is asked for its kind)
        if (d.params.some((p, i) => !p.kind && kinds[i]) && (reachesMany(t.value) || (many.size && /^(list|matrix|map) /.test(answerOf(d, kinds))))) {
          const key = `${t.value}|${kinds.join('|')}`
          if (!made.has(key)) {
            made.set(key, `${t.value}__for${made.size}`)
            const { st, tok } = copyOf(d.st)
            put.set(tok(d.tok), made.get(key))
            copies.set(d.st, [...(copies.get(d.st) || []), st])
            readDefinition(d, st, kinds)
          }
          put.set(t, made.get(key))
          return
        }
      }
      if (read.has(d.st)) return
      read.add(d.st)
      readDefinition(d, d.st, [])
    })
  }
  const walk = (list, names) => {
    for (const st of list || []) {
      const h = st.header || []
      const def = definitionOf(h, kindOfWord)
      if (def) {
        // (read when a line that runs calls it)
        if (h[0].value === 'export' && !read.has(st)) { read.add(st); readDefinition(def, st, []) }
        continue
      }
      const m = methodOf(h, kindOfWord)
      if (m) {
        const own = known(top)
        for (const p of m.params) if (p.name) own.set(p.name, p.kind)
        inBodyOf = m.name
        readCalls(h, own, h.indexOf(m.tok))
        walk(st.sub, own)
        inBodyOf = null
        continue
      }
      readCalls(h, names)
      bind(h, names, st.sub)
      walk(st.sub, names)
    }
  }
  for (const [name, list] of many) list.forEach((d, at) => { if (at > 0) put.set(d.tok, `${name}__kind${at}`) })
  for (const [name, list] of whole) for (const d of list) if (list.beside) put.set(d.tok, { from: name, to: `${name}__own` })
    else if (wordOf(d.takes) === 'int') put.set(d.tok, { from: name, to: `${name}__whole${isList(d.takes) ? 's' : ''}` })
  walk(stmts, top)
  const named = (t) => { const p = put.get(t); return p === undefined ? null : typeof p === 'string' ? (open.has(t.value) ? null : p) : open.has(p.from) ? null : p.to }
  const keep = (t) => { const n = named(t); return n === null ? t : { ...t, value: n } }
  if (![...put.keys()].some((t) => named(t) !== null)) return stmts
  const all = (list) => (list || []).flatMap((s) => [s, ...(copies.get(s) || [])]).map((s) => ({ ...s, header: (s.header || []).map(keep), ...(s.body ? { body: s.body.map(keep) } : {}), ...(s.sub ? { sub: all(s.sub) } : {}) }))
  return all(stmts)
}

/** ⭐ ENGINE 154 — A SCRIPT'S OWN `method push(int[] arr, int v, int most)` BESIDE THE LIST'S `push(v)`: no number of arguments fits both, so
 *  the number a call hands says which it runs, whatever the receiver. The script's own takes a name no built-in has, and so does every
 *  call that hands it as many as it takes; the others are the built-in's. `builtin(name)` is `{least, most}`, the receiver counted.
 *  ⛔ Where one of its declarations takes a number the built-in takes too, nothing is renamed (which runs is decided by the receiver). */
export function ownMethodsBesideBuiltins(stmts, builtin) {
  const own = new Map()
  const plain = new Set()
  for (const st of stmts || []) {
    const h = st.header || []
    const m = methodOf(h, () => null)
    const f = m ? null : definitionOf(h, () => null)
    if (f) plain.add(f.name)
    if (m) own.set(m.name, [...(own.get(m.name) || []), { least: m.params.filter((p) => !p.optional).length, most: m.params.length }])
  }
  for (const [name, takes] of own) {
    const b = builtin(name)
    if (!b || plain.has(name) || takes.some((d) => d.least <= b.most && b.least <= d.most)) own.delete(name)
  }
  if (!own.size) return stmts
  const line = (h) => h.map((t, k) => {
    if (t.kind !== 'ident') return t
    const dot = t.value.lastIndexOf('.')
    const name = t.value.slice(dot + 1)
    if (!own.has(name) || !isP(h[k + 1], '(')) return t
    const call = argsOf(h, k + 1)
    if (!call) return t
    const count = call.args.length + (t.member || dot > 0 ? 1 : 0)
    const declared = k > 0 && h[k - 1].kind === 'ident' && h[k - 1].value === 'method'
    return declared || own.get(name).some((d) => d.least <= count && count <= d.most) ? { ...t, value: `${t.value}__own` } : t
  })
  const all = (list) => (list || []).map((s) => ({ ...s, header: line(s.header || []), ...(s.body ? { body: line(s.body) } : {}), ...(s.sub ? { sub: all(s.sub) } : {}) }))
  return all(stmts)
}

/** A name one of the passes above gave, as the script wrote it (for a sentence a member reads). */
export const asWritten = (text) => String(text).replace(/__(?:kind\d+|for\d+|wholes?|own)\b/g, '')
