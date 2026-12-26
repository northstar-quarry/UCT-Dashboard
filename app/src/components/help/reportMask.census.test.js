// @vitest-environment node
// app/src/components/help/reportMask.census.test.js
//
// THE CENSUS (Release 3 spec C5, G1): the marks a picture of the page relies on are still where shot/shotMask.js
// looks for them. The masks work by SELECTOR on a copy of the page, so a renamed attribute, a moved panel code or a
// dropped test id would not break a single unit test of the mask itself: the picture would simply show what it was
// meant to hide. This file reads the marks in their own files and the Terminal's panel codes, and goes red, by
// name, on the day one of them moves.
//
//   chart/PositionPanel.jsx                           data-report-private   (rule 3: the member's open position)
//   StockChart.jsx                                    data-guide="chart.plot", around the same root as the position
//                                                     tool (rule 3f: the chart behind an open position tool)
//   StockChart.jsx                                    data-report-amounts on its own container, around the plot, on
//                                                     only while the Journal's markers are drawn (rule 3g: a chart
//                                                     that draws the member's own trades; Release 4)
//   pages/Settings.jsx                                data-report-mask x4   (rule 4: the two-factor QR, codes and
//                                                     secret, and each session's IP address)
//   pages/journal-2-0/components/PersonalApiCard.jsx  data-testid="personal-api-new-token"   (rule 4; that file is
//                                                     another lane's, so it is found by the id it already carries)
//
// AND THE PANELS, BY WHAT THEY READ (the Release 3 fix): a Terminal panel whose own source reads the member's book
// (their positions, trades, accounts, alerts) must be on PRIVATE_PANEL_CODES in shot/shotMask.js, or on
// NOT_THE_BOOK below with the reason. A new panel that reads the book and is on neither list fails here BY NAME,
// before a picture of it can show an amount. The signals are BOOK_SIGNALS below.
//
// Read by AST (acorn + acorn-jsx), never by grep: a mark inside a comment or a string is not a mark, and a route
// named in a comment is not a route the panel reads.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'
import { FUNCTIONS } from '../../pages/terminal/functions'
import { ALWAYS_MASKED, AMOUNTS_MARK, CHART_PLOT, NUMBER_BLANK_PATHS, PRIVATE_MARK, PRIVATE_PANEL_CODES } from './shot/shotMask'
import { isPrivatePath } from './shot/shotPolicy'

const APP = (() => {
  let dir = process.cwd()
  for (let i = 0; i < 8; i += 1) {
    if (fs.existsSync(path.join(dir, 'index.html')) && fs.existsSync(path.join(dir, 'src'))) return dir
    if (fs.existsSync(path.join(dir, 'app', 'index.html'))) return path.join(dir, 'app')
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  throw new Error(`reportMask.census: could not find app/ from ${process.cwd()}`)
})()
const read = (rel) => fs.readFileSync(path.join(APP, 'src', ...rel.split('/')), 'utf8')
const P = Parser.extend(jsx())
const parse = (src) => P.parse(src, { ecmaVersion: 'latest', sourceType: 'module' })

const POSITION_PANEL = 'components/chart/PositionPanel.jsx'
const SETTINGS = 'pages/Settings.jsx'
const API_CARD = 'pages/journal-2-0/components/PersonalApiCard.jsx'
const SHELL = 'pages/terminal/TerminalShell.jsx'
const MASK = 'components/help/shot/shotMask.js'
const TOKEN_ID = 'personal-api-new-token'
const STOCK_CHART = 'components/StockChart.jsx'
const PANELS = 'pages/terminal/panels.jsx'
const THIS = 'components/help/reportMask.census.test.js'

/** A JSX attribute's value as the census reads it: a string literal, `a.b` for a member expression, else '{…}'. */
function valueOf(attr) {
  const v = attr.value
  if (v == null) return true
  if (v.type === 'Literal') return v.value
  if (v.type === 'JSXExpressionContainer') {
    const e = v.expression
    if (e.type === 'Literal') return e.value
    if (e.type === 'MemberExpression' && !e.computed && e.object.type === 'Identifier') return `${e.object.name}.${e.property.name}`
  }
  return '{…}'
}
/** Every JSX element in a source: [{ tag, attrs: { name: value } }]. */
function elementsOf(src) {
  const out = []
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.type === 'JSXOpeningElement') {
      const attrs = {}
      for (const a of node.attributes) if (a.type === 'JSXAttribute') attrs[a.name.name] = valueOf(a)
      out.push({ tag: node.name.name ?? '(member)', attrs })
    }
    for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v)
  }
  walk(parse(src))
  return out
}
/** The elements of a source that carry `attr` (with `value`, when one is asked for), as their class names. */
function marked(src, attr, value) {
  return elementsOf(src)
    .filter((el) => Object.hasOwn(el.attrs, attr) && (value === undefined || el.attrs[attr] === value))
    .map((el) => el.attrs.className ?? '(no class)')
}

/** Where a source prints `x.<prop>` as a JSX child: [{ member, masked }], masked when an element around it carries
 *  data-report-mask. (A test of the value, as in `{s.ip_address && …}`, prints nothing and is not listed.) */
function printed(src, prop) {
  const out = []
  const walk = (node, masked) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach((n) => walk(n, masked)); return }
    let inside = masked
    if (node.type === 'JSXElement') {
      inside = masked || node.openingElement.attributes.some((a) => a.type === 'JSXAttribute' && a.name.name === 'data-report-mask')
    }
    if (node.type === 'JSXExpressionContainer') {
      const e = node.expression
      if (e.type === 'MemberExpression' && !e.computed && e.property.name === prop) {
        out.push({ member: `${e.object.name}.${e.property.name}`, masked })
      }
    }
    for (const [key, v] of Object.entries(node)) {
      if (key === 'openingElement' || key === 'closingElement') continue      // attributes are not what is printed
      if (v && typeof v === 'object') walk(v, inside)
    }
  }
  walk(parse(src), false)
  return out
}
/** Do an element that matches `a` and one that matches `b` sit under one JSX element (a fragment is not a root)? */
function shareARoot(src, a, b) {
  const describeEl = (node) => {
    const attrs = {}
    for (const at of node.openingElement.attributes) if (at.type === 'JSXAttribute') attrs[at.name.name] = valueOf(at)
    return { tag: node.openingElement.name.name ?? '(member)', attrs }
  }
  const rootsOf = { a: [], b: [] }
  const walk = (node, roots) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach((n) => walk(n, roots)); return }
    let under = roots
    if (node.type === 'JSXElement') {
      const el = describeEl(node)
      if (a(el)) rootsOf.a.push(roots)
      if (b(el)) rootsOf.b.push(roots)
      under = [...roots, node]
    }
    for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v, under)
  }
  walk(parse(src), [])
  return rootsOf.a.some((ra) => rootsOf.b.some((rb) => ra.some((node) => rb.includes(node))))
}
/** Is an element that matches `inner` drawn INSIDE an element that matches `outer` (a JSX descendant of it)? */
function inside(src, outer, inner) {
  const describeEl = (node) => {
    const attrs = {}
    for (const at of node.openingElement.attributes) if (at.type === 'JSXAttribute') attrs[at.name.name] = valueOf(at)
    return { tag: node.openingElement.name.name ?? '(member)', attrs }
  }
  let found = false
  const walk = (node, under) => {
    if (!node || typeof node !== 'object' || found) return
    if (Array.isArray(node)) { node.forEach((n) => walk(n, under)); return }
    let below = under
    if (node.type === 'JSXElement') {
      const el = describeEl(node)
      if (under && inner(el)) { found = true; return }
      below = under || outer(el)
    }
    for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v, below)
  }
  walk(parse(src), false)
  return found
}

describe('the marks are in their files', () => {
  it('chart/PositionPanel.jsx: the panel\'s root carries data-report-private, once', () => {
    expect(PRIVATE_MARK).toBe('data-report-private')
    expect(marked(read(POSITION_PANEL), PRIVATE_MARK)).toEqual(['styles.panel'])
  })

  it('pages/Settings.jsx: the two-factor QR, the backup codes, the secret and each session\'s IP address carry data-report-mask (four)', () => {
    expect(marked(read(SETTINGS), 'data-report-mask').sort()).toEqual(['(no class)', 'styles.totpCodesGrid', 'styles.totpQrBox', 'styles.totpSecret'])
  })

  it('pages/Settings.jsx: a session\'s IP address is printed in one place, inside the mark', () => {
    expect(printed(read(SETTINGS), 'ip_address')).toEqual([{ member: 's.ip_address', masked: true }])
  })

  it('journal-2-0 PersonalApiCard.jsx: the newly made token still carries the test id the mask finds it by', () => {
    expect(marked(read(API_CARD), 'data-testid', TOKEN_ID)).toHaveLength(1)
  })

  it('the mask looks for exactly these: [data-report-mask] and that test id, always; [data-report-private] with the switch', () => {
    expect(ALWAYS_MASKED.split(',').map((s) => s.trim()).sort()).toEqual(['[data-report-mask]', `[data-testid="${TOKEN_ID}"]`].sort())
    const src = read(MASK)
    expect(src).toContain('all(root, ALWAYS_MASKED)')
    expect(src).toContain("all(root, '[' + PRIVATE_MARK + ']')")
  })

  it('StockChart.jsx: the position tool and the plot the chart draws on sit under one root (the mask hides that plot)', () => {
    expect(CHART_PLOT).toBe('[data-guide="chart.plot"]')
    const chart = read(STOCK_CHART)
    expect(marked(chart, 'data-guide', 'chart.plot')).toHaveLength(1)
    expect(shareARoot(chart, (el) => el.tag === 'PositionPanel', (el) => el.attrs['data-guide'] === 'chart.plot')).toBe(true)
    // the plot is where the chart library mounts its canvases
    expect(elementsOf(chart).filter((el) => el.attrs['data-guide'] === 'chart.plot').map((el) => el.attrs.ref)).toEqual(['{…}'])
    expect(chart).toMatch(/data-guide="chart\.plot"[^>]*ref=\{containerRef\}|ref=\{containerRef\}[^>]*data-guide="chart\.plot"/)
  })

  it('StockChart.jsx: its own container says when its canvas draws the member\'s trades, and the plot is inside it (rule 3g)', () => {
    expect(AMOUNTS_MARK).toBe('data-report-amounts')
    const chart = read(STOCK_CHART)
    const has = (el) => Object.hasOwn(el.attrs, AMOUNTS_MARK)
    const marks = elementsOf(chart).filter(has)
    expect(marks.map((el) => el.tag)).toEqual(['div'])
    // read at render: on while the Journal's markers are drawn, absent when none is. Never a constant.
    expect(marks[0].attrs[AMOUNTS_MARK]).toBe('{…}')
    expect(chart).toContain("data-report-amounts={j2.markers.length > 0 || markersCarryAmounts(markers) ? '' : undefined}")
    // the plot is INSIDE the marked container: the mask empties every plot under the mark
    expect(inside(chart, has, (el) => el.attrs['data-guide'] === 'chart.plot')).toBe(true)
    // and the mask looks for exactly that mark, with the switch
    expect(read(MASK)).toContain("all(root, '[' + AMOUNTS_MARK + ']')")
  })

  it('⛔ PROOF IT FAILS: the trades mark dropped, renamed, made a constant, named only in a comment, or put beside the plot', () => {
    const chart = read(STOCK_CHART)
    const has = (el) => Object.hasOwn(el.attrs, AMOUNTS_MARK)
    const isPlot = (el) => el.attrs['data-guide'] === 'chart.plot'
    const MARK = "data-report-amounts={j2.markers.length > 0 || markersCarryAmounts(markers) ? '' : undefined}"
    const dropped = chart.replace(MARK, '')
    expect(dropped).not.toBe(chart)
    expect(elementsOf(dropped).filter(has)).toEqual([])
    expect(inside(dropped, has, isPlot)).toBe(false)
    expect(elementsOf(chart.replace(MARK, MARK.replace('data-report-amounts', 'data-report-amount'))).filter(has)).toEqual([])
    // a comment that names the mark is not the mark
    expect(elementsOf(`// ${MARK}\n${dropped}`).filter(has)).toEqual([])
    // always on: the value is no longer read at render
    const constant = elementsOf(chart.replace(MARK, 'data-report-amounts=""')).filter(has)
    expect(constant.map((el) => el.attrs[AMOUNTS_MARK])).toEqual([''])
    // on an element beside the plot, or under it, instead of around it
    expect(inside('export default () => <div><i data-report-amounts="" /><div data-guide="chart.plot" /></div>', has, isPlot)).toBe(false)
    expect(inside('export default () => <div data-guide="chart.plot"><i data-report-amounts="" /></div>', has, isPlot)).toBe(false)
    expect(inside('export default () => <div data-report-amounts=""><div><div data-guide="chart.plot" /></div></div>', has, isPlot)).toBe(true)
  })

  it('⛔ PROOF IT FAILS: a mark that is dropped, renamed, moved to a comment or put on another element is seen', () => {
    const panel = read(POSITION_PANEL)
    const dropped = panel.replace(' data-report-private=""', '')
    expect(dropped).not.toBe(panel)
    expect(marked(dropped, PRIVATE_MARK)).toEqual([])
    expect(marked(panel.replace('data-report-private=""', 'data-report-privat=""'), PRIVATE_MARK)).toEqual([])
    // a comment that names the mark is not the mark
    expect(marked(`// data-report-private=""\n${dropped}`, PRIVATE_MARK)).toEqual([])
    const settings = read(SETTINGS)
    const two = settings.replace('className={styles.totpSecret} data-report-mask=""', 'className={styles.totpSecret}')
    expect(two).not.toBe(settings)
    expect(marked(two, 'data-report-mask').sort()).toEqual(['(no class)', 'styles.totpCodesGrid', 'styles.totpQrBox'])
    // the IP address printed bare again, or printed a second time outside the mark
    const bare = settings.replace('<span data-report-mask="">{s.ip_address}</span>', '{s.ip_address}')
    expect(bare).not.toBe(settings)
    expect(printed(bare, 'ip_address')).toEqual([{ member: 's.ip_address', masked: false }])
    const twice = settings.replace('<span data-report-mask="">{s.ip_address}</span>', '<span data-report-mask="">{s.ip_address}</span><i>{s.ip_address}</i>')
    expect(printed(twice, 'ip_address').map((p) => p.masked)).toEqual([true, false])
    // the position tool moved out of the chart's root, or the plot's mark renamed
    const chart = read(STOCK_CHART)
    const isTool = (el) => el.tag === 'PositionPanel'
    const isPlot = (el) => el.attrs['data-guide'] === 'chart.plot'
    expect(shareARoot('export default () => <><div><PositionPanel /></div><div data-guide="chart.plot" /></>', isTool, isPlot)).toBe(false)
    expect(shareARoot('export default () => <div><PositionPanel /><div data-guide="chart.plot" /></div>', isTool, isPlot)).toBe(true)
    const renamed2 = chart.replace('data-guide="chart.plot"', 'data-guide="chart.canvas"')
    expect(renamed2).not.toBe(chart)
    expect(shareARoot(renamed2, isTool, isPlot)).toBe(false)
    const card = read(API_CARD)
    const renamed = card.replace(`data-testid="${TOKEN_ID}"`, 'data-testid="personal-api-token"')
    expect(renamed).not.toBe(card)
    expect(marked(renamed, 'data-testid', TOKEN_ID)).toEqual([])
  })
})

describe('the Terminal panels that print the member\'s book', () => {
  const byCode = new Map(FUNCTIONS.map((f) => [f.code, f]))

  it('every code in PRIVATE_PANEL_CODES is a code in pages/terminal/functions.js', () => {
    expect(FUNCTIONS.length).toBeGreaterThan(50)
    expect(PRIVATE_PANEL_CODES).toEqual(['SIZE', 'CHK', 'PLAN', 'PERF', 'MYH', 'RISK', 'DROP', 'ALRT', 'RSCH', 'ASK'])
    for (const code of PRIVATE_PANEL_CODES) expect(byCode.has(code), `${code} is no longer a Terminal function: renamed or retired? Fix PRIVATE_PANEL_CODES in shot/shotMask.js`).toBe(true)
    expect(new Set(PRIVATE_PANEL_CODES).size).toBe(PRIVATE_PANEL_CODES.length)
  })

  it('each of them is drawn INSIDE the shell (a panel or an embedded page), where its section can be found', () => {
    for (const code of PRIVATE_PANEL_CODES) {
      const f = byCode.get(code)
      const variants = [f.ticker, f.market].filter(Boolean)
      expect(variants.length, code).toBeGreaterThan(0)
      for (const v of variants) expect(Boolean(v.panel || v.surface), `${code}: a variant that is a door leaves the Terminal and has no section`).toBe(true)
    }
  })

  it('the page that is the member\'s book from top to bottom is the one RISK embeds', () => {
    expect(NUMBER_BLANK_PATHS).toEqual(['/portfolio-heat'])
    expect(byCode.get('RISK').market.surface).toBe('/portfolio-heat')
    expect(read('App.jsx')).toContain('path="/portfolio-heat"')
  })

  it('TerminalShell.jsx still sets data-code={panel.code} on each panel\'s <section>, and the mask reads it there', () => {
    const sections = elementsOf(read(SHELL)).filter((el) => el.tag === 'section' && Object.hasOwn(el.attrs, 'data-code'))
    expect(sections.map((el) => el.attrs['data-code'])).toEqual(['panel.code'])
    const src = read(MASK)
    expect(src).toContain("all(root, 'section[data-code]')")
    expect(src).toContain("PRIVATE_PANEL_CODES.includes(section.getAttribute('data-code'))")
  })

  it('⛔ PROOF IT FAILS: a section that loses data-code, or carries it on another tag, is seen', () => {
    const shell = read(SHELL)
    const find = (src) => elementsOf(src).filter((el) => el.tag === 'section' && Object.hasOwn(el.attrs, 'data-code')).length
    const lost = shell.replace('data-code={panel.code}', 'data-panel={panel.code}')
    expect(lost).not.toBe(shell)
    expect(find(lost)).toBe(0)
    expect(find('export default () => <div data-code={panel.code} />')).toBe(0)
    expect(find('export default () => <section data-code={panel.code} />')).toBe(1)
  })
})

// ── THE MEMBER'S BOOK, BY WHAT A PANEL READS ────────────────────────────────────────────────────────────────────
//
// A Terminal panel prints the member's book when its own source reads one of these. Read from the panel's entry
// file and the files that file imports directly (one step: the place where a hook is called or a route is asked
// for; further out is the whole app). ⛔ What one step cannot see: a panel that reaches the book through two
// wrappers of its own. The two hub files every panel may import are not read (they name routes for the whole app).
const BOOK_SIGNALS = [
  // routes (a string or a template in the source)
  { kind: 'route', re: /\/api\/j2\/(?!notes|note-|broker\/connect)[a-z][\w/-]*/, says: 'the Journal: accounts, positions, trades, options, stats' },
  { kind: 'route', re: /\/api\/journal(?![\w-])[\w/-]*/, says: 'the first Journal' },
  { kind: 'route', re: /\/api\/research\/what-if(?![\w-])/, says: 'what a market drop costs the open positions' },
  { kind: 'route', re: /\/api\/(?:risk-summary|pre-trade-checklist|portfolio-heat|watchlist-alerts)(?![\w-])[\w/-]*/, says: 'risk, the pre-trade check, portfolio heat, the member\'s alerts' },
  // browser stores
  { kind: 'store', re: /^uct\.terminal\.size(?![\w-])/, says: 'the position size calculator\'s saved account and risk' },
  // hooks (a name the source uses)
  { kind: 'hook', re: /^use(?:J2(?!Note|CoachChat|CoachReviews|Community|CurrentRegime|Favorites|Filters|Nudges|Playbook|PropertyDefs|Recents|SavedViews|SectorThemeFacets|Settings|TraderProfile|EODRecaps|UnviewedEOD)[A-Z]\w*|MyTradeFills|BrokerMarkPreference|BrokerSync|OpenBook|PriceAlertRows|WatchlistAlerts|PositionSizingSources|PreTradeVerdict|TradeReview|ReviewedTradeIds|InstantFills|IntradayEquityCurve|HoldingsSparklines)$/, says: 'a hook that returns positions, trades, accounts, fills or alerts' },
]
// (a direct import from pages/journal-2-0/ in the panel's own file is the fifth signal: kind 'module')
//
// Read and decided NOT to be signals: /api/research/since (public prices since a date the member typed),
// /api/watchlist-performance (public returns of listed tickers), /api/calendar/my-sets (which tickers, no amounts),
// /api/j2/notes (the member's words, not their money; RSCH is private for the counts it prints beside them).
const HUBS = new Set(['pages/terminal/functions.js', 'context/AuthContext.jsx'])

/** Codes whose panel reads a member-book source and still shows nothing of the book, each with the reason. */
const NOT_THE_BOOK = {
  GP: 'A public price chart. The position tool on it is marked data-report-private, and the mask then hides the whole chart in the copy (shot/shotMask.js rule 3f); its "My trades" markers are arrows with no amounts.',
  TECH: 'A technical read of public prices drawn on the same chart as GP: the same two reasons.',
}

const EXTS = ['', '.jsx', '.js', '/index.jsx', '/index.js']
// the real files are read once for the whole file's tests (a fixture laid over them is read each time)
const factCache = new Map()
const fileCache = new Map()
const hitCache = new Map()
/** What a source says, by AST: its strings (routes, storage keys), the names it uses (hooks), what it imports. */
function factsOf(src) {
  const strings = []
  const names = new Set()
  const imports = []
  let ast
  try { ast = parse(src) } catch {
    // a file acorn cannot read is read whole: it can only make the census ask MORE
    return { strings: [src], names: new Set(src.match(/[A-Za-z_$][\w$]*/g) || []), imports: [...src.matchAll(/from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1] || m[2]) }
  }
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.type === 'Literal' && typeof node.value === 'string') strings.push(node.value)
    else if (node.type === 'TemplateElement') strings.push(node.value.cooked ?? node.value.raw)
    else if (node.type === 'Identifier') names.add(node.name)
    if ((node.type === 'ImportDeclaration' || node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') && node.source) imports.push(node.source.value)
    if (node.type === 'ImportExpression' && node.source.type === 'Literal') imports.push(node.source.value)
    for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v)
  }
  walk(ast)
  return { strings, names, imports }
}

/** The census over a registry. overlay: Map of 'src-relative path' to source, laid over the files (the fixtures). */
function bookCensus({ functions = FUNCTIONS, importers = null, privateCodes = PRIVATE_PANEL_CODES, notTheBook = NOT_THE_BOOK, overlay = null } = {}) {
  const isFile = (rel) => {
    if (overlay?.has(rel)) return true
    if (!fileCache.has(rel)) {
      const file = path.join(APP, 'src', ...rel.split('/'))
      fileCache.set(rel, fs.existsSync(file) && fs.statSync(file).isFile())
    }
    return fileCache.get(rel)
  }
  const source = (rel) => {
    if (overlay?.has(rel)) return overlay.get(rel)
    return isFile(rel) ? fs.readFileSync(path.join(APP, 'src', ...rel.split('/')), 'utf8') : null
  }
  const facts = (rel) => {
    if (overlay?.has(rel)) return factsOf(overlay.get(rel))
    if (!factCache.has(rel)) factCache.set(rel, factsOf(source(rel)))
    return factCache.get(rel)
  }
  const resolve = (from, spec) => {
    if (typeof spec !== 'string' || !spec.startsWith('.')) return null
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec))
    for (const ext of EXTS) if (/\.(?:jsx?|mjs)$/.test(base + ext) && isFile(base + ext)) return base + ext
    return null
  }
  const panelFiles = importers ?? (() => {
    const out = {}
    const walk = (node) => {
      if (!node || typeof node !== 'object') return
      if (Array.isArray(node)) { node.forEach(walk); return }
      if (node.type === 'VariableDeclarator' && node.id.name === 'PANEL_IMPORTERS' && node.init?.type === 'ObjectExpression') {
        for (const prop of node.init.properties) {
          let spec = null
          const find = (n) => {
            if (!n || typeof n !== 'object' || spec) return
            if (Array.isArray(n)) { n.forEach(find); return }
            if (n.type === 'ImportExpression' && n.source.type === 'Literal') { spec = n.source.value; return }
            for (const v of Object.values(n)) if (v && typeof v === 'object') find(v)
          }
          find(prop.value)
          out[prop.key.name ?? prop.key.value] = resolve(PANELS, spec)
        }
        return
      }
      for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v)
    }
    walk(parse(source(PANELS)))
    return out
  })()

  /** [{ kind, what, rel }] for one panel: its entry file and what that file imports directly. */
  const hitsOf = (entry) => {
    if (overlay?.has(entry)) return readHits(entry)
    if (!hitCache.has(entry)) hitCache.set(entry, readHits(entry))
    return hitCache.get(entry)
  }
  const readHits = (entry) => {
    const files = [entry]
    for (const spec of facts(entry).imports) {
      const rel = resolve(entry, spec)
      if (rel && !HUBS.has(rel) && !files.includes(rel)) files.push(rel)
    }
    const hits = []
    const add = (kind, what, rel) => { if (!hits.some((h) => h.kind === kind && h.what === what && h.rel === rel)) hits.push({ kind, what, rel }) }
    for (const rel of files) {
      const f = facts(rel)
      for (const signal of BOOK_SIGNALS) {
        if (signal.kind === 'hook') { for (const name of f.names) if (signal.re.test(name)) add('hook', name, rel) }
        else for (const s of f.strings) { const m = signal.re.exec(s); if (m) add(signal.kind, m[0], rel) }
      }
    }
    for (const spec of facts(entry).imports) {
      const rel = resolve(entry, spec)
      if (rel && rel.startsWith('pages/journal-2-0/')) add('module', rel, entry)
    }
    return hits
  }

  const problems = []
  const reading = new Map()        // code -> its hits
  const byCode = new Map(functions.map((f) => [f.code, f]))
  for (const f of functions) {
    const listed = privateCodes.includes(f.code) || Object.hasOwn(notTheBook, f.code)
    for (const v of [f.ticker, f.market].filter(Boolean)) {
      if (v.surface && (isPrivatePath(v.surface) || NUMBER_BLANK_PATHS.includes(v.surface)) && !privateCodes.includes(f.code)) {
        problems.push(`${f.code} (${f.label}): it embeds the page ${v.surface}, a page of the member's own book. Add '${f.code}' to PRIVATE_PANEL_CODES in components/help/shot/shotMask.js.`)
      }
      if (!v.panel) continue
      const entry = panelFiles[v.panel]
      if (!entry) { problems.push(`${f.code} (${f.label}): its panel ${v.panel} has no source the census can read in ${PANELS}`); continue }
      const hits = hitsOf(entry)
      if (!hits.length) continue
      reading.set(f.code, [...(reading.get(f.code) || []), ...hits])
      if (listed) continue
      const first = hits.slice(0, 3).map((h) => `${h.kind} ${h.what} in src/${h.rel}`).join('; ')
      problems.push(`${f.code} (${f.label}): its panel ${v.panel} reads the member's book: ${first}. Add '${f.code}' to PRIVATE_PANEL_CODES in components/help/shot/shotMask.js, or to NOT_THE_BOOK in ${THIS} with the reason.`)
    }
  }
  for (const [code, why] of Object.entries(notTheBook)) {
    if (!byCode.has(code)) problems.push(`${code}: on NOT_THE_BOOK and no longer a Terminal function: take it off`)
    else if (!reading.has(code)) problems.push(`${code}: on NOT_THE_BOOK, and its panel reads no member-book source any more: take it off`)
    if (privateCodes.includes(code)) problems.push(`${code}: on both lists. It is private, or it is not the member's book`)
    if (String(why || '').trim().length < 40) problems.push(`${code}: on NOT_THE_BOOK without a reason. Say why a picture of it shows nothing of the member's book`)
  }
  return { problems, reading, panelFiles }
}

describe('⛔ a Terminal panel that reads the member\'s book is private, or says why it is not', () => {
  const FAKE = { code: 'FAKE', label: 'A fake panel', group: 'Market', market: { panel: 'FakeBook' } }
  const FAKE_FILE = 'pages/terminal/panels/FakeBookPanel.jsx'
  const real = bookCensus()
  /** The census with one more function, whose panel's source is `src` (and `more`: other fixture files). */
  const withFake = (src, { more = {}, ...options } = {}) => bookCensus({
    functions: [...FUNCTIONS, FAKE],
    importers: { ...real.panelFiles, FakeBook: FAKE_FILE },
    overlay: new Map([[FAKE_FILE, src], ...Object.entries(more)]),
    ...options,
  }).problems
  const PANEL = (body) => `import useSWR from 'swr'\nexport default function FakeBookPanel() {\n${body}\n  return <div>rows</div>\n}\n`

  it('today: every panel that reads the book is on one of the two lists', () => {
    expect(real.problems).toEqual([])
  })

  it('the census reads the real registry: every panel\'s source, and the panels the review named by their own source', () => {
    expect(Object.keys(real.panelFiles).length).toBeGreaterThan(60)
    expect(Object.values(real.panelFiles).filter((file) => !file)).toEqual([])
    const reads = (code) => (real.reading.get(code) || []).map((h) => `${h.kind} ${h.what}`)
    // DROP, the panel the review found: it asks for the member's open positions and what a drop costs them
    expect(reads('DROP')).toContain('route /api/research/what-if')
    expect(reads('DROP')).toContain('route /api/j2/positions')
    expect(real.panelFiles.WhatIf).toBe('pages/terminal/panels/WhatIfPanel.jsx')
    // each private panel code is found by a signal of its own (RISK is a page, found by its path)
    for (const code of PRIVATE_PANEL_CODES.filter((c) => c !== 'RISK')) expect([code, (real.reading.get(code) || []).length > 0]).toEqual([code, true])
    // and nothing else reads the book but the two that say why
    expect([...real.reading.keys()].filter((code) => !PRIVATE_PANEL_CODES.includes(code)).sort()).toEqual(Object.keys(NOT_THE_BOOK).sort())
  })

  it('⛔ PROOF IT FAILS, BY NAME: DROP taken off the private list', () => {
    const { problems } = bookCensus({ privateCodes: PRIVATE_PANEL_CODES.filter((code) => code !== 'DROP') })
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/^DROP \(What if the market drops \(your open positions\)\): its panel WhatIf reads the member's book: /)
    expect(problems[0]).toContain('route /api/j2/positions in src/pages/terminal/panels/myHistoryModel.js')
    expect(problems[0]).toContain("Add 'DROP' to PRIVATE_PANEL_CODES in components/help/shot/shotMask.js")
  })

  it('⛔ PROOF IT FAILS, BY NAME: a new panel that asks for the member\'s positions and is on neither list', () => {
    const problems = withFake(PANEL("  const { data } = useSWR('/api/j2/positions')"))
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/^FAKE \(A fake panel\): its panel FakeBook reads the member's book: route \/api\/j2\/positions in src\/pages\/terminal\/panels\/FakeBookPanel\.jsx\./)
  })

  it.each([
    ['a route in a template', "  const { data } = useSWR(`/api/j2/trades?account=${1}`)", 'route /api/j2/trades'],
    ['the first Journal', "  const { data } = useSWR('/api/journal/positions')", 'route /api/journal/positions'],
    ['the drop route', "  const { data } = useSWR('/api/research/what-if?drop=10')", 'route /api/research/what-if'],
    ['the member\'s alerts', "  const { data } = useSWR('/api/watchlist-alerts')", 'route /api/watchlist-alerts'],
    ['the size calculator\'s store', "  const saved = localStorage.getItem('uct.terminal.size')", 'store uct.terminal.size'],
    ['a positions hook', '  const { positions } = useJ2Positions()', 'hook useJ2Positions'],
    ['a hook this file has never seen, of the Journal family', '  const { rows } = useJ2OpenRisk()', 'hook useJ2OpenRisk'],
    ['the member\'s fills', '  const fills = useMyTradeFills("NVDA")', 'hook useMyTradeFills'],
  ])('⛔ the signal is %s', (_name, body, signal) => {
    const problems = withFake(PANEL(body))
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/^FAKE \(A fake panel\)/)
    expect(problems[0]).toContain(`${signal} in src/${FAKE_FILE}`)
  })

  it('⛔ the signal is one step away: a file the panel imports asks for the book', () => {
    const rows = 'pages/terminal/panels/fakeBookRows.js'
    const problems = withFake("import { useRows } from './fakeBookRows'\nexport default function FakeBookPanel() { const rows = useRows(); return <div>{rows.length}</div> }\n", {
      more: { [rows]: "import useSWR from 'swr'\nexport const useRows = () => useSWR('/api/j2/accounts').data || []\n" },
    })
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(`route /api/j2/accounts in src/${rows}`)
  })

  it('⛔ the signal is an import from the Journal in the panel\'s own file', () => {
    const problems = withFake("import Workspace from '../../journal-2-0/components/notebook/TickerResearchWorkspace'\nexport default function FakeBookPanel() { return <Workspace /> }\n")
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(`module pages/journal-2-0/components/notebook/TickerResearchWorkspace.jsx in src/${FAKE_FILE}`)
  })

  it('a panel that reads nothing of the book is not asked about: public data, the member\'s notes, a route named only in a comment', () => {
    expect(withFake(PANEL("  const { data } = useSWR('/api/quote/NVDA')"))).toEqual([])
    expect(withFake(PANEL("  const { data } = useSWR('/api/j2/notes?ticker=NVDA')"))).toEqual([])
    expect(withFake(PANEL("  // not this: useSWR('/api/j2/positions'), useJ2Positions()\n  const { data } = useSWR('/api/quote/NVDA')"))).toEqual([])
    expect(withFake(PANEL("  const { data } = useSWR('/api/research/since?sym=NVDA')"))).toEqual([])
  })

  it('once it is on a list, it passes: private, or not the book with its reason', () => {
    const src = PANEL("  const { data } = useSWR('/api/j2/positions')")
    expect(withFake(src, { privateCodes: [...PRIVATE_PANEL_CODES, 'FAKE'] })).toEqual([])
    expect(withFake(src, { notTheBook: { ...NOT_THE_BOOK, FAKE: 'It only counts the rows and prints the count of tickers, never an amount or a size.' } })).toEqual([])
  })

  it('⛔ the second list is kept honest: no reason, a retired code, a panel that stopped reading the book, a code on both lists', () => {
    const src = PANEL("  const { data } = useSWR('/api/j2/positions')")
    expect(withFake(src, { notTheBook: { ...NOT_THE_BOOK, FAKE: 'fine' } })).toEqual(['FAKE: on NOT_THE_BOOK without a reason. Say why a picture of it shows nothing of the member\'s book'])
    const reason = 'A reason that is long enough to be a reason, for the fixture only.'
    expect(bookCensus({ notTheBook: { ...NOT_THE_BOOK, ZZZZ: reason } }).problems).toEqual(['ZZZZ: on NOT_THE_BOOK and no longer a Terminal function: take it off'])
    expect(bookCensus({ notTheBook: { ...NOT_THE_BOOK, DES: reason } }).problems).toEqual(['DES: on NOT_THE_BOOK, and its panel reads no member-book source any more: take it off'])
    expect(bookCensus({ notTheBook: { ...NOT_THE_BOOK, DROP: reason } }).problems).toEqual(['DROP: on both lists. It is private, or it is not the member\'s book'])
  })

  it('⛔ a page of the member\'s own book embedded as a panel must be private', () => {
    const page = { code: 'JRNL', label: 'The Journal, embedded', group: 'Market', market: { surface: '/journal' } }
    expect(bookCensus({ functions: [...FUNCTIONS, page] }).problems).toEqual([
      "JRNL (The Journal, embedded): it embeds the page /journal, a page of the member's own book. Add 'JRNL' to PRIVATE_PANEL_CODES in components/help/shot/shotMask.js.",
    ])
    expect(bookCensus({ privateCodes: PRIVATE_PANEL_CODES.filter((code) => code !== 'RISK') }).problems.join('\n')).toMatch(/^RISK \(Portfolio risk\): it embeds the page \/portfolio-heat/)
  })

  it('a panel with no source to read is named, never passed over', () => {
    const { problems } = bookCensus({ functions: [...FUNCTIONS, FAKE] })
    expect(problems).toEqual(['FAKE (A fake panel): its panel FakeBook has no source the census can read in pages/terminal/panels.jsx'])
  })
})
