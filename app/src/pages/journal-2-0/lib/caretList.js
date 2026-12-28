// The box of a list that opens while one writes ("/", "[[", ":"): under the line of the caret, above it where there is no
// room below, always inside the part of the window one can see (a phone's keyboard covers the rest). It is placed again
// when the note scrolls and when its rows change: a list that gets shorter stays beside the caret.
// `rows` is the element the list is drawn in, `caret()` answers where the caret is now, or nothing.
export default function caretList(rows, className, caret) {
  const box = document.createElement('div')
  box.className = className
  box.style.position = 'fixed'
  box.style.zIndex = 9999
  box.appendChild(rows)
  document.body.appendChild(box)
  const seen = window.visualViewport
  const place = () => {
    const at = caret()
    if (!at) return
    const h = box.offsetHeight
    const floor = (seen ? Math.min(window.innerHeight, seen.offsetTop + seen.height) : window.innerHeight) - 8
    let top = at.bottom + 6
    if (h && top + h > floor) {
      const above = at.top - 6 - h
      top = above >= 8 ? above : Math.max(8, floor - h)
    }
    box.style.left = `${Math.max(8, Math.min(at.left, window.innerWidth - box.offsetWidth - 8))}px`
    box.style.top = `${top}px`
  }
  place()
  const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null
  watch?.observe(box)
  window.addEventListener('scroll', place, true)
  window.addEventListener('resize', place)
  seen?.addEventListener('resize', place)
  return {
    box,
    place,
    close() {
      watch?.disconnect()
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
      seen?.removeEventListener('resize', place)
      box.remove()
    },
  }
}
