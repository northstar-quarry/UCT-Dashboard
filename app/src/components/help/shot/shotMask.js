// What a picture of the page must not show (Release 3 spec C5). It runs on the COPY the capture makes (inside the
// library's onCloneNode hook): the live page is never touched, so nothing flickers and nothing can be left masked.
//
// With "Hide my amounts" on, or the app's privacy mode on:
//   1  [data-private], [data-private-chart]  the element keeps its box and becomes a grey block
//   2  [data-private-tone]                   its colour goes (green or red IS the private part)
//   3  numbers inside the member's own book  the private Terminal panels, anything marked data-report-private, and
//                                            the whole page on NUMBER_BLANK_PATHS: digits become bullets, fields
//                                            lose their value, charts drawn on a canvas are hidden. Labels and
//                                            symbols stay readable.
// Always, whatever the switch says:
//   4  [data-report-mask]                    blanked as in 1 (two-factor setup, a newly made API token)
//   5  email addresses                       in text and in fields
//   6  broker account numbers                as the brokers send them masked ("****1234")
//   7  password fields                       value removed
//
// ⛔ WHAT IT CANNOT REACH: "My trades" markers drawn on a chart canvas, and any new place that prints the member's
// money without one of these marks. reportMask.census.test.js holds the marks this file relies on in their files.

/** TerminalShell.jsx puts data-code={panel.code} on each panel's <section>. These panels print the member's book. */
export const PRIVATE_PANEL_CODES = ['SIZE', 'CHK', 'PLAN', 'PERF', 'MYH', 'RISK']
/** Pages that are the member's book from top to bottom: every number in <main> is blanked. */
export const NUMBER_BLANK_PATHS = ['/portfolio-heat']
/** Rule 4. The second selector is the newly made token in the Journal's Personal API card: that file belongs to
 *  another lane, so it is found by the test id it already carries. */
export const ALWAYS_MASKED = '[data-report-mask], [data-testid="personal-api-new-token"]'
/** Rule 3's own mark, for a container outside the Terminal (chart/PositionPanel.jsx). */
export const PRIVATE_MARK = 'data-report-private'
/** The capture puts this on the image that stands for a <canvas> in the copy (the copy carries no tag to tell). */
export const CANVAS_MARK = 'data-shot-canvas'

const BULLET = '•'
const DIGITS = /\d[\d,.]*/g
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
const BROKER_NUMBER = /[*•xX·.]{3,}\s?\d{3,6}/g

const bullets = (n) => BULLET.repeat(Math.max(1, n))
const blankDigits = (s) => s.replace(DIGITS, (m) => bullets(Math.min(4, m.length)))
const blankEmails = (s) => s.replace(EMAIL, (m) => bullets(Math.min(12, m.length)))
const blankBrokerNumbers = (s) => s.replace(BROKER_NUMBER, (m) => bullets(Math.min(8, m.length)))

const important = (el, prop, value) => { try { el.style?.setProperty(prop, value, 'important') } catch { /* no style here */ } }

const isField = (el) => /^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName || '')

/** A field in the copy shows its `value` attribute (the library writes the live value there). */
function fieldValue(el) {
  const attr = el.getAttribute('value')
  if (attr != null && attr !== '') return attr
  return el.tagName === 'TEXTAREA' ? String(el.textContent || '') : ''
}
function setFieldValue(el, value) {
  if (value) el.setAttribute('value', value)
  else el.removeAttribute('value')
  try { el.value = value } catch { /* a select with no such option */ }
  if (el.tagName === 'TEXTAREA') el.textContent = value
  if (el.tagName === 'SELECT') for (const o of el.querySelectorAll('option[selected]')) o.removeAttribute('selected')
}

/** Rules 1 and 4: the element keeps its box and shows nothing. */
function blank(el) {
  important(el, 'color', 'transparent')
  important(el, '-webkit-text-fill-color', 'transparent')
  important(el, 'text-shadow', 'none')
  important(el, 'background', '#6a6a6a')
  important(el, 'border-radius', '3px')
  important(el, 'visibility', 'visible')
  for (const inner of el.querySelectorAll('*')) important(inner, 'visibility', 'hidden')
  if (isField(el)) setFieldValue(el, '')
}

/** Every text node under `root` (not a style sheet's or a script's), through `change`. Returns how many changed. */
function eachText(root, change) {
  const doc = root.ownerDocument
  if (!doc?.createTreeWalker) return 0
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */)
  let n = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const tag = node.parentNode?.nodeName
    if (tag === 'STYLE' || tag === 'SCRIPT') continue
    const before = node.data
    const after = change(before)
    if (after !== before) { node.data = after; n += 1 }
  }
  return n
}

const all = (root, selector) => {
  const out = [...root.querySelectorAll(selector)]
  if (typeof root.matches === 'function' && root.matches(selector)) out.unshift(root)
  return out
}

/**
 * Masks the copy in place. `root` is the copy of <body>.
 * Returns how many things each half changed: { amounts, always }.
 */
export function maskCopy(root, { hideAmounts = true, privacyOn = false, pathname = '' } = {}) {
  const done = { amounts: 0, always: 0 }
  if (!root || typeof root.querySelectorAll !== 'function') return done

  if (hideAmounts || privacyOn) {
    for (const el of all(root, '[data-private], [data-private-chart]')) { blank(el); done.amounts += 1 }
    for (const el of all(root, '[data-private-tone]')) {
      important(el, 'background', '#2a2b2f')
      important(el, 'background-image', 'none')
      done.amounts += 1
    }
    const books = new Set(all(root, `[${PRIVATE_MARK}]`))
    for (const section of all(root, 'section[data-code]')) {
      if (PRIVATE_PANEL_CODES.includes(section.getAttribute('data-code'))) books.add(section)
    }
    if (NUMBER_BLANK_PATHS.includes(String(pathname || ''))) for (const main of all(root, 'main')) books.add(main)
    for (const book of books) {
      done.amounts += eachText(book, blankDigits)
      for (const field of book.querySelectorAll('input, textarea, select')) {
        if (fieldValue(field) || field.tagName === 'SELECT') { setFieldValue(field, ''); done.amounts += 1 }
      }
      for (const drawn of book.querySelectorAll(`canvas, [${CANVAS_MARK}]`)) { important(drawn, 'visibility', 'hidden'); done.amounts += 1 }
    }
  }

  for (const el of all(root, ALWAYS_MASKED)) { blank(el); done.always += 1 }
  done.always += eachText(root, (s) => blankBrokerNumbers(blankEmails(s)))
  for (const field of root.querySelectorAll('input, textarea')) {
    if (String(field.getAttribute('type') || '').toLowerCase() === 'password') {
      if (fieldValue(field)) done.always += 1
      setFieldValue(field, '')
      continue
    }
    const before = fieldValue(field)
    if (!before) continue
    const after = blankBrokerNumbers(blankEmails(before))
    if (after !== before) { setFieldValue(field, after); done.always += 1 }
  }
  return done
}
