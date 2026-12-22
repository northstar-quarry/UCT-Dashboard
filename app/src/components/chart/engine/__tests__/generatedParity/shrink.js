// app/src/components/chart/engine/__tests__/generatedParity/shrink.js
//
// The smallest tree that still shows a finding: statements are removed, blocks are opened, expressions are replaced by one
// of their own parts or by a plain value OF THE SAME TYPE (so what is left is still Pine), until nothing more can go.
const clone = (x) => JSON.parse(JSON.stringify(x))
const SIZE = (t) => JSON.stringify(t.body).length

const BOOL_OPS = new Set(['and', 'or', '==', '!=', '>', '<', '>=', '<='])
const BOOL_CALLS = new Set(['na', 'ta.crossover', 'ta.crossunder', 'ta.cross', 'ta.rising', 'ta.falling'])
const INT_CALLS = new Set(['int', 'ta.barssince', 'ta.highestbars', 'ta.lowestbars', 'math.floor', 'math.ceil'])
function typeOf(e, types) {
  switch (e && e.k) {
    case 'num': return Number.isInteger(e.v) ? 'int' : 'float'
    case 'bool': return 'bool'
    case 'islast': return 'bool'
    case 'str': return 'text'
    case 'na': return e.t || 'float'
    case 'name': return types.get(e.n) || 'float'
    case 'un': return e.op === 'not' ? 'bool' : typeOf(e.e, types)
    case 'hist': return typeOf(e.e, types)
    case 'cond': return typeOf(e.a, types) === 'na' ? typeOf(e.b, types) : typeOf(e.a, types)
    case 'bin': if (BOOL_OPS.has(e.op)) return 'bool'; { const a = typeOf(e.a, types); return a === 'text' ? 'text' : a === 'int' && typeOf(e.b, types) === 'int' && e.op !== '/' ? 'int' : 'float' }
    case 'call': return e.f === 'str.tostring' ? 'text' : BOOL_CALLS.has(e.f) ? 'bool' : INT_CALLS.has(e.f) || (e.f === 'math.round' && e.args.length === 1) ? 'int' : 'float'
    default: return 'float'
  }
}
function namesOf(tree) {
  const types = new Map([['bar_index', 'int']])
  const look = (s) => {
    if (Array.isArray(s)) { s.forEach(look); return }
    if (!s || typeof s !== 'object') return
    if (s.k === 'decl') types.set(s.n, s.type)
    if (s.k === 'input') types.set(s.n, s.t)
    if (s.k === 'for') types.set(s.v, 'int')
    Object.values(s).forEach(look)
  }
  look(tree.body)
  return types
}
const fits = (want, got) => want === got || (want === 'float' && got === 'int')

/** Every one-step smaller tree, biggest cut first. */
function* smaller(tree) {
  const lists = []
  const exprs = []
  const visit = (node, at) => {
    if (Array.isArray(node)) {
      if (node.length && node.every((x) => x && typeof x === 'object' && !isExpr(x))) lists.push(at)
      node.forEach((x, i) => visit(x, [...at, i])); return
    }
    if (!node || typeof node !== 'object') return
    if (isExpr(node)) exprs.push(at)
    for (const [k, v] of Object.entries(node)) if (v && typeof v === 'object') visit(v, [...at, k])
  }
  visit(tree.body, ['body'])
  const get = (t, at) => at.reduce((o, k) => o[k], t)
  const put = (at, v) => { const t = clone(tree); get(t, at.slice(0, -1))[at[at.length - 1]] = v; return t }
  for (const at of lists) {
    const list = get(tree, at)
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list.length > 1 || at.length === 1) { const t = clone(tree); get(t, at).splice(i, 1); yield t }
      const s = list[i]
      const open = s.k === 'if' ? [s.then, s.els, s.elif && s.elif.then] : s.k === 'many' || s.k === 'for' ? [s.body] : []
      for (const inner of open) if (inner) { const t = clone(tree); get(t, at).splice(i, 1, ...clone(inner)); yield t }
      if (s.k === 'if' && (s.els || s.elif)) yield put([...at, i], { ...s, els: null, elif: null })
      if (s.k === 'ifValue' || s.k === 'switch') for (const e of [s.a, s.b, s.def, ...(s.arms || []).map((a) => a.e)]) if (e) yield put([...at, i], { k: 'decl', mode: '', type: 'float', n: s.n, e })
      if (s.k === 'switch' && s.arms.length > 1) for (let j = 0; j < s.arms.length; j += 1) yield put([...at, i], { ...s, arms: s.arms.filter((_, q) => q !== j) })
      if (s.k === 'array' && (s.when || s.front)) yield put([...at, i], { ...s, when: null, front: false })
      if (s.k === 'draw' && s.kind !== 'label' && s.text) yield put([...at, i], { k: 'draw', kind: 'label', c: s.c, y: s.y || { k: 'name', n: 'high' }, text: s.text })
    }
  }
  const types = namesOf(tree)
  for (const at of exprs) {
    const e = get(tree, at)
    const t = typeOf(e, types)
    const kids = Object.values(e).flat().filter((x) => x && typeof x === 'object' && isExpr(x))
    for (const kid of kids) if (fits(t, typeOf(kid, types))) yield put(at, kid)
    const plain = t === 'bool' ? [{ k: 'bin', op: '>', a: { k: 'name', n: 'close' }, b: { k: 'name', n: 'open' } }] : t === 'int' ? [{ k: 'num', v: 1 }, { k: 'num', v: 2 }] : t === 'float' ? [{ k: 'name', n: 'close' }, { k: 'num', v: 2 }] : []
    // a window length stays the number it is unless a smaller one shows the same
    for (const p of plain) if (JSON.stringify(p).length < JSON.stringify(e).length || (e.k === 'num' && p.k === 'num' && p.v < e.v)) yield put(at, p)
    if (e.k === 'name' && e.n !== 'close' && fits(t, 'float') && t === 'float') yield put(at, { k: 'name', n: 'close' })
  }
}
const EXPR = new Set(['num', 'str', 'bool', 'na', 'name', 'islast', 'un', 'cond', 'hist', 'ufn', 'call', 'bin'])
const isExpr = (x) => EXPR.has(x.k)

/** @param {(tree: object) => boolean} shows does this tree still show the finding? */
export function shrinkTree(tree, shows, { maxTries = 1500 } = {}) {
  let best = clone(tree)
  let tries = 0
  for (let moved = true; moved && tries < maxTries;) {
    moved = false
    for (const t of smaller(best)) {
      if (tries >= maxTries) break
      if (!t.body.length || JSON.stringify(t.body) === JSON.stringify(best.body)) continue
      tries += 1
      let yes = false
      try { yes = shows(t) } catch { yes = false }
      if (yes && (SIZE(t) < SIZE(best) || weight(t) < weight(best))) { best = t; moved = true; break }
    }
  }
  return { tree: best, tries }
}
/** ties of length: a plain `close` is smaller than another name, a small number smaller than a large one */
const weight = (t) => (JSON.stringify(t.body).match(/"n":"(open|high|low|hl2|hlc3|volume)"/g) || []).length + (JSON.stringify(t.body).match(/"v":\d+/g) || []).reduce((n, x) => n + Math.min(99, Number(x.slice(4))) / 1000, 0) + SIZE(t)

/** What a script is written with, with no names and no numbers: two findings with one shape are one cause to read. */
export function shapeOf(tree) {
  const go = (n) => {
    if (Array.isArray(n)) return `[${n.map(go).join(' ')}]`
    if (!n || typeof n !== 'object') return ''
    if (n.k === 'num') return '#'
    if (n.k === 'name') return n.n === 'bar_index' ? 'bar' : 'x'
    const kids = Object.entries(n).filter(([, v]) => v && typeof v === 'object').map(([, v]) => go(v)).join(' ')
    return `(${[n.k, n.mode, n.op, n.f && n.k === 'call' ? n.f : '', n.kind].filter(Boolean).join(':')} ${kids})`
  }
  return `v${tree.version >= 6 ? 6 : tree.version >= 5 ? 5 : 4} ${go(tree.body)}`
}
