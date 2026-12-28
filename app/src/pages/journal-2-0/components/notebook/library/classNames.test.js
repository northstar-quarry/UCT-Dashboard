// Every class a Notebook window or page names exists in the stylesheet it names it from.
//
// A missing one is `undefined` in the markup: the control still works and looks like nothing (a button with the
// browser's own frame, a sentence in the wrong size), and no other rail sees it. Read from the source, for every file
// that draws with the shared parts (library/parts.module.css, page.module.css, noteViews.module.css): its use of them
// and of its own stylesheets.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const J2 = join(process.cwd(), 'src', 'pages', 'journal-2-0')
const SHARED = /\/(?:parts|page|noteViews)\.module\.css$/

function sources(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) { if (!name.startsWith('__')) sources(path, out) } else if (/\.jsx$/.test(name) && !/\.test\.jsx$/.test(name)) out.push(path)
  }
  return out
}
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

/** `{ name: stylesheet path }` for every CSS module a source imports. */
function sheetsOf(src, from) {
  return [...src.matchAll(/import\s+(\w+)\s+from\s+'([^']+\.module\.css)'/g)].map(([, name, spec]) => [name, resolve(dirname(from), spec)])
}

/** The class words of `name` inside every `className={…}` (and `…ClassName={…}`) of a source. */
function classesNamed(src, name) {
  const out = new Set()
  for (const m of src.matchAll(/[cC]lassName=\{/g)) {
    let depth = 1
    let i = m.index + m[0].length
    const from = i
    while (i < src.length && depth) { if (src[i] === '{') depth += 1; else if (src[i] === '}') depth -= 1; i += 1 }
    for (const c of src.slice(from, i - 1).matchAll(new RegExp(`(?<![\\w.$])${name}\\.([A-Za-z_]\\w*)`, 'g'))) out.add(c[1])
  }
  return out
}
const has = (css, cls) => new RegExp(`\\.${cls}(?![\\w-])`).test(css)

function missingIn(path) {
  const src = stripComments(readFileSync(path, 'utf8'))
  const sheets = sheetsOf(src, path)
  if (!sheets.some(([, file]) => SHARED.test(file.replace(/\\/g, '/')))) return null
  return sheets.flatMap(([name, file]) => {
    const css = stripComments(readFileSync(file, 'utf8'))
    return [...classesNamed(src, name)].filter((c) => !has(css, c)).map((c) => `${name}.${c}`)
  })
}

describe('every class a Notebook window names is one its stylesheet has', () => {
  const files = [...sources(join(J2, 'components', 'notebook')), ...sources(join(J2, 'components', 'layout')), ...sources(join(J2, 'tabs'))]

  it('no file names a class that is not there', () => {
    const read = files.map((f) => [f.slice(J2.length + 1).replace(/\\/g, '/'), missingIn(f)]).filter(([, m]) => m !== null)
    expect(read.length, 'the files that draw with the shared parts').toBeGreaterThan(60)
    expect(read.filter(([, m]) => m.length)).toEqual([])
  })

  it('CONTROL: a class that is not there is seen, one that is, is not', () => {
    const src = 'const x = p.other\n<b className={`${p.btn} ${on ? p.nope : \'\'}`} btnClassName={p.gone}>{p.title}</b>'
    expect([...classesNamed(src, 'p')]).toEqual(['btn', 'nope', 'gone'])
    expect(has('.btn { color: red } .btnOn { color: red }', 'btn')).toBe(true)
    expect(has('.btnOn { color: red }', 'btn')).toBe(false)
  })
})
