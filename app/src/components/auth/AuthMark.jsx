import s from './AuthShell.module.css'

/** The compass mark, huge, behind the sign-in window. Geometry is UTMark.jsx's vector trace (100x100 box), kept in
 *  sync by copy as favicon.svg and tools/make_og_coming_soon.py are.
 *
 *  ⭐ CHEAP TO KEEP ALIVE. The ring is its OWN svg layer, so its slow turn is a CSS transform on a whole element (the
 *  compositor moves it; the svg is never repainted). The breath is opacity + scale on the wrapper, also compositor-only.
 *  Blur and brightness appear only in the one-time intro. */
const ARCS = [
  ['M 77.43 48.08 A 27.5 27.5 0 0 1 57.12 76.56', '#E23E23'],
  ['M 52.4 77.4 A 27.5 27.5 0 0 1 23.57 57.58', '#67DB44'],
  ['M 22.7 53.35 A 27.5 27.5 0 0 1 42.88 23.44', '#E23E23'],
  ['M 48.08 22.57 A 27.5 27.5 0 0 1 76.68 43.35', '#67DB44'],
]
const POINT = 'M 50 1.75 Q 51.8 22 53.6 28 L 46.4 28 Q 48.2 22 50 1.75 Z'
const POINTS = [[0, '#67DB44'], [90, '#E23E23'], [180, '#67DB44'], [270, '#E23E23']]

export default function AuthMark({ intro = false, celebrating = false }) {
  return (
    <div
      className={`${s.mark} ${intro ? s.intro : ''} ${celebrating ? s.celebrating : ''}`}
      data-auth-mark=""
      data-intro={String(intro)}
      data-celebrating={String(celebrating)}
      aria-hidden="true"
    >
      <div className={s.breath}>
        <div className={s.focus}>
          <svg className={s.ring} viewBox="0 0 100 100" focusable="false">
            <g fill="none" strokeWidth="11">
              {ARCS.map(([d, c]) => <path key={d} className={s.arc} d={d} stroke={c} />)}
            </g>
          </svg>
          <svg className={s.still} viewBox="0 0 100 100" focusable="false">
            {POINTS.map(([deg, c]) => <path key={deg} d={POINT} fill={c} transform={deg ? `rotate(${deg} 50 50)` : undefined} />)}
            <rect x="48.75" y="30" width="2.5" height="20.6" fill="#67DB44" />
            <rect x="48.75" y="50.6" width="2.5" height="20.4" fill="#E23E23" />
            <path d="M 42.9 33.5 L 57.1 33.5 L 42.9 67.7 Z" fill="#67DB44" />
            <path d="M 57.1 33.5 L 57.1 67.7 L 42.9 67.7 Z" fill="#E23E23" />
          </svg>
        </div>
      </div>
    </div>
  )
}
