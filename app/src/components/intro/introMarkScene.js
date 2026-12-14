// The weekly intro's live 3D mark: huge behind the greeting, turning with a gentle sway; then it turns on to face
// you and the intro flies it onto the sidebar logo. (2026-12-13, owner's pick: direction A, machined satin) it is the
// same brand/Mark3D the sidebar shows, so the mark that lands IS the mark that stays. It was a three.js scene
// (study/studyMarkScene) whose baked copy was the sidebar logo; the courses still use that scene.
// Loaded with import() only when the weekly intro plays.
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import Mark3D from '../brand/Mark3D'

const TURN_MS = 12000   // one turn every 12 s
const TAU = 360
export const INTRO_TILT = 6   // the sidebar mark's tilt, so the hand-off matches
const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2)

/** Draws the mark into `host` (a square box). Returns `{ face(ms), dispose() }`. */
export function mountIntroMark(host, onFirstFrame) {
  const size = Math.max(1, Math.round(host.clientWidth))
  let spin = null
  const root = createRoot(host)
  root.render(createElement(Mark3D, { size, tilt: INTRO_TILT, spinRef: (el) => { spin = el } }))
  const t0 = performance.now()
  let facing = null   // { from, to, start, ms } once face() is called
  let angle = 0
  let raf = 0
  let first = true
  const frame = (now) => {
    raf = requestAnimationFrame(frame)
    if (!spin) return
    let sway = 0
    let lift = 0
    if (facing) {
      const p = Math.min(1, (now - facing.start) / facing.ms)
      angle = facing.from + (facing.to - facing.from) * easeInOut(p)
    } else {
      const t = (now - t0) / TURN_MS
      angle = t * TAU
      sway = Math.sin(t * Math.PI) * 3.4
      lift = Math.sin(t * Math.PI * 1.5) * size * 0.025
    }
    spin.style.transform = `translateY(${(-lift).toFixed(2)}px) rotateX(${sway.toFixed(2)}deg) rotateY(${angle.toFixed(2)}deg)`
    if (first) { first = false; onFirstFrame?.() }
  }
  raf = requestAnimationFrame(frame)
  return {
    /** Finish the current turn and stop facing you (the next whole turn), over `ms`. */
    face(ms) {
      if (facing) return
      facing = { from: angle, to: Math.ceil(angle / TAU) * TAU, start: performance.now(), ms }
    },
    dispose() {
      cancelAnimationFrame(raf)
      // never unmount synchronously inside React's own commit (the intro calls this from an effect cleanup)
      queueMicrotask(() => root.unmount())
    },
  }
}
