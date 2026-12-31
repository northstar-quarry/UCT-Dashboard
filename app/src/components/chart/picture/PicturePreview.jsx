// What the template looks like on the member's own chart, before it is saved: the REAL chart (`ChartPane`) on their symbol
// with these settings, drawn at the size of the chart behind this window and scaled down to fit, so its text, lines and
// panes keep their true proportions. It is a picture: nothing in it can be pressed, focused, saved or kept.
import { useLayoutEffect, useRef, useState } from 'react'
import ChartPane from '../pane/ChartPane'
import styles from './ChartFromPicture.module.css'

const STILL = Object.freeze({ liveUpdates: false, backgroundWarm: false, hotkeysActive: false, hideCountdown: true, disablePatterns: true, showDrawingTools: false })
const NOTHING = () => {}

export default function PicturePreview({ sym, tf, settings, room }) {
  const slot = useRef(null)
  const [box, setBox] = useState(null)
  useLayoutEffect(() => {
    const el = slot.current
    const read = () => setBox((b) => (b && b.w === el.clientWidth && b.h === el.clientHeight ? b : { w: el.clientWidth, h: el.clientHeight }))
    read()
    if (typeof ResizeObserver === 'undefined') return undefined
    const seen = new ResizeObserver(read)
    seen.observe(el)
    return () => seen.disconnect()
  }, [])
  // the chart's own width with its price axis (`measurePane` gives the plot); never drawn larger than life
  const wide = Math.max(room ? room.w + 76 : 1100, box?.w || 0)
  const scale = box?.w ? box.w / wide : 0
  return (
    <div ref={slot} className={styles.preview} role="img" aria-label={`${sym} with these settings`}>
      {scale > 0 && (
        <div className={styles.stage} inert style={{ width: wide, height: box.h / scale, transform: `scale(${scale})` }}>
          <ChartPane sym={sym} tf={tf} density="full" showTfBar stored={settings} onStore={NOTHING} stockChartProps={STILL} />
        </div>
      )}
    </div>
  )
}
