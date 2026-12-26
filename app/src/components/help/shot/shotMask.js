// What a picture of the page must not show (Release 3 spec C5, and the Release 3 fix). It runs on the COPY the capture
// makes (inside the library's onCloneNode hook): the live page is never touched, so nothing flickers and nothing can
// be left masked. ⛔ The capture FAILS CLOSED on it: a copy this function did not finish masking gives no picture
// (shot/pageShot.js).
//
// With "Hide my amounts" on, or the app's privacy mode on:
//   1  [data-private], [data-private-chart]  the element becomes a grey block (its numbers become the fixed mark first
//                                            and a small box around one lets go of its measured width, so the block
//                                            is as wide for 12 as for 12,345,678)
//   2  [data-private-tone]                   its colour goes (green or red IS the private part)
//   3  the member's own book                 the private Terminal panels, anything marked data-report-private, and
//                                            the whole page on NUMBER_BLANK_PATHS. Inside one:
//      3a  every amount is ONE fixed mark    "•••" whatever the value: no sign, no digit count, no K or M, no currency
//                                            sign, no percent sign, no brackets, no arrow. In one neutral ink. A
//                                            small box around one (a chip, a badge) is as wide as the mark.
//      3b  colour says nothing               every colour that is not a grey becomes one fixed grey (text, fills,
//                                            borders); gradients and coloured shadows go
//      3c  nothing is drawn from a value     charts, sparklines and icons (svg, canvas), progress bars, meters and
//                                            sliders are hidden; an element sized, placed or filled by an inline
//                                            style is hidden when it holds no text, and loses its fill when it does
//      3d  fields lose their value
//      3e  ::before and ::after show nothing the surface is marked (BOOK_MARK) and the picture's own style sheet
//                                            (shot/pageShot.js pictureStyle) removes their content, so a number
//                                            printed with content: attr(...) does not survive
//   3f the chart behind an open position tool: the tool (chart/PositionPanel.jsx, marked data-report-private) is only
//      on the page while the chart draws "Entry · 1,200 sh", "Stop · -$480" and "Target · +$960" on its canvas. That
//      chart's plot is emptied in the copy and says CHART_HIDDEN instead.
//   3g a chart that draws the member's own trades (Release 4): components/StockChart.jsx puts data-report-amounts
//      on its own container exactly while the Journal's markers are on its canvas ("L 100 @ $12.34", "BUY 100",
//      "SELL Win"). That chart's plot is emptied in the copy the same way and says CHART_HIDDEN_TRADES.
// Always, whatever the switch says:
//   4  [data-report-mask]                    blanked as in 1 (two-factor setup, a newly made API token, session IPs)
//   5  email addresses                       in text and in fields, also when the address is split across elements
//   6  broker account numbers                as the brokers send them masked ("****1234"), and the digits after an
//                                            account word: "Acct ending 4821", "Account #12345678"
//   7  password fields                       value removed
//
// ⛔ TEXT IS READ ACROSS ELEMENTS. React writes "{name}@{domain}" as separate text nodes, and a page may put the
// parts of one address, or a sign and its number, in elements of their own. So the rules read the copy's text as one
// string (inline elements joined, a boundary mark between blocks) and write each match back into the nodes it
// covers. A rule that looked at one text node at a time missed all of those.
// ⛔ WHAT IT CANNOT REACH: what is drawn on a chart canvas with no mark in the page to say so. Today that is the
// trade markers a Journal page hands a chart itself through its `markers` prop (the trade and replay charts under
// pages/journal-2-0: "BUY 100"): the chart cannot tell those from a public page's markers. Those pages take no
// picture by themselves (shot/shotPolicy.js isPrivatePath); a member can still add one there. An alert line and the
// Journal's entry and stop lines show a price level and no amount. And any new place that prints the member's
// money without one of these marks.
// reportMask.census.test.js holds the marks this file relies on in their files, and fails by name when a Terminal
// panel that reads the member's book is in neither list.
import { CHART_HIDDEN, CHART_HIDDEN_TRADES } from '../reportCopy'

/**
 * TerminalShell.jsx puts data-code={panel.code} on each panel's <section>. These panels print the member's book:
 * SIZE position size, CHK the pre-trade check, PLAN the trade plan, PERF performance, MYH the member's own trades,
 * RISK portfolio risk, DROP what a market drop would cost the open positions, ALRT the member's price alerts (their
 * levels), RSCH the member's own research (position and trade counts, their figures), ASK the member's conversation (an
 * answer about their own positions states them).
 */
export const PRIVATE_PANEL_CODES = ['SIZE', 'CHK', 'PLAN', 'PERF', 'MYH', 'RISK', 'DROP', 'ALRT', 'RSCH', 'ASK']
/** Pages that are the member's book from top to bottom: every number in <main> is blanked. */
export const NUMBER_BLANK_PATHS = ['/portfolio-heat']
/** Rule 4. The second selector is the newly made token in the Journal's Personal API card: that file belongs to
 *  another lane, so it is found by the test id it already carries. */
export const ALWAYS_MASKED = '[data-report-mask], [data-testid="personal-api-new-token"]'
/** Rule 3's own mark, for a container outside the Terminal (chart/PositionPanel.jsx). */
export const PRIVATE_MARK = 'data-report-private'
/** Rule 3g's mark: on a StockChart's own container while its canvas draws the member's trades with their sizes. */
export const AMOUNTS_MARK = 'data-report-amounts'
/** The capture puts this on the image that stands for a <canvas> in the copy (the copy carries no tag to tell). */
export const CANVAS_MARK = 'data-shot-canvas'
/** Put on every private surface in the copy: the picture's style sheet empties ::before and ::after under it. */
export const BOOK_MARK = 'data-shot-book'
/** Where a StockChart mounts its canvases (components/StockChart.jsx). */
export const CHART_PLOT = '[data-guide="chart.plot"]'
/** On the block that stands for a hidden chart in the copy. */
export const CHART_BLOCK_MARK = 'data-shot-chart-hidden'
/** What every hidden amount reads as, whatever it was. */
export const HIDDEN_AMOUNT = '•••'
/** The one ink, fill and line a private surface is drawn in. */
export const NEUTRAL = Object.freeze({ ink: '#9a9a9a', fill: '#2a2b2f', line: '#4a4b50', block: '#1b1c1f' })

const BULLET = '•'
/** Stands between two blocks in the text read from the copy (a private-use character no page prints). */
const SEP = String.fromCharCode(0xE000)

const bullets = (n) => BULLET.repeat(Math.max(1, n))
const important = (el, prop, value) => { try { el.style?.setProperty(prop, value, 'important') } catch { /* no style here */ } }
const isField = (el) => /^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName || '')

// ── the always-on patterns ──────────────────────────────────────────────────────────────────────────────────────
// (no look-behind anywhere in this file: iOS 16.0 to 16.3 cannot parse one, and the whole chunk would fail to load)
const EMAIL = new RegExp('[A-Z0-9._%+-]+' + SEP + '?@' + SEP + '?[A-Z0-9.-]+\\.[A-Z]{2,}', 'gi')
const BROKER_NUMBER = new RegExp('[*•xX·.]{3,}[\\s' + SEP + ']?\\d{3,6}', 'g')
const ACCOUNT_WORD = '(?:acct|account|a/c|card|brokerage|checking|savings|ira|roth|margin|visa|mastercard|amex|debit|credit|bank)'
// "Acct ending 4821", "Account ending in 4821", "card ends with 4242": the digits
const ACCOUNT_ENDING = new RegExp('(?:^|[^A-Za-z])' + ACCOUNT_WORD + '\\b[^\\d]{0,40}?\\bend(?:ing|s)\\b(?:\\s+(?:in|with))?[\\s:#' + SEP + ']*(\\d{2,})', 'gi')
// "Account #12345678", "Acct: 1234-5678", "Account number 12345678": the digits
const ACCOUNT_NUMBER = new RegExp('(?:^|[^A-Za-z])(?:acct|account|a/c)\\b\\.?\\s*(?:#|no\\.?|number|num\\.?)?[\\s:#' + SEP + ']*(\\d[\\d-]{3,})', 'gi')

/** Every edit the always-on rules make to this text: [{ start, end, text }], none overlapping another. */
function alwaysEdits(text) {
  const edits = []
  const free = (a, b) => edits.every((e) => b <= e.start || a >= e.end)
  const each = (re, make) => {
    re.lastIndex = 0
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const edit = make(m)
      if (edit && free(edit.start, edit.end)) edits.push(edit)
      if (!m[0].length) re.lastIndex += 1
    }
  }
  const whole = (most) => (m) => ({ start: m.index, end: m.index + m[0].length, text: bullets(Math.min(most, m[0].split(SEP).join('').length)) })
  // the digits are the end of the match: the words before them stay
  const digits = (m) => {
    const end = m.index + m[0].length
    return { start: end - m[1].length, end, text: bullets(Math.min(8, m[1].length)) }
  }
  each(EMAIL, whole(12))
  each(BROKER_NUMBER, whole(8))
  each(ACCOUNT_ENDING, digits)
  each(ACCOUNT_NUMBER, digits)
  return edits
}

// ── amounts (rule 3a) ───────────────────────────────────────────────────────────────────────────────────────────
const NUMBER = /\d+(?:[.,]\d+)*/g
const CURRENCY = '$€£¥₹'
const SIGNS = '+-−–'                 // plus, hyphen, minus, en dash
const SURE_SIGNS = '+−'              // never a hyphen between two words
const ARROWS = '▲▼△▽▴▾▵▿↑↓↗↘⬆⬇'
const MAGNITUDE = /^(?:bn|mm|[kmbt])(?![a-z])/i
// (the hyphen is written escaped: inside a character class "+-−" would be a range from + to − and match nearly anything)
const SIGN_CLASS = '+\\-−–' + ARROWS
const SIGN_ONLY = new RegExp('^[\\s' + SIGN_CLASS + ']*[' + SIGN_CLASS + '][\\s' + SIGN_CLASS + ']*$')
const wordy = (c) => !!c && /[A-Za-z0-9_]/.test(c)

/**
 * Every amount in this text becomes HIDDEN_AMOUNT: the digits with their grouping, and with them the sign, the
 * currency sign, K / M / B, the percent sign and the brackets of a bracketed loss. Arrows go. What is left says
 * that there is a number and nothing about it. starts: where a text node begins (a hyphen there is a sign).
 */
function amountEdits(text, starts = null) {
  const edits = []
  let floor = 0                       // an amount never reaches back into the one before it
  NUMBER.lastIndex = 0
  for (let m = NUMBER.exec(text); m; m = NUMBER.exec(text)) {
    let a = m.index
    let b = a + m[0].length
    const magnitude = MAGNITUDE.exec(text.slice(b, b + 3))
    if (magnitude) b += magnitude[0].length
    if (text[b] === '%') b += 1
    // leftwards: a currency sign and a sign, in either order, the sign at most one space away
    let money = false
    let signed = false
    for (let step = 0; step < 3 && a > floor; step += 1) {
      const c = text[a - 1]
      if (!money && CURRENCY.includes(c)) { a -= 1; money = true; continue }
      const gap = c === ' ' && a - 2 >= floor ? 1 : 0
      const at = a - 1 - gap
      const s = text[at]
      const isSign = !signed && !!s && SIGNS.includes(s)
        && (SURE_SIGNS.includes(s) || !wordy(text[at - 1]) || (starts ? starts.has(at) : false))
      if (isSign) { a = at; signed = true; continue }
      break
    }
    if (a > floor && text[a - 1] === '(' && text[b] === ')') { a -= 1; b += 1 }
    edits.push({ start: a, end: b, text: HIDDEN_AMOUNT })
    floor = b
    if (NUMBER.lastIndex < b) NUMBER.lastIndex = b
  }
  let k = 0
  for (let i = 0; i < text.length; i += 1) {
    if (!ARROWS.includes(text[i])) continue
    while (k < edits.length && edits[k].end <= i) k += 1
    if (k < edits.length && edits[k].start <= i) continue
    edits.push({ start: i, end: i + 1, text: '' })
  }
  return edits
}

const applyToString = (s, edits) => {
  let out = s
  for (const e of [...edits].sort((x, y) => y.start - x.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end)
  return out
}

// ── the copy's text, read as one string and written back ────────────────────────────────────────────────────────
const INLINE_TAGS = new Set(['A', 'ABBR', 'B', 'BDI', 'BDO', 'CITE', 'CODE', 'DATA', 'DEL', 'DFN', 'EM', 'FONT', 'I', 'INS', 'KBD',
  'LABEL', 'MARK', 'Q', 'S', 'SAMP', 'SMALL', 'SPAN', 'STRONG', 'SUB', 'SUP', 'TIME', 'TT', 'U', 'VAR', 'WBR'])

/** Does this element sit in the line of text around it? (The copy carries each element's display inline when it is
 *  not its tag's own: a span laid out as a flex item says "block" there.) */
function isInline(el) {
  let display = ''
  try { display = String(el.style?.getPropertyValue('display') || '').trim().toLowerCase() } catch { display = '' }
  if (display) return display.startsWith('inline') || display === 'contents'
  return INLINE_TAGS.has(el.nodeName)
}

/** { text, runs }: all the text under root in reading order; runs: [{ node, at, len }]. SEP stands between two
 *  pieces of text that a block boundary separates. A style sheet's and a script's text is not read. */
function readText(root) {
  const runs = []
  let text = ''
  let gap = false
  const visit = (parent) => {
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3) {
        if (!child.data) continue
        if (gap && text) text += SEP
        gap = false
        runs.push({ node: child, at: text.length, len: child.data.length })
        text += child.data
      } else if (child.nodeType === 1) {
        const tag = child.nodeName
        if (tag === 'STYLE' || tag === 'SCRIPT') continue
        const inline = isInline(child)
        if (!inline) gap = true
        visit(child)
        if (!inline) gap = true
      }
    }
  }
  visit(root)
  return { text, runs }
}

/** Writes the edits into the nodes they cover: the first node gets the new text, the others lose their part.
 *  Returns the elements whose text was replaced (not merely removed). */
function writeText(runs, edits) {
  const changed = []
  const sorted = [...edits].sort((x, y) => y.start - x.start)
  let hi = runs.length - 1
  for (const edit of sorted) {
    while (hi >= 0 && runs[hi].at >= edit.end) hi -= 1
    let lo = hi
    while (lo > 0 && runs[lo - 1].at + runs[lo - 1].len > edit.start) lo -= 1
    for (let i = hi; i >= lo && i >= 0; i -= 1) {
      const run = runs[i]
      const a = Math.max(0, edit.start - run.at)
      const b = Math.min(run.len, edit.end - run.at)
      if (b <= a && !(i === lo && a === b)) continue
      const data = run.node.data
      run.node.data = data.slice(0, a) + (i === lo ? edit.text : '') + data.slice(b)
      if (i === lo && edit.text && run.node.parentNode?.nodeType === 1) changed.push(run.node.parentNode)
    }
  }
  return changed
}

/** Reads root's text, asks find(text, starts) for edits and writes them. Returns { n, changed }. */
function sweep(root, find) {
  const { text, runs } = readText(root)
  if (!text) return { n: 0, changed: [] }
  const edits = find(text, new Set(runs.map((r) => r.at)))
  if (!edits.length) return { n: 0, changed: [] }
  return { n: edits.length, changed: writeText(runs, edits) }
}

// ── fields ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** A field in the copy shows its value attribute (the library writes the live value there). */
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

const all = (root, selector) => {
  const out = [...root.querySelectorAll(selector)]
  if (typeof root.matches === 'function' && root.matches(selector)) out.unshift(root)
  return out
}

// ── colour (rule 3b) ────────────────────────────────────────────────────────────────────────────────────────────
const NO_COLOUR = new Set(['', 'transparent', 'currentcolor', 'inherit', 'initial', 'unset', 'revert', 'none', 'auto'])
const GREY_NAMES = new Set(['black', 'white', 'gray', 'grey', 'silver', 'dimgray', 'dimgrey', 'darkgray', 'darkgrey', 'lightgray',
  'lightgrey', 'gainsboro', 'whitesmoke'])
/** Channels this far apart or less are a grey (the app's own inks and surfaces are within it). */
const GREY_SPREAD = 18
const INK_PROPS = ['color', '-webkit-text-fill-color', 'caret-color', 'text-decoration-color', '-webkit-text-stroke-color',
  'text-emphasis-color', 'fill', 'stroke']
const LINE_PROPS = ['border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color', 'outline-color',
  'column-rule-color']
const COLOUR_TOKEN = /rgba?\([^)]*\)|#[0-9a-f]{3,8}\b/gi

/** Is this a colour that is not a grey? A form it cannot read (a name, oklch(), var()) counts as one. */
export function isColoured(value) {
  const v = String(value || '').trim().toLowerCase()
  if (NO_COLOUR.has(v) || GREY_NAMES.has(v)) return false
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+)(%?))?\s*\)$/.exec(v)
  if (rgb) {
    if (rgb[4] != null && parseFloat(rgb[4]) === 0) return false
    const c = [rgb[1], rgb[2], rgb[3]].map(Number)
    return Math.max(...c) - Math.min(...c) > GREY_SPREAD
  }
  const hex = /^#([0-9a-f]{3,8})$/.exec(v)
  if (hex && [3, 4, 6, 8].includes(hex[1].length)) {
    const h = hex[1].length <= 4 ? [...hex[1]].map((x) => x + x).join('') : hex[1]
    if (h.length === 8 && parseInt(h.slice(6, 8), 16) === 0) return false
    const c = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16))
    return Math.max(...c) - Math.min(...c) > GREY_SPREAD
  }
  return true
}

const read = (el, prop) => { try { return String(el.style?.getPropertyValue(prop) || '') } catch { return '' } }

/** One element of a private surface: its colours that are not greys become the fixed ones. Returns how many. */
function flatten(el) {
  let n = 0
  for (const prop of INK_PROPS) if (isColoured(read(el, prop))) { important(el, prop, NEUTRAL.ink); n += 1 }
  for (const prop of LINE_PROPS) if (isColoured(read(el, prop))) { important(el, prop, NEUTRAL.line); n += 1 }
  if (isColoured(read(el, 'background-color'))) { important(el, 'background-color', NEUTRAL.fill); n += 1 }
  const image = read(el, 'background-image')
  if (/gradient\(/i.test(image)) { important(el, 'background-image', 'none'); n += 1 }
  for (const prop of ['box-shadow', 'text-shadow']) {
    const shadow = read(el, prop).trim().toLowerCase()
    if (!shadow || shadow === 'none') continue
    const tokens = shadow.match(COLOUR_TOKEN)
    if (!tokens || tokens.some(isColoured)) { important(el, prop, 'none'); n += 1 }
  }
  return n
}

// ── what is drawn from a value (rule 3c) ────────────────────────────────────────────────────────────────────────
const GRAPHICS = 'svg, canvas, [' + CANVAS_MARK + '], progress, meter, [role="progressbar"], [role="meter"], [role="slider"], input[type="range"]'
// an inline style that sizes, places or fills its element: how a page draws a bar, a meter or a heat cell from a value
const DRAWN = /(?:^|;)\s*(?:--[\w-]+|(?:min-|max-)?(?:width|height)|flex(?:-basis|-grow|-shrink)?|inset(?:-[\w-]+)?|left|right|top|bottom|transform|translate|scale|rotate|opacity|background(?:-[\w-]+)?|clip-path|grid-template-(?:columns|rows)|margin-(?:left|top|inline-start)|padding-(?:left|inline-start))\s*:/i
const CUSTOM = /(?:^|;)\s*--[\w-]+\s*:/
const KEEPS_ITS_BOX = /^(INPUT|TEXTAREA|SELECT|BUTTON|IMG|OPTION|OPTGROUP|BR|HR|STYLE|SCRIPT)$/
const textless = (el) => !String(el.textContent || '').trim()

/**
 * The inline style the PAGE gave this element, as text. In a real capture the copy's own style attribute is the
 * library's (every element has one), so the page's is read from the original (origOf: copy to original, read only).
 * ⛔ An element the capture cannot pair with an original is treated as drawn from a value: null.
 */
function pageStyle(el, origOf) {
  if (!origOf) return el.getAttribute('style') || ''
  let orig = null
  try { orig = origOf(el) } catch { orig = null }
  if (!orig || typeof orig.getAttribute !== 'function') return null
  return orig.getAttribute('style') || ''
}

/** Rule 3c over one private surface. Returns how many things it hid or emptied. */
function undraw(book, origOf) {
  let n = 0
  for (const drawn of all(book, GRAPHICS)) { important(drawn, 'visibility', 'hidden'); n += 1 }
  const under = new Set()            // elements under one that carries an inline custom property (a bar sized by var())
  for (const el of [book, ...book.querySelectorAll('*')]) {
    if (KEEPS_ITS_BOX.test(el.nodeName)) continue
    const style = pageStyle(el, origOf)
    const carries = style == null || CUSTOM.test(style)
    if (carries) for (const inner of el.querySelectorAll('*')) under.add(inner)
    if (el === book) continue
    const drawn = style == null || DRAWN.test(style) || under.has(el)
    if (!drawn) continue
    if (textless(el)) { important(el, 'visibility', 'hidden'); n += 1; continue }
    if (style == null || DRAWN.test(style)) {
      important(el, 'background-image', 'none')
      important(el, 'background-color', 'transparent')
      important(el, 'box-shadow', 'none')
      n += 1
    }
  }
  return n
}

// ── the chart behind an open position tool (rule 3f), and a chart that draws the member's trades (rule 3g) ──────
// (the words start at the left edge: the position tool's own panel lies over the right of its chart, and a centred
// sentence ran under it, cut off, on the real screen)
const BLOCK_STYLE = [
  ['display', 'flex'], ['align-items', 'center'], ['justify-content', 'flex-start'], ['width', '100%'], ['height', '100%'],
  ['min-height', '48px'], ['box-sizing', 'border-box'], ['padding', '12px'], ['text-align', 'left'], ['font', 'inherit'],
  ['font-size', '13px'], ['line-height', '1.4'], ['background-color', NEUTRAL.block], ['color', NEUTRAL.ink],
]

/**
 * The charts whose canvas carries the member's own amounts are hidden: each plot under one is emptied and says why.
 *   3f  for each marked container (the position tool), the nearest element around it that holds a chart plot
 *   3g  each chart container that says it draws the member's trades (AMOUNTS_MARK)
 * A plot is replaced once: a chart that is both keeps the first sentence.
 */
function hideCharts(root) {
  let n = 0
  const done = new Set()
  const hide = (chart, words) => {
    if (done.has(chart)) return
    done.add(chart)
    for (const plot of chart.querySelectorAll(CHART_PLOT)) {
      if (plot.querySelector('[' + CHART_BLOCK_MARK + ']')) continue
      while (plot.firstChild) plot.removeChild(plot.firstChild)
      const block = (root.ownerDocument || document).createElement('div')
      block.setAttribute(CHART_BLOCK_MARK, '')
      for (const [prop, value] of BLOCK_STYLE) { try { block.style.setProperty(prop, value) } catch { /* not a style this DOM knows */ } }
      block.textContent = words
      plot.appendChild(block)
      n += 1
    }
    // anything else the chart drew on a canvas (a drawing layer beside the plot)
    for (const drawn of chart.querySelectorAll('canvas, [' + CANVAS_MARK + ']')) important(drawn, 'visibility', 'hidden')
  }
  for (const tool of all(root, '[' + PRIVATE_MARK + ']')) {
    let chart = null
    for (let el = tool; el && el.nodeType === 1; el = el === root ? null : el.parentElement) {
      if (el.querySelector(CHART_PLOT)) { chart = el; break }
    }
    if (chart) hide(chart, CHART_HIDDEN)
  }
  for (const chart of all(root, '[' + AMOUNTS_MARK + ']')) hide(chart, CHART_HIDDEN_TRADES)
  return n
}

// ── the width of a box around an amount ─────────────────────────────────────────────────────────────────────────
// The copy carries each element's measured width as a style of its own (the library writes the page's computed
// style there). A box around "$1,234,567.00" would so stay exactly that wide around the mark, and its width would
// say how big the amount was (seen on the real screen: the grey blocks on the Journal's accounts page, wide for
// $100,000.00 and narrow for $0.00, and the Terminal's "-5%" and "-10%" chips). Such a box lets go of that width,
// and the browser lays it out around the mark as the page itself would.
/** How much text a box may hold and still be a box around an amount: a chip, a badge, a cell, a figure with its
 *  unit. A sentence or a whole card holds more, and keeps the width the page gave it. */
const AMOUNT_BOX_TEXT = 32
/** How far up from the amount such a box is looked for. */
const AMOUNT_BOX_DEPTH = 4

/** From the element that holds a mark up to `top` (itself only when `withTop`): each small box lets go of its width. */
function hug(el, top, withTop) {
  let n = 0
  for (let box = el, depth = 0; box && box.nodeType === 1 && depth < AMOUNT_BOX_DEPTH; box = box.parentElement, depth += 1) {
    if (box === top && !withTop) break
    if (String(box.textContent || '').trim().length > AMOUNT_BOX_TEXT) break
    important(box, 'width', 'auto')
    // a grid cell is stretched across its column, and the copy holds the column at its measured width: the box hugs
    // its text there too, on the side its text was on
    const side = String(box.style?.getPropertyValue('text-align') || '').trim().toLowerCase()
    important(box, 'justify-self', side === 'right' || side === 'end' ? 'end' : side === 'center' ? 'center' : 'start')
    n += 1
    if (box === top) break
  }
  return n
}

/** Rule 3 over one private surface. Returns how many things changed. */
function maskBook(book, origOf) {
  let n = 0
  const amounts = sweep(book, amountEdits)
  n += amounts.n
  // a sign or an arrow standing in an element of its own, away from its number
  const doc = book.ownerDocument
  if (doc?.createTreeWalker) {
    const walker = doc.createTreeWalker(book, 4 /* NodeFilter.SHOW_TEXT */)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const tag = node.parentNode?.nodeName
      if (tag === 'STYLE' || tag === 'SCRIPT') continue
      if (SIGN_ONLY.test(node.data)) { node.data = ''; n += 1 }
    }
  }
  for (const field of book.querySelectorAll('input, textarea, select')) {
    if (fieldValue(field) || field.tagName === 'SELECT') { setFieldValue(field, ''); n += 1 }
  }
  for (const el of [book, ...book.querySelectorAll('*')]) n += flatten(el)
  // the mark is in the one neutral ink wherever its colour came from
  for (const el of amounts.changed) {
    important(el, 'color', NEUTRAL.ink)
    important(el, '-webkit-text-fill-color', NEUTRAL.ink)
    hug(el, book, false)               // a chip or a badge is as wide around one amount as around another
  }
  n += undraw(book, origOf)
  book.setAttribute(BOOK_MARK, '')
  return n
}

/**
 * Masks the copy in place. root is the copy of <body>.
 *   origOf  (copy element) => the page's element it was copied from, or null. The capture passes it; without it
 *           the copy's own style attributes are read (a plain clone, as in the tests).
 * Returns how many things each half changed: { amounts, always }.
 */
export function maskCopy(root, { hideAmounts = true, privacyOn = false, pathname = '', origOf = null } = {}) {
  const done = { amounts: 0, always: 0 }
  if (!root || typeof root.querySelectorAll !== 'function') return done

  if (hideAmounts || privacyOn) {
    for (const el of all(root, '[data-private], [data-private-chart]')) {
      // the block is then as wide for one amount as for another: its text is the mark, and its measured width goes
      for (const held of sweep(el, amountEdits).changed) hug(held, el, true)
      blank(el)
      done.amounts += 1
    }
    for (const el of all(root, '[data-private-tone]')) {
      important(el, 'background', '#2a2b2f')
      important(el, 'background-image', 'none')
      done.amounts += 1
    }
    const books = new Set(all(root, '[' + PRIVATE_MARK + ']'))
    for (const section of all(root, 'section[data-code]')) {
      if (PRIVATE_PANEL_CODES.includes(section.getAttribute('data-code'))) books.add(section)
    }
    if (NUMBER_BLANK_PATHS.includes(String(pathname || ''))) for (const main of all(root, 'main')) books.add(main)
    for (const book of books) done.amounts += maskBook(book, origOf)
    done.amounts += hideCharts(root)
  }

  for (const el of all(root, ALWAYS_MASKED)) { blank(el); done.always += 1 }
  done.always += sweep(root, alwaysEdits).n
  for (const field of root.querySelectorAll('input, textarea')) {
    if (String(field.getAttribute('type') || '').toLowerCase() === 'password') {
      if (fieldValue(field)) done.always += 1
      setFieldValue(field, '')
      continue
    }
    const before = fieldValue(field)
    if (!before) continue
    const after = applyToString(before, alwaysEdits(before))
    if (after !== before) { setFieldValue(field, after); done.always += 1 }
  }
  return done
}
