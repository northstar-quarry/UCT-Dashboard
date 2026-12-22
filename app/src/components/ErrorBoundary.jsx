// app/src/components/ErrorBoundary.jsx
import { Component, cloneElement, isValidElement } from 'react'
import { reportError } from '../lib/errorBeacon'
import { noteAppError } from '../lib/reviewMoments'

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { hasError: false, error: null, resetKey: props.resetKey }
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error }
  }

  // `resetKey`: a change of the thing that broke tries again, instead of leaving the fallback up for good.
  // ⚡ (2026-12-04, review of #3845) DECIDED WHILE RENDERING (getDerivedStateFromProps), not after a commit: a boundary
  // inside a hidden <Activity> (a kept widget tab) runs no lifecycle while hidden, and its reveal is a re-mount of its
  // effects, not an update, so componentDidUpdate never saw the key change and the fallback stayed up. The same rule,
  // one render earlier everywhere (a new key, a tripped boundary: tried again in that very render).
  static getDerivedStateFromProps(props, state) {
    if (props.resetKey === state.resetKey) return null
    return state.hasError ? { hasError: false, error: null, resetKey: props.resetKey } : { resetKey: props.resetKey }
  }

  componentDidCatch(error, info) {
    console.error('[ErrorBoundary]', error, info?.componentStack)
    // D14: every boundary reports what it caught to our own beacon. The beacon
    // scrubs (message skeleton, frames only, no query or fragment) and never
    // throws, so a boundary cannot be broken by its own reporting.
    reportError(error, { kind: 'boundary', componentStack: info?.componentStack })
    // The phone app never asks for a store rating for a few days after a crash screen (lib/reviewPrompt.js).
    noteAppError()
    // Optional hook so a caller can act on the error (e.g. recover from a
    // stale chunk by reloading) without every boundary knowing how.
    try {
      this.props.onError?.(error, info)
    } catch (e) {
      console.error('[ErrorBoundary] onError threw', e)
    }
  }

  render() {
    if (this.state.hasError) {
      const { fallback } = this.props
      // Allow fallback to be either a render function (called with {error})
      // or a React element (cloned with error prop injected). This lets
      // AppErrorFallback display error.name and error.stack without callers
      // having to drill state through props.
      if (typeof fallback === 'function') {
        return fallback({ error: this.state.error })
      }
      if (isValidElement(fallback)) {
        return cloneElement(fallback, { error: this.state.error })
      }
      return fallback ?? (
        <div style={{ padding: '12px', color: 'var(--text-muted)', fontSize: '11px', fontFamily: 'var(--font-mono)' }}>
          Component error — reload to retry
        </div>
      )
    }
    return this.props.children
  }
}
