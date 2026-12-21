import styles from './MoreDoor.module.css'

/* MoreDoor: the VISIBLE door to a menu that right-click and a 500 ms hold (useLongPress) also open.
 *
 * Apple's HIG: an action reachable only through a hidden gesture needs a visible way in. A hold is invisible, so
 * every surface whose menu a hold opens also draws this "⋯" on touch devices, and it opens THE SAME menu: the
 * caller passes the very handler its long-press calls (one menu definition, never a second copy).
 *
 *   <MoreDoor label={`${tab.label} tab`} onOpen={(e) => openTabMenu(e, tab)} />
 *
 * `onOpen` receives an event-shaped snapshot anchored on the button (clientX = its centre, clientY = its bottom
 * edge, currentTarget/target = the button), the same shape useLongPress hands its handler, so a handler that reads
 * `e.clientX`, `e.currentTarget.ownerDocument` or calls `e.preventDefault()` works unchanged.
 *
 * Shown only on touch (MoreDoor.module.css: a coarse pointer, or no hover at all); a mouse desktop never sees it,
 * since right-click is its door. 44x44 tap target (--tap-min), named "More actions for <label>".
 * Rail: tests/test_touch_menu_paths.py (every long-press menu has this door or a written exemption).
 */
export function doorEvent(btn) {
  const r = btn.getBoundingClientRect()
  return {
    type: 'moredoor', pointerType: 'touch',
    clientX: r.left + r.width / 2, clientY: r.bottom,
    target: btn, currentTarget: btn, nativeEvent: null,
    button: 0, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
    preventDefault() {}, stopPropagation() {},
  }
}

export default function MoreDoor({ label, onOpen, className = '', buttonRef = null, ...rest }) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className={className ? `${styles.door} ${className}` : styles.door}
      aria-label={`More actions for ${label}`}
      aria-haspopup="menu"
      data-more-door=""
      // The door's own press must not start the row's hold, swipe or drag it sits in.
      onPointerDown={(e) => e.stopPropagation()}
      // touch-menu: this IS the visible touch door; it only keeps a right-click on it from reaching the row's menu
      onContextMenu={(e) => e.stopPropagation()}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); onOpen?.(doorEvent(e.currentTarget)) }}
      {...rest}
    >
      <span className={styles.glyph} aria-hidden="true">⋯</span>
    </button>
  )
}
