// Playing a report's recording back (2026-12-26): in the panel before it is sent, and in the Admin inbox after.
//
// A recording written by the browser's own recorder carries no length, so a player shows no timeline for it until
// it has played through once. Going to the end once makes the browser work the length out; then it goes back to the
// start. Used as the video's onLoadedMetadata.
export function knowLength(e) {
  const video = e?.currentTarget || e
  if (!video || video.duration !== Infinity) return
  const back = () => {
    video.removeEventListener('timeupdate', back)
    try { video.currentTime = 0 } catch { /* not seekable: it plays from where it is */ }
  }
  video.addEventListener('timeupdate', back)
  try { video.currentTime = 1e101 } catch { video.removeEventListener('timeupdate', back) }
}

/**
 * How long a recording really is, as this browser will play it. The clock alone says too much: the picture of a page
 * that stands still ends at its last change, and the player would then show a shorter time than the row.
 * A promise of the seconds, or of 0 when the browser did not say within `wait`; null where it cannot play this kind
 * of file at all (nothing is waited for).
 */
export function lengthOf(blob, wait = 1500) {
  let video = null
  try {
    video = document.createElement('video')
    if (typeof video.canPlayType !== 'function' || !video.canPlayType(blob.type)) return null
  } catch { return null }
  return new Promise((resolve) => {
    let url = ''
    let timer = 0
    let over = false
    const end = (seconds) => {
      if (over) return
      over = true
      clearTimeout(timer)
      try { video.removeAttribute('src'); video.load() } catch { /* nothing to let go of */ }
      try { URL.revokeObjectURL(url) } catch { /* already gone */ }
      resolve(Number.isFinite(seconds) && seconds > 0 ? seconds : 0)
    }
    const read = () => { if (Number.isFinite(video.duration) && video.duration > 0) end(video.duration) }
    video.addEventListener('durationchange', read)
    video.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(video.duration)) { read(); return }
      // no length written in the file: going to the end makes the browser work it out (knowLength, above)
      try { video.currentTime = 1e101 } catch { end(0) }
    })
    video.addEventListener('error', () => end(0))
    timer = setTimeout(() => end(0), wait)
    try {
      url = URL.createObjectURL(blob)
      video.muted = true
      video.preload = 'metadata'
      video.src = url
    } catch { end(0) }
  })
}

/** A player opened from inside a layer that was itself lifted above the app (the report card over a dialog, the
 *  ticker popup) must sit above that layer: the same rule as the picture's preview (PictureRow.jsx). The z-index
 *  to open it at, or undefined for the app's own. */
export function liftAbove(el) {
  let host = el
  while (host?.parentElement && host.parentElement !== document.body) host = host.parentElement
  const z = host ? parseInt(getComputedStyle(host).zIndex, 10) : NaN
  return Number.isFinite(z) && z >= 1000 ? z + 1 : undefined
}
