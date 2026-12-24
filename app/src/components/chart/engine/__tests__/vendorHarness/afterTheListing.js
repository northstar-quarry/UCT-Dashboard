// app/src/components/chart/engine/__tests__/vendorHarness/afterTheListing.js
//
// THE TOOLS OF `afterTheListing.measure.test.js` (docs/plans/2026-12-22-pine-after-the-listing.md): a copy of the VM
// that shows its whole carried state at named bars, a comparison of two such states, and deliberately wrong starts.
// A measurement: nothing in the product imports this.
import fs from 'node:fs'
import path from 'node:path'

const RUNTIME = path.resolve(process.cwd(), 'src/components/chart/engine/runtime')

const swap = (text, from, to) => {
  if (text.split(from).length !== 2) throw new Error(`the VM no longer reads as this tap expects: ${from.slice(0, 60)}`)
  return text.replace(from, () => to)
}

/** `vm.js` with its state probe opened: programs that draw are probed too, the parts are handed over raw, and a probe
 *  may rewrite the state at the end of the run's first bar. Written beside this file, returned as an import specifier. */
export function writeTappedVm(file) {
  let s = fs.readFileSync(path.join(RUNTIME, 'vm.js'), 'utf8')
  s = swap(s, 'opts && opts.probe && !store && entryPc === 0', 'opts && opts.probe && entryPc === 0')
  s = swap(s, '    if (bar === probeAt) {',
    '    if (probe && bar === 0 && probe.poison) probe.poison(persist)\n    if (bar === probeAt) {')
  const at = s.indexOf('const cells = encodeState([')
  const end = s.indexOf('const stop = probe.visit(', at)
  if (at < 0 || end < 0) throw new Error('the VM probe moved')
  s = `${s.slice(0, at)}const cells = { persist, past, held, carState, car2State, winObsN, winObs, store: store ? store.snapshot() : null }\n      ${s.slice(end)}`
  s = swap(s, "export { executeTainted } from './vmTaint.js'", '')
  s = s.replace(/from '\.\.\//g, "from '../../").replace(/from '\.\//g, "from '../../runtime/")
  s = s.replace(/from '\.\.\/\.\.\/\.\.\/indicators\.js'/g, "from '../../../indicators.js'")
  fs.writeFileSync(file, s)
}

const HANDLE = Symbol.for('uct.pine.drawingHandle')
const RECORD = Symbol.for('uct.pine.udtRecord')
const MATRIX = Symbol.for('uct.pine.matrix')
export const STATE_CAP = 150000
const X = { line: ['x1', 'x2'], label: ['x'], box: ['left', 'right'] }

/** The run's whole carried state as one flat list, or null when it is larger than the cap. Two arrays held by one name
 *  or by two are told apart; a drawing is known by its place among the live ones; its bar-index x is moved to the
 *  chart's own bars. `marks` = where each part begins, to name what differs. */
export function encode(cells, start) {
  const out = []
  const marks = []
  const seen = new Map()
  const pos = new Map()
  if (cells.store) cells.store.live.forEach((o, i) => pos.set(o.id, i))
  let ok = true
  const put = (v) => {
    if (!ok) return
    if (out.length >= STATE_CAP) { ok = false; return }
    if (v === null || typeof v !== 'object') { out.push(v); return }
    if (v[HANDLE] === true) { out.push(`<${v.family}${pos.has(v.id) ? ` ${pos.get(v.id)}` : ' gone'}>`); return }
    if (seen.has(v)) { out.push('<same as>', seen.get(v)); return }
    seen.set(v, seen.size)
    if (Array.isArray(v) || ArrayBuffer.isView(v)) { out.push('<list>', `len ${v.length}`); for (const x of v) put(x); return }
    if (v[MATRIX] === true) { out.push('<matrix>', `${v.rows}x${v.cols}`); for (const r of v.cells) for (const x of r) put(x); return }
    if (v[RECORD] === true) { out.push('<record>', v.type); for (const k of Object.keys(v.f)) put(v.f[k]); return }
    if (v instanceof Map) { out.push('<map>', `len ${v.size}`); for (const [k, x] of v) { put(k); put(x) } return }
    if (v.m instanceof Map) { put(v.m); return }
    out.push('<other>'); for (const k of Object.keys(v).sort()) { out.push(k); put(v[k]) }
  }
  const part = (name, list) => { for (let i = 0; i < list.length && ok; i += 1) { marks.push([out.length, `${name}[${i}]`]); put(list[i]) } }
  part('var', cells.persist)
  part('past', cells.past)
  part('held', cells.held)
  part('carried', cells.carState)
  part('carried2', cells.car2State)
  part('windowN', cells.winObsN)
  cells.winObs.forEach((o, i) => { if (o) part(`window${i}`, o) })
  if (cells.store) {
    const list = cells.store.live.map((o) => {
      const p = { ...o.props }
      if (p.xloc === undefined || p.xloc === 'bar_index') for (const k of X[o.family] || []) if (typeof p[k] === 'number') p[k] += start
      return { family: o.family, props: p, cells: o.cells ? [...o.cells] : null }
    })
    part('drawing', list)
  }
  return ok ? { out, marks } : null
}

/** a (begun at bar sa) against b (begun at sb): how many cells are equal to the bit, equal to 1e-9 of their size, apart by
 *  exactly the distance between the two starts (a bar number), or different; and the first different ones' names. `only` = one
 *  part of the memory (the drawings are the last part). */
export function compareStates(a, b, sa, sb, only = null) {
  if (!a || !b) return { level: 'too-large' }
  const cutTo = (e) => { const m = only ? e.marks.find(([, name]) => name.startsWith(only)) : [0]; return m ? e.out.slice(m[0]) : [] }
  const x = only ? cutTo(a) : a.out
  const y = only ? cutTo(b) : b.out
  const nameAt = (i) => { let n = '?'; for (const [at, name] of a.marks) { if (at > i) break; n = name } return n }
  const r = { tol: 0, shift: 0, diff: 0, names: [] }
  const len = Math.min(x.length, y.length)
  for (let i = 0; i < len; i += 1) {
    const p = x[i]
    const q = y[i]
    if (Object.is(p, q)) continue
    if (typeof p === 'number' && typeof q === 'number') {
      if (p === q) { r.tol += 1; continue }
      if (p - q === sb - sa) { r.shift += 1; continue }
      if (Math.abs(p - q) <= 1e-9 * Math.max(Math.abs(p), Math.abs(q))) { r.tol += 1; continue }
    }
    r.diff += 1
    const n = nameAt(i)
    if (r.names.length < 6 && !r.names.includes(n)) r.names.push(n)
  }
  if (x.length !== y.length) { r.diff += 1; if (!r.names.length) r.names.push('a list of another length') }
  r.level = r.diff ? 'different' : r.shift ? 'bar-number' : r.tol ? 'rounding' : 'exact'
  return r
}

/** A deliberately wrong memory: every number and flag a script keeps in a `var` is replaced at the end of the run's
 *  first bar, inside its lists and records too. `kind` = 'high' | 'low' | 'flip'. */
export function poisoner(kind, price) {
  const bad = (v) => (kind === 'high' ? price * 1.7 : kind === 'low' ? price * 0.3 : v === 1 ? 0 : v === 0 ? 1 : Number.isNaN(v) ? 1 : -v)
  const seen = new Set()
  const into = (o, k) => {
    const v = o[k]
    if (typeof v === 'number') { o[k] = bad(v); return }
    if (typeof v === 'boolean') { o[k] = !v; return }
    if (!v || typeof v !== 'object' || v[HANDLE] === true || seen.has(v)) return
    seen.add(v)
    if (Array.isArray(v)) for (let i = 0; i < v.length; i += 1) into(v, i)
    else if (v[RECORD] === true) for (const f of Object.keys(v.f)) into(v.f, f)
    else if (v[MATRIX] === true) for (const row of v.cells) for (let i = 0; i < row.length; i += 1) into(row, i)
  }
  return (persist) => { for (let i = 0; i < persist.length; i += 1) into(persist, i) }
}

/** The bars at which the state is read: close together after each start, then even to the end (chart bars). */
export function gridOf(n, starts) {
  const g = new Set([n - 1])
  for (const s of starts) for (let d = 1; s + d < n; d = Math.ceil(d * 1.7)) g.add(s + d)
  for (let k = 1; k < 24; k += 1) g.add(Math.floor((n * k) / 24))
  return [...g].filter((b) => b > 0 && b < n).sort((p, q) => p - q)
}
