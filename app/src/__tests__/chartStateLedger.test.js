// app/src/__tests__/chartStateLedger.test.js
//
// A NEW STATE UNDER THE CHART PANE IS FILED, OR THIS FAILS (testing/chartStateLedger.js says why and what to ask).
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { CHART_STATE, KINDS, OUTSIDE, WHOLE_FILES } from '../testing/chartStateLedger'

const SRC = resolve(process.cwd(), 'src')
const START = 'components/chart/pane/ChartPane.jsx'
const read = (f) => readFileSync(join(SRC, f), 'utf8')
const isFile = (p) => existsSync(p) && statSync(p).isFile()
const slash = (p) => p.split('\\').join('/')

/** Comments out, strings kept: a state quoted in a comment is none. */
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/([^:'"`\\])\/\/ .*$/gm, '$1')

function resolveImport(from, rel) {
  const base = join(SRC, dirname(from), rel)
  for (const e of ['', '.jsx', '.js', '/index.jsx', '/index.js']) if (isFile(base + e)) return slash(relative(SRC, base + e))
  return null
}
/** Every source file the pane reaches, static and lazy imports alike. */
export function reachedFrom(start, readFile = read, resolveOne = resolveImport) {
  const seen = new Set([start])
  const queue = [start]
  while (queue.length) {
    const f = queue.shift()
    if (OUTSIDE.some((d) => f.startsWith(d))) continue
    for (const m of readFile(f).matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"](\.[^'"]+)['"]/g)) {
      const t = resolveOne(f, m[1])
      if (t && /\.jsx?$/.test(t) && !/\.test\./.test(t) && !seen.has(t)) { seen.add(t); queue.push(t) }
    }
  }
  return [...seen].filter((f) => !OUTSIDE.some((d) => f.startsWith(d))).sort()
}
/** The states a source declares: [[name, hook]]. `const [, bump] =` is named by its setter; anything not read is '?'. */
export function statesIn(source) {
  const s = code(source)
  const out = [...s.matchAll(/(?:const|let)\s+(?:\[\s*([\w$]*)\s*(?:,\s*([\w$]+)\s*)?,?\s*\]|([\w$]+))\s*=\s*(?:React\.)?(useState|useWidgetChoice|useReducer)\s*\(/g)]
    .map((m) => [m[1] || m[2] || m[3], m[4]])
  const calls = [...s.matchAll(/(?<!function )\b(?:useState|useWidgetChoice|useReducer)\s*\(/g)].length
  for (let i = out.length; i < calls; i++) out.push(['?', '?'])
  return out
}
const whole = (f) => WHOLE_FILES.find(([p]) => (p.endsWith('/') ? f.startsWith(p) : f === p))
const filed = (f) => CHART_STATE[f] || null
const FILES = reachedFrom(START).filter((f) => f !== 'components/chart/widgetChoices.js')

describe('every state under the chart pane is filed', () => {
  it('L1: the walk reaches the pane\'s parts, lazy ones too', () => {
    for (const f of ['components/StockChart.jsx', 'components/chart/ChartToolbar.jsx', 'components/chart/chartIq/ChartIqPlanCard.jsx',
      'components/chart/builder/studio/IndicatorStudio.jsx', 'components/chart/UctIntelligencePanel.jsx']) expect(FILES).toContain(f)
    expect(FILES.length).toBeGreaterThan(300)
  })

  it('L2: no state is missing from the list, and none on it is gone', () => {
    const wrong = []
    for (const f of FILES) {
      const names = statesIn(read(f)).map(([n]) => n).sort()
      if (!filed(f)) {
        if (names.length && !whole(f)) wrong.push(`${f}: not filed (${names.join(', ')})`)
        continue
      }
      const want = filed(f).map(([n]) => n).sort()
      for (const n of new Set([...names, ...want])) {
        const has = names.filter((x) => x === n).length
        const on = want.filter((x) => x === n).length
        if (has !== on) wrong.push(`${f}: ${n} is in the file ${has} time(s), on the list ${on}`)
      }
    }
    for (const f of Object.keys(CHART_STATE)) if (!FILES.includes(f)) wrong.push(`${f}: filed, but the pane does not reach it`)
    expect(wrong, 'File it in src/testing/chartStateLedger.js; a member\'s choice is useWidgetChoice (components/chart/widgetChoices.js)').toEqual([])
  })

  it('L3: a `choice` is shared by the hook that shares it, and nothing else uses that hook', () => {
    const wrong = []
    for (const f of FILES) {
      const hook = statesIn(read(f)).filter(([, h]) => h === 'useWidgetChoice').map(([n]) => n).sort()
      const listed = (filed(f) || []).filter(([, k]) => k === 'choice').map(([n]) => n).sort()
      if (hook.join() !== listed.join()) wrong.push(`${f}: shared ${hook.join(', ') || 'none'}; filed as a choice ${listed.join(', ') || 'none'}`)
    }
    expect(wrong).toEqual([])
  })

  it('L4: a name is one choice: no two states share one by accident', () => {
    const names = FILES.flatMap((f) => [...code(read(f)).matchAll(/useWidgetChoice\(\s*(['"`][^'"`$]+)/g)].map((m) => m[1].slice(1)))
    expect(names.length).toBeGreaterThan(20)
    expect(new Set(names).size).toBe(names.length)
  })

  it('L5: `held` and `ticker` states of the chart are named where the swap reads them', () => {
    const sc = code(read('components/StockChart.jsx'))
    const held = /useLayerOpen\(!!\(([^)]*)\)\)/.exec(sc)?.[1].split('||').map((x) => x.trim()).sort()
    expect(held).toEqual(CHART_STATE['components/StockChart.jsx'].filter(([, k]) => k === 'held').map(([n]) => n).sort())
    const hand = /useLayerHand\(!!\(([^)]*)\)/.exec(sc)?.[1].split('||').map((x) => x.trim())
    // pinePick arms itself again on every ticker while its script waits: there is nothing to put down
    expect([...hand, 'pinePick'].sort()).toEqual(CHART_STATE['components/StockChart.jsx'].filter(([, k]) => k === 'ticker').map(([n]) => n).sort())
    expect(code(read('components/chart/pane/ChartPane.jsx'))).toMatch(/useLayerOpen\(studioOpen\)/)
    // ⛔ who may hold a widget on its layer at all: the docked studio, the date box and the help, and a note not yet sent
    const holders = FILES.filter((f) => /\buseLayerOpen\(/.test(code(read(f)))).sort()
    expect(holders).toEqual(['components/StockChart.jsx', 'components/chart/chartIq/ChartIqPanel.jsx', 'components/chart/pane/ChartPane.jsx'])
    expect(code(read('components/chart/chartIq/ChartIqPanel.jsx'))).toMatch(/useLayerOpen\([^\n]*note\.trim\(\)/)
  })

  it('L6: the kinds are the ones the file explains', () => {
    for (const rows of Object.values(CHART_STATE)) for (const [n, k] of rows) expect(KINDS, n).toContain(k)
    for (const [f, k] of WHOLE_FILES) expect(KINDS, f).toContain(k)
  })

  it('L8: every chart that is drawn twice hands both layers one store', () => {
    const twice = readdirSync(SRC, { recursive: true }).map((f) => slash(String(f)))
      .filter((f) => /\.jsx?$/.test(f) && !/\.test\.jsx?$/.test(f) && f !== 'components/chart/useDoubleBuffer.js' && /\buseDoubleBuffer\(/.test(code(read(f)))).sort()
    expect(twice, 'NON-VACUITY: the /charts widget, and the one-chart screens (Terminal, Research, Review charts)')
      .toEqual(expect.arrayContaining(['components/chart/useSoloLayers.jsx', 'pages/charts/widgets/ChartWidget.jsx']))
    const without = twice.filter((f) => { const s = code(read(f)); return !/useDoubleBuffer\(\{[^]*?\bchoices,[^]*?\}\)/.test(s) || !s.includes('<LayerChoicesContext.Provider value={choices.layers[i]}>') })
    expect(without, "createWidgetChoices() to useDoubleBuffer({ choices }) and to each layer's LayerChoicesContext, or a switch is back on every second ticker").toEqual([])
  })

  it('L7: the reader sees what it must: a plain state, a nameless one, a holder, one in a comment, one it cannot name', () => {
    expect(statesIn('const [a, setA] = useState(0)\nconst [, bump] = useState(0)\nconst h = useState(make)[0]\n// const [b] = useState(1)\n/* useState(2) */')
      .map(([n]) => n)).toEqual(['a', 'bump', 'h'])
    expect(statesIn("const [a, setA] = useWidgetChoice('x', 1)")).toEqual([['a', 'useWidgetChoice']])
    expect(statesIn('const { x } = useState(1)').map(([n]) => n)).toEqual(['?'])
  })
})
