// Test helper (imported by the help tests only; a testing/ path is test infrastructure to the reachability rail):
// a window of a given kind, the way the app's media queries see it.
//   wide()                      wider than 1024: the desktop card
//   narrow()                    1024 or narrower, portrait: the bottom sheet
//   narrow({ dock: true })      a landscape tablet window: the docked pane
// flip(next) changes it live and tells every listener, the way a rotation or a resize does.
import { act } from '@testing-library/react'
import { MQ } from '../../../styles/breakpoints'

const real = typeof window !== 'undefined' ? window.matchMedia : undefined
let state = { touch: false, dock: false }
const listeners = new Map()   // query -> Set<fn>

const matches = (q) => {
  if (q === MQ.touchDown || q === MQ.tabletDown) return state.touch
  if (q === MQ.dockPane) return state.dock
  if (q === MQ.coarsePointer) return state.touch
  if (q === MQ.desktop) return !state.touch
  return false
}

function install() {
  window.matchMedia = (q) => ({
    get matches() { return matches(q) },
    media: q,
    addEventListener: (_t, fn) => { if (!listeners.has(q)) listeners.set(q, new Set()); listeners.get(q).add(fn) },
    removeEventListener: (_t, fn) => { listeners.get(q)?.delete(fn) },
    addListener() {}, removeListener() {},
  })
}

export function wide() { state = { touch: false, dock: false }; install() }
export function narrow({ dock = false } = {}) { state = { touch: true, dock }; install() }
export function flip(next) {
  act(() => {
    state = { ...state, ...next }
    for (const [q, set] of listeners) for (const fn of [...set]) fn({ matches: matches(q), media: q })
  })
}
export function restoreWindow() {
  listeners.clear()
  state = { touch: false, dock: false }
  window.matchMedia = real
}
