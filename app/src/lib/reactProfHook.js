// ⭐ (2026-11-30, the 40 ms flip program) WHICH COMPONENTS RENDER ON A FLIP, AND WHY. A measuring instrument, built only
// when VITE_REACT_PROFILING=1 (vite.config.js then aliases react-dom/client to react-dom/profiling and keeps function
// names); every other build gets an empty module (the whole body sits behind the build constant and is dropped).
//
// HOW: a minimal stand-in for the React DevTools global hook (lib/reactProfHookScript.js), which vite.config.js puts in
// index.html's <head> as a classic script, so it exists BEFORE react-dom evaluates (the entry chunk's static imports,
// vendor-react among them, evaluate before any module body of the entry, so this module could not install it in time).
// React hands every commit's root to the stand-in, which forwards it to `__uctReactProf.onCommit` (set here). The
// profiling build stamps every fiber it begins with `actualStartTime` and every fiber it renders with `selfBaseDuration`,
// so one walk of the committed tree names each component that RAN this commit, its own render time, and why it ran:
//   mount            first render
//   props:a,b        these props changed identity (the parent passed new values)
//   props=           the parent re-rendered it with shallow-EQUAL props: a memo() would have skipped it
//   hook:3,7         these hooks' values changed (its own state / store subscription)
//   ctx:Name         a context it reads changed value
// A subtree that did not begin work this commit is skipped whole (its fibers keep an older actualStartTime).
//
// RUNTIME FLAG: nothing is recorded until `window.__uctReactProf.start()` (or localStorage `uct.reactProf` = '1' at
// boot). `take()` returns and clears { commits, bounds }: commits = [{ t, ms, upd, c: [[name, selfMs, why, n]] }]
// on the page clock (performance.now() at commit), bounds = <Profiler> onRender rows (lib/ReactProfBoundary.jsx).

import { sameStructure } from '../components/chart/pane/samePaneProps'

const FLAG = import.meta.env.VITE_REACT_PROFILING === '1'

const MAX_COMMITS = 4000
const COMPONENT_TAGS = new Set([0, 1, 11, 14, 15])   // function, class, forwardRef, memo, simple memo

export function fiberName(f) {
  const t = f && f.type
  if (!t) return '?'
  if (typeof t === 'function') return t.displayName || t.name || 'anon'
  if (typeof t === 'object') {
    if (t.displayName) return t.displayName
    if (t.render) return t.render.displayName || t.render.name || 'forwardRef'
    if (t.type) return typeof t.type === 'function' ? (t.type.displayName || t.type.name || 'memo') : 'memo'
  }
  return String(t)
}

/** A short name for a hook's new value, so a row says WHICH hook moved: `=AAPL`, `=12`, `=true`, `=fn`, `=[3]`, `={a,b}`. */
export function preview(v) {
  if (v === null || v === undefined) return `=${v}`
  const t = typeof v
  if (t === 'string') return `=${v.slice(0, 12)}`
  if (t === 'number' || t === 'boolean') return `=${v}`
  if (t === 'function') return '=fn'
  if (Array.isArray(v)) return v.length === 2 && Array.isArray(v[1]) ? `=memo${preview(v[0])}` : `=[${v.length}]`
  if (t === 'object') {
    if ('current' in v && Object.keys(v).length === 1) return '=ref'
    const k = Object.keys(v)
    return `={${k.slice(0, 3).join(',')}${k.length > 3 ? ',…' : ''}}`
  }
  return `=${t}`
}

/** Props whose changed keys are named one level down (fiberWhy). */
export const NESTED_PROPS = new Set(['stockChartProps', 'slots', 'overlay', 'chartProps'])

const isEffect = (s) => s && typeof s === 'object' && 'tag' in s && 'create' in s && 'deps' in s

/** Why `f` (rendered this commit) ran, from its committed alternate. */
export function fiberWhy(f) {
  const a = f.alternate
  if (!a) return 'mount'
  const out = []
  const p = f.memoizedProps, q = a.memoizedProps
  if (p !== q && p && q && typeof p === 'object') {
    const keys = []
    for (const k of Object.keys(p)) {
      if (k !== 'children' ? Object.is(p[k], q[k]) : p[k] === q[k]) continue
      // (2026-11-30) one level into the bag props a pane passes on whole (ChartPane stockChartProps / slots): WHICH of
      // their keys moved, `stockChartProps{onX,~y}` (`~`: a new value of equal structure); `{=}` = a new bag, every key the same
      const pv = p[k], qv = q[k]
      if (NESTED_PROPS.has(k) && pv && qv && typeof pv === 'object' && typeof qv === 'object' && !Array.isArray(pv)) {
        const sub = []
        // a key whose new value is STRUCTURALLY equal (samePaneProps: a fresh literal or JSX drawing the same) is marked
        // `~key`; a plain name is a value that differs in substance (what makes a memo'd pane render)
        for (const j of Object.keys(pv)) if (!Object.is(pv[j], qv[j])) sub.push(sameStructure(pv[j], qv[j], 1) ? '~' + j : j)
        for (const j of Object.keys(qv)) if (!(j in pv)) sub.push(j)
        keys.push(`${k}{${sub.length ? sub.slice(0, 8).join(',') : '='}}`)
      } else keys.push(k)
    }
    for (const k of Object.keys(q)) if (!(k in p)) keys.push(k)
    out.push(keys.length ? 'props:' + keys.slice(0, 8).join(',') : 'props=')
  }
  if (f.tag === 1) {
    if (f.memoizedState !== a.memoizedState) out.push('state')
  } else {
    let h = f.memoizedState, g = a.memoizedState, i = 0
    const hk = []
    while (h && g && i < 2000) {
      const hv = h.memoizedState, gv = g.memoizedState
      if (!isEffect(hv) && !Object.is(hv, gv)) {
        // useMemo / useCallback keep [value, deps]: changed only when the value moved
        if (!(Array.isArray(hv) && Array.isArray(gv) && hv.length === 2 && gv.length === 2 && Object.is(hv[0], gv[0]))) hk.push(`${i}${preview(hv)}`)
      }
      h = h.next; g = g.next; i++
    }
    if (hk.length) out.push('hook:' + hk.slice(0, 6).join(','))
  }
  let d = f.dependencies && f.dependencies.firstContext, e = a.dependencies && a.dependencies.firstContext
  const cx = []
  while (d && e) {
    if (!Object.is(d.memoizedValue, e.memoizedValue)) cx.push((d.context && d.context.displayName) || '?')
    d = d.next; e = e.next
  }
  if (cx.length) out.push('ctx:' + cx.slice(0, 4).join(','))
  return out.length ? out.join(' ') : 'other'
}

/** Every component that rendered in the commit whose HostRoot fiber is `rootFiber`: [[name, selfMs, why]]. */
export function renderedComponents(rootFiber) {
  const t0 = rootFiber.actualStartTime
  const rows = []
  const stack = [rootFiber.child]
  while (stack.length) {
    let f = stack.pop()
    while (f) {
      // a fiber whose subtree did not begin work this commit is skipped whole
      if (f.actualStartTime >= t0 && f.actualStartTime >= 0) {
        if (COMPONENT_TAGS.has(f.tag) && (f.flags & 1)) rows.push([fiberName(f), Math.round(f.selfBaseDuration * 100) / 100, fiberWhy(f)])
        if (f.child) stack.push(f.child)
      }
      f = f.sibling
    }
  }
  return rows
}

export function recordCommit(P, root) {
  if (!P.on) return
  if (P.commits.length >= MAX_COMMITS) { P.dropped++; return }
  try {
    const cur = root.current
    const rows = renderedComponents(cur)
    // aggregate by name+why: a list of 600 identical rows is one line with n=600
    const by = new Map()
    for (const [n, ms, why] of rows) {
      const k = n + '\u0000' + why
      const r = by.get(k)
      if (r) { r[1] += ms; r[3]++ } else by.set(k, [n, ms, why, 1])
    }
    const c = [...by.values()].map((r) => [r[0], Math.round(r[1] * 100) / 100, r[2], r[3]]).sort((x, y) => y[1] - x[1])
    const upd = root.memoizedUpdaters ? [...root.memoizedUpdaters].slice(0, 8).map(fiberName) : []
    P.commits.push({ t: Math.round(performance.now() * 10) / 10, ms: Math.round(cur.actualDuration * 100) / 100, upd, c })
  } catch (e) { P.commits.push({ t: Math.round(performance.now()), err: String(e && e.message || e).slice(0, 120) }) }
}

if (FLAG && typeof window !== 'undefined') {
  const P = (window.__uctReactProf = window.__uctReactProf || { on: false, commits: [], bounds: [], dropped: 0 })
  try { if (window.localStorage.getItem('uct.reactProf') === '1') P.on = true } catch { /* storage off */ }
  P.start = () => { P.on = true; P.commits = []; P.bounds = []; P.dropped = 0; return true }
  P.stop = () => { P.on = false; return true }
  P.take = () => { const o = { commits: P.commits, bounds: P.bounds, dropped: P.dropped }; P.commits = []; P.bounds = []; P.dropped = 0; return o }
  P.onCommit = (root) => recordCommit(P, root)
  // how many renderers the hook stand-in saw inject: 0 = react-dom evaluated before it and nothing will record
  const H = window.__REACT_DEVTOOLS_GLOBAL_HOOK__
  P.renderers = H && H.renderers ? H.renderers.size : 0
}
