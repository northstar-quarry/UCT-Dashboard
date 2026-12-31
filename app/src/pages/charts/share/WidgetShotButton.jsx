import { useContext, useLayoutEffect, useRef } from 'react'
import UIcon from '../../../components/ui/UIcon'
import { WidgetShotContext, markFoot, warmShot } from './widgetShotContext'
import s from './WidgetShotButton.module.css'

const LABEL = 'Share a picture of this widget'

/** The camera in the frame's window controls. Hidden by CSS while the widget's footer carries its own (data-shot-foot),
 *  so there is always exactly one and nothing re-renders to decide which. */
export function HeaderShotButton({ onShot, className = '' }) {
  if (!onShot) return null
  return (
    <button type="button" className={`${className} ${s.head}`} data-shot-head="" data-guide="widget.sharePicture"
      aria-haspopup="dialog" aria-label={LABEL} title={LABEL} onPointerEnter={warmShot} onFocus={warmShot} onClick={(e) => onShot(e.currentTarget)}
    ><UIcon name="camera" size={15} strokeWidth={1.9} gold={false} /></button>
  )
}

/** The camera in a widget's own footer, beside its ⋯. Outside a widget frame it draws nothing. */
export function FooterShotButton({ className = '' }) {
  const ctx = useContext(WidgetShotContext)
  const ref = useRef(null)
  const on = !!ctx
  // found from the button: a widget's root ref is not set yet when its children's layout effects first run
  useLayoutEffect(() => (on ? markFoot(ref.current?.closest('[data-shot-root]')) : undefined), [on])
  if (!ctx) return null
  return (
    <button ref={ref} type="button" className={`${s.foot} ${className} charts-no-drag`} data-shot-btn="" data-guide="widget.sharePicture"
      aria-haspopup="dialog" aria-label={LABEL} title={LABEL} onPointerEnter={warmShot} onFocus={warmShot} onClick={(e) => ctx.toggle(e.currentTarget)}
    ><UIcon name="camera" size={15} gold={false} /></button>
  )
}
