// Small things the pictures of a list have in common (widgets.jsx, MatchDays.jsx).
import { useLayoutEffect, useRef } from 'react'
import UIcon from '../../../../components/ui/UIcon'
import css from './Analysis.module.css'

export const Down = () => <UIcon name="chevronDown" size={10} gold={false} />

/** What the pointer is on. Moved up by its own height where it would run out of the picture's bottom. */
export function Tip({ x, y, width, children }) {
  const el = useRef(null)
  useLayoutEffect(() => {
    const room = el.current.offsetParent?.clientHeight || Infinity
    el.current.style.top = `${Math.max(0, Math.min(y, room - el.current.offsetHeight))}px`
  })
  return <div ref={el} className={css.tip} style={x > width / 2 ? { right: width - x + 12 } : { left: x + 12 }} aria-hidden="true">{children}</div>
}
