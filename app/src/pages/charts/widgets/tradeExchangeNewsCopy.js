// The News widget's one clipboard door (feed row, ⋯ menu, explanation, Saved Headlines).

/** Copy `text` exactly as given: the async clipboard, else the legacy copy command
 *  (a browser that blocks both gets `false`, never a thrown error).
 *  `fromEl` is the clicked element: the copy runs in ITS window. ⛔ A widget in a pop-out
 *  window is a portal, so this module's globals are the main tab's: the main tab's
 *  clipboard refuses a write while the pop-out has focus ("Document is not focused"), and
 *  the fallback then selected a textarea in the unfocused main document and copied
 *  nothing (owner 12-27: "copy headline stopped working sometimes"). */
export async function copyText(text, fromEl = null) {
  const doc = fromEl?.ownerDocument || (typeof document !== 'undefined' ? document : null)
  const win = doc?.defaultView || (typeof window !== 'undefined' ? window : null)
  try {
    if (win?.navigator?.clipboard?.writeText) {
      await win.navigator.clipboard.writeText(text)
      return true
    }
  } catch { /* fall through to the legacy path */ }
  if (!doc?.body) return false
  const back = doc.activeElement
  try {
    const ta = doc.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    doc.body.appendChild(ta)
    ta.select()
    const ok = doc.execCommand?.('copy') === true
    ta.remove()
    return ok
  } catch {
    return false
  } finally {
    // the textarea took focus: hand it back (the row button, the menu's anchor) for the keyboard
    try { if (back && back !== doc.body && back.isConnected) back.focus({ preventScroll: true }) } catch { /* ignore */ }
  }
}
