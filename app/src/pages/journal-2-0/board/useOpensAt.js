// Where a board, or one of the Journal's pages, is scrolled to when it opens. To the app they are all one page (lib/routePageKey.js), so what
// Layout.jsx does for whole pages is done for them here: one that is opened starts at its top, before it is painted, and Back or Forward puts
// it where the member left it (lib/scrollMemo.js; Layout.jsx fills it as the page is scrolled). Until 2026-12-31 a page kept the scrolling of
// the page before it, so Community opened half way down after Accounts, and Back to a board was its top.
import { useEffect, useLayoutEffect, useRef } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'
import { rememberScroll, restoreScroll, savedScroll } from '../../../lib/scrollMemo'

/** `spot`: what is open, a board by its id, a page by its path. `own`: the boards are the member's own, not the ones that stand in until those are
 *  read. `leaving`: the address is still the one before, and follows. Returns the ref of the element that all of it is in. */
export default function useOpensAt(spot, { own = true, leaving = false } = {}) {
  const shell = useRef(null)
  const { key, pathname, search } = useLocation()
  const type = useNavigationType()
  const path = pathname + search
  const shown = useRef({ spot, own, key, path })
  const back = useRef(null)      // the entry of the history Back or Forward came to, until it is painted
  const left = useRef(null)      // the entry that was left and where it stood: what rememberScroll takes
  const stop = useRef(null)

  useLayoutEffect(() => {
    back.current = type === 'POP' ? key : null
    const frame = requestAnimationFrame(() => { back.current = null })       // an address opens its board one step later, in the same frame
    return () => cancelAnimationFrame(frame)
  }, [key, type])

  useLayoutEffect(() => {
    const was = shown.current
    shown.current = { spot, own, key, path }
    if (was.spot === spot || was.own !== own) return
    stop.current?.()
    // A pressed tab opens its board before the address changes, so the jump to the top is counted as scrolling of the entry that is left.
    left.current = was.key !== key || leaving ? [was.key, was.path, savedScroll(was.key, was.path, { keyOnly: true })] : null
    const y = back.current === key && !leaving ? savedScroll(key, path, { keyOnly: true }) : 0
    for (let up = shell.current; up; up = up.parentElement) if (up.scrollTop > 0) up.scrollTop = 0
    const main = shell.current?.closest('main')
    stop.current = main && y > 0 ? restoreScroll(main, y) : null
  }, [spot, own, key, path, leaving])

  useEffect(() => {
    if (left.current && left.current[0] !== key) rememberScroll(...left.current)
    left.current = null
  }, [key])
  useEffect(() => () => stop.current?.(), [])
  return shell
}
