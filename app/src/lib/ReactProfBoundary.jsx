// ⭐ (2026-11-30, the 40 ms flip program) <Profiler> boundaries for the React profile capture (lib/reactProfHook.js).
// `profWrap(id, element)` returns `element` UNCHANGED in every build but VITE_REACT_PROFILING=1 (no extra fiber, no
// cost); in the profiling build it wraps it in a <Profiler> whose rows land in window.__uctReactProf.bounds while the
// capture is on: [id, phase, actualMs, baseMs, commitTime].
import { Profiler, createElement } from 'react'

const FLAG = import.meta.env.VITE_REACT_PROFILING === '1'

function onRender(id, phase, actual, base, _start, commit) {
  const P = typeof window !== 'undefined' && window.__uctReactProf
  if (!P || !P.on || P.bounds.length >= 20000) return
  P.bounds.push([id, phase, Math.round(actual * 100) / 100, Math.round(base * 100) / 100, Math.round(commit * 10) / 10])
}

export function profWrap(id, element) {
  if (!FLAG) return element
  return createElement(Profiler, { id, onRender }, element)
}
