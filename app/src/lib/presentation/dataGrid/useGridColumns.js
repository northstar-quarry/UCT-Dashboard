/**
 * S10 — THE DATAGRID SEED: column order + visibility (TERM-065).
 *
 * Moved here from `pages/journal-2-0/hooks/useJ2ColumnPrefs.js`, which is now a
 * one-line re-export so its importers (and the tests that mock that path) are
 * unchanged. The storage KEY is the caller's argument and the stored shape is
 * `{ order, hidden }`.
 *
 * Returns { columns, visibleColumns, hiddenKeys, toggleColumn, reorderColumns,
 * resetColumns }. `columns` is the ordered full list; `visibleColumns` is what
 * should actually render.
 *
 * ⭐ ONLY A CHOICE IS SAVED (2026-12-28). It used to write on every mount, so a member who had never touched their
 * columns still had that day's set stored as if they had picked it, and no later change of the default could reach them.
 * Nothing is written now until the member changes something, and Reset takes the saved choice away again.
 * `formerDefaults`: the sets the old code wrote on its own. One of those in storage is not a choice either.
 *
 * Columns marked `nonHideable: true` in the default config are always visible even if the stored state attempts to hide
 * them (spec §7.3 rule: "Symbol and Actions are non-hideable").
 */

import { useCallback, useEffect, useMemo, useState } from 'react'

/**
 * @typedef {Object} ColumnDef
 * @property {string} key
 * @property {string} label
 * @property {boolean} [nonHideable]
 * @property {boolean} [hiddenByDefault]  applies until the member changes their columns
 * @property {string} [tooltip]
 */

/** Known keys only, and every column the list leaves out added at its end. */
const wholeOrder = (order, defaults) => {
  const known = defaults.map((c) => c.key)
  const kept = order.filter((k) => known.includes(k))
  return [...kept, ...known.filter((k) => !kept.includes(k))]
}
const hiddenByDefault = (defaults) => defaults.filter((c) => c.hiddenByDefault).map((c) => c.key)
const sameList = (a, b) => a.length === b.length && a.every((k, i) => k === b[i])
const sameKeys = (a, b, defaults) => defaults.every((c) => a.includes(c.key) === b.includes(c.key))

/** What the member chose, or null: nothing stored, not readable, or only what the old code stored by itself. */
function readChoice(storageKey, defaults, formerDefaults) {
  try {
    const raw = localStorage.getItem(storageKey)
    const stored = raw ? JSON.parse(raw) : null
    if (!stored || (!Array.isArray(stored.order) && !Array.isArray(stored.hidden))) return null
    const order = wholeOrder(Array.isArray(stored.order) ? stored.order : [], defaults)
    const hidden = Array.isArray(stored.hidden) ? stored.hidden : hiddenByDefault(defaults)
    const former = formerDefaults.some((f) => sameList(order, wholeOrder(f.order, defaults)) && sameKeys(hidden, f.hidden, defaults))
    return former ? null : { order, hidden }
  } catch {
    return null   // corrupt JSON, or storage switched off: the default
  }
}

/**
 * @param {string} storageKey
 * @param {ColumnDef[]} defaultColumns  a module-level constant
 * @param {{ formerDefaults?: { order: string[], hidden: string[] }[] }} [options]
 */
export default function useGridColumns(storageKey, defaultColumns, { formerDefaults = [] } = {}) {
  // `choice` null: the default, whatever it is today. `mine`: changed here, so it is written.
  const [state, setState] = useState(() => ({ storageKey, choice: readChoice(storageKey, defaultColumns, formerDefaults), mine: false }))
  if (state.storageKey !== storageKey) {
    setState({ storageKey, choice: readChoice(storageKey, defaultColumns, formerDefaults), mine: false })
  }
  const { choice, mine } = state

  useEffect(() => {
    if (!mine) return
    try {
      if (choice) localStorage.setItem(storageKey, JSON.stringify(choice))
      else localStorage.removeItem(storageKey)
    } catch {
      // Quota exceeded / private mode — silent; prefs are best-effort.
    }
  }, [storageKey, choice, mine])

  const columns = useMemo(() => wholeOrder(choice?.order || [], defaultColumns).map((key) => defaultColumns.find((c) => c.key === key)), [choice, defaultColumns])
  const hiddenKeys = useMemo(() => new Set(choice ? choice.hidden : hiddenByDefault(defaultColumns)), [choice, defaultColumns])
  const visibleColumns = useMemo(() => columns.filter((c) => c.nonHideable || !hiddenKeys.has(c.key)), [columns, hiddenKeys])

  // From what is there at that moment, never from the render: two changes in a row must both count.
  const change = useCallback((next) => {
    setState((was) => ({
      ...was,
      mine: true,
      choice: next(was.choice || { order: defaultColumns.map((c) => c.key), hidden: hiddenByDefault(defaultColumns) }),
    }))
  }, [defaultColumns])

  const toggleColumn = useCallback((key) => {
    if (defaultColumns.find((c) => c.key === key)?.nonHideable) return  // enforce non-hideable invariant
    change((c) => ({ ...c, hidden: c.hidden.includes(key) ? c.hidden.filter((k) => k !== key) : [...c.hidden, key] }))
  }, [defaultColumns, change])

  const reorderColumns = useCallback((order) => {
    change((c) => ({ ...c, order: wholeOrder(order, defaultColumns) }))
  }, [defaultColumns, change])

  const resetColumns = useCallback(() => change(() => null), [change])

  return { columns, visibleColumns, hiddenKeys, toggleColumn, reorderColumns, resetColumns }
}
