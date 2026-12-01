// app/src/pages/charts/widgets/layerSinks.js
//
// ⚡ (2026-11-30, the 40 ms flip program) ONE SETTINGS SINK PER DOUBLE-BUFFER LAYER, FOR THE WIDGET'S LIFE. Each layer's
// pane writes its settings through `onStore`; which write a layer makes depends on its ROLE (useDoubleBuffer):
//   forced (it holds the other session, E1) or pinned (it keeps the settings it drew with until the paint after a session
//          flip): the write keeps the widget's session and preset, so a hidden layer never moves what the member sees
//   front: asks the double buffer first (`beforeSession`), then writes
//   any other hidden layer, or the session flip off: the plain write
// The role used to pick the FUNCTION, so every flip handed two or three panes a new `onStore` and re-rendered them (the
// React profile, run 46535445065: `props:onStore` on 32 of a flip sweep's 89 pane renders). Now each layer's function is
// one identity that reads its role WHEN it is called, from the role the last COMMIT gave it (`roleRef`, written by the
// widget in an insertion effect: in the commit, before any layout effect; a render that never commits cannot change it). A pane only calls `onStore` on a write,
// after a commit, so the role it reads is the role its props were committed with: the same write as before.

/**
 * @param {number} i  the layer
 * @param {{current: {extOn: boolean, front: number, exts?: (boolean|null)[], pins?: boolean[]}}} roleRef
 * @param {{persist: {current: Function}, stored: {current: object|null}, ext: {current: boolean}, before: {current: Function|null}, showsExtended: (s: object) => boolean}} w
 */
export function makeLayerSink(i, roleRef, w) {
  return (next) => {
    const r = roleRef.current || {}
    if (!r.extOn) { w.persist.current(next); return }
    const forced = r.exts?.[i] != null || !!r.pins?.[i]
    if (forced) {
      const cur = w.stored.current
      const out = { ...(next || {}) }
      out.extendedHoursShading = !!w.ext.current
      if (cur && Object.prototype.hasOwnProperty.call(cur, 'preset')) out.preset = cur.preset
      else delete out.preset
      w.persist.current(out)
      return
    }
    if (i === r.front) {
      try {
        const before = w.before.current
        if (before && next && w.showsExtended(next) !== !!w.ext.current) before(w.showsExtended(next))
      } catch { /* the press is decided as it is */ }
    }
    w.persist.current(next)
  }
}
