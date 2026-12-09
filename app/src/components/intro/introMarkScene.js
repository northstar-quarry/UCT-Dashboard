// The weekly intro's live 3D mark (owner's pick G8, 2026-12-05): the course mark (studyMarkScene, the same scene the
// courses and the sidebar bake use), huge behind the greeting, turning with the courses' gentle sway; then it turns
// on to face you and the intro flies it onto the sidebar logo. Loaded with import() only when the weekly intro plays,
// so three.js never rides the entry chunk.
import * as THREE from 'three'
import { buildScene, configureRenderer } from '../study/studyMarkScene'

const TURN_MS = 12000   // one turn every 12 s, the courses' idle speed
const TAU = Math.PI * 2
const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2)

/** Draws the mark into `host` (a square box). Returns `{ face(ms), dispose() }`; null when WebGL is unavailable. */
export function mountIntroMark(host, onFirstFrame) {
  let renderer
  try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }) } catch { return null }
  const size = Math.max(1, Math.round(host.clientWidth))
  renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio || 1))   // a hero-sized canvas: 1.5x is plenty
  renderer.setSize(size, size)
  configureRenderer(renderer, 12)
  renderer.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block'
  host.appendChild(renderer.domElement)
  const { scene, camera, group } = buildScene(12)
  const tilt = group.rotation.x
  const t0 = performance.now()
  let facing = null   // { from, to, start, ms } once face() is called
  let raf = 0
  let first = true
  const frame = (now) => {
    raf = requestAnimationFrame(frame)
    if (facing) {
      const p = Math.min(1, (now - facing.start) / facing.ms)
      group.rotation.y = facing.from + (facing.to - facing.from) * easeInOut(p)
      group.rotation.x = tilt
      group.position.y = 0
    } else {
      const t = (now - t0) / TURN_MS
      group.rotation.y = t * TAU
      group.rotation.x = tilt + Math.sin(t * Math.PI) * 0.06
      group.position.y = Math.sin(t * Math.PI * 1.5) * 2.5
    }
    renderer.render(scene, camera)
    if (first) { first = false; onFirstFrame?.() }
  }
  raf = requestAnimationFrame(frame)
  return {
    /** Finish the current turn and stop facing you (the next whole turn), over `ms`. */
    face(ms) {
      if (facing) return
      const from = group.rotation.y
      facing = { from, to: Math.ceil(from / TAU) * TAU, start: performance.now(), ms }
    },
    dispose() {
      cancelAnimationFrame(raf)
      scene.traverse((o) => {
        o.geometry?.dispose?.()
        if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose?.())
      })
      renderer.dispose()
      renderer.domElement.remove()
    },
  }
}
