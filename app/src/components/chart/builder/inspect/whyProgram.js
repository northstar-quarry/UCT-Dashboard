// app/src/components/chart/builder/inspect/whyProgram.js
//
// ⭐⭐ (2026-12-30) WHY DID A PROGRAM FIRE HERE, OR NOT. A formula has answered this since H6 (`engine/ast/whyFired.js`);
// a JavaScript program, which is what most indicators are now, had no answer.
//
// The program is read (acorn), and beside every condition its answers are built from, a note is written of what it read
// on ONE bar: both sides of each comparison, whether it held, and the value of every name. The marked text is the same
// program: a note hands back the very value it was given, `&&` and `||` still stop where they stopped, and no line moves.
// It is run in the same sandbox on the same supplies as any look (`jsInspection.js`).
//
// ⛔ THE PROGRAM'S OWN RUN IS THE AUTHORITY. The host compares every column of the marked run with the unmarked one
// (`sameRun`) and shows nothing when they differ: an explanation of a different program is worse than none.
// ⛔ What a condition did not reach is "not looked at", never "no". What has no value is "no value", never 0.
// This file is pure: the parser is handed in, so nothing here is loaded before a member asks.

/** The first characters of the one line the marked program writes with `bar.log`, so it is told from the author's own. */
export const WHY_MARK = '\u0001why '
const MAX_CHARS = 5400            // what a bar's log holds is 20 lines of 300 characters
const PIECE = 280
const MAX_LINES = 40
const MAX_DEPTH = 6

const COMPARE = Object.freeze({ '>': 'above', '<': 'below', '>=': 'at or above', '<=': 'at or below', '==': 'equal to', '===': 'equal to', '!=': 'different from', '!==': 'different from' })
const SHUTS = 0, NOTES = 1, OPENS = 2
const rankOf = (e) => (e.rank === undefined ? OPENS : e.rank)
// a statement that can stand alone, with no braces, under one of these
const BODIES = new Set(['IfStatement', 'ForStatement', 'ForOfStatement', 'ForInStatement', 'WhileStatement', 'DoWhileStatement'])
const FIRES = new Set(['marker', 'background', 'barcolor', 'arrow'])
export const ALERT_KEY = '__alert'

const typed = (n) => n.type === 'Literal' || (n.type === 'UnaryExpression' && n.argument.type === 'Literal')
const isFn = (n) => !!n && (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression' || n.type === 'FunctionDeclaration')
const keyOf = (p) => (p && p.type === 'Property' && !p.computed ? (p.key.type === 'Identifier' ? p.key.name : String(p.key.value)) : null)
const propOf = (obj, name) => (obj && obj.type === 'ObjectExpression' ? obj.properties.find((p) => keyOf(p) === name) || null : null)

/** Every node under `node`, never into a function written inside it. */
function visit(node, fn, chain = []) {
  if (!node || typeof node.type !== 'string') return
  fn(node, chain)
  if (isFn(node) && chain.length) return
  const next = [...chain, node]
  for (const k of Object.keys(node)) {
    const v = node[k]
    if (Array.isArray(v)) v.forEach((x) => visit(x, fn, next))
    else if (v && typeof v.type === 'string') visit(v, fn, next)
  }
}

function findProgram(ast) {
  let def = null
  visit(ast, (n) => {
    if (!def && n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'indicator'
      && n.arguments[0] && n.arguments[0].type === 'ObjectExpression') def = n.arguments[0]
  })
  const p = propOf(def, 'compute')
  const fn = p && isFn(p.value) ? p.value : null
  return fn && fn.body.type === 'BlockStatement' && fn.params.length === 1 ? { def, fn } : null
}

/**
 * The marked text and what is needed to read its notes back, or null when this program cannot be read this way (its
 * `compute` is not written in place, or the text does not parse: the sandbox says why in its own words).
 */
export function markProgram(source, index, acorn) {
  let ast
  try { ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true }) } catch { return null }
  const found = findProgram(ast)
  if (!found || !Number.isInteger(index)) return null
  const { def, fn } = found
  const edits = []
  // at one place: what closes a wrapped value, then a statement's note, then what opens the next
  const put = (at, text, rank = OPENS) => edits.push({ at, text, rank, n: edits.length })
  const ids = new Map()
  const idOf = (n) => { if (!ids.has(n)) ids.set(n, ids.size); return ids.get(n) }
  const values = new Map()        // a name -> where it is given a value: [{node, tests}]
  const loose = new Set()         // names given a value where no note could be written: what they held is not known
  const returns = []
  const alerts = []
  let bar = null
  const param = fn.params[0]
  const open = fn.body.start + 1
  let entry = ''
  if (param.type === 'Identifier') bar = param.name
  else if (param.type === 'ObjectPattern') {
    bar = '__whyBar'
    edits.push({ at: param.start, end: param.end, text: fn.type === 'ArrowFunctionExpression' && source[param.start - 1] !== '(' ? '(__whyBar)' : '__whyBar', n: 0 })
    entry = `const ${source.slice(param.start, param.end).replace(/\s*\n\s*/g, ' ')}=__whyBar;`
  } else return null

  // a condition's parts: comparisons with both their sides, `&&` / `||` / `!` / `?:` by what is under them
  const mark = (node) => {
    if (!node) return
    if (node.type === 'LogicalExpression') { mark(node.left); mark(node.right); return }
    if (node.type === 'UnaryExpression' && node.operator === '!') { mark(node.argument); return }
    if (node.type === 'ConditionalExpression') { mark(node.test); mark(node.consequent); mark(node.alternate); return }
    if (node.type === 'ObjectExpression') { const v = propOf(node, 'value'); if (v && !v.shorthand) mark(v.value); return }
    if (node.type === 'BinaryExpression' && COMPARE[node.operator]) {
      const id = idOf(node)
      // __whyC(id, left, right) keeps both and answers them, read in the order they were written
      put(node.start, `__whyC(${id},(`)
      edits.push({ at: node.left.end, end: node.right.start, text: ambient(source, node), n: edits.length })
      put(node.end, `),"${node.operator}")`, SHUTS)
      return
    }
    if (typed(node) || node.type === 'Identifier' || node.type === 'TemplateLiteral' || isFn(node)
      || node.type === 'ArrayExpression' || node.type === 'AssignmentExpression' || node.type === 'SequenceExpression') return
    put(node.start, `__whyV(${idOf(node)},(`)
    put(node.end, '))', SHUTS)
  }
  const testsOf = (chain, node) => {
    const out = []
    chain.forEach((c, i) => {
      if (c.type !== 'IfStatement') return
      const kid = chain[i + 1] || node
      if (kid === c.consequent) out.push({ test: c.test, on: true })
      else if (kid === c.alternate) out.push({ test: c.test, on: false })
    })
    return out
  }
  visit(fn, (n, chain) => {
    if (chain.some((c, i) => i > 0 && isFn(c))) return
    if (n.type === 'IfStatement') mark(n.test)
    if (n.type === 'VariableDeclaration') {
      const host = chain[chain.length - 1]
      const plain = host && (host.type === 'BlockStatement' || host.type === 'SwitchCase')
      const seen = []
      for (const d of n.declarations) {
        if (d.id.type === 'ObjectPattern') d.id.properties.forEach((p) => { if (p.type === 'Property' && p.value.type === 'Identifier') seen.push(p.value.name) })
        if (d.id.type !== 'Identifier') continue
        if (d.init && !isFn(d.init)) { mark(d.init); seen.push(d.id.name) }
        values.set(d.id.name, [...(values.get(d.id.name) || []), { node: d.init, tests: testsOf(chain, n) }])
      }
      if (plain && seen.length) put(n.end, `;${seen.map((x) => `__whyN(${JSON.stringify(x)},${x})`).join(';')};`, NOTES)
    }
    if (n.type === 'AssignmentExpression' && n.operator === '=') {
      const name = n.left.type === 'Identifier' ? n.left.name
        : n.left.type === 'MemberExpression' && !n.left.computed && n.left.object.type === 'Identifier' ? `${n.left.object.name}.${n.left.property.name}` : null
      if (name) {
        mark(n.right)
        values.set(name, [...(values.get(name) || []), { node: n.right, tests: testsOf(chain, n), set: idOf(n) }])
        const host = chain[chain.length - 1]
        const outer = chain[chain.length - 2]
        const note = `;__whyS(${idOf(n)});${n.left.type === 'Identifier' ? `__whyN(${JSON.stringify(name)},${name});` : ''}`
        if (host && host.type === 'ExpressionStatement' && outer) {
          if (outer.type === 'BlockStatement' || outer.type === 'SwitchCase') put(host.end, note, NOTES)
          else if (BODIES.has(outer.type)) { put(host.start, '{'); put(host.end, `${note}}`, NOTES) }
          else loose.add(name)
        } else loose.add(name)
      }
    }
    if (n.type === 'ReturnStatement') {
      const id = idOf(n)
      returns.push({ id, node: n.argument, tests: testsOf(chain, n) })
      if (!n.argument) return
      if (n.argument.type === 'ObjectExpression') n.argument.properties.forEach((p) => { if (p.type === 'Property' && !p.shorthand && !p.method) mark(p.value) })
      put(n.argument.start, ` __whyR(${id},${bar},(`)
      put(n.argument.end, '))', SHUTS)
    }
    if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && !n.callee.computed && n.callee.property.name === 'alert'
      && n.callee.object.type === 'Identifier' && n.callee.object.name === bar) alerts.push({ id: idOf(n), tests: testsOf(chain, n) })
  })
  if (!returns.length) return null
  // ⛔ on the program's own first line, so a stop still names the author's line
  const head = `var __whyK=[],__whyOn=false;function __whyT(v){return v===null||v===undefined?"-":typeof v==="number"?(v===v?String(+v.toPrecision(9)):"-"):`
    + `typeof v==="boolean"?(v?"y":"n"):typeof v==="string"?"'"+v.slice(0,24).replace(/[|;]/g," "):typeof v==="object"&&"value" in v?__whyT(v.value):"o"}`
    + `function __whyC(id,a,b,op){var r=op===">"?a>b:op==="<"?a<b:op===">="?a>=b:op==="<="?a<=b:op==="=="?a==b:op==="==="?a===b:op==="!="?a!=b:a!==b;`
    + `if(__whyOn)__whyK.push("c"+id+"|"+(r?1:0)+"|"+__whyT(a)+"|"+__whyT(b));return r}`
    + `function __whyV(id,v){if(__whyOn)__whyK.push("v"+id+"|"+__whyT(v));return v}`
    + `function __whyN(n,v){if(__whyOn)__whyK.push("n"+n+"|"+__whyT(v))}function __whyS(id){if(__whyOn)__whyK.push("s"+id)}`
    + `function __whyR(id,b,v){if(__whyOn){__whyOn=false;var s=__whyK.join(";"),f=s.length>${MAX_CHARS};if(f)s=s.slice(0,${MAX_CHARS});s="r"+id+";"+(f?"x;":"")+s;`
    + `for(var i=0;i<s.length;i+=${PIECE})b.log(${JSON.stringify(WHY_MARK)}+s.slice(i,i+${PIECE}))}return v};`
  put(open, `__whyOn=${bar}.index===${index};if(__whyOn)__whyK=[];${entry}`)
  const text = head + apply(source, edits)
  return { source: text, plan: { source, def, bar, ids, values, loose, returns, alerts } }
}

/** What stands between the two sides of a comparison, as a comma: any bracket that closes the left or opens the right is
 *  kept, and so is every line break. */
function ambient(source, node) {
  const gap = source.slice(node.left.end, node.right.start)
  let shut = '', opens = '', depth = 0
  for (const c of gap.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, ' '))) {
    if (c === ')') shut += c
    else if (c === '(') { opens += c; depth += 1 }
  }
  return `${shut}),(${'\n'.repeat((gap.match(/\n/g) || []).length)}${depth ? opens : ''}`
}

function apply(source, edits) {
  const list = [...edits].sort((a, b) => a.at - b.at || rankOf(a) - rankOf(b) || a.n - b.n)
  let out = '', at = 0
  for (const e of list) { out += source.slice(at, e.at) + e.text; at = Math.max(at, e.end === undefined ? e.at : e.end) }
  return out + source.slice(at)
}

/** Did the marked run draw exactly what the unmarked one did? */
export function sameRun(a, b) {
  const keys = Object.keys(a || {})
  if (keys.length !== Object.keys(b || {}).length) return false
  return keys.every((k) => b[k] && a[k].length === b[k].length && a[k].every((v, i) => Object.is(v, b[k][i]) || v === b[k][i]))
}

/** The notes of one bar's log lines: `{notes, own}` (`own`: the author's own lines), or null when there are none. */
export function readNotes(lines) {
  const mine = (lines || []).filter((l) => l.startsWith(WHY_MARK)).map((l) => l.slice(WHY_MARK.length))
  if (!mine.length) return null
  const notes = { conds: {}, vals: {}, names: {}, sets: new Set(), ret: null, cut: false }
  for (const t of mine.join('').split(';')) {
    const k = t[0], rest = t.slice(1).split('|')
    if (k === 'r') notes.ret = Number(rest[0])
    else if (k === 'x') notes.cut = true
    else if (k === 'c' && rest.length === 4) notes.conds[rest[0]] = { held: rest[1] === '1', left: rest[2], right: rest[3] }
    else if (k === 'v' && rest.length === 2) notes.vals[rest[0]] = rest[1]
    else if (k === 'n' && rest.length === 2) notes.names[rest[0]] = rest[1]
    else if (k === 's') notes.sets.add(Number(rest[0]))
  }
  return notes
}

const said = (raw) => {
  if (raw === undefined) return null
  if (raw === '-') return 'no value'
  if (raw === 'y') return 'yes'
  if (raw === 'n') return 'no'
  if (raw === 'o') return 'set'
  if (raw[0] === "'") return raw.slice(1) || 'empty'
  const v = Number(raw)
  const big = Math.abs(v)
  return Number.isInteger(v) && big < 1e15 ? v.toLocaleString('en-US') : v.toLocaleString('en-US', { maximumFractionDigits: big >= 1 ? 2 : 4 })
}
/** The program's text as a trader reads it: `s.run || 0` is "run" (a stand-in for no value, a kept list's own short name). */
const nice = (t) => t.replace(/^\(?([\w.]+) (?:\|\||\?\?) (?:0|false|null|\[\])\)?$/, '$1').replace(/\b[a-z]{1,2}\.(?=[a-zA-Z]\w)/g, '')
/** A name and what it held; a yes or no is what the line's own mark says. */
const held1 = (n, raw) => (raw === undefined || raw === 'y' || raw === 'n' ? nice(n) : `${nice(n)}: ${said(raw)}`)
const holds = (raw) => (raw === undefined ? null : !(raw === '-' || raw === 'n' || raw === '0' || raw === "'"))

/**
 * Why output `key` (or `ALERT_KEY`) was or was not there on the bar the notes are of.
 * `{held: boolean|null, lines: [{depth, text, held}], cut}`: `held` null where the program did not look that far.
 */
export function whyLines(plan, notes, key) {
  const { source, def, bar, ids, values, loose } = plan
  const labels = {}
  const inputs = propOf(def, 'inputs')
  for (const p of (inputs && inputs.value.properties) || []) {
    const l = propOf(p.value, 'label')
    if (l && l.value.type === 'Literal') labels[keyOf(p)] = String(l.value.value)
  }
  const lines = []
  const words = (node) => {
    if (!node) return ''
    if (node.type === 'MemberExpression' && !node.computed) {
      const o = node.object
      if (o.type === 'MemberExpression' && !o.computed && o.property.name === 'input' && labels[node.property.name]) return labels[node.property.name]
      if (o.type === 'Identifier' && o.name === bar) return node.property.name
    }
    if (node.type === 'Literal') return String(node.value)
    if (node.type === 'MemberExpression' && !node.computed && node.object.type === 'Identifier' && labels[node.property.name]) {
      const from = values.get(node.object.name)
      if (from && from.length === 1 && from[0].node && source.slice(from[0].node.start, from[0].node.end) === `${bar}.input`) return labels[node.property.name]
    }
    if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && node.callee.property.name === 'past'
      && node.arguments.length === 2 && node.arguments[1].type === 'Literal' && Number.isInteger(node.arguments[1].value)) {
      const n = node.arguments[1].value
      return n === 1 ? `${words(node.arguments[0])} on the bar before` : `${words(node.arguments[0])} ${n} bars before`
    }
    let t = source.slice(node.start, node.end).replace(/\s+/g, ' ')
    if (bar) t = t.replace(new RegExp(`\\b${bar.replace(/\$/g, '\\$')}\\.(?:ta\\.|input\\.)?`, 'g'), '')
    t = nice(t.replace(/(['"])([\w :.%-]*)\1/g, '$2'))
    return t.length > 64 ? `${t.slice(0, 61)}...` : t
  }
  const isTrade = (n) => n.type === 'MemberExpression' && source.slice(n.start, n.end) === `${bar}.trade.open`
  const side = (node, raw) => (typed(node) ? words(node) : `${words(node)} (${said(raw)})`)
  const add = (depth, text, held, guard = false) => { if (lines.length < MAX_LINES) lines.push({ depth, text, held, ...(guard && held ? { guard: true } : {}) }) }
  const open = new Set()
  const walk = (node, depth) => {
    if (!node) return null
    if (depth > MAX_DEPTH) return null
    if (node.type === 'LogicalExpression' && node.operator !== '??') {
      const parts = []
      const flat = (n) => { if (n.type === 'LogicalExpression' && n.operator === node.operator) { flat(n.left); flat(n.right) } else parts.push(n) }
      flat(node)
      const at = lines.length
      add(depth, node.operator === '&&' ? 'all of these' : 'any of these', null)
      const got = parts.map((p) => walk(p, depth + 1))
      const and = node.operator === '&&'
      const held = got.some((h) => h === !and) ? !and : got.some((h) => h === null) ? null : and
      if (lines[at]) lines[at].held = held
      return held
    }
    if (node.type === 'UnaryExpression' && node.operator === '!') {
      const a = node.argument
      if (!nested(a) && !(a.type === 'UnaryExpression') && !(a.type === 'BinaryExpression' && COMPARE[a.operator])) {
        const raw = a.type === 'Identifier' ? notes.names[a.name] : notes.vals[ids.get(a)]
        const h = holds(raw)
        add(depth, isTrade(a) ? (h ? 'a trade is already open' : 'no trade is open') : `not ${words(a)}${raw === undefined ? '' : ` (${said(raw)})`}`, h === null ? null : !h)
        return h === null ? null : !h
      }
      const at = lines.length
      add(depth, 'the opposite of', null)
      const h = walk(node.argument, depth + 1)
      if (lines[at]) lines[at].held = h === null ? null : !h
      return h === null ? null : !h
    }
    if (node.type === 'BinaryExpression' && COMPARE[node.operator]) {
      const got = notes.conds[ids.get(node)]
      const word = COMPARE[node.operator]
      if (!got) { add(depth, `${words(node.left)} ${word} ${words(node.right)}`, null); return null }
      const none = got.left === '-' || got.right === '-'
      const empties = node.right.type === 'Literal' && node.right.value === null
      if (empties) {
        const has = got.left !== '-'
        add(depth, `${words(node.left)} ${has ? `has a value (${said(got.left)})` : 'has no value yet'}`, got.held, has === got.held)
        // a value the program set along the way: where it was set, or could have been, is the reason
        const from = node.left.type === 'Identifier' ? values.get(node.left.name) || [] : []
        if (from.some((g) => g.set !== undefined || (g.node && reasoned(g.node)))) name(node.left.name, depth + 1)
        return got.held
      }
      add(depth, `${side(node.left, got.left)} is ${got.held ? '' : 'not '}${word} ${side(node.right, got.right)}${none ? ': one side has no value here' : ''}`, got.held)
      return got.held
    }
    if (node.type === 'ConditionalExpression') {
      const h = walk(node.test, depth)
      const blank = (n) => (n.type === 'Literal' && (n.value === null || n.value === false)) || (n.type === 'Identifier' && n.name === 'undefined')
      const taken = h === null ? null : h ? node.consequent : node.alternate
      if (taken && !blank(taken) && !typed(taken)) { const deep = nested(taken) ? walk(taken, depth + 1) : true; return deep }
      return taken ? !blank(taken) : null
    }
    if (node.type === 'ObjectExpression') {
      const v = propOf(node, 'value')
      return v ? walk(v.value, depth) : true
    }
    if (node.type === 'Literal') return holds(node.value === null ? '-' : node.value === false ? 'n' : String(node.value))
    if (node.type === 'Identifier') return name(node.name, depth)
    const raw = notes.vals[ids.get(node)]
    const h = holds(raw)
    if (isTrade(node)) { add(depth, h ? 'a trade is open' : 'no trade is open', h); return h }
    add(depth, raw === undefined ? words(node) : raw === 'y' || raw === 'n' ? words(node) : `${words(node)}: ${said(raw)}`, h)
    return h
  }
  const nested = (n) => n.type === 'ConditionalExpression' || n.type === 'LogicalExpression' || (n.type === 'Identifier' && values.has(n.name))
  const reasoned = (n) => nested(n) || (n.type === 'BinaryExpression' && !!COMPARE[n.operator]) || (n.type === 'UnaryExpression' && n.operator === '!')
  const under = (tests, depth) => {
    let all = true
    for (const t of tests) {
      const at = lines.length
      const h = walk(t.test, depth)
      if (!t.on && lines[at]) lines[at] = { ...lines[at], text: `only where this is not so: ${lines[at].text}` }
      if (h === null) all = all === false ? false : null
      else if (h !== t.on) all = false
    }
    return all
  }
  function name(n, depth) {
    const raw = notes.names[n]
    const given = values.get(n) || []
    if (!given.length || open.has(n)) { const h = holds(raw); add(depth, held1(n, raw), h); return h }
    open.add(n)
    // ⛔ what the name held is the program's own word, over anything read off its parts
    const own = loose.has(n) ? null : holds(raw)
    let held = own
    const at = lines.length
    add(depth, loose.has(n) ? nice(n) : held1(n, raw), held)
    if (lines[at]) lines[at].named = true
    const sets = given.filter((g) => g.set !== undefined)
    if (sets.length) {
      // set along the way: the place that set it last here, or the places that could have
      const hit = sets.filter((g) => notes.sets.has(g.set))
      for (const g of (hit.length ? hit.slice(-1) : sets.slice(0, 3))) {
        under(g.tests, depth + 1)
        if (hit.length && reasoned(g.node)) walk(g.node, depth + 1)
      }
    } else if (given[0].node && reasoned(given[0].node)) {
      const h = walk(given[0].node, depth + 1)
      if (own === null && !loose.has(n)) held = h
    }
    if (lines[at]) lines[at].held = held
    open.delete(n)
    return held
  }

  if (key === ALERT_KEY) {
    let any = false
    plan.alerts.forEach((a, i) => {
      if (plan.alerts.length > 1) add(0, `message ${i + 1}`, null)
      const h = a.tests.length ? under(a.tests, plan.alerts.length > 1 ? 1 : 0) : true
      if (h) any = true
    })
    return { held: plan.alerts.length ? any : null, lines: withoutGuards(lines), cut: notes.cut }
  }
  const ret = plan.returns.find((r) => r.id === notes.ret)
  if (!ret || !ret.node) return { held: null, lines, cut: notes.cut }
  const list = ret.node.type === 'ObjectExpression' ? ret.node : null
  const p = propOf(list, key)
  let held = null
  if (p) held = p.shorthand ? name(p.value.name, 0) : walk(p.value, 0)
  else if (ret.node.type === 'Identifier') held = values.has(`${ret.node.name}.${key}`) ? name(`${ret.node.name}.${key}`, 0) : null
  else if (list) held = false
  // it left early: what sent it there is the reason
  const early = plan.returns.length > 1 && ret !== plan.returns[plan.returns.length - 1]
  if (early && !held) { add(0, 'the program stopped here on this bar, because', null); under(ret.tests, 1) }
  return { held, lines: withoutGuards(lines), cut: notes.cut }
}

const GROUP = new Set(['all of these', 'any of these'])
/** A check that a value is there at all, which it was, is left out beside the conditions that decided. */
function withoutGuards(lines) {
  const real = lines.filter((l) => !l.guard)
  return folded((real.some((l) => !GROUP.has(l.text)) ? real : lines).map((l) => ({ ...l })))
}

/** A group says so on the line of the name it is, and a group of one is that one. */
function folded(lines) {
  const under = (i) => { let j = i + 1; while (j < lines.length && lines[j].depth > lines[i].depth) j += 1; return j }
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (!GROUP.has(l.text)) continue
    const end = under(i)
    const inside = lines.slice(i + 1, end).filter((x) => x.depth === l.depth + 1).length
    const over = lines[i - 1]
    const only = over && over.named && over.depth === l.depth - 1 && under(i - 1) === end
    if (inside !== 1 && !only) continue
    if (inside !== 1) over.text = `${over.text}, ${l.text}`
    for (let j = i + 1; j < end; j++) lines[j].depth -= 1
    lines.splice(i, 1)
    i -= 1
  }
  return lines.map(({ depth, text, held }) => ({ depth, text, held }))
}

/** The outputs of a run a member can ask about: the ones that are there or not on a bar, and the program's own alerts. */
export function askable(outputs, plan) {
  const out = (outputs || []).filter((o) => FIRES.has(o.type)).map((o) => ({ key: o.key, title: o.title }))
  if (plan && plan.alerts.length) out.push({ key: ALERT_KEY, title: 'Alert' })
  return out
}
