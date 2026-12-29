// A style that names a colour or a size nobody gives is a bug no theme can mend: with a fallback the fallback is drawn in every
// theme, without one the whole line is thrown away (a border with no colour, a menu with no ground). Several such names were behind
// wrong colours in the Journal and on the chart's menus (2026-12). Nowhere in the app without a fallback; in the Journal never.
// It fails? Give the name in a stylesheet (or as a style's key, or through setProperty), or use one that exists (styles/tokens.css,
// styles/signature.css).
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'

const SRC = join(globalThis.process.cwd(), 'src')
const files = readdirSync(SRC, { recursive: true, withFileTypes: true })
  .filter(e => e.isFile() && /\.(css|jsx?|html)$/.test(e.name) && !/\.(test|testkit)\./.test(e.name) && !/__tests__/.test(e.parentPath))
  .map(e => relative(SRC, join(e.parentPath, e.name)).replace(/\\/g, '/'))
const blank = m => m.replace(/[^\n]/g, ' ')
const code = files.map(f => [f, readFileSync(join(SRC, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, blank).replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (m, a) => a + blank(m.slice(a.length)))])

const given = new Set(), starts = []
for (const [, text] of code) {
  for (const m of text.matchAll(/(--[A-Za-z][\w-]*)\s*:/g)) given.add(m[1])                       // in a sheet, or a style's key
  for (const m of text.matchAll(/['"`](--[A-Za-z][\w-]*)['"`]/g)) given.add(m[1])                  // setProperty and its like
  for (const m of text.matchAll(/(--[A-Za-z][\w-]*)\$\{/g)) starts.push(m[1])                      // a name put together: not checked
}
const unknown = code.flatMap(([f, text]) => [...text.matchAll(/var\(\s*(--[A-Za-z][\w-]*)\s*(,)?/g)]
  .filter(m => !given.has(m[1]) && !starts.some(s => m[1].startsWith(s)))
  .map(m => ({ f, name: m[1], bare: !m[2], line: text.slice(0, m.index).split('\n').length })))
const said = list => list.map(u => `${u.f}:${u.line} ${u.name}`)

describe('every token that is read is one that somebody gives', () => {
  it('reads the app (control)', () => {
    expect(files.length).toBeGreaterThan(3000)
    expect(given.has('--set-text')).toBe(true)
    expect(unknown.length).toBeGreaterThan(20)                      // the older pages still name some, with a fallback
  })
  it('in the Journal: always', () => {
    expect(said(unknown.filter(u => u.f.startsWith('pages/journal-2-0/')))).toEqual([])
  })
  it('anywhere: never without a fallback', () => {
    expect(said(unknown.filter(u => u.bare))).toEqual([])
  })
})
