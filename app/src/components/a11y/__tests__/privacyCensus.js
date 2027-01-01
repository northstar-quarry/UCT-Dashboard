// app/src/components/a11y/__tests__/privacyCensus.js
//
// ─── PRIVACY CENSUS: every member-money figure carries the privacy mask ───────────────────────────────────────────
//
// Test-only scanner (no component imports it). Privacy mode (lib/privacyMode.js) hides the member's own money with
// CSS on `[data-private]`, which is only as good as its coverage: one figure rendered outside the mark is a leak. This
// finds every member-money formatter call in the member's surfaces (the Journal tree and the dashboard's Journal tile)
// and says which ones are NOT covered. A call is covered when:
//
//   1. an enclosing JSX element (the element the text renders in, or one of its ancestors in the few lines above)
//      carries `data-private` (or `data-private-chart` for a blurred chart), or
//   2. the call sits inside the attributes of an element that carries `data-private` / `isPrivate` / `money` /
//      `privateCols` (a `value=` prop of a Stat that marks its value private), or
//   3. its line says why it needs no mark: a `privacy:` comment with a reason (a market price, a string rendered
//      inside a marked element further away, a label switched by usePrivacyOn, a chart blurred by its card).
//
// A formatter handed on by its NAME is a figure too: `whole(money, x)`, `numCell(x, fmtMoneySigned, why)`. (Until 2026-12-31 only calls were
// looked for, and every widget of a note showed its amounts in privacy mode.)
//
// Rail: components/a11y/privacyCensus.test.jsx. Heuristic by design (a source scan, not a render), with a control
// that proves it flags an unmarked figure.

/** The member-money formatters (lib/journal-2-0/format.js, pages/journal-2-0/lib/*), and `$${` templates. */
export const MONEY_CALL = /(?<![\w.$])(?:money|moneySigned|fmtSignedDollar|fmtDollar|fmtMoney|fmtUsd|formatMoney|usd|fmtCompactDollar|fmtSignedMoney|fmtMoneySigned)\(|\$\$\{(?!sym\b|symbol\b|ticker\b)/g

/** The same formatters as an argument of a call. */
const HANDED_ON = new RegExp(`(?<=[(,]\\s*)${MONEY_CALL.source.slice(0, MONEY_CALL.source.indexOf('\\(|'))}(?=\\s*[,)])`, 'g')
/** `numCell` (a note's widgets, SnapshotFrame.jsx) marks a signed amount itself; the rail checks that it does. */
const MARKS_ITSELF = /\bnumCell\([^()]*$/

// `money` is the bare boolean prop the first privacy PR gave Stat/Metric/StatBlock (`<Stat ... money />`)
const PRIVATE_ATTR = /\bdata-private(?:-chart)?\b|\bisPrivate\b|\bprivateCols\b|(?:^|\s)money(?=\s|\/?>|$)/
const REASON = /privacy:\s*\S/
const WINDOW = 14

// Neutralise the `>` that are not tag ends: arrows, comparisons written with spaces either side.
const tame = (s) => s.replace(/=>/g, '=:').replace(/>=/g, ':=').replace(/ > /g, ' : ').replace(/->/g, '-:')

/** Covered or not, for the call at `index` in `line` (`before` = the lines above, oldest first). */
export function covered(before, line, index, after = []) {
  if (REASON.test(line) || line.includes('hideIfPrivate(')) return true   // lib/privacyMode.js: masked as text
  const text = tame([...before, line.slice(0, index)].join('\n'))
  // walk the tags backward from the call; depth counts elements closed after their opening
  const tags = [...text.matchAll(/<\/?[A-Za-z][\w.:-]*|\/>|>/g)]
  // first: are we inside an open tag's attributes? (last '<X' after the last '>' or '/>')
  let lastClose = -1
  let lastOpen = null
  for (const m of tags) {
    if (m[0] === '>' || m[0] === '/>') lastClose = m.index
    else if (!m[0].startsWith('</')) lastOpen = m
  }
  if (lastOpen && lastOpen.index > lastClose) {
    const attrs = tame([...before, line, ...after].join('\n')).slice(lastOpen.index)
    const end = attrs.search(/\/?>/)
    if (PRIVATE_ATTR.test(end < 0 ? attrs : attrs.slice(0, end))) return true
  }
  // then: the enclosing elements, nearest first
  const opens = []
  for (let i = 0; i < tags.length; i++) {
    const t = tags[i][0]
    if (t.startsWith('</')) opens.push({ close: true })
    else if (t === '/>') { if (opens.length && opens[opens.length - 1].open && !opens[opens.length - 1].ended) opens.pop() }
    else if (t === '>') { const o = opens[opens.length - 1]; if (o && o.open && !o.ended) { o.ended = true; o.head = text.slice(o.at, tags[i].index) } }
    else opens.push({ open: true, at: tags[i].index })
  }
  let depth = 0
  for (let i = opens.length - 1; i >= 0; i--) {
    const o = opens[i]
    if (o.close) { depth++; continue }
    if (depth > 0) { depth--; continue }
    if (o.head && PRIVATE_ATTR.test(o.head)) return true
  }
  return false
}

// A file's own formatters: a one-line arrow (`const usd = (v) => ...$${...}`) or a short function (<= 10 lines) whose
// body formats money is a FORMATTER. Its definition is not a figure on screen, so it is skipped; its CALLS are figures,
// so its name joins the scan for that file.
const ARROW_DEF = /^\s*(?:export\s+)?(?:const|let)\s+([a-z]\w*)\s*=\s*(?:\([^)]*\)|\w+)\s*=>/
const FUNC_DEF = /^(\s*)(?:export\s+)?function\s+([a-z]\w*)\s*\(/

function formatters(lines) {
  const names = new Set()
  const defLines = new Set()
  const money = new RegExp(MONEY_CALL.source)
  lines.forEach((line, n) => {
    const a = ARROW_DEF.exec(line)
    if (a && money.test(line)) { names.add(a[1]); defLines.add(n); return }
    const f = FUNC_DEF.exec(line)
    if (!f) return
    let end = -1
    for (let k = n + 1; k < Math.min(lines.length, n + 12); k++) if (lines[k] === `${f[1]}}`) { end = k; break }
    if (end < 0) return
    const body = lines.slice(n, end + 1)
    if (!body.some((l) => money.test(l))) return
    names.add(f[2])
    for (let k = n; k <= end; k++) defLines.add(k)
  })
  return { names, defLines }
}

/** Every uncovered member-money call in a source file, as "line: text". */
export function uncovered(src) {
  // an import list may run over several lines: its names are not figures
  const lines = src.replace(/^import\b[^'"]*?from\s*'[^']*'/gm, (m) => m.replace(/[^\r\n]/g, ' ')).split(/\r?\n/)
  const { names, defLines } = formatters(lines)
  const calls = names.size
    ? new RegExp(`${MONEY_CALL.source}|(?<![\\w.$])(?:${[...names].join('|')})\\(`, 'g')
    : MONEY_CALL
  const out = []
  let inBlockComment = false
  lines.forEach((line, n) => {
    const code = line.trim()
    if (inBlockComment) { if (code.includes('*/')) inBlockComment = false; return }
    if (code.startsWith('/*') && !code.includes('*/')) { inBlockComment = true; return }
    if (code.startsWith('//') || code.startsWith('*') || code.startsWith('import ') || defLines.has(n)) return
    const handedOn = /\bfunction\b/.test(line) ? []      // a definition's own parameters
      : [...line.matchAll(HANDED_ON)].filter((m) => !(m[0] === 'fmtMoneySigned' && MARKS_ITSELF.test(line.slice(0, m.index))))
    for (const m of [...line.matchAll(calls), ...handedOn]) {
      if (!covered(lines.slice(Math.max(0, n - WINDOW), n), line, m.index, lines.slice(n + 1, n + 1 + WINDOW))) { out.push(`${n + 1}: ${code}`); break }
    }
  })
  return out
}
