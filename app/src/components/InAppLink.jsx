// A link to a page of the app, for a piece that may be drawn where there is no router (a card in a note). A plain press goes there
// at once; an `<a href>` alone loads the whole app again. Ctrl, Cmd, Shift and the middle button stay the browser's.
import { useContext } from 'react'
import { UNSAFE_NavigationContext } from 'react-router-dom'

const plain = (e) => !e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey

export default function InAppLink({ href, onClick = null, children, ...rest }) {
  const router = useContext(UNSAFE_NavigationContext)?.navigator || null
  const go = (e) => {
    if (router && plain(e)) { e.preventDefault(); router.push(href) }
    onClick?.(e)
  }
  return <a {...rest} href={href} onClick={go}>{children}</a>
}
