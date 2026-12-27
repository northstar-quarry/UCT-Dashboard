// app/src/components/help/reportContext.routes.test.js
//
// THE RAIL for ROUTE_WORDS (reportContext.js): the words a page path may keep when a report carries it are exactly the
// static words of the app's own routes, read here from App.jsx itself.
//
// Why it exists: a report's page path keeps a segment only when it is in that list, so that nothing a member typed
// into an address rides along ("/p/my-divorce-plan" is sent as "/p/:id"). The list is one fact in two files. A route
// added to App.jsx and not to the list turns a real page into ":id" in every report from it; a word left in the list
// after its route has gone is a word a member's own address could then keep. Either way this fails, by name.
//
// An AST, never a grep: every <Route path=…> in App.jsx is read from the parsed file. A path given as a constant
// (`path={SHARED_NOTE_ROUTE}`) is followed to the module App.jsx imports it from, and that module's real value is used.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'
import { ROUTE_WORDS, pagePath } from './reportContext'

const APP = (() => {
  let dir = process.cwd()
  for (let i = 0; i < 8; i += 1) {
    if (fs.existsSync(path.join(dir, 'index.html')) && fs.existsSync(path.join(dir, 'src'))) return dir
    if (fs.existsSync(path.join(dir, 'app', 'index.html'))) return path.join(dir, 'app')
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  throw new Error(`reportContext.routes: could not find app/ from ${process.cwd()}`)
})()
const APP_JSX = path.join(APP, 'src', 'App.jsx')
const parse = (src) => Parser.extend(jsx()).parse(src, { ecmaVersion: 'latest', sourceType: 'module' })

/** Every node of an AST, depth first. */
function* walk(node) {
  if (!node || typeof node.type !== 'string') return
  yield node
  for (const key of Object.keys(node)) {
    const child = node[key]
    if (Array.isArray(child)) for (const c of child) yield* walk(c)
    else if (child && typeof child.type === 'string') yield* walk(child)
  }
}

/** The value of every `path` on a <Route> in App.jsx: { literal } or { name } (a constant). */
function routePathsOf(ast) {
  const out = []
  for (const node of walk(ast)) {
    if (node.type !== 'JSXOpeningElement' || node.name?.name !== 'Route') continue
    for (const attr of node.attributes) {
      if (attr.type !== 'JSXAttribute' || attr.name?.name !== 'path') continue
      const v = attr.value
      if (v?.type === 'Literal' && typeof v.value === 'string') out.push({ literal: v.value })
      else if (v?.type === 'JSXExpressionContainer' && v.expression.type === 'Literal') out.push({ literal: String(v.expression.value) })
      else if (v?.type === 'JSXExpressionContainer' && v.expression.type === 'Identifier') out.push({ name: v.expression.name })
      else throw new Error('reportContext.routes: a <Route path> this rail cannot read (not a string, not a constant). Teach it, or the list goes unchecked.')
    }
  }
  return out
}

/** Where App.jsx imports each name from: Map(local name -> { source, imported }). */
function importsOf(ast) {
  const map = new Map()
  for (const node of ast.body) {
    if (node.type !== 'ImportDeclaration') continue
    for (const s of node.specifiers) {
      if (s.type === 'ImportSpecifier') map.set(s.local.name, { source: node.source.value, imported: s.imported.name })
    }
  }
  return map
}

/** The static words of a route pattern: "/p/:slug/n/:pid" -> ["p", "n"]. */
const wordsOf = (pattern) => String(pattern).split('/').filter((s) => s && !s.startsWith(':') && s !== '*')

async function routePatterns() {
  const ast = parse(fs.readFileSync(APP_JSX, 'utf8'))
  const imports = importsOf(ast)
  const patterns = []
  for (const p of routePathsOf(ast)) {
    if (p.literal !== undefined) { patterns.push(p.literal); continue }
    const from = imports.get(p.name)
    if (!from) throw new Error(`reportContext.routes: <Route path={${p.name}}> is not an import of App.jsx this rail can follow`)
    // from this test's own folder: App.jsx is two folders up, and its specifiers are relative to it
    const mod = await import(/* @vite-ignore */ `../../${from.source.replace(/^\.\//, '')}`)
    const value = mod[from.imported]
    if (typeof value !== 'string') throw new Error(`reportContext.routes: ${p.name} is not a string in ${from.source}`)
    patterns.push(value)
  }
  return patterns
}

describe('⛔ ROUTE_WORDS is the route table, word for word', () => {
  it('CONTROL: App.jsx is read, with its literal routes, its constants and its nested ones', async () => {
    const patterns = await routePatterns()
    expect(patterns.length).toBeGreaterThan(100)
    for (const known of ['/charts', '/journal-2-0/position/:sym', '/p/:slug', '/p/:slug/n/:pid', '/share/n/:token', 'notebook/research/:symbol', '*']) {
      expect(patterns, `the reader no longer finds the route "${known}"`).toContain(known)
    }
  })

  it('every static word of every route is in the list (a real page is never sent as ":id")', async () => {
    const words = new Set((await routePatterns()).flatMap(wordsOf))
    const missing = [...words].filter((w) => !ROUTE_WORDS.has(w)).sort()
    expect(missing, 'routes of App.jsx whose words are not in ROUTE_WORDS (components/help/reportContext.js): add them').toEqual([])
  })

  it('and the list has no word that is not in a route (a word a member\'s own address could keep)', async () => {
    const words = new Set((await routePatterns()).flatMap(wordsOf))
    const extra = [...ROUTE_WORDS].filter((w) => !words.has(w)).sort()
    expect(extra, 'words in ROUTE_WORDS that no route of App.jsx has any more: remove them').toEqual([])
  })

  it('so every route of the app is sent with its own words and its parameters as ":id"', async () => {
    for (const pattern of await routePatterns()) {
      if (!pattern.startsWith('/')) continue
      const visited = pattern.replace(/:[A-Za-z]+/g, 'what-a-member-typed')
      const want = pattern.replace(/:[A-Za-z]+/g, ':id')
      expect(pagePath(visited), pattern).toBe(want)
    }
  })

  it('no word in the list could be an id: lowercase words, digits only inside a known name', () => {
    // (a word with no letter in it, "2024" or "17", is what an id looks like)
    for (const w of ROUTE_WORDS) expect(w, w).toMatch(/^(?=[a-z0-9-]*[a-z])[a-z0-9]+(?:-[a-z0-9]+)*$/)
  })
})
