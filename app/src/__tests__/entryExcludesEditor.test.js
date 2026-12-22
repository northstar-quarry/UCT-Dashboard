// app/src/__tests__/entryExcludesEditor.test.js
//
// ⛔ THE RAIL: THE ENTRY CHUNK DOES NOT CARRY THE NOTE EDITOR'S LIBRARIES (ProseMirror, @tiptap).
//
// Every page downloads the entry, sign-in included. Until 2026-12-22 it held prosemirror-* and @tiptap/core through
// ONE static edge, for one pure function (`findTickerRanges`):
//
//   main.jsx → App → Layout → RegistryToursGate → firstRun → notebookTips → tickerChip → @tiptap/core, @tiptap/pm/*
//
// The function lives in `pages/journal-2-0/lib/tickerRanges.js` now, apart from the editor extension that draws the
// chips. This walks the STATIC import graph from the module index.html loads and fails, with the whole chain, on the
// next edge that brings an editor library back. Same walk as entryExcludesChartEngine.test.js (an AST, never a grep;
// a dynamic `import()` is a chunk loaded on demand and is not followed), plus the packages the graph reaches: a
// package that itself DEPENDS on an editor library counts, so a wrapper cannot carry one in.

import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, it, expect } from 'vitest'
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'

const APP = [process.cwd(), path.join(process.cwd(), 'app')].find((d) => fs.existsSync(path.join(d, 'index.html')))
if (!APP) throw new Error(`entryExcludesEditor: could not find app/ from ${process.cwd()}`)
const SRC = path.join(APP, 'src')
const CODE_EXT = ['.js', '.jsx', '.mjs']
const P = Parser.extend(jsx())
const rel = (abs) => path.relative(SRC, abs).split(path.sep).join('/')
const at = (p) => path.join(SRC, ...p.split('/'))
const isEditorLib = (pkg) => /^(@tiptap\/|prosemirror-)/.test(pkg)

function resolve(fromFile, specRaw) {
  const spec = specRaw.split('?')[0]
  const base = spec.startsWith('/src/') ? path.join(APP, spec.slice(1)) : path.resolve(path.dirname(fromFile), spec)
  return [base, ...CODE_EXT.map((e) => base + e), `${base}.json`, ...CODE_EXT.map((e) => path.join(base, `index${e}`))]
    .find((c) => fs.existsSync(c) && fs.statSync(c).isFile()) || null
}

/** The static specifiers of one module. ⛔ A file that does not parse throws: skipping it would read as clean. */
function staticImports(file) {
  if (!CODE_EXT.includes(path.extname(file))) return []
  return P.parse(fs.readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' })
    .body.filter((n) => n.source).map((n) => String(n.source.value))
}

const packageOf = (spec) => spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/')

const installedDeps = (pkg) => {
  const manifest = path.join(APP, 'node_modules', ...pkg.split('/'), 'package.json')
  return fs.existsSync(manifest) ? Object.keys(JSON.parse(fs.readFileSync(manifest, 'utf8')).dependencies || {}) : []
}

/** Whether `pkg` is an editor library, or depends on one at any depth. */
function carriesEditor(pkg, depsOf = installedDeps, seen = new Set()) {
  if (isEditorLib(pkg)) return true
  if (seen.has(pkg)) return false
  seen.add(pkg)
  return depsOf(pkg).some((d) => carriesEditor(d, depsOf, seen))
}

/** BFS over static edges: { modules: Map<file, parent>, packages: Map<package, first importer>, unresolved }. */
function walk(start) {
  const modules = new Map([[start, null]])
  const packages = new Map()
  const unresolved = []
  for (const f of modules.keys()) { // a Map visits the keys added while it is being iterated
    for (const spec of staticImports(f)) {
      if (!spec.startsWith('.') && !spec.startsWith('/')) {
        if (!packages.has(packageOf(spec))) packages.set(packageOf(spec), f)
        continue
      }
      const t = resolve(f, spec)
      if (!t) unresolved.push(`${rel(f)} imports ${spec}`)
      else if (!modules.has(t)) modules.set(t, f)
    }
  }
  return { modules, packages, unresolved }
}

/** Every editor library on the closure, as "chain → package". */
function editorHits({ modules, packages }) {
  return [...packages].filter(([pkg]) => carriesEditor(pkg)).map(([pkg, from]) => {
    const chain = [pkg]
    for (let f = from; f; f = modules.get(f)) chain.unshift(rel(f))
    return chain.join(' → ')
  })
}

function entryModule() {
  const m = fs.readFileSync(path.join(APP, 'index.html'), 'utf8').match(/<script\s+type="module"\s+src="([^"]+)"/)
  if (!m) throw new Error('index.html has no <script type="module" src=…>')
  return resolve(path.join(APP, 'index.html'), m[1])
}

describe('⛔ the entry chunk does not statically reach ProseMirror or tiptap', () => {
  const entry = walk(entryModule())

  it('⭐ NON-VACUITY: the walk covers the shell, the tours gate and the tips, and sees packages', () => {
    expect(entry.unresolved).toEqual([])
    expect(entry.modules.size).toBeGreaterThan(100)
    // The very modules the old edge ran through are still on every page; only the last step is gone.
    for (const m of ['main.jsx', 'App.jsx', 'components/Layout.jsx',
      'pages/journal-2-0/components/notebook/onboarding/RegistryToursGate.jsx',
      'pages/journal-2-0/lib/firstRun.js', 'pages/journal-2-0/lib/notebookTips.js',
      'pages/journal-2-0/lib/tickerRanges.js']) {
      expect(entry.modules.has(at(m)), `${m} is not on the entry's static closure`).toBe(true)
    }
    expect([...entry.packages.keys()]).toEqual(expect.arrayContaining(['react', 'swr']))
  })

  it('⛔ no prosemirror-* or @tiptap/* package is on the entry\'s static closure', () => {
    expect(editorHits(entry), 'the entry chunk carries the note editor again: split the pure part out of the editor '
      + 'module, as lib/tickerRanges.js is split from lib/tickerChip.js').toEqual([])
  })

  it('🧪 CONTROL: the same walk DOES find them from the chip extension and from the Notebook', () => {
    expect(editorHits(walk(at('pages/journal-2-0/lib/tickerChip.js'))).join('\n')).toContain('tickerChip.js → @tiptap/core')
    expect(editorHits(walk(at('pages/journal-2-0/surfaces/NotebookSurface.jsx'))).length).toBeGreaterThan(3)
  })

  it('🧪 CONTROL: a package that only DEPENDS on an editor library is seen through', () => {
    const deps = { wrapper: ['inner'], inner: ['wrapper', 'prosemirror-view'], plain: ['react'] }
    const depsOf = (pkg) => deps[pkg] || []
    expect(carriesEditor('wrapper', depsOf)).toBe(true)
    expect(carriesEditor('plain', depsOf)).toBe(false)
    // and the real reader reads the installed manifests, rather than answering "no dependencies" to everything
    expect(installedDeps('@tiptap/pm')).toContain('prosemirror-view')
  })
})
