// ⭐ (2026-12-22, one pass per press) WHY DID THE CHART RENDER AGAIN? The rig's render-cause probe.
//
// A chart switch that runs three React passes before its paint pays for the chart body three times (the body is one
// function with 867 hook calls). CPU profiles show THAT a pass ran, and samples of what was on the stack; they cannot
// say which state write, which changed prop or which store started it. This names it, on the PRODUCTION build.
//
// ⛔ NOT PART OF THE APP. It lives outside app/src (every module under app/src must be reachable from an entry:
// components/screener/reachable.test.js) and nothing of the app imports it (src/lib/renderCause.test.jsx holds that for
// the entry, lib/ and the three call sites), so no bundle carries it. The rig turns `installRenderCause` into text and hands it to the browser as an init script, which runs before
// the bundle:
//     Page.addScriptToEvaluateOnNewDocument({ source: `;(${installRenderCause.toString()})(window)` })
// It is ONE self-contained function for that reason: no imports, no module scope, no `import.meta`.
//
// HOW (all of it only on a page the rig armed):
//   1. It installs a minimal React DevTools global hook before react-dom evaluates. React (production too) then hands
//      every commit's root to `onCommitFiberRoot`, and its hook dispatcher holder to `inject`.
//   2. Each commit, it walks only the fibers React worked on (a fiber whose child pointer is its alternate's was
//      skipped whole) and records each component that RENDERED and why:
//        mount | props:a,b (these props changed identity) | props= (re-rendered by its parent with equal props) |
//        st:12 (its own state hook 12 changed) | ses:40@7 (its store hook 40 changed; 7 = the getSnapshot's row in
//        `types`) | ctx:3 (a context it reads changed; `pv` names the component that provided the new value)
//   3. It wraps the dispatcher's `useState` / `useReducer` so a setter CALL records its stack, and a commit that finds
//      the setter's hook on a fiber it rendered ties the call to that component and hook (`calls[i].o`). The stack is
//      the cause by name: the call site, and the phase it ran in (a layout effect, a passive effect, an event).
//   4. It wraps `useSyncExternalStore`'s subscribe so a store notification records its stack too (`fires`; one stack
//      per subscribe function per burst).
//   5. The app's three call sites (src/lib/renderCause.js `noteRender`) log every INVOCATION of ChartWidget, ChartPane and
//      StockChartBody (`renders`), including a render React later bailed out of, which no commit shows.
// Component names are minified in production: `types` keeps each function's first characters, and the reader finds
// them in the dist and names them through its source map (C:/uct-runs/builders/onepass/causes.mjs).
//
// `window.__uctRenderCause.take()` returns and clears what was recorded since the last take, on the page clock
// (performance.now()): { page, renders: [[t, name, key]], commits: [{ t, pr, c: [[type, why, n]], pv: [[ctx, type]] }],
// calls: [{ t, s, o: [type, hook, changed, commitT] | null }], fires: [[t, site, stack, n]], sBase, s: [new stack
// strings], yBase, y: [new { n, src }] }.

export function installRenderCause(win) {
  if (!win) return null
  if (win.__uctRenderCause && win.__uctRenderCause.take) return win.__uctRenderCause
  const perf = win.performance
  const now = () => Math.round(perf.now() * 10) / 10
  const MAX = 20000
  const RC = { on: true, page: Math.random().toString(36).slice(2, 10), renderers: 0, dropped: 0, patched: 0 }
  let renders = [], commits = [], calls = [], fires = []
  const stacks = [], types = []
  let sTaken = 0, yTaken = 0

  // -- tables: a stack or a function is recorded once and named by its row
  const stackIds = new Map()
  const stackId = (s) => { let i = stackIds.get(s); if (i === undefined) { i = stacks.length; stacks.push(s); stackIds.set(s, i) } return i }
  const capture = () => {
    const E = win.Error, lim = E.stackTraceLimit
    let s = ''
    try { E.stackTraceLimit = 40; s = String(new E().stack || '') } catch { /* no stack */ } finally { try { E.stackTraceLimit = lim } catch { /* frozen */ } }
    return stackId(s)
  }
  const typeIds = new WeakMap()
  const typeId = (fn) => {
    if (typeof fn !== 'function') return -1
    let i = typeIds.get(fn)
    if (i === undefined) {
      let src = ''
      try { src = Function.prototype.toString.call(fn).slice(0, 240) } catch { /* native */ }
      i = types.length; types.push({ n: String(fn.displayName || fn.name || ''), src }); typeIds.set(fn, i)
    }
    return i
  }
  const ctxIds = new WeakMap()
  let ctxN = 0
  const ctxId = (c) => { if (!c || typeof c !== 'object') return -1; let i = ctxIds.get(c); if (i === undefined) { i = ctxN++; ctxIds.set(c, i) } return i }
  /** The function a fiber renders (memo and forwardRef unwrapped). */
  const fnOf = (f) => { let t = f.type; for (let k = 0; k < 3 && t && typeof t === 'object'; k++) t = t.render || t.type; return typeof t === 'function' ? t : null }

  // -- setter calls and store notifications
  const pending = new Map()      // a setter (React's own dispatch) -> its calls no commit has claimed yet
  const wrappedSet = new WeakMap()
  const wrapDispatch = (d) => {
    if (typeof d !== 'function') return d
    let w = wrappedSet.get(d)
    if (w) return w
    w = function () {
      if (RC.on) {
        if (calls.length < MAX) {
          const c = { t: now(), s: capture(), o: null }
          calls.push(c)
          let a = pending.get(d); if (!a) pending.set(d, a = [])
          if (a.length < 64) a.push(c)
        } else RC.dropped++
      }
      return d.apply(this, arguments)
    }
    wrappedSet.set(d, w)
    return w
  }
  const wrappedSub = new WeakMap()
  const wrapSubscribe = (sub) => {
    if (typeof sub !== 'function') return sub
    let w = wrappedSub.get(sub)
    if (w) return w
    const site = capture()
    let last = -1, row = null
    w = function (cb) {
      return sub.call(this, function () {
        if (RC.on) {
          const t = now()
          if (row !== null && t - last < 1) row[3]++
          else if (fires.length < MAX) { row = [t, site, capture(), 1]; fires.push(row) } else RC.dropped++
          last = t
        }
        return cb.apply(this, arguments)
      })
    }
    wrappedSub.set(sub, w)
    return w
  }
  const seen = new WeakSet()
  const patch = (d) => {
    if (!d || typeof d !== 'object' || seen.has(d)) return
    seen.add(d)
    try {
      const us = d.useState, ur = d.useReducer, ses = d.useSyncExternalStore
      if (typeof us === 'function') d.useState = function (a) { const r = us.call(this, a); if (r && r.length === 2) r[1] = wrapDispatch(r[1]); return r }
      if (typeof ur === 'function') d.useReducer = function (a, b, c) { const r = ur.call(this, a, b, c); if (r && r.length === 2) r[1] = wrapDispatch(r[1]); return r }
      if (typeof ses === 'function') d.useSyncExternalStore = function (a, b, c) { return ses.call(this, wrapSubscribe(a), b, c) }
      RC.patched++
    } catch { /* a frozen dispatcher: its setters go unnamed, the commits are still read */ }
  }
  const watchDispatcher = (ref) => {
    if (!ref || typeof ref !== 'object') return
    try {
      let cur = ref.H
      patch(cur)
      Object.defineProperty(ref, 'H', { configurable: true, enumerable: true, get() { return cur }, set(v) { cur = v; patch(v) } })
    } catch { /* not configurable: as above */ }
  }

  // -- one commit: the components that rendered, and why
  const whyOf = (f, a, tid, t) => {
    const out = []
    const p = f.memoizedProps, q = a.memoizedProps
    if (p !== q && p && q && typeof p === 'object' && typeof q === 'object') {
      const keys = []
      for (const k of Object.keys(p)) if (!Object.is(p[k], q[k])) keys.push(k)
      for (const k of Object.keys(q)) if (!(k in p)) keys.push(k)
      out.push(keys.length ? 'props:' + keys.slice(0, 12).join(',') : 'props=')
    }
    if (f.tag === 1) { if (f.memoizedState !== a.memoizedState) out.push('state') } else {
      let h = f.memoizedState, g = a.memoizedState, i = 0
      const st = [], ses = []
      while (h && g && i < 4000) {
        const qu = h.queue
        if (qu && typeof qu === 'object') {
          const chg = !Object.is(h.memoizedState, g.memoizedState)
          if (typeof qu.dispatch === 'function') {
            const cs = pending.get(qu.dispatch)
            // A call is tied to the commit its state CHANGE shows in. A setter called in a commit's own layout phase is
            // seen here before its render (React reports the commit after the layout effects): unchanged, it is only
            // noted (`changed` 0) and stays pending for the commit that shows the change.
            if (cs) {
              if (chg) { pending.delete(qu.dispatch); for (const c of cs) if (t - c.t < 1500) c.o = [tid, i, 1, t] } else for (const c of cs) if (c.o === null) c.o = [tid, i, 0, t]
            }
            if (chg) st.push(i)
          } else if (typeof qu.getSnapshot === 'function') { if (chg) ses.push(i + '@' + typeId(qu.getSnapshot)) } else if (chg) st.push(i)
        }
        h = h.next; g = g.next; i++
      }
      if (st.length) out.push('st:' + st.slice(0, 12).join(','))
      if (ses.length) out.push('ses:' + ses.slice(0, 12).join(','))
    }
    let d = f.dependencies && f.dependencies.firstContext, e = a.dependencies && a.dependencies.firstContext
    const cx = []
    while (d && e) { if (!Object.is(d.memoizedValue, e.memoizedValue)) cx.push(ctxId(d.context)); d = d.next; e = e.next }
    if (cx.length) out.push('ctx:' + cx.slice(0, 8).join(','))
    return out.length ? out.join(' ') : 'other'
  }
  const onCommit = (root, pr) => {
    if (!RC.on || !root || !root.current) return
    if (commits.length >= MAX) { RC.dropped++; return }
    const t = now()
    const by = new Map(), pv = []
    try {
      const todo = [root.current]
      while (todo.length) {
        const f = todo.pop(), a = f.alternate, tag = f.tag
        if (tag === 0 || tag === 1 || tag === 11 || tag === 15) {
          const why = a === null ? 'mount' : (f.flags & 1) ? null : undefined
          if (why !== undefined) {
            const fn = tag === 1 ? f.type : fnOf(f), tid = typeId(fn)
            const w = why === null ? whyOf(f, a, tid, t) : why
            const k = tid + '|' + w, r = by.get(k)
            if (r) r[2]++; else by.set(k, [tid, w, 1])
          }
        } else if (tag === 10 && a !== null && f.memoizedProps && a.memoizedProps && !Object.is(f.memoizedProps.value, a.memoizedProps.value)) {
          let o = f.return
          while (o && !(o.tag === 0 || o.tag === 1 || o.tag === 11 || o.tag === 15)) o = o.return
          pv.push([ctxId(f.type && f.type._context ? f.type._context : f.type), o ? typeId(o.tag === 1 ? o.type : fnOf(o)) : -1])
        }
        // React worked below this fiber only if it gave it new children (reconciled or cloned)
        if (f.child !== null && (a === null || f.child !== a.child)) for (let c = f.child; c !== null; c = c.sibling) todo.push(c)
      }
      commits.push({ t, pr: pr == null ? null : pr, c: [...by.values()], pv })
    } catch (e) { commits.push({ t, err: String((e && e.message) || e).slice(0, 160) }) }
    // a setter of a component that never rendered again (an equal value, an unmount): forget it after 5 s
    if (pending.size > 400) for (const [d, cs] of pending) if (!cs.length || t - cs[cs.length - 1].t > 5000) pending.delete(d)
  }

  // -- the DevTools hook: ours, or chained in front of one that is already there
  const prev = win.__REACT_DEVTOOLS_GLOBAL_HOOK__
  const hook = prev && typeof prev === 'object' ? prev : {
    supportsFiber: true, isDisabled: false, renderers: new Map(),
    inject(i) { const n = this.renderers.size + 1; this.renderers.set(n, i); return n },
    checkDCE() {}, onScheduleFiberRoot() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, onCommitFiberRoot() {},
  }
  const inject0 = hook.inject, commit0 = hook.onCommitFiberRoot
  hook.inject = function (i) { RC.renderers++; try { watchDispatcher(i && i.currentDispatcherRef) } catch { /* unnamed setters */ } return inject0.apply(this, arguments) }
  hook.onCommitFiberRoot = function (id, root, pr) { try { onCommit(root, pr) } catch { /* a measurement only */ } return commit0 ? commit0.apply(this, arguments) : undefined }
  if (!prev) win.__REACT_DEVTOOLS_GLOBAL_HOOK__ = hook

  RC.render = (name, key) => { if (!RC.on) return; if (renders.length < MAX) renders.push([now(), name, key == null ? null : String(key)]); else RC.dropped++ }
  RC.take = () => {
    const o = { page: RC.page, renderers: RC.renderers, patched: RC.patched, dropped: RC.dropped, renders, commits, calls, fires, sBase: sTaken, s: stacks.slice(sTaken), yBase: yTaken, y: types.slice(yTaken) }
    renders = []; commits = []; calls = []; fires = []; sTaken = stacks.length; yTaken = types.length; RC.dropped = 0
    return o
  }
  RC.start = () => { RC.on = true; return true }
  RC.stop = () => { RC.on = false; return true }
  win.__uctRenderCause = RC
  return RC
}
