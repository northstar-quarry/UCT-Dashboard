// EVERY CHART DRAWS THE MEMBER'S MAIN CHART (owner 2026-12-19: "every chart location should have the same visual in the
// header and all the settings and indicators as the user has in the main chart widget").
//
// ⛔ WHY THIS RAIL EXISTS. The 12-19 sweep listed its surfaces BY HAND and missed the Notebook: `/chart`, `/mtf`,
// `/compare`, `/vs`, the trade canvas cards and Replay kept drawing a stamped copy (or the site theme's colours), and the
// owner found it. A typed list agrees with today's tree until the next surface lands. So this one is DERIVED: it reads
// every shipped module, finds every chart mount, and each must either follow the main chart or be named below with why.
//
// "Follows" is read from the element itself, not from the file:
//   * <ChartPane stored={null}> with no onStore (ChartPane then resolves the main chart itself), or
//   * a prop or spread on the element that comes from useOwnChartLook / useFollowMainChart / useChartSurfaceSettings
//     (directly, or through a const derived from their result).
// A raw `createChart(` (a chart drawn without StockChart) follows when its component calls one of the same hooks.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'

const SRC = path.join(process.cwd(), 'src')
const HOOKS = new Set(['useOwnChartLook', 'useFollowMainChart', 'useChartSurfaceSettings'])
const CHARTS = ['components/StockChart.jsx', 'components/chart/pane/ChartPane.jsx',
  'components/chart/pane/StableStockChart.jsx', 'components/chart/pane/ReadyChartPane.jsx', 'pages/charts/widgets/ChartWidget.jsx']

// Charts that do NOT follow the main chart, each on purpose. A new entry needs a reason a member would accept.
const ON_PURPOSE = {
  // the machinery itself
  'components/StockChart.jsx': 'the chart engine: it draws what its host hands it',
  // handed the main chart by their own host
  'pages/charts/widgets/ChartWidget.jsx': 'the /charts widget: it IS the main chart, or a hosted one whose host runs useFollowMainChart (screener, breadth drill)',
  'pages/charts/grid/CellChartLayers.jsx': 'the chart its host GridChartCell draws (useChartSurfaceSettings), handed over whole and drawn in two layers',
  'pages/charts/mobile/MobileChartsApp.jsx': 'the phone draws and writes the main chart widget itself (chartWidgetIndex, locateOwnChartSettings)',
  'pages/breadth/drill/scan/ScanGrid.jsx': 'its settings prop is the drill\'s followed main chart; an edit on a card lasts the session (owner 2026-12-20)',
  'pages/journal-2-0/components/notebook/ReplayChart.jsx': 'handed the main chart by its host BarReplay (useChartSurfaceSettings: one reader for the chart and the steps)',
  'pages/study/ui/StudyChart.jsx': 'the main chart through ChartPane\'s own default, plus the lesson\'s session-only gates',
  // a deliberately different picture
  'components/chart/builder/editor/PreviewPane.jsx': 'a draft indicator alone on the member\'s canvas and candles: their other indicators would hide it',
  'components/chart/picture/PicturePreview.jsx': 'the template read from the member\'s picture, shown before they save it: their own settings would be the wrong chart',
  'components/chart/builder/memberPane/MemberPane.jsx': 'a draft script alone on the member\'s canvas and candles, as PreviewPane',
  'components/tiles/UCT20Performance.jsx': 'a performance line, not a price chart',
  'pages/ChartRender.jsx': 'the headless renderer behind Discord images: the caller\'s settings, no signed-in member',
  // not a member surface
  'econHarness/econHarness.js': 'development harness',
  'lab/StudyChart.jsx': 'lab page',
  'pages/admin/GoldReview.jsx': 'admin review tool',
  'pages/admin/PatternReview.jsx': 'admin review tool',
  'pages/admin/RarePreview.jsx': 'admin review tool',
  'pages/admin/StudyGallery.jsx': 'admin review tool',
  'pages/admin/StudyReview.jsx': 'admin review tool',
  'pages/OptionsFlow_admin.jsx': 'partner-owned standalone copy that nothing imports (screener/reachable.test.js)',
}

const rel = (abs) => path.relative(SRC, abs).split(path.sep).join('/')
const parse = (src) => Parser.extend(jsx()).parse(src, { ecmaVersion: 'latest', sourceType: 'module', locations: true })
function walk(node, visit) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) { for (const n of node) walk(n, visit); return }
  if (typeof node.type === 'string') visit(node)
  for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v, visit)
}
function shipped(dir = SRC, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (!['node_modules', 'testing', '__tests__', '__fixtures__'].includes(e.name)) shipped(p, acc) }
    else if (/\.jsx?$/.test(e.name) && !/\.(test|spec)\.jsx?$/.test(e.name)) acc.push(p)
  }
  return acc
}

/** Local names that are one of the chart components: static imports and lazy(() => import(...)) of any wrapper name. */
function chartNames(ast, file) {
  const isChart = (spec) => {
    if (typeof spec !== 'string') return false
    if (!file) return CHARTS.some((c) => c.endsWith(`/${spec.split('/').pop().replace(/\.jsx?$/, '')}.jsx`))
    if (!spec.startsWith('.')) return false
    const base = rel(path.resolve(path.dirname(file), spec)).replace(/\.jsx?$/, '')
    return CHARTS.includes(`${base}.jsx`)
  }
  const names = new Map()
  for (const st of ast.body) {
    if (st.type !== 'ImportDeclaration' || !isChart(st.source.value)) continue
    for (const s of st.specifiers) if (s.type === 'ImportDefaultSpecifier') names.set(s.local.name, st.source.value)
  }
  walk(ast, (n) => {
    if (n.type !== 'VariableDeclarator' || n.id.type !== 'Identifier' || n.init?.type !== 'CallExpression') return
    walk(n.init, (x) => { if (x.type === 'ImportExpression' && isChart(x.source?.value)) names.set(n.id.name, x.source.value) })
  })
  // A local shim that only passes its props on (OptionsFlow's Suspense wrapper) is the chart too: its callers are read.
  walk(ast, (fn) => {
    if (fn.type !== 'FunctionDeclaration' || fn.params[0]?.type !== 'Identifier') return
    walk(fn.body, (n) => {
      if (n.type === 'JSXOpeningElement' && names.has(n.name?.name) && passesOn(n, fn.params[0].name)) {
        names.set(fn.id.name, 'shim'); n.isShim = true
      }
    })
  })
  return names
}
const passesOn = (el, param) => el.attributes.some((a) => a.type === 'JSXSpreadAttribute' && a.argument.type === 'Identifier' && a.argument.name === param)

const bound = (id, out = []) => {
  if (!id) return out
  if (id.type === 'Identifier') out.push(id.name)
  else if (id.type === 'ObjectPattern') for (const p of id.properties) bound(p.type === 'RestElement' ? p.argument : p.value, out)
  else if (id.type === 'ArrayPattern') for (const e of id.elements) bound(e, out)
  else if (id.type === 'AssignmentPattern') bound(id.left, out)
  return out
}
const reads = (node, names) => {
  let hit = false
  walk(node, (n) => { if ((n.type === 'Identifier' || n.type === 'JSXIdentifier') && names.has(n.name)) hit = true })
  return hit
}

/** Names holding the main chart's look: a hook's result, and every const derived from one. */
function mainChartNames(ast) {
  const decls = []
  walk(ast, (n) => { if (n.type === 'VariableDeclarator' && n.init) decls.push(n) })
  const names = new Set()
  for (const d of decls) if (d.init.type === 'CallExpression' && HOOKS.has(d.init.callee?.name)) bound(d.id).forEach((x) => names.add(x))
  for (let grew = true; grew;) {
    grew = false
    for (const d of decls) {
      if (/Function/.test(d.init.type) || !reads(d.init, names)) continue
      for (const x of bound(d.id)) if (!names.has(x)) { names.add(x); grew = true }
    }
  }
  return names
}

const LOOK_PROPS = new Set(['stored', 'settingsOverride', 'opts', 'widget'])
function mounts(src, file = null) {
  const ast = parse(src)
  const charts = chartNames(ast, file)
  const main = mainChartNames(ast)
  const out = []
  walk(ast, (n) => {
    if (n.type === 'JSXOpeningElement' && !n.isShim && charts.has(n.name?.name)) {
      const attr = (k) => n.attributes.find((a) => a.type === 'JSXAttribute' && a.name?.name === k)
      const stored = attr('stored')?.value?.expression
      const ownPane = stored?.type === 'Literal' && stored.value === null && !attr('onStore')
      const handed = n.attributes.some((a) => (a.type === 'JSXSpreadAttribute' ? reads(a.argument, main)
        : LOOK_PROPS.has(a.name?.name) && reads(a.value, main)))
      out.push({ line: n.loc.start.line, name: n.name.name, follows: ownPane || handed })
    }
    if (n.type === 'CallExpression' && (n.callee?.name === 'createChart' || n.callee?.property?.name === 'createChart')) {
      out.push({ line: n.loc.start.line, name: 'createChart(', follows: main.size > 0 })
    }
  })
  return out
}

const found = []
const unread = []
for (const f of shipped()) {
  const src = fs.readFileSync(f, 'utf8')
  if (!/StockChart|ChartPane|ChartWidget|createChart\(/.test(src)) continue
  try { for (const m of mounts(src, f)) found.push({ file: rel(f), ...m }) } catch (e) { unread.push(`${rel(f)}: ${e.message}`) }
}

describe('every chart draws the member\'s main chart', () => {
  it('reads every module that names a chart (one it cannot parse would pass by being skipped)', () => {
    expect(unread).toEqual([])
  })

  it('CONTROL: the scan sees the surfaces the hand-made list had, and the ones it missed', () => {
    const files = new Set(found.map((m) => m.file))
    for (const f of ['components/TickerPopup.jsx', 'pages/charts/grid/GridChartCell.jsx', 'pages/research/tabs/TechnicalTab.jsx',
      'pages/journal-2-0/components/notebook/BoardCard.jsx', 'pages/journal-2-0/components/notebook/ChartEmbed.jsx',
      'pages/journal-2-0/components/notebook/ReplayChart.jsx']) expect(files).toContain(f)
  })

  it('CONTROL: the check can fail (the exact shape the Notebook had), and passes the shapes that follow', () => {
    const imp = "import ChartPane from './ChartPane'\nimport StockChart from './StockChart'\n"
    const one = (body) => mounts(`${imp}function X({ params, onStore }) { ${body} }`)[0].follows
    expect(one('return <ChartPane stored={params.settings || null} onStore={onStore} />')).toBe(false)
    expect(one('return <ChartPane />')).toBe(false)
    expect(one('return <StockChart sym="A" />')).toBe(false)
    expect(one('const own = useOwnChartLook(); return <StockChart sym="A" />')).toBe(false)   // called, never handed over
    expect(mounts(`${imp}function Shim(props) { return <ChartPane {...props} /> }\nfunction X() { return <Shim sym="A" /> }`))
      .toEqual([expect.objectContaining({ name: 'Shim', follows: false })])
    expect(one('return <ChartPane stored={null} />')).toBe(true)
    expect(one('const own = useOwnChartLook(); return <StockChart {...own.look} />')).toBe(true)
    expect(one('const { ownChartSource } = useChartSurfaceSettings(); const s = ownChartSource || null; return <ChartPane stored={s} onStore={onStore} />')).toBe(true)
  })

  it('every chart follows the main chart, or is named above with a reason', () => {
    const off = found.filter((m) => !m.follows && !ON_PURPOSE[m.file]).map((m) => `${m.file}:${m.line} <${m.name}>`)
    expect(off).toEqual([])
  })

  it('no stale reason: a named file still has a chart that does not follow', () => {
    const stale = Object.keys(ON_PURPOSE).filter((f) => !found.some((m) => m.file === f && !m.follows))
    expect(stale).toEqual([])
  })
})
