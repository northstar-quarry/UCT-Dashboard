import { useRef } from 'react'
import useSWR from 'swr'
import { CHART_LAYOUTS_URL, peekBootChartLayouts, takeBootChartLayouts } from '../lib/bootChartLayouts'
import { prefsUser } from '../lib/prefsSession'

// Named Charts-workspace layouts: admin-built PREBUILT templates (global) + the
// user's own saved layouts (mine). Backed by /api/charts/layouts.
//
// ⭐ Every mutation writes the SWR cache directly instead of calling bare
// `mutate()` to refetch. A refetch is a second round-trip before the change can
// show up, and on the Layout Dock that gap reads as the app being slow rather
// than the network being slow. Save/rename get the full row back from the
// server, so a refetch would tell us nothing we do not already have; delete has
// nothing to learn at all.
const fetcher = (url) => {
  // the page's /charts boot asked this list already (lib/bootChartLayouts.js): its answer, one use, this member's only
  const boot = url === CHART_LAYOUTS_URL ? takeBootChartLayouts() : null
  const own = () => fetch(url, { credentials: 'include' }).then(r => (r.ok ? r.json() : { global: [], mine: [] }))
  if (!boot) return own()
  // (review of #3309, R3) a boot answer still pending after BOOT_ADOPT_GRACE_MS is raced by this read (the boot ask's own
  // 4 s timeout is its bound, not the page's wait): whichever answers first
  let mine = null
  const ownOnce = () => (mine || (mine = own()))
  // (review of #3309) the grace read fires ONLY while the boot answer is still pending: a landed answer cancels it, so an
  // open whose boot list arrived sends no second /api/charts/layouts
  let timer = null
  const grace = new Promise((resolve) => { timer = setTimeout(() => resolve(ownOnce()), BOOT_ADOPT_GRACE_MS) })
  const fromBoot = boot.then((j) => { clearTimeout(timer); return j || ownOnce() }, () => { clearTimeout(timer); return ownOnce() })
  return Promise.race([fromBoot, grace])
}
export const BOOT_ADOPT_GRACE_MS = 500

const EMPTY = { global: [], mine: [] }

/** Insert-or-replace `row` in whichever scope list owns it. */
function withRow(cur, row) {
  const base = cur || EMPTY
  const key = row?.scope === 'global' ? 'global' : 'mine'
  const list = base[key] || []
  const exists = list.some(t => t.id === row?.id)
  return {
    ...base,
    [key]: exists ? list.map(t => (t.id === row.id ? row : t)) : list.concat(row),
  }
}

/** Drop `id` from both scope lists. */
function withoutId(cur, id) {
  const base = cur || EMPTY
  return {
    ...base,
    global: (base.global || []).filter(t => t.id !== id),
    mine: (base.mine || []).filter(t => t.id !== id),
  }
}

export default function useChartLayouts() {
  // ⭐ (2026-11-29, the toolbar jump) the boot's answer, once landed, is the first render's list (SWR's fallback): the
  // Layout Dock's tabs are there when the board paints, never 300-600 ms later in front of Add widget / Tools
  // (review of #3309, R1) LATCHED: the fetch's take() clears the boot entry, so a seed read anew each render vanished one
  // render before SWR's cache held the list (one render loading and empty). Kept per hook, for the member it was for.
  const seedRef = useRef(null)
  if (seedRef.current && seedRef.current.user !== prefsUser()) seedRef.current = null
  if (!seedRef.current) { const d = peekBootChartLayouts(); if (d) seedRef.current = { user: prefsUser(), data: d } }
  const seed = seedRef.current ? seedRef.current.data : undefined
  const { data: swrData, mutate, isLoading: swrLoading } = useSWR(CHART_LAYOUTS_URL, fetcher, { revalidateOnFocus: false, fallbackData: seed })
  const data = swrData
  // ...and a mutation reads `cur ?? dataRef.current`: the seeded list, never an empty one, until SWR's cache holds it
  // a fallback is not in SWR's cache: until its fetch lands, SWR reports loading (and a mutation's `cur` is undefined)
  const isLoading = swrLoading && swrData === undefined
  const dataRef = useRef(data)
  dataRef.current = data

  // `createOnly`: refuse (409) rather than replace a layout that already has this
  // name. Without it, POST is the name-keyed upsert every existing caller uses.
  const saveLayout = async ({ name, layout, groups, scope = 'user', createOnly = false }) => {
    const r = await fetch('/api/charts/layouts', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, layout, groups, scope, ...(createOnly ? { create_only: true } : {}) }),
    })
    if (!r.ok) {
      const body = await r.json().catch(() => ({}))
      throw new Error(body.detail || 'Save failed')
    }
    const saved = await r.json()
    await mutate(cur => withRow(cur ?? dataRef.current, saved), { revalidate: false })
    return saved
  }

  // Rename goes through PATCH, never save-new + delete-old: `upsert` is keyed on
  // (scope, user_id, name), so saving under a new name creates a SECOND row
  // instead of renaming the first.
  //
  // OPTIMISTIC, then reconciled with the server's row — the new name is on the
  // bar before the request leaves. Rolls the whole cache back if the server
  // refuses (a duplicate name comes back as 409).
  const renameLayout = async (id, name) => {
    const before = data
    await mutate((cur) => {
      const base = cur ?? dataRef.current ?? EMPTY
      const patch = list => (list || []).map(t => (t.id === id ? { ...t, name } : t))
      return { ...base, global: patch(base.global), mine: patch(base.mine) }
    }, { revalidate: false })
    try {
      const r = await fetch(`/api/charts/layouts/${id}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      })
      if (!r.ok) {
        const body = await r.json().catch(() => ({}))
        throw new Error(body.detail || 'Rename failed')
      }
      const saved = await r.json()
      await mutate(cur => withRow(cur ?? dataRef.current, saved), { revalidate: false })
      return saved
    } catch (e) {
      await mutate(before, { revalidate: false })
      throw e
    }
  }

  // OPTIMISTIC: the layout leaves the bar on the click, not on the response.
  // Waiting for the round-trip left a deleted layout sitting there for a beat,
  // which reads as the click not having registered. Restored if the server
  // refuses, so a failed delete can never silently lose a layout from the UI.
  const deleteLayout = async (id) => {
    const before = data
    await mutate(cur => withoutId(cur ?? dataRef.current, id), { revalidate: false })
    try {
      const r = await fetch(`/api/charts/layouts/${id}`, { method: 'DELETE', credentials: 'include' })
      if (!r.ok) throw new Error('Delete failed')
    } catch (e) {
      await mutate(before, { revalidate: false })
      throw e
    }
  }

  // COV-06: put a row the SERVER already wrote (a version-history restore) into
  // the cache. No request — the restore route answered with the row.
  const adoptRow = (saved) => mutate(cur => withRow(cur ?? dataRef.current, saved), { revalidate: false })

  return {
    global: data?.global || [],
    mine: data?.mine || [],
    isLoading,
    saveLayout,
    renameLayout,
    deleteLayout,
    adoptRow,
    refresh: mutate,
  }
}
