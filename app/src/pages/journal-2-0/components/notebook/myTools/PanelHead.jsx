import { useEffect, useRef } from 'react'
import UIcon from '../../../../../components/ui/UIcon'
import p from '../library/parts.module.css'

/** A page inside a window (My tools, the template manager): the way back (Escape does the same), and the page's heading,
 *  which takes focus when the page opens unless the page puts focus on its own field (rename, delete). `headRef`: the
 *  heading, for a caller that moves focus itself. */
export default function PanelHead({ title, onBack, focusHeading = true, backLabel = 'Back to your widgets', headRef = null }) {
  const own = useRef(null)
  const ref = headRef || own
  useEffect(() => { if (focusHeading) ref.current?.focus() }, [focusHeading, ref])
  return (
    <div className={p.pageHead}>
      <button type="button" className={`${p.btn} ${p.icon}`} onClick={onBack} aria-label={backLabel} title={backLabel}>
        <UIcon name="chevronLeft" size={16} gold={false} />
      </button>
      <h3 ref={ref} className={p.pageTitle} tabIndex={-1} data-panel-heading="">{title}</h3>
    </div>
  )
}
