// app/src/components/lazyDoor.jsx -- a lazy chunk for a door that opens on a press, that NEVER reloads the page.
//
// ⭐ (2026-11-29, review of #3180, F1) `lazyWithRetry` answers a chunk-load error with `window.location.reload()` the
// first time in a session: right for a ROUTE (a stale build after a deploy), wrong for a small door inside a page. An
// offline member opening a ticker popup (the Notebook's own offline session included) would reload, offline, and lose
// the page. Here a failed load is only "not loaded yet": `DoorBoundary` draws the caller's fallback, which retries the
// load on the member's next press (`retry()`), and nothing else happens.
//   lazyDoor(importer) -> { Component, preload(), loaded(), reset() }
//     Component  a React.lazy that resolves SYNCHRONOUSLY once the module has loaded (no suspend, no fallback frame);
//                after a failed load it is a FRESH lazy as soon as the module has loaded (React keeps a rejected lazy
//                rejected forever)
//     preload()  starts (or joins) the load; a failure clears it so the next call tries again
//     reset()    after a failure: a fresh lazy, so the next render tries the load again
// A failed load is thrown as a DOOR LOAD error (`isDoorLoadError`): the boundary tells it from the door's own bugs.
import { Component, lazy } from 'react'

const LOAD_FAILED = Symbol('doorLoadFailed')
/** The error a door's failed chunk load is thrown as (its cause is the import's own error). */
export function isDoorLoadError(e) { return !!(e && e[LOAD_FAILED]) }
function asLoadError(e) {
  const err = new Error(`door chunk did not load: ${e && e.message ? e.message : String(e)}`)
  err[LOAD_FAILED] = true
  err.cause = e
  return err
}

export function lazyDoor(importer) {
  let mod = null
  let loading = null
  let failed = false      // the current lazy has rejected
  const preload = () => {
    if (mod) return Promise.resolve(mod)
    if (!loading) loading = Promise.resolve().then(importer).then((m) => { mod = m; return m }, (e) => { loading = null; throw e })
    return loading
  }
  const make = () => lazy(() => (mod ? { then: (resolve) => resolve(mod) } : preload().catch((e) => { failed = true; throw asLoadError(e) })))
  let current = make()
  return {
    get Component() {
      // a load that failed here and succeeded elsewhere (another popup's preload): a fresh lazy, resolved at once
      if (failed && mod) { failed = false; current = make() }
      return current
    },
    preload,
    loaded: () => mod,
    reset: () => { if (!mod || failed) { failed = false; current = make() } },
  }
}

/** The door's module, read at RENDER time: a retry or a load elsewhere swaps `door.Component` for a fresh lazy, and
 *  an element made before that (`<door.Component />` in a parent's earlier render) would keep the rejected one. */
export function DoorBody({ door, ...props }) {
  const C = door.Component
  return <C {...props} />
}

/** Catches the door's failed LOAD: renders `fallback(retry)`; `retry()` resets the door and tries again. A load that
 *  failed and has since succeeded (the module loaded elsewhere) renders the real door, never the old error.
 *  ⛔ (review of #3180) only a load: any other error (the loaded door's own render) is rethrown to the app's own
 *  boundaries and error reporting, never swallowed into a placeholder. */
export class DoorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { failed: false, error: null }
    this.retry = () => { this.props.door.reset(); this.setState({ failed: false, error: null }) }
  }

  static getDerivedStateFromError(error) { return { failed: true, error } }

  componentDidUpdate() {
    // the module loaded elsewhere since our load failed: leave the failed state (the render below already shows the door)
    if (this.state.failed && isDoorLoadError(this.state.error) && this.props.door.loaded()) this.setState({ failed: false, error: null })
  }

  render() {
    if (!this.state.failed) return this.props.children
    if (!isDoorLoadError(this.state.error)) throw this.state.error   // a real error: not ours to hide
    if (this.props.door.loaded()) return this.props.children           // loaded since: the real door, no throw
    return this.props.fallback(this.retry)
  }
}
