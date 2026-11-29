import { afterPaint } from './afterPaint'

/** Scroll `row` into view ({block,inline}: 'nearest') once the frame has laid it out, and only when it is not wholly
 *  visible (Watchlists' selection effect: no layout read in the key task). Returns the cancel. */
export function scrollRowWhenOut(row) {
  const go = () => { if (row.isConnected) row.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }
  if (typeof IntersectionObserver === 'function') {
    let done = false
    const io = new IntersectionObserver((entries) => {
      if (done) return
      done = true
      io.disconnect()
      const e = entries[entries.length - 1]
      if (!e || e.intersectionRatio < 0.999) go()
    }, { threshold: [0, 1] })
    io.observe(row)
    return () => { done = true; io.disconnect() }
  }
  return afterPaint(go)
}
