// What a field says is read when it is typed, never later (2026-12-29).
//
// `setDraft((d) => ({ ...d, name: e.target.value }))` hands React a function that it may run only when it draws again. If
// another update waits at that moment, the field has been put back to its old words by then, and the function reads those:
// the name typed right after "Reload" was gone, and Save closed the form as if nothing had changed (7 of 240 tries on a slow
// page). So: `const name = e.target.value; setDraft((d) => ({ ...d, name }))`.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from '@babel/parser'

const SRC = join(globalThis.process.cwd(), 'src')
const files = (dir) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n)
  return statSync(p).isDirectory() ? files(p) : /\.jsx?$/.test(n) && !/\.test\.jsx?$/.test(n) ? [p] : []
})
const FN = /^(ArrowFunctionExpression|FunctionExpression|FunctionDeclaration|ObjectMethod|ClassMethod)$/
/** These run the function they are given on the spot. */
const AT_ONCE = new Set(['map', 'filter', 'find', 'findIndex', 'some', 'every', 'forEach', 'flatMap', 'reduce', 'sort'])
const namesIn = (p) => (p.type === 'Identifier' ? [p.name] : p.type === 'AssignmentPattern' ? namesIn(p.left) : [])

/** Every line where a function handed to a call reads the event of the function around it. */
function readLate(code) {
  const out = []
  const walk = (n, fns, parent) => {
    if (!n || typeof n.type !== 'string') return
    let mine = fns
    if (FN.test(n.type)) {
      const call = parent?.type === 'CallExpression' && parent.arguments.includes(n) ? parent.callee : null
      mine = [...fns, { takes: new Set(n.params.flatMap(namesIn)), later: Boolean(call) && !AT_ONCE.has(call.property?.name) }]
    }
    if (n.type === 'MemberExpression' && !n.computed && n.object.type === 'Identifier' && /^(target|currentTarget)$/.test(n.property.name)) {
      const of = fns.findLastIndex((f) => f.takes.has(n.object.name))
      if (of >= 0 && fns.slice(of + 1).some((f) => f.later)) out.push(n.loc.start.line)
    }
    for (const [k, v] of Object.entries(n)) {
      if (k === 'loc' || k.endsWith('Comments')) continue
      if (Array.isArray(v)) v.forEach((x) => walk(x, mine, n))
      else if (v && typeof v === 'object') walk(v, mine, n)
    }
  }
  walk(parse(code, { sourceType: 'module', plugins: ['jsx'] }).program, [], null)
  return out
}

describe('what a field says is read when it is typed', () => {
  it('CONTROL: a late reading is found, a reading on the spot is not', () => {
    expect(readLate('const a = <input onChange={(e) => setD((d) => ({ ...d, n: e.target.value }))} />')).toEqual([1])
    expect(readLate('const a = <input onChange={(e) => { later(() => { keep(e.currentTarget) }) }} />')).toEqual([1])
    expect(readLate('const a = <input onChange={(e) => { const n = e.target.value; setD((d) => ({ ...d, n })) }} />')).toEqual([])
    expect(readLate('const a = <input onChange={(e) => set(rows.map((r, j) => (j === i ? e.target.value : r)))} />')).toEqual([])
    expect(readLate('window.addEventListener("keydown", (e) => { if (e.target === x) go() })')).toEqual([])
  })

  it('nowhere in the Journal, nor on the joystick that comes with it', () => {
    const late = [join(SRC, 'pages', 'journal-2-0'), join(SRC, 'hub')].flatMap(files)
      .flatMap((f) => readLate(readFileSync(f, 'utf8')).map((line) => `${f.slice(SRC.length + 1).replaceAll('\\', '/')}:${line}`))
    expect(late).toEqual([])
  }, 60000)
})
