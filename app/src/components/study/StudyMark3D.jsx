// THE STUDY MARK, LIVE: the compass + candle extruded and lit by three.js. Decided by the owner's delegation on
// 2026-11-03 ("decide now and get it all done") after the twelve-step ladder in the workbench: step 12 (every step on,
// the glow turned down a touch) is the logo. The ladder survives as `variant` 1..12 so the workbench can still show the
// steps; the product always renders 12.
//   1 flat extrude, one light          2 + rounded bevel            3 + key light from the upper left
//   4 + fill and rim lights            5 + metal materials          6 + a contact shadow on the floor
//   7 + finer curves and bevel         8 + gold trim on the edges   9 + tone mapping and sRGB
//  10 + depth and a slight tilt       11 + eased motion (a gentle sway on the turn)
//  12 + a glow halo and sparks behind the mark
// Import this file only through StudyMark.jsx (which lazy-loads it, so three.js is its own chunk and never rides the
// entry) or from the workbench. `window.__uctLogoPhase` pins the turn; the screenshot rig uses it.
import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { buildScene, configureRenderer } from './studyMarkScene'
import m from './StudyMark.module.css'

const SPEED = { idle: 12, live: 4.5, think: 18, happy: 6, oops: 22, fire: 3.2 }   // seconds per turn ('live': the drill, visibly turning)
/** @param {{ mood?: 'idle'|'live'|'think'|'happy'|'oops'|'fire', size?: number, variant?: number, still?: boolean, className?: string }} props
 *  `still` drops the wrapper's throb and glow (the export rig renders a bare frame). */
export default function StudyMark3D({ mood = 'idle', size = 72, variant = 12, still = false, className = '' }) {
  const ref = useRef(null)
  useEffect(() => {
    const host = ref.current; if (!host) return undefined
    let renderer
    try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' }) } catch { return undefined }
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1)); renderer.setSize(size, size)
    configureRenderer(renderer, variant)
    host.replaceChildren(renderer.domElement)
    const { scene, camera, group } = buildScene(variant)
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
    const per = (SPEED[mood] || 12) * 1000, t0 = performance.now()
    const tiltBase = variant >= 10 ? 0.12 : 0.04
    let raf = 0, visible = true
    const frame = (now) => {
      raf = requestAnimationFrame(frame)
      if (!visible) return
      const fixed = window.__uctLogoPhase   // the screenshot rig pins the turn (and the sway follows it, so a frame set loops)
      const t = fixed != null ? (fixed - 0.5) / (Math.PI * 2) : (now - t0) / per
      group.rotation.y = reduced && fixed == null ? 0.5 : t * Math.PI * 2 + 0.5
      if (variant >= 11 && (!reduced || fixed != null)) { group.rotation.x = tiltBase + Math.sin(t * Math.PI * 2 * 0.5) * 0.06; group.position.y = Math.sin(t * Math.PI * 2 * 0.75) * 2.5 }
      renderer.render(scene, camera)
    }
    let onScreen = true, tabShown = !document.hidden
    const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver((es) => { onScreen = es.some((x) => x.isIntersecting); visible = onScreen && tabShown }) : null
    io?.observe(host)
    const onVis = () => { tabShown = !document.hidden; visible = onScreen && tabShown }   // a hidden tab draws nothing (phone battery)
    document.addEventListener('visibilitychange', onVis)
    raf = requestAnimationFrame(frame)
    return () => { cancelAnimationFrame(raf); io?.disconnect(); document.removeEventListener('visibilitychange', onVis); scene.traverse((o) => { o.geometry?.dispose?.(); if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((x) => x.dispose?.()) }); renderer.dispose(); renderer.domElement?.remove() }
  }, [mood, size, variant])
  const glow = still ? '' : mood === 'fire' ? m.fire : mood === 'happy' ? m.happy : mood === 'oops' ? m.oops : mood === 'live' ? m.live : mood === 'think' ? m.think : ''
  return (
    <div key={mood} className={`${still || variant < 11 ? '' : m.wrap} ${glow} ${className}`} style={{ width: size, height: size, flex: 'none', position: 'relative' }} aria-hidden="true">
      <div ref={ref} style={{ width: size, height: size }} />
      {!still && mood === 'fire' && variant >= 12 ? <><i className={m.spark} style={{ '--d': '0s', '--x': '18%' }} /><i className={m.spark} style={{ '--d': '.5s', '--x': '70%' }} /><i className={m.spark} style={{ '--d': '.9s', '--x': '44%' }} /></> : null}
    </div>
  )
}
