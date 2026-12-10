// app/src/pages/charts/grid/useStaggeredMount.js
//
// Concurrency-limited mount queue for the multi-chart grid. At most `limit`
// cells are mounted-and-loading at once; a slot frees when the cell's chart
// reports first bars (StockChart onBarsReady) or after a safety timeout, so a
// dead ticker can't starve the queue. This bounds IN-FLIGHT requests — a fixed
// index*delay stagger doesn't (when the server is slow all N fetches pile up
// anyway, which is exactly the 2026-05-24 herd incident condition; see
// utils/barsIDB.js). Warm opens drain in milliseconds because IDB-cached cells
// release their slot on the same tick their bars paint.
//
// Contract: NEVER unmounts a live id (chart-instance-reuse invariant) — a
// layout switch only queues genuinely-new ids and purges removed ones.

import { useCallback, useEffect, useRef, useState } from 'react'

export default function useStaggeredMount(ids, { limit = 3, slotTimeoutMs = 5000, slotTimeoutFor = null, minAdmitIntervalMs = 0 } = {}) {
  const [mountedIds, setMountedIds] = useState(() => new Set(ids.slice(0, limit)))
  const mountedRef = useRef(null)
  const pendingRef = useRef(null)   // mounted but not yet released (holds a slot)
  const queueRef = useRef(null)
  const timersRef = useRef(new Map())
  const lastAdmitRef = useRef(0)     // when the last admission (or the seeded batch) happened
  const paceTimerRef = useRef(null)  // the one pending paced admission
  const seededRef = useRef(false)    // the first batch (up to `limit`, together) has been admitted
  if (mountedRef.current === null) {
    mountedRef.current = new Set(ids.slice(0, limit))
    pendingRef.current = new Set(ids.slice(0, limit))
    queueRef.current = ids.slice(limit)
    lastAdmitRef.current = Date.now()
    seededRef.current = ids.length > 0
  }

  // What the last render was given: the same ids again set no state (a reconcile after a press that already said so must
  // cost no render; a state updater that answers the old set still renders this hook's owner once).
  const toldRef = useRef(mountedIds)
  const tell = useCallback(() => {
    const now = mountedRef.current
    if (toldRef.current.size === now.size && [...now].every((id) => toldRef.current.has(id))) return
    toldRef.current = new Set(now)
    setMountedIds(toldRef.current)
  }, [])

  const releaseRef = useRef(null)
  const admitRef = useRef(null)
  // A per-id safety timeout, consulted when each slot is armed (a ref, so its identity can never
  // change armTimer or admit). Undefined falls back to `slotTimeoutMs`. It only shortens a timer
  // that already exists: admissions, and so commits, stay one per panel.
  const slotTimeoutForRef = useRef(slotTimeoutFor)
  slotTimeoutForRef.current = slotTimeoutFor

  const armTimer = useCallback((id) => {
    const ms = slotTimeoutForRef.current?.(id) ?? slotTimeoutMs
    if (!(ms > 0)) return
    const t = setTimeout(() => releaseRef.current?.(id), ms)
    timersRef.current.set(id, t)
  }, [slotTimeoutMs])

  // `minAdmitIntervalMs` paces admissions on top of the slot limit: a panel can report ready the
  // moment its cache answers, with its network reads still to come, so a free slot alone says
  // nothing about the load already started. Off (0) for every caller that does not pass it.
  const admit = useCallback(() => {
    if (minAdmitIntervalMs > 0) {
      if (paceTimerRef.current !== null) return
      if (!(pendingRef.current.size < limit && queueRef.current.length > 0)) return
      const wait = Math.min(minAdmitIntervalMs, minAdmitIntervalMs - (Date.now() - lastAdmitRef.current))
      if (wait > 0) {
        paceTimerRef.current = setTimeout(() => { paceTimerRef.current = null; admitRef.current?.() }, wait)
        return
      }
    }
    let changed = false
    while (pendingRef.current.size < limit && queueRef.current.length > 0) {
      const id = queueRef.current.shift()
      if (mountedRef.current.has(id)) continue
      mountedRef.current.add(id)
      pendingRef.current.add(id)
      armTimer(id)
      changed = true
      if (minAdmitIntervalMs > 0) {
        lastAdmitRef.current = Date.now()
        break
      }
    }
    if (changed) tell()
    if (changed && minAdmitIntervalMs > 0) admitRef.current?.()   // arms the next paced admission
  }, [limit, armTimer, minAdmitIntervalMs, tell])
  admitRef.current = admit

  const release = useCallback((id) => {
    const timer = timersRef.current.get(id)
    if (timer) { clearTimeout(timer); timersRef.current.delete(id) }
    if (!pendingRef.current.delete(id)) return   // double-release is a no-op
    admit()
  }, [admit])
  releaseRef.current = release

  /** ⭐ (2026-12-10) Mount a QUEUED id now, holding no slot: its first paint asks nothing of the server (a chart this
   *  computer's device store paints). The queue bounds server reads, so such an id never waits behind one or takes a
   *  slot from one. An id not waiting (mounted, purged, unknown) is a no-op. */
  const admitFree = useCallback((id) => {
    const i = queueRef.current.indexOf(id)
    if (i < 0) return
    queueRef.current.splice(i, 1)
    mountedRef.current.add(id)
    tell()
  }, [tell])

  /** ⭐ (2026-12-10) THE SAME ADMISSION, INSIDE THE PRESS. An id about to join `ids` (a ticker just picked for a chart on
   *  screen) is mounted at once where the next reconcile would mount it anyway: a slot is free and nothing waits for it.
   *  `free`: it holds no slot (admitFree). `replaces`: the id that leaves `ids` in the same event (the cell's ticker before):
   *  dropped here as the reconcile would drop it (its place, its slot, its timer), so the set is already the one the
   *  reconcile makes and it renders nothing. Answers whether `id` is mounted; false leaves both to the queue. Called in
   *  the event that changes `ids`, so the chart shows it in that one render, not in a second one after it. */
  const admitNow = useCallback((id, { free = false, replaces = null } = {}) => {
    if (mountedRef.current.has(id)) return true
    const waiting = queueRef.current.filter((q) => q !== replaces)
    const held = pendingRef.current.size - (replaces !== null && pendingRef.current.has(replaces) ? 1 : 0)
    if (!free && (minAdmitIntervalMs > 0 || waiting.length > 0 || held >= limit)) return false
    queueRef.current = waiting.filter((q) => q !== id)
    if (replaces !== null) {
      mountedRef.current.delete(replaces)
      pendingRef.current.delete(replaces)
      const t = timersRef.current.get(replaces)
      if (t) { clearTimeout(t); timersRef.current.delete(replaces) }
    }
    mountedRef.current.add(id)
    if (!free) { pendingRef.current.add(id); armTimer(id) }
    tell()
    return true
  }, [limit, armTimer, minAdmitIntervalMs, tell])

  // Safety timers for the initially seeded batch.
  useEffect(() => {
    for (const id of pendingRef.current) {
      if (!timersRef.current.has(id)) armTimer(id)
    }
    const timers = timersRef.current
    return () => {
      for (const t of timers.values()) clearTimeout(t)
      timers.clear()
      clearTimeout(paceTimerRef.current)
      paceTimerRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Reconcile on id-set changes (layout switch): purge removed ids, queue new
  // ones, top up free slots. Never evicts a surviving mounted id.
  const idsKey = ids.join(',')
  useEffect(() => {
    const idsSet = new Set(ids)
    for (const id of [...mountedRef.current]) {
      if (!idsSet.has(id)) {
        mountedRef.current.delete(id)
        pendingRef.current.delete(id)
        const t = timersRef.current.get(id)
        if (t) { clearTimeout(t); timersRef.current.delete(id) }
      }
    }
    const queuedOrMounted = new Set([...mountedRef.current, ...queueRef.current])
    queueRef.current = queueRef.current.filter(id => idsSet.has(id))
    for (const id of ids) {
      if (!queuedOrMounted.has(id)) queueRef.current.push(id)
    }
    // ⭐ (2026-11-29, /charts first open) THE FIRST POPULATION IS THE SEED. The board's widgets arrive after the first
    // render (its layout is read from the member's preferences), so the hook starts empty and this is where its first
    // ids land: admitted together up to `limit`, exactly as ids known at the first render are (the cap alone bounds the
    // first loads). Paced, the second chart of a board mounted `minAdmitIntervalMs` after the first on every open. Once
    // per hook life: a later population (a layout switch, a return from hidden) keeps the pacing.
    if (!seededRef.current && queueRef.current.length > 0) {
      seededRef.current = true
      while (pendingRef.current.size < limit && queueRef.current.length > 0) {
        const id = queueRef.current.shift()
        if (mountedRef.current.has(id)) continue
        mountedRef.current.add(id)
        pendingRef.current.add(id)
        armTimer(id)
      }
      lastAdmitRef.current = Date.now()
    }
    admit()
    tell()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey, admit, tell])

  return { mountedIds, release, admitFree, admitNow }
}
