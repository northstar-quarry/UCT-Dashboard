// app/src/components/chart/dialogKeys.js
//
// A SMALL DIALOG THAT BEHAVES LIKE ONE FROM THE KEYBOARD (member-experience audit 2026-12-21). The indicator alert
// form said `role="dialog"` and had none of what that promises: Tab walked out of it into the chart behind, Escape
// did nothing, and closing it left focus on the page. These are the three rules, with no React in them:
//   tabStays    Tab from the last control goes to the first, Shift+Tab from the first to the last;
//   (Escape is the dialog's own `onKeyDown`, one line at the call site);
//   focusBack   when it closes, focus returns to what opened it, or to a stand-in when that is gone.

const STOPS = 'a[href], button, input, select, textarea, [tabindex]'

/** The controls of `root` that Tab stops on, in order: enabled, not hidden, not taken out of the tab order. */
export function tabStops(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return []
  return [...root.querySelectorAll(STOPS)].filter((el) => !el.disabled && el.tabIndex >= 0
    && el.getAttribute('aria-hidden') !== 'true' && el.type !== 'hidden' && !el.closest('[hidden]'))
}

/**
 * Keep Tab inside the dialog. Call from the dialog root's `onKeyDown`.
 * @returns {boolean} true when the key was wrapped (focus moved by this function, not the browser)
 */
export function tabStays(e, root) {
  if (!e || e.key !== 'Tab' || !root) return false
  const stops = tabStops(root)
  if (!stops.length) return false
  const doc = root.ownerDocument || document
  const at = stops.indexOf(doc.activeElement)
  const outside = at < 0 && !root.contains(doc.activeElement)
  const to = e.shiftKey ? (at === 0 || outside ? stops[stops.length - 1] : null) : (at === stops.length - 1 || outside ? stops[0] : null)
  if (!to) return false
  e.preventDefault()
  to.focus()
  return true
}

/**
 * Put focus back when the dialog has closed.
 * ⛔ ONLY WHEN FOCUS IS LOST (on the page body, or on something that is gone): a member who closed it by pressing
 * somewhere else has put focus there themselves.
 * @param {object|null} opener             what had focus when the dialog opened
 * @param {() => (object|null)} [standIn]  where to go when the opener is gone (a menu row that has closed)
 * @returns {boolean} true when something took focus
 */
export function focusBack(opener, standIn = null, doc = typeof document !== 'undefined' ? document : null) {
  if (!doc) return false
  const active = doc.activeElement
  if (active && active !== doc.body && active.isConnected !== false) return false
  const usable = (el) => !!el && typeof el.focus === 'function' && el.isConnected !== false && !el.disabled
  const to = usable(opener) ? opener : (typeof standIn === 'function' ? standIn() : null)
  if (!usable(to)) return false
  to.focus({ preventScroll: true })
  return true
}
