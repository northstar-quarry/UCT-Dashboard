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
// Release 3 (spec G1) adds a second door behind the panel: the code that takes a picture of the page (modern-screenshot,
// components/help/shot/pageShot.js) and the preview (PicturePreview.jsx) load on use, never with the panel, and
// nothing under components/help/shot is on any page before a report is opened. Its cases are the last block.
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
// LF whatever the checkout: the proofs below cut whole lines out of this text by their LF ending.
const hostSrc = fs.readFileSync(at(HOST), 'utf8').replace(/\r\n/g, '\n')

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

// ── Release 3 (spec G1): the picture of the page ───────────────────────────────────────────────────────────────────
// The panel is a lazy chunk already; the picture's code is a second door behind it. What takes the picture
// (modern-screenshot, the copy, the masks, the encoder, the chart page's style list) loads when one is about to be
// taken, and the preview loads on "View". Only the small policy (who gets a picture by itself) rides with the panel.
const PANEL = 'components/help/ReportPanel.jsx'
const ROW = 'components/help/PictureRow.jsx'
const PAGE_SHOT = 'components/help/shot/pageShot.js'
const PREVIEW = 'components/help/PicturePreview.jsx'
const SHOT_DIR = 'components/help/shot/'
const SHOT_LIB = 'modern-screenshot'
const WORKSPACE_SHOT = 'pages/charts/workspaceShot.js'

const packageOf = (spec) => (spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0])
/** The packages a static closure imports STATICALLY: Map<package, the first file found importing it>. */
function packagesOn(closure, overlay = null) {
  const out = new Map()
  for (const f of closure.keys()) {
    for (const spec of importsOf(f, overlay).statics) {
      if (resolve(f, spec) || spec.startsWith('.') || spec.startsWith('/')) continue
      if (!out.has(packageOf(spec))) out.set(packageOf(spec), rel(f))
    }
  }
  return out
}
const shotFilesOn = (closure) => [...closure.keys()].map(rel).filter((f) => f.startsWith(SHOT_DIR)).sort()

/** What does the panel's chunk hold that belongs behind the second door? [] when nothing. */
function panelPictureFaults(overlay = null) {
  const closure = staticClosure(at(PANEL), overlay)
  const faults = []
  const lib = packagesOn(closure, overlay).get(SHOT_LIB)
  if (lib) faults.push(`${SHOT_LIB}: imported statically by ${lib}`)
  for (const f of [PAGE_SHOT, PREVIEW, WORKSPACE_SHOT]) {
    if (closure.has(at(f))) faults.push(`${f}: on the panel's static closure via ${chainTo(closure, at(f)).replace(/\s+/g, ' ')}`)
  }
  return faults
}

/** What is wrong with how this pageShot source reaches the library and the chart page's style list? [] when nothing. */
function pageShotFaults(src, file = at(PAGE_SHOT)) {
  const { statics, dynamics } = importsOfSource(src)
  const faults = []
  for (const spec of statics) {
    const target = resolve(file, spec)
    if (!target && packageOf(spec) === SHOT_LIB) faults.push(`${SHOT_LIB}: imported statically`)
    if (target && rel(target) === WORKSPACE_SHOT) faults.push(`${WORKSPACE_SHOT}: imported statically`)
  }
  const dyn = dynamics.map((spec) => { const t = resolve(file, spec); return t ? rel(t) : packageOf(spec) })
  for (const want of [SHOT_LIB, WORKSPACE_SHOT]) if (!dyn.includes(want)) faults.push(`${want}: no dynamic import of it`)
  return faults
}

describe('RELEASE 3: the picture\'s code loads only when a picture is taken', () => {
  const prepend = (relPath, line) => new Map([[at(relPath), `${line}\n${fs.readFileSync(at(relPath), 'utf8')}`]])
  const pageShotSrc = fs.readFileSync(at(PAGE_SHOT), 'utf8')

  it('NON-VACUITY: the files exist, the panel really renders the row, and the library is a real dependency', () => {
    for (const f of [PANEL, ROW, PAGE_SHOT, PREVIEW, WORKSPACE_SHOT]) expect(fs.existsSync(at(f)), f).toBe(true)
    const fromPanel = staticClosure(at(PANEL))
    expect(fromPanel.has(at(ROW))).toBe(true)
    expect(fromPanel.has(at('components/help/reportOutbox.js'))).toBe(true)
    // the walk sees packages: React is one the panel does import statically
    expect(packagesOn(fromPanel).has('react')).toBe(true)
    const pkg = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8'))
    expect(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })).toContain(SHOT_LIB)
  })

  it('the static closure of ReportPanel.jsx holds no modern-screenshot, no shot/pageShot and no PicturePreview', () => {
    expect(panelPictureFaults()).toEqual([])
  })

  it('of components/help/shot the panel\'s chunk holds the policy alone (no masks, no encoder, no capture)', () => {
    expect(shotFilesOn(staticClosure(at(PANEL)))).toEqual(['components/help/shot/shotPolicy.js'])
    // and the policy pulls nothing of the picture in with it
    expect(shotFilesOn(staticClosure(at('components/help/shot/shotPolicy.js')))).toEqual(['components/help/shot/shotPolicy.js'])
  })

  it('the row holds the two doors: pageShot and PicturePreview, each a dynamic import', () => {
    const { statics, dynamics } = importsOf(at(ROW))
    expect(dynamics.map((s) => rel(resolve(at(ROW), s))).sort()).toEqual([PREVIEW, PAGE_SHOT].sort())
    const staticTargets = statics.map((s) => resolve(at(ROW), s)).filter(Boolean).map(rel)
    expect(staticTargets).not.toContain(PAGE_SHOT)
    expect(staticTargets).not.toContain(PREVIEW)
  })

  it('pageShot.js imports modern-screenshot and workspaceShot only dynamically', () => {
    expect(pageShotFaults(pageShotSrc)).toEqual([])
    const { statics } = importsOfSource(pageShotSrc)
    expect([...new Set(statics.map((s) => rel(resolve(at(PAGE_SHOT), s))))].sort()).toEqual(['components/help/shot/shotEncode.js', 'components/help/shot/shotMask.js'])
    // nor through what it does import statically
    const closure = staticClosure(at(PAGE_SHOT))
    expect(packagesOn(closure).has(SHOT_LIB)).toBe(false)
    expect(closure.has(at(WORKSPACE_SHOT))).toBe(false)
    // and the preview draws boxes without the library too
    expect(packagesOn(staticClosure(at(PREVIEW))).has(SHOT_LIB)).toBe(false)
    expect(staticClosure(at(PREVIEW)).has(at(PAGE_SHOT))).toBe(false)
  })

  it('nothing in the entry reaches components/help/shot, or the library, statically', () => {
    expect(shotFilesOn(entryClosure)).toEqual([])
    expect(packagesOn(entryClosure).has(SHOT_LIB)).toBe(false)
  })

  it('no always-mounted root reaches components/help/shot, or the library, statically', () => {
    for (const root of roots) {
      const closure = staticClosure(root)
      expect(shotFilesOn(closure), rel(root)).toEqual([])
      expect(packagesOn(closure).has(SHOT_LIB), rel(root)).toBe(false)
    }
  })

  it('⛔ PROOF IT FAILS: one static import of the capture, the preview or the library is caught, by name', () => {
    // the panel imports the capture
    let faults = panelPictureFaults(prepend(PANEL, "import { takePageShot } from './shot/pageShot'"))
    expect(faults).toHaveLength(1)
    expect(faults[0]).toContain(`${PAGE_SHOT}: on the panel's static closure via ${PANEL}`)
    // the row imports the preview
    faults = panelPictureFaults(prepend(ROW, "import PicturePreview from './PicturePreview'"))
    expect(faults).toHaveLength(1)
    expect(faults[0]).toContain(`${PREVIEW}: on the panel's static closure via ${PANEL} -> ${ROW}`)
    // the policy (which the panel does hold) imports the library
    faults = panelPictureFaults(prepend('components/help/shot/shotPolicy.js', "import { domToCanvas } from 'modern-screenshot'"))
    expect(faults).toEqual([`${SHOT_LIB}: imported statically by components/help/shot/shotPolicy.js`])
    // the outbox imports the chart page's capture module
    faults = panelPictureFaults(prepend('components/help/reportOutbox.js', "import { SHOT_STYLE_PROPS } from '../../pages/charts/workspaceShot'"))
    expect(faults).toHaveLength(1)
    expect(faults[0]).toContain(`${WORKSPACE_SHOT}: on the panel's static closure`)
    // pageShot itself: a static import of either, or a dropped dynamic one
    expect(pageShotFaults(`import { domToCanvas } from 'modern-screenshot'\n${pageShotSrc}`)).toEqual([`${SHOT_LIB}: imported statically`])
    expect(pageShotFaults(`import { SHOT_STYLE_PROPS } from '../../../pages/charts/workspaceShot'\n${pageShotSrc}`)).toEqual([`${WORKSPACE_SHOT}: imported statically`])
    const noLib = pageShotSrc.replace("import('modern-screenshot')", 'Promise.resolve({})')
    expect(noLib).not.toBe(pageShotSrc)
    expect(pageShotFaults(noLib)).toEqual([`${SHOT_LIB}: no dynamic import of it`])
    // the shell reaches the shot folder (even its smallest file)
    let closure = staticClosure(entry, prepend('components/Layout.jsx', "import { shotMode } from './help/shot/shotPolicy'"))
    expect(shotFilesOn(closure)).toEqual(['components/help/shot/shotPolicy.js'])
    // an always-mounted root reaches the capture
    const root = at('components/CommandPalette.jsx')
    closure = staticClosure(root, prepend('components/CommandPalette.jsx', "import { takePageShot } from './help/shot/pageShot'"))
    expect(shotFilesOn(closure)).toEqual(['components/help/shot/pageShot.js', 'components/help/shot/shotEncode.js', 'components/help/shot/shotMask.js'])
    // the host imports the library
    closure = staticClosure(entry, prepend(HOST, "import { domToCanvas } from 'modern-screenshot'"))
    expect(packagesOn(closure, prepend(HOST, "import { domToCanvas } from 'modern-screenshot'")).get(SHOT_LIB)).toBe(HOST)
    // CONTROL: the same lines as dynamic imports are clean
    expect(panelPictureFaults(prepend(PANEL, "const later = () => import('./shot/pageShot')"))).toEqual([])
    expect(panelPictureFaults(prepend(ROW, "const later = () => import('modern-screenshot')"))).toEqual([])
    expect(shotFilesOn(staticClosure(entry, prepend('components/Layout.jsx', "const later = () => import('./help/shot/pageShot')")))).toEqual([])
  })
})
