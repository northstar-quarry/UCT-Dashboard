// app/src/components/help/helpBundle.rail.test.js
//
// THE RAIL (Release 2 spec E6): Help costs the entry chunk one small host and nothing else.
//
//   Trap 2. No file under components/help except HelpHost.jsx may be imported STATICALLY by the entry or by an
//           always-mounted root. The Help menu and the report panel (its words, its text box, its limits, the
//           context collector) are lazy chunks that load on a press. One static import of reportCopy.js from
//           Layout, NavBar or the command bar would put the panel's words on every page for every member.
//   Trap 1. HelpHost holds hooks/useHideOnScroll.js and hooks/useScrollLocked.js in the entry chunk. The corner "?"
//           that called them is gone; their only other importer is the voice orb, an always-mounted lazy root, so
//           without the hold both hooks move into that root's budget. A bare import is tree-shaken: each hook must
//           be CALLED in HelpHost or listed in `HelpHost.entryPins`.
//
// This PC cannot build the app, so this source-level walk is the only local guard; after a build the judge is
// tools/phone_perf_budgets.py with docs/test-data/phone-perf-budgets.json (the always-mounted roots are READ from
// that file here, so a new root is covered the day it is added).
//
// An AST, never a grep (as __tests__/entryExcludesChartEngine.test.js): only a parsed module specifier is an edge,
// and only STATIC edges are followed (import … from, export … from, export * from). A dynamic import() is a
// separate chunk, which is exactly what is allowed to hold the panel.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'

const APP = (() => {
  let dir = process.cwd()
  for (let i = 0; i < 8; i += 1) {
    if (fs.existsSync(path.join(dir, 'index.html')) && fs.existsSync(path.join(dir, 'src'))) return dir
    if (fs.existsSync(path.join(dir, 'app', 'index.html'))) return path.join(dir, 'app')
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  throw new Error(`helpBundle.rail: could not find app/ from ${process.cwd()}`)
})()
const SRC = path.join(APP, 'src')
const BUDGETS = path.join(APP, '..', 'docs', 'test-data', 'phone-perf-budgets.json')

const HELP_DIR = 'components/help/'
const HOST = 'components/help/HelpHost.jsx'
const TUCK_HOOKS = ['hooks/useHideOnScroll.js', 'hooks/useScrollLocked.js']

const CODE_EXT = ['.js', '.jsx', '.mjs']
const rel = (abs) => path.relative(SRC, abs).split(path.sep).join('/')
const at = (p) => path.join(SRC, ...p.split('/'))
const P = Parser.extend(jsx())
const parse = (src) => P.parse(src, { ecmaVersion: 'latest', sourceType: 'module' })

function resolve(fromFile, specRaw) {
  const spec = String(specRaw).split('?')[0]
  let base
  if (spec.startsWith('.')) base = path.resolve(path.dirname(fromFile), spec)
  else if (spec.startsWith('/src/')) base = path.join(APP, spec.slice(1))
  else return null // a package
  const candidates = [base, ...CODE_EXT.map((e) => base + e), base + '.json', ...CODE_EXT.map((e) => path.join(base, `index${e}`))]
  for (const c of candidates) if (fs.existsSync(c) && fs.statSync(c).isFile()) return c
  return null
}

/** Static and dynamic specifiers of a module's SOURCE, parsed. A source that does not parse fails the rail. */
function importsOfSource(src) {
  const ast = parse(src)
  const statics = []
  const dynamics = []
  for (const n of ast.body) {
    if ((n.type === 'ImportDeclaration' || n.type === 'ExportNamedDeclaration' || n.type === 'ExportAllDeclaration') && n.source) statics.push(n.source.value)
  }
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.type === 'ImportExpression' && node.source && node.source.type === 'Literal') dynamics.push(node.source.value)
    for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v)
  }
  walk(ast)
  return { statics, dynamics }
}

/** `overlay`: Map<absFile, source> read INSTEAD of the file on disk (how the controls below break a file without touching it). */
function importsOf(file, overlay = null) {
  if (!CODE_EXT.includes(path.extname(file))) return { statics: [], dynamics: [] }
  return importsOfSource(overlay?.get(file) ?? fs.readFileSync(file, 'utf8'))
}

/** BFS over STATIC edges only. Map<file, parentFile|null>. */
function staticClosure(startAbs, overlay = null) {
  const parent = new Map([[startAbs, null]])
  const queue = [startAbs]
  while (queue.length) {
    const f = queue.shift()
    for (const spec of importsOf(f, overlay).statics) {
      const t = resolve(f, spec)
      if (t && !parent.has(t)) { parent.set(t, f); queue.push(t) }
    }
  }
  return parent
}

function chainTo(parent, target) {
  const chain = []
  for (let f = target; f; f = parent.get(f)) chain.unshift(rel(f))
  return chain.join('\n      -> ')
}

function entryModule() {
  const html = fs.readFileSync(path.join(APP, 'index.html'), 'utf8')
  const m = html.match(/<script\s+type="module"\s+src="([^"]+)"/)
  if (!m) throw new Error('index.html has no <script type="module" src=...>')
  const abs = resolve(path.join(APP, 'index.html'), m[1].startsWith('/') ? m[1] : `./${m[1]}`)
  if (!abs) throw new Error(`index.html module script ${m[1]} does not resolve`)
  return abs
}

/** The always-mounted lazy roots, from the budget file the build check itself reads. */
function alwaysMountedRoots() {
  const budgets = JSON.parse(fs.readFileSync(BUDGETS, 'utf8'))
  const roots = budgets?.always_mounted?.roots
  if (!Array.isArray(roots) || !roots.length) throw new Error('phone-perf-budgets.json names no always-mounted roots')
  return roots.map((r) => {
    const abs = path.join(APP, ...String(r).split('/'))
    if (!fs.existsSync(abs)) throw new Error(`always-mounted root ${r} does not exist: renamed or moved? Fix docs/test-data/phone-perf-budgets.json`)
    return abs
  })
}

/** TRAP 2, as one question: which Help files other than the host are on this static closure? [{ file, chain }] */
function helpFilesOn(closure) {
  return [...closure.keys()]
    .filter((f) => rel(f).startsWith(HELP_DIR) && rel(f) !== HOST)
    .map((f) => ({ file: rel(f), chain: chainTo(closure, f) }))
}
const report = (hits) => hits.map((h) => `  ${h.file} via\n      -> ${h.chain}`).join('\n')

/**
 * TRAP 1, as one question: what is wrong with how this HelpHost source holds the two hooks? [] when nothing is.
 * Each hook must be imported statically AND kept by something a tree-shaker cannot drop: a call of it, or its place
 * in the `HelpHost.entryPins = [...]` array.
 */
function tuckHookFaults(hostSrc, hostFile = at(HOST)) {
  const ast = parse(hostSrc)
  const faults = []
  const localOf = new Map()   // hook rel path -> local binding name
  for (const n of ast.body) {
    if (n.type !== 'ImportDeclaration') continue
    const target = resolve(hostFile, n.source.value)
    const hook = target && rel(target)
    if (!TUCK_HOOKS.includes(hook)) continue
    const def = n.specifiers.find((s) => s.type === 'ImportDefaultSpecifier')
    if (def) localOf.set(hook, def.local.name)
  }
  const called = new Set()
  const pinned = new Set()
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.type === 'CallExpression' && node.callee?.type === 'Identifier') called.add(node.callee.name)
    if (node.type === 'AssignmentExpression' && node.left?.type === 'MemberExpression'
      && node.left.object?.name === 'HelpHost' && node.left.property?.name === 'entryPins'
      && node.right?.type === 'ArrayExpression') {
      for (const el of node.right.elements) if (el?.type === 'Identifier') pinned.add(el.name)
    }
    for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v)
  }
  walk(ast)
  for (const hook of TUCK_HOOKS) {
    const local = localOf.get(hook)
    if (!local) { faults.push(`${hook}: HelpHost.jsx does not import it`); continue }
    if (!called.has(local) && !pinned.has(local)) faults.push(`${hook}: imported as ${local} but neither called nor in HelpHost.entryPins (a bare import is tree-shaken)`)
  }
  return faults
}

const entry = entryModule()
const entryClosure = staticClosure(entry)
const roots = alwaysMountedRoots()
const hostSrc = fs.readFileSync(at(HOST), 'utf8')

describe('NON-VACUITY: the walk sees the app', () => {
  it('starts at the module index.html loads and reaches the always-mounted shell', () => {
    expect(rel(entry)).toBe('main.jsx')
    expect(entryClosure.size).toBeGreaterThan(100)
    for (const m of ['App.jsx', 'components/Layout.jsx', 'components/feedbackDoor.js', 'components/lazyDoor.jsx', 'lib/reportTrail.js']) {
      expect(entryClosure.has(at(m)), `${m} is not on the entry's static closure`).toBe(true)
    }
  })

  it('the host IS on the entry closure, mounted by Layout (the rail guards a module that is really there)', () => {
    expect(entryClosure.has(at(HOST))).toBe(true)
    expect(importsOf(at('components/Layout.jsx')).statics).toContain('./help/HelpHost')
  })

  it('reads the always-mounted roots from the budget file, and every one resolves and parses', () => {
    expect(roots.length).toBeGreaterThanOrEqual(10)
    expect(roots.map(rel)).toContain('components/voice/GlobalVoiceLayer.jsx')
    expect(roots.map(rel)).toContain('components/CommandPalette.jsx')
    for (const r of roots) expect(staticClosure(r).size).toBeGreaterThan(0)
  })

  it('CONTROL: the same check FLAGS a module that does import the panel statically', () => {
    // the panel's own file reaches its words, its frame, its drafts and its context statically: seen, and named
    const fromPanel = staticClosure(at('components/help/ReportPanel.jsx'))
    const hits = helpFilesOn(fromPanel).map((h) => h.file)
    for (const f of ['components/help/ReportPanel.jsx', 'components/help/reportCopy.js', 'components/help/reportContext.js',
      'components/help/reportDraft.js', 'components/help/ReportFrame.jsx', 'components/help/useKeyboardInset.js']) {
      expect(hits, f).toContain(f)
    }
    expect(helpFilesOn(fromPanel).find((h) => h.file === 'components/help/reportCopy.js').chain).toContain('components/help/ReportPanel.jsx')
  })

  it('CONTROL: a dynamic import() is seen and NOT followed (it is the allowed door)', () => {
    const { statics, dynamics } = importsOf(at(HOST))
    expect(dynamics.sort()).toEqual(['./HelpMenu', './ReportPanel'])
    expect(statics.filter((s) => s.startsWith('./'))).toEqual([])
    expect(resolve(at(HOST), './ReportPanel')).toBe(at('components/help/ReportPanel.jsx'))
    expect(staticClosure(at(HOST)).has(at('components/help/ReportPanel.jsx'))).toBe(false)
  })
})

describe('TRAP 2: only the host is on every page', () => {
  it('the entry statically reaches no file under components/help except HelpHost.jsx', () => {
    const hits = helpFilesOn(entryClosure)
    expect(hits.length, `the entry chunk statically reaches ${hits.length} Help file(s) besides the host:\n${report(hits)}\n`
      + 'Load it through HelpHost (a lazy door) or openReport(); never import it from the shell.').toBe(0)
  })

  it('no always-mounted root statically reaches ANY file under components/help except HelpHost.jsx', () => {
    for (const root of roots) {
      const hits = helpFilesOn(staticClosure(root))
      expect(hits.length, `always-mounted root ${rel(root)} statically reaches ${hits.length} Help file(s):\n${report(hits)}\n`
        + 'Ask the door (components/feedbackDoor.js) instead of importing the file.').toBe(0)
    }
  })

  it('the host itself imports no other Help file statically, no text box and no limits', () => {
    const statics = importsOf(at(HOST)).statics.map((s) => resolve(at(HOST), s)).filter(Boolean).map(rel)
    expect(statics.filter((s) => s.startsWith(HELP_DIR))).toEqual([])
    expect(statics).not.toContain('components/ui/Textarea.jsx')
    expect(statics).not.toContain('lib/supportLimits.js')
  })

  it("the error screen's door to the panel is a dynamic import, and it imports no Help file statically", () => {
    const file = at('components/AppErrorFallback.jsx')
    const { statics, dynamics } = importsOf(file)
    expect(dynamics).toEqual(['./help/ReportPanel'])
    expect(statics.map((s) => resolve(file, s)).filter(Boolean).map(rel).filter((s) => s.startsWith(HELP_DIR))).toEqual([])
  })

  it('the two entry modules Help adds carry no imports at all (the door and the trail)', () => {
    for (const m of ['components/feedbackDoor.js', 'lib/reportTrail.js']) {
      expect(importsOf(at(m)), m).toEqual({ statics: [], dynamics: [] })
    }
  })

  it('⛔ PROOF IT FAILS: one static import of the panel\'s words from the host, from Layout or from a root is caught, by name', () => {
    const breakFile = (relPath, line) => new Map([[at(relPath), `${line}\n${fs.readFileSync(at(relPath), 'utf8')}`]])
    // from the host
    let hits = helpFilesOn(staticClosure(entry, breakFile(HOST, "import { KIND_COPY } from './reportCopy'")))
    expect(hits.map((h) => h.file)).toEqual(['components/help/reportCopy.js'])
    expect(hits[0].chain).toContain(HOST)
    // from the shell
    hits = helpFilesOn(staticClosure(entry, breakFile('components/Layout.jsx', "import ReportPanel from './help/ReportPanel'")))
    expect(hits.map((h) => h.file)).toContain('components/help/ReportPanel.jsx')
    expect(hits.map((h) => h.file)).toContain('components/help/reportContext.js')
    // from an always-mounted root (the command bar)
    const root = at('components/CommandPalette.jsx')
    expect(roots).toContain(root)
    hits = helpFilesOn(staticClosure(root, breakFile('components/CommandPalette.jsx', "import { reportLabel } from './help/reportCopy'")))
    expect(hits.map((h) => h.file)).toEqual(['components/help/reportCopy.js'])
    // CONTROL: the same overlay with a dynamic import is clean
    hits = helpFilesOn(staticClosure(entry, breakFile(HOST, "const later = () => import('./reportCopy')")))
    expect(hits).toEqual([])
  })
})

describe('TRAP 1: the host holds both tuck hooks in the entry', () => {
  it('both hooks are on the entry closure', () => {
    for (const hook of TUCK_HOOKS) expect(entryClosure.has(at(hook)), hook).toBe(true)
  })

  it('HelpHost.jsx imports each and keeps it (a call, or HelpHost.entryPins)', () => {
    expect(tuckHookFaults(hostSrc)).toEqual([])
  })

  it('⛔ PROOF IT FAILS: a dropped pin, a dropped import and a bare import are each caught, by name', () => {
    // the pin array loses one hook
    const unpinned = hostSrc.replace('HelpHost.entryPins = [useHideOnScroll, useScrollLocked]', 'HelpHost.entryPins = [useHideOnScroll]')
    expect(unpinned).not.toBe(hostSrc)
    expect(tuckHookFaults(unpinned)).toEqual(['hooks/useScrollLocked.js: imported as useScrollLocked but neither called nor in HelpHost.entryPins (a bare import is tree-shaken)'])
    // the pin line is deleted outright
    const noPins = hostSrc.replace(/^HelpHost\.entryPins = .*$/m, '')
    expect(noPins).not.toBe(hostSrc)
    expect(tuckHookFaults(noPins)).toHaveLength(2)
    // an import is removed
    const noImport = hostSrc.replace("import useHideOnScroll from '../../hooks/useHideOnScroll'\n", '').replace('[useHideOnScroll, useScrollLocked]', '[useScrollLocked]')
    expect(tuckHookFaults(noImport)).toEqual(['hooks/useHideOnScroll.js: HelpHost.jsx does not import it'])
    // a side-effect import alone does not hold it
    const bare = "import '../../hooks/useHideOnScroll'\nimport '../../hooks/useScrollLocked'\nexport default function HelpHost() { return null }\n"
    expect(tuckHookFaults(bare)).toHaveLength(2)
    // CONTROL: calling a hook instead of pinning it is a hold too
    const calledNotPinned = unpinned.replace('export default function HelpHost() {', 'export default function HelpHost() {\n  useScrollLocked()')
    expect(tuckHookFaults(calledNotPinned)).toEqual([])
  })

  it('with the host out of the graph the hooks leave the entry: the host is what holds them', () => {
    // If another entry module starts importing them this stops being true, and the pin is then a spare: fine, but say so here.
    const without = staticClosure(entry, new Map([[at(HOST), 'export default function HelpHost() { return null }\n']]))
    const still = TUCK_HOOKS.filter((h) => without.has(at(h)))
    expect(still, 'another entry module now imports a tuck hook; update this case').toEqual([])
  })
})
