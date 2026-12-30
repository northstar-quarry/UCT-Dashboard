import { useEffect, useRef } from 'react'
import p from '../pageParts.module.css'

/** Said where something was just taken off a list, with the way to put it back. It goes by itself after ten seconds.
 *  `isPrivate`: what it names is money. */
export default function RemovedLine({ what, isPrivate = false, onUndo, onDone }) {
  const done = useRef(onDone)
  useEffect(() => { done.current = onDone })
  useEffect(() => {
    const t = setTimeout(() => done.current(), 10000)
    return () => clearTimeout(t)
  }, [what])
  return (
    <p className={p.quiet} role="status" style={{ marginBottom: 10 }}>
      Removed <span data-private={isPrivate || undefined}>{what}</span>. <button type="button" className={p.link} onClick={onUndo}>Undo</button>
    </p>
  )
}
