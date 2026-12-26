// What the page hides while this tab is recorded (2026-12-26). In the recorder's chunk.
//
// A recording shows the tab as it is, so the hiding is done on the LIVE page, from the moment the tab is shared
// until the moment it stops being shared:
//   always                      what a picture always blanks and a style rule can reach (shot/shotMask.js
//                               ALWAYS_MASKED: two-factor setup, a newly made API token, session IPs) is blurred
//   with "Hide my amounts" on   the app's own privacy mode is held on (lib/privacyMode.js: the member's figures
//                               read as dots), and what a picture blanks as the member's own book is blurred: the
//                               private Terminal panels, anything marked data-report-private, a chart that draws
//                               the member's trades or stands behind an open position tool, and the whole page on
//                               NUMBER_BLANK_PATHS
// ⛔ WHAT IT CANNOT DO. A picture rewrites a copy of the page, so it can take an email address or an account number
// out of a sentence. A recording cannot: text is recorded as the member sees it. The row says the recording shows
// the tab as it is, and the member watches it before anything is sent.
// ⛔ ONE LIST. The marks and the panel codes are shotMask.js's own exports: a place added there is hidden here too.
// ⛔ NOTHING IS LEFT BEHIND. The returned function takes off everything this put on, and privacy mode goes back to
// what the member's own setting last asked for (also when they changed it while the tab was recording).
import { ALWAYS_MASKED, AMOUNTS_MARK, CHART_PLOT, NUMBER_BLANK_PATHS, PRIVATE_MARK, PRIVATE_PANEL_CODES } from '../shot/shotMask'

/** On <html> while the tab is shared: 'hide' (the member's amounts are hidden) or 'show'. */
export const RECORDING_ATTR = 'data-recording'
/** Beside it, on a page whose every number is the member's own. */
export const BOOK_ATTR = 'data-recording-book'
const STYLE_ID = 'uct-recording-mask'
const BLUR = 'filter: blur(14px) !important;'

/** The style sheet that is on the page while the tab is shared. Pure. */
export function maskCss() {
  const on = `:root[${RECORDING_ATTR}]`
  const hide = `:root[${RECORDING_ATTR}="hide"]`
  const always = ALWAYS_MASKED.split(',').map((s) => `${on} ${s.trim()}`).join(', ')
  const book = [
    `${hide} [${PRIVATE_MARK}]`,
    ...PRIVATE_PANEL_CODES.map((code) => `${hide} section[data-code="${code}"]`),
    `${hide} [${AMOUNTS_MARK}] ${CHART_PLOT}`,
    `${hide}[${BOOK_ATTR}] main`,
  ].join(', ')
  // a rule of its own: an engine that does not know :has() drops the whole rule it stands in
  const behind = `${hide}:has([${PRIVATE_MARK}]) ${CHART_PLOT}`
  return `${always} { ${BLUR} }\n${book} { ${BLUR} }\n${behind} { ${BLUR} }\n`
}

/**
 * Privacy mode is put on and KEPT on, whatever asks for it to go, until the returned function is called; then it is
 * what the app last asked for. (components/a11y/DisplayPrefsHost.jsx writes the attribute when the member's setting
 * changes: a change made while the tab records is remembered here and applied when the recording ends.)
 */
function holdPrivacy(root) {
  let want = root.dataset.privacy === 'on'
  let mine = 0
  const keep = () => {
    if (root.dataset.privacy === 'on') return
    mine += 1
    root.dataset.privacy = 'on'
  }
  let watch = null
  const read = (records) => {
    let theirs = false
    for (let i = 0; i < records.length; i += 1) {
      if (mine > 0) mine -= 1
      else theirs = true
    }
    if (!theirs) return
    want = root.dataset.privacy === 'on'
    keep()
  }
  keep()
  // the write above is not watched: only what comes after it
  mine = 0
  if (typeof MutationObserver === 'function') {
    watch = new MutationObserver(read)
    watch.observe(root, { attributes: true, attributeFilter: ['data-privacy'] })
  }
  return () => {
    if (watch) {
      read(watch.takeRecords())
      watch.disconnect()
    }
    if (want) root.dataset.privacy = 'on'
    else delete root.dataset.privacy
  }
}

/**
 * The tab is shared from now: the page hides what it must. `hide`: "Hide my amounts" is on.
 * Returns the function that takes it all off again (calling it twice does nothing the second time).
 */
export function startMask({ hide = true, doc = document, win = window } = {}) {
  const root = doc.documentElement
  let style = doc.getElementById(STYLE_ID)
  if (!style) {
    style = doc.createElement('style')
    style.id = STYLE_ID
    style.textContent = maskCss()
    doc.head.appendChild(style)
  }
  root.setAttribute(RECORDING_ATTR, hide ? 'hide' : 'show')
  const isBook = (pathname) => hide && NUMBER_BLANK_PATHS.includes(String(pathname || ''))
  // the member may change page while it records: the page is read again a few times a second
  const page = () => {
    if (isBook(win.location?.pathname)) root.setAttribute(BOOK_ATTR, '')
    else root.removeAttribute(BOOK_ATTR)
  }
  page()
  const timer = win.setInterval(page, 250)
  // ⛔ A page whose every number is the member's own must be covered BEFORE it is drawn, not a quarter of a second
  // after (its figures can come straight from memory, and a recording keeps every frame). The browser says where it
  // is about to go, before the page changes; every engine that can record one tab has this. It only ever puts the
  // cover ON: taking it off is the timer's, once the page it covered has gone.
  const nav = win.navigation
  const onNavigate = (e) => {
    let path = ''
    try { path = new URL(e?.destination?.url, win.location?.href).pathname } catch { return }
    if (isBook(path)) root.setAttribute(BOOK_ATTR, '')
  }
  const hears = hide && typeof nav?.addEventListener === 'function'
  if (hears) nav.addEventListener('navigate', onNavigate)
  const release = hide ? holdPrivacy(root) : () => {}
  let done = false
  return () => {
    if (done) return
    done = true
    win.clearInterval(timer)
    if (hears) { try { nav.removeEventListener('navigate', onNavigate) } catch { /* it is going away */ } }
    release()
    root.removeAttribute(RECORDING_ATTR)
    root.removeAttribute(BOOK_ATTR)
    style.remove()
  }
}
