/**
 * ⭐ Charts · a tiny external store for things that change at pointer speed (the hovered
 * session, the visible window). ⛔ Kept OUT of the chart component's state on purpose:
 * a setState there re-renders the whole tab, and with it the ECharts option. Only the
 * small readouts that subscribe (legend, range readout, stats) re-render.
 */
import { useSyncExternalStore } from 'react'

export function createStore(initial) {
  let value = initial
  const subs = new Set()
  return {
    get: () => value,
    set(next) {
      if (Object.is(next, value)) return
      value = next
      for (const fn of subs) fn()
    },
    subscribe(fn) {
      subs.add(fn)
      return () => subs.delete(fn)
    },
  }
}

/** Subscribe to a store; `select` narrows what re-renders (must return a stable/primitive value). */
export function useStore(store, select = v => v) {
  return useSyncExternalStore(store.subscribe, () => select(store.get()), () => select(store.get()))
}
