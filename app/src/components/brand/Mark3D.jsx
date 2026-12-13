// The UCT compass as a real 3D object: "Direction A, machined satin" (owner's pick 2026-12-13, from the 3D-logo
// directions canvas). It replaces the baked 3D mark (mark3d-still/turn/face.webp + MarkTurn), whose thick bevelled
// extrusion, plastic colours and hard floor shadow read as early-2000s clip art.
//
// HOW IT IS BUILT: the vector trace of the logo (UTMark.jsx's geometry, viewBox 100) stacked in thin slices along Z
// inside a CSS 3D scene, so the edge is solid when it turns. Both faces carry one satin gradient lit from the top-left
// (one light across the whole mark, so it reads as ONE object, not separately bevelled parts); the slices between are
// dark side walls. Nothing redraws: a turn is a compositor transform on one element.
//
//   motion 'still'  faces you
//          'turn'   one eased turn, then a rest, repeating every `speed` seconds (the sidebar)
//          'spin'   turns continuously, one turn per `speed` seconds
//   turnOnHover     a mouse pointing at it plays one turn (never mid-turn, never for touch)
//   turnKey         each change plays one turn (the sidebar: when the rail opens)
// Reduced motion: it always faces you.
import { useCallback, useEffect, useId, useRef } from 'react'
import { prefersReducedMotion } from '../intro/introStorage'
import { mark3dSlices } from './mark3dGeometry'

// Satin brand colours: the logo's #67DB44 / #E23E23, lit from the top-left.
const SATIN = {
  bull: ['#9be98a', '#4fc25a', '#24813a'],
  bear: ['#ff8a6a', '#e2492e', '#9d2716'],
  bullSide: '#1d5a27',
  bearSide: '#6b1a10',
}

// Geometry: UTMark.jsx, measured off the real logo (see its header).
const ARCS = [
  { d: 'M 77.43 48.08 A 27.5 27.5 0 0 1 57.12 76.56', bull: false },
  { d: 'M 52.4 77.4 A 27.5 27.5 0 0 1 23.57 57.58', bull: true },
  { d: 'M 22.7 53.35 A 27.5 27.5 0 0 1 42.88 23.44', bull: false },
  { d: 'M 48.08 22.57 A 27.5 27.5 0 0 1 76.68 43.35', bull: true },
]
const POINT = 'M 50 1.75 Q 51.8 22 53.6 28 L 46.4 28 Q 48.2 22 50 1.75 Z'
const POINTS = [{ rot: 0, bull: true }, { rot: 90, bull: false }, { rot: 180, bull: true }, { rot: 270, bull: false }]

const TURN_EASE = 'cubic-bezier(.7,0,.25,1)'
const TURN_SHARE = 0.22      // in 'turn' motion, the share of each period spent turning
const HOVER_TURN_MS = 1100
// A turn someone asked for (hover, the rail opening) moves on the very first frame and settles gently: an ease-out.
// TURN_EASE (ease-in-out) barely moves for its first ~200 ms, which read as a late start beside the opening rail.
const ON_DEMAND_EASE = 'cubic-bezier(0.22, 0.75, 0.25, 1)'

function Shapes({ bull, bear }) {
  return (
    <>
      <g fill="none" strokeWidth="11">
        {ARCS.map((a) => <path key={a.d} d={a.d} stroke={a.bull ? bull : bear} />)}
      </g>
      {POINTS.map((p) => (
        <path key={p.rot} d={POINT} fill={p.bull ? bull : bear} transform={p.rot ? `rotate(${p.rot} 50 50)` : undefined} />
      ))}
      <rect x="48.75" y="30" width="2.5" height="20.6" fill={bull} />
      <rect x="48.75" y="50.6" width="2.5" height="20.4" fill={bear} />
      <path d="M 42.9 33.5 L 57.1 33.5 L 42.9 67.7 Z" fill={bull} />
      <path d="M 57.1 33.5 L 57.1 67.7 L 42.9 67.7 Z" fill={bear} />
    </>
  )
}

function Gradient({ id, stops }) {
  return (
    <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="22" y1="6" x2="78" y2="94">
      <stop offset="0" stopColor={stops[0]} />
      <stop offset="0.55" stopColor={stops[1]} />
      <stop offset="1" stopColor={stops[2]} />
    </linearGradient>
  )
}

export default function Mark3D({
  size = 46,
  motion = 'still',
  speed = 9,
  tilt = 6,
  turnOnHover = false,
  turnKey,
  spinRef,
  className,
  style,
  onPointerEnter: onPointerEnterProp,
  ...rest
}) {
  const uid = useId().replace(/:/g, '')
  const spinEl = useRef(null)
  const periodic = useRef(null)
  const hoverAnim = useRef(null)

  const setSpin = useCallback((el) => {
    spinEl.current = el
    if (typeof spinRef === 'function') spinRef(el)
  }, [spinRef])

  useEffect(() => {
    const el = spinEl.current
    if (!el || typeof el.animate !== 'function' || prefersReducedMotion()) return undefined
    const dur = Math.max(1, Number(speed) || 9) * 1000
    let anim = null
    if (motion === 'spin') {
      anim = el.animate([{ transform: 'rotateY(0deg)' }, { transform: 'rotateY(360deg)' }], { duration: dur, iterations: Infinity })
    } else if (motion === 'turn') {
      anim = el.animate([
        { transform: 'rotateY(0deg)', easing: TURN_EASE },
        { transform: 'rotateY(360deg)', offset: TURN_SHARE },
        { transform: 'rotateY(360deg)' },
      ], { duration: dur, iterations: Infinity })
    }
    periodic.current = anim ? { anim, dur } : null
    return () => { anim?.cancel(); periodic.current = null }
  }, [motion, speed])

  useEffect(() => () => hoverAnim.current?.cancel(), [])

  // One eased turn, on demand (hover, or a `turnKey` bump). Never on top of a turn already playing.
  const playTurn = useCallback(() => {
    if (motion === 'spin') return
    const el = spinEl.current
    if (!el || typeof el.animate !== 'function' || prefersReducedMotion()) return
    if (hoverAnim.current?.playState === 'running') return
    const p = periodic.current
    if (p) {
      const t = Number(p.anim.currentTime) || 0
      if (t % p.dur < p.dur * TURN_SHARE) return   // already mid-turn: let it finish
    }
    hoverAnim.current = el.animate([{ transform: 'rotateY(0deg)' }, { transform: 'rotateY(360deg)' }],
      { duration: HOVER_TURN_MS, easing: ON_DEMAND_EASE })
  }, [motion])

  // `turnKey`: each change plays one turn (the sidebar bumps it when the rail opens). The first value never does.
  const lastKey = useRef(turnKey)
  useEffect(() => {
    if (turnKey === lastKey.current) return
    lastKey.current = turnKey
    playTurn()
  }, [turnKey, playTurn])

  const onPointerEnter = useCallback((e) => {
    onPointerEnterProp?.(e)
    if (!turnOnHover) return
    if (e?.pointerType && e.pointerType !== 'mouse') return
    playTurn()
  }, [turnOnHover, onPointerEnterProp, playTurn])

  const idB = `${uid}-b`
  const idR = `${uid}-r`
  const slices = mark3dSlices(size)
  const sliceStyle = { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', overflow: 'visible' }

  return (
    <div
      {...rest}
      className={className}
      onPointerEnter={onPointerEnter}
      aria-hidden="true"
      style={{ position: 'relative', width: size, height: size, perspective: size * 4.5, flexShrink: 0, ...style }}
    >
      <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true" focusable="false">
        <defs>
          <Gradient id={idB} stops={SATIN.bull} />
          <Gradient id={idR} stops={SATIN.bear} />
        </defs>
      </svg>
      <div style={{ position: 'absolute', inset: 0, transformStyle: 'preserve-3d', transform: `rotateX(${tilt}deg)` }}>
        <div ref={setSpin} data-mark3d-spin="" style={{ position: 'absolute', inset: 0, transformStyle: 'preserve-3d' }}>
          {slices.map(({ z, face }, i) => (
            <svg key={i} viewBox="0 0 100 100" focusable="false" style={{ ...sliceStyle, transform: `translateZ(${z.toFixed(2)}px)` }}>
              <Shapes bull={face ? `url(#${idB})` : SATIN.bullSide} bear={face ? `url(#${idR})` : SATIN.bearSide} />
            </svg>
          ))}
        </div>
      </div>
    </div>
  )
}
