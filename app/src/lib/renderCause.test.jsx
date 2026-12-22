// The render-cause probe (lib/renderCause.js = the app's three call sites; lib/renderCauseProbe.js = the rig's init
// script, never bundled). What these hold:
//   - unarmed, a call site does nothing, and a flag set after boot arms nothing;
//   - the probe is one self-contained function (the rig ships its text) and no source file of the app imports it;
//   - on real React it names why a component rendered: its own state (with the setter call's stack), a store, a
//     context, changed props; and it never lists a component React skipped.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { installRenderCause } from './renderCauseProbe'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')

// ONE probe for the file, installed as the rig does: before react-dom evaluates. vitest's own react-dom was evaluated
// by the setup file, before any hook existed, so the probe tests load a FRESH react-dom (Node's module cache cleared of
// it) that finds the hook and reports to it by itself, exactly as the bundle's does in the rig's browser.
const PROBE = installRenderCause(window)
globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__ = window.__REACT_DEVTOOLS_GLOBAL_HOOK__
const nodeRequire = createRequire(import.meta.url)
for (const k of Object.keys(nodeRequire.cache)) if (/[\\/]node_modules[\\/](react-dom|scheduler)[\\/]/.test(k)) delete nodeRequire.cache[k]
const React = nodeRequire('react')
const { createRoot } = nodeRequire('react-dom/client')
const { flushSync } = nodeRequire('react-dom')

beforeEach(() => { vi.resetModules(); delete window.__uctRenderCause })
afterEach(() => { delete window.__uctRenderCause })

describe('the app side: noteRender', () => {
  it('does nothing on a page the rig did not arm, and a flag set after boot arms nothing', async () => {
    const { noteRender, renderCauseArmed } = await import('./renderCause')
    expect(renderCauseArmed()).toBe(false)
    const late = { render: vi.fn() }
    window.__uctRenderCause = late
    noteRender('StockChartBody', 'NVDA')
    expect(late.render).not.toHaveBeenCalled()
    expect(renderCauseArmed()).toBe(false)
  })

  it('reports each invocation to the sink the rig set before the bundle ran', async () => {
    const sink = { render: vi.fn() }
    window.__uctRenderCause = sink
    const { noteRender, renderCauseArmed } = await import('./renderCause')
    expect(renderCauseArmed()).toBe(true)
    noteRender('ChartPane', 'AAPL')
    expect(sink.render.mock.calls).toEqual([['ChartPane', 'AAPL']])
  })

  it('ignores a flag that is not a sink', async () => {
    window.__uctRenderCause = { on: true }
    const { noteRender, renderCauseArmed } = await import('./renderCause')
    expect(renderCauseArmed()).toBe(false)
    expect(() => noteRender('ChartWidget', 'c1')).not.toThrow()
  })
})

describe('the probe belongs to the rig, never to the app', () => {
  it('is one self-contained function: its text runs alone in an empty realm', () => {
    const win = { performance: { now: () => 5 }, Error }
    vm.runInNewContext(`;(${installRenderCause.toString()})(win)`, { win, Math, Map, WeakMap, WeakSet, Object, String, Function })
    expect(typeof win.__uctRenderCause.take).toBe('function')
    expect(win.__REACT_DEVTOOLS_GLOBAL_HOOK__.supportsFiber).toBe(true)
    win.__uctRenderCause.render('StockChartBody', 'NVDA')
    const got = win.__uctRenderCause.take()
    expect(got.renders).toEqual([[5, 'StockChartBody', 'NVDA']])
    expect(win.__uctRenderCause.take().renders).toEqual([])
  })

  // (not a walk of all of src: thousands of files, over the test timeout on a busy box. A module nothing imports is in
  // no bundle; this holds the files that could plausibly start importing it.)
  it('the app entry, lib/ and the three call sites do not import it', () => {
    const files = [
      join(SRC, 'main.jsx'), join(SRC, 'components', 'StockChart.jsx'), join(SRC, 'components', 'chart', 'pane', 'ChartPane.jsx'),
      join(SRC, 'pages', 'charts', 'widgets', 'ChartWidget.jsx'),
      ...readdirSync(join(SRC, 'lib'), { withFileTypes: true })
        .filter((e) => e.isFile() && /\.(js|jsx)$/.test(e.name) && !/\.test\.jsx?$/.test(e.name) && e.name !== 'renderCauseProbe.js')
        .map((e) => join(SRC, 'lib', e.name)),
    ]
    expect(files.length).toBeGreaterThan(20)
    const hits = files.filter((p) => /(from|import)\s*\(?\s*['"][^'"]*renderCauseProbe/.test(readFileSync(p, 'utf8')))
    expect(hits).toEqual([])
    // the call sites DO import the app's side: the pattern above can match an import
    expect(/(from|import)\s*\(?\s*['"][^'"]*renderCause['"]/.test(readFileSync(files[1], 'utf8'))).toBe(true)
  })
})

describe('the probe on real React', () => {
  // a stack by its row: each take carries the rows recorded since the one before (`sBase` = the first row's number)
  const stackOf = (takes, id) => { for (const t of takes) if (id >= t.sBase && id < t.sBase + t.s.length) return t.s[id - t.sBase]; return undefined }
  async function boot() {
    window.__uctRenderCause = PROBE
    PROBE.start(); PROBE.take()
    const { noteRender } = await import('./renderCause')
    const mk = () => { const el = document.createElement('div'); return { el, root: createRoot(el), sync: flushSync } }
    return { RC: PROBE, React, mk, noteRender }
  }

  it('names a state write by its setter call, changed props, and skips what React skipped', async () => {
    const { RC, React, mk, noteRender } = await boot()
    expect(RC.renderers).toBe(1)
    let bump = null
    function Child({ label, onPick }) { noteRender('Child', label); return React.createElement('span', { onClick: onPick }, label) }
    function Parent() {
      const ref = React.useRef(0)
      const [n, setN] = React.useState(0)
      ref.current++
      bump = setN
      return React.createElement(Child, { label: 'n' + n, onPick: () => {}, fixed: 7 })
    }
    // Bystander is cloned when its sibling updates (React clones a parent's children together) and its flags reset; its
    // own child Inner is never touched again: a stale fiber that still carries its mount's flags
    function Inner() { return React.createElement('i', null, 'still') }
    function Bystander() { return React.createElement(Inner) }
    function App() { return React.createElement('div', null, React.createElement(Parent), React.createElement(Bystander)) }
    const { el, root, sync } = mk()
    sync(() => root.render(React.createElement(App)))
    const mount = RC.take()
    expect(RC.patched).toBeGreaterThan(0)   // React's hook dispatchers, wrapped as each was first used
    const names = new Map(mount.y.map((y, i) => [y.n, i + mount.yBase]))
    expect([...names.keys()]).toEqual(expect.arrayContaining(['App', 'Parent', 'Child', 'Bystander', 'Inner']))
    expect(mount.commits.at(-1).c.every(([, why]) => why === 'mount')).toBe(true)
    expect(mount.renders).toEqual([[expect.any(Number), 'Child', 'n0']])

    function pressHandlerInTheTest() { bump(1) }
    sync(pressHandlerInTheTest)
    const got = RC.take()
    expect(el.textContent).toBe('n1still')
    expect(got.commits).toHaveLength(1)
    const rows = got.commits[0].c.map(([tid, why, n]) => [[...names].find(([, i]) => i === tid)?.[0], why, n])
    // Parent: its state hook 1 (hook 0 is the ref); Child: the two props that moved, not `fixed`; App, Bystander and the
    // subtree React never entered (Inner): absent
    expect(rows).toEqual(expect.arrayContaining([['Parent', 'st:1', 1], ['Child', 'props:label,onPick', 1]]))
    expect(rows).toHaveLength(2)
    // the setter call is tied to the component and hook it re-rendered, and its stack names the caller
    expect(got.calls).toHaveLength(1)
    expect(got.calls[0].o).toEqual([names.get('Parent'), 1, 1, got.commits[0].t])
    expect(stackOf([mount, got], got.calls[0].s)).toContain('pressHandlerInTheTest')
    expect(got.renders).toEqual([[expect.any(Number), 'Child', 'n1']])
    sync(() => root.unmount())
  })

  it('names a store notification and a context change', async () => {
    const { RC, React, mk } = await boot()
    let value = 1
    const subs = new Set()
    const store = { subscribe: (cb) => { subs.add(cb); return () => subs.delete(cb) }, get: () => value }
    function publishFromTheTest(v) { value = v; for (const cb of [...subs]) cb() }
    const Ctx = React.createContext('a')
    let setTheme = null
    function Reader() { const v = React.useSyncExternalStore(store.subscribe, store.get); return React.createElement('b', null, v) }
    // (a declaration, looked up by its own name: a named function EXPRESSION under a same-named const can be renamed by the transform)
    function ThemedBody() { return React.createElement('u', null, React.useContext(Ctx)) }
    const Themed = React.memo(ThemedBody)
    function Shell() {
      const [theme, set] = React.useState('a')
      setTheme = set
      return React.createElement(Ctx.Provider, { value: theme }, React.createElement(Reader), React.createElement(Themed))
    }
    const { el, root, sync } = mk()
    sync(() => root.render(React.createElement(Shell)))
    const mount = RC.take()
    const idOf = (n) => mount.y.findIndex((y) => y.n === n) + mount.yBase

    sync(() => publishFromTheTest(2))
    const a = RC.take()
    expect(el.textContent).toBe('2a')
    expect(a.fires).toHaveLength(1)
    expect(stackOf([mount, a], a.fires[0][2])).toContain('publishFromTheTest')
    const reader = a.commits.flatMap((c) => c.c).filter(([tid]) => tid === idOf('Reader'))
    expect(reader).toHaveLength(1)
    expect(reader[0][1]).toMatch(/^ses:0@\d+$/)
    expect(a.commits.flatMap((c) => c.c).some(([tid]) => tid === idOf('ThemedBody') || tid === idOf('Shell'))).toBe(false)

    sync(() => setTheme('b'))
    const b = RC.take()
    expect(el.textContent).toBe('2b')
    const rows = b.commits.flatMap((c) => c.c)
    expect(rows.find(([tid]) => tid === idOf('ThemedBody'))[1]).toMatch(/^ctx:\d+$/)
    expect(rows.find(([tid]) => tid === idOf('Shell'))[1]).toBe('st:0')
    // the provider whose value moved is named by the component that rendered it
    expect(b.commits.flatMap((c) => c.pv)).toEqual([[expect.any(Number), idOf('Shell')]])
    sync(() => root.unmount())
  })

  it('records nothing while stopped', async () => {
    const { RC, React, mk } = await boot()
    let bump = null
    function One() { const [n, setN] = React.useState(0); bump = setN; return React.createElement('p', null, n) }
    const { root, sync } = mk()
    sync(() => root.render(React.createElement(One)))
    RC.take()
    RC.stop()
    sync(() => bump(1))
    RC.render('StockChartBody', 'X')
    const got = RC.take()
    expect([got.commits, got.calls, got.renders, got.fires]).toEqual([[], [], [], []])
    sync(() => root.unmount())
  })
})
