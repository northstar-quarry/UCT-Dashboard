// app/src/components/chart/menuKeys.js
//
// A SMALL MENU WORKED FROM THE KEYBOARD (member-experience audit 2026-12-21, keyboard and screen-reader gaps).
// A `role="menu"` tells a screen reader that the arrow keys move between its rows. Two menus said so and did not:
// the studio's "More ways" and the indicator inspector's "More actions". Both now share these keys:
//   Down / Up     the next / previous row that can be pressed, wrapping at the ends
//   Home / End    the first / last row
//   Escape        closes the menu, and the caller puts focus back on the button that opened it
//   Tab           closes it and lets focus move on (a menu left open behind the focus is a trap for the next press)
// No React and no state: the rows are read from the menu element when a key arrives, so a row that is disabled or
// not drawn this time is never a stop.

const ROWS = '[role="menuitem"]:not(:disabled):not([aria-disabled="true"])'

/** The rows of `menuEl` that can be pressed, in the order they are drawn. */
export function menuRows(menuEl) {
  return menuEl && typeof menuEl.querySelectorAll === 'function' ? [...menuEl.querySelectorAll(ROWS)] : []
}

/** Which row a key moves to: an index into `count` rows from `at` (-1 = focus is on none of them), or null for a key
 *  that moves nothing. */
export function nextRow(key, at, count) {
  if (!(count > 0)) return null
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  if (key === 'ArrowDown') return at < 0 ? 0 : (at + 1) % count
  if (key === 'ArrowUp') return at < 0 ? count - 1 : (at - 1 + count) % count
  return null
}

/** Put focus on the menu's first row (call it once the menu is drawn). True when a row took it. */
export function focusFirstRow(menuEl) {
  const rows = menuRows(menuEl)
  if (!rows.length) return false
  rows[0].focus()
  return true
}

/**
 * The menu element's `onKeyDown`.
 * @param {KeyboardEvent|object} e   the key event; `e.currentTarget` is the menu
 * @param {{onClose?: (why: 'escape'|'tab') => void}} [opts]
 * @returns {boolean} true when the key was this menu's
 */
export function menuKeyDown(e, { onClose } = {}) {
  if (!e || !e.currentTarget) return false
  if (e.key === 'Escape') {
    // the menu's own: a dialog or a dock around it must not close on the same press
    e.preventDefault()
    e.stopPropagation()
    if (onClose) onClose('escape')
    return true
  }
  if (e.key === 'Tab') {
    if (onClose) onClose('tab')
    return true
  }
  const rows = menuRows(e.currentTarget)
  const doc = e.currentTarget.ownerDocument || (typeof document !== 'undefined' ? document : null)
  const to = nextRow(e.key, rows.indexOf(doc ? doc.activeElement : null), rows.length)
  if (to === null) return false
  e.preventDefault()
  e.stopPropagation()
  rows[to].focus()
  return true
}
