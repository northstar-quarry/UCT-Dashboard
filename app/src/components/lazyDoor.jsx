// app/src/components/lazyDoor.jsx -- a lazy chunk for a door that opens on a press, that NEVER reloads the page.
//
// ⭐ (2026-11-29, review of #3180, F1) `lazyWithRetry` answers a chunk-load error with `window.location.reload()` the
// first time in a session: right for a ROUTE (a stale build after a deploy), wrong for a small door inside a page. An
// offline member opening a ticker popup (the Notebook's own offline session included) would reload, offline, and lose
// the page. Here a failed load is only "not loaded yet": `DoorBoundary` draws the caller's fallback, which retries the
// load on the member's next press (`retry()`), and nothing else happens.
//   lazyDoor(importer) -> { Component, preload(), loaded(), reset() }
//     Component  a React.lazy that resolves SYNCHRONOUSLY once the module has loaded (no suspend, no fallback frame)
//     preload()  starts (or joins) the load; a failure clears it so the next call tries again
//     reset()    after a failure: a fresh lazy (React keeps a rejected lazy rejected forever)
import { Component, lazy } from 'react'

export function lazyDoor(importer) {
  let mod = null
  let loading = null
  const preload = () => {
    if (mod) return Promise.resolve(mod)
    if (!loading) loading = Promise.resolve().then(importer).then((m) => { mod = m; return m }, (e) => { loading = null; throw e })
    return loading
  }
  const make = () => lazy(() => (mod ? { then: (resolve) => resolve(mod) } : preload()))
  const door = { Component: make(), preload, loaded: () => mod, reset: () => { if (!mod) door.Component = make() } }
  return door
}

/** Catches the door's failed load: renders `fallback(retry)`; `retry()` resets the door and tries again. */
export class DoorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { failed: false }
    this.retry = () => { this.props.door.reset(); this.setState({ failed: false }) }
  }

  static getDerivedStateFromError() { return { failed: true } }

  componentDidCatch() { /* not loaded yet: the fallback says so and retries on the next press */ }

  render() { return this.state.failed ? this.props.fallback(this.retry) : this.props.children }
}
