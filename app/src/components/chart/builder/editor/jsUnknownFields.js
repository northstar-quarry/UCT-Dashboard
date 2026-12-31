// app/src/components/chart/builder/editor/jsUnknownFields.js
//
// ─── A FIELD THAT DOES NOT EXIST IS SILENT IN JAVASCRIPT, SO THE CODE TAB SAYS IT (2026-12-29) ──────
//
// `bar.prevClose` or `bar.ta.macd('close').histogram` is not an error: it is nothing, on every bar, so the line is blank
// or the condition never true and the run says it went well. Everything `bar` holds is known (`jsApi.js`), and so are the
// fields of every helper that answers an object (the engine's table, "{macd, signal, hist}"), so the Code tab can say
// which name is not one of them and what was probably meant.
//
// ⛔ A NOTE, NEVER A REFUSAL, and only where it is certain: the program's own names (`bar.mine = 1`, a second variable or
// an inner function using the same name) are left alone. `jsUnknownFields.test.js` lists what `bar`, `bar.session` and
// `bar.day` hold in the real sandbox and proves none of it is ever named here.
import { barMembers, taHelpers } from './jsApi'
import { nearest } from './nearestName'
import { codeOnly, settingNamesOf } from './programText'

/** The most notes shown at once. */
export const MAX_FIELD_NOTES = 4

/** What people write for something the lane spells another way. */
const MEANT = Object.freeze({
  prevClose: 'bar.close[1]', previousClose: 'bar.close[1]', prevclose: 'bar.close[1]', prevOpen: 'bar.open[1]',
  prevHigh: 'bar.high[1]', prevLow: 'bar.low[1]', prevVolume: 'bar.volume[1]',
  o: 'bar.open', h: 'bar.high', l: 'bar.low', c: 'bar.close', v: 'bar.volume', vol: 'bar.volume',
  t: 'bar.time', date: 'bar.time (milliseconds) or bar.day.date', timestamp: 'bar.time', datetime: 'bar.time',
  i: 'bar.index', length: 'bar.count', last: 'bar.isLast', first: 'bar.isFirst', inputs: 'bar.input',
  vwap: 'bar.ta.vwap()', atr: 'bar.ta.atr(14)', rsi: "bar.ta.rsi('close', 14)", sma: "bar.ta.sma('close', 20)", ema: "bar.ta.ema('close', 20)",
})

export { codeOnly }

/** The names at the top level of "{value, rows: [{a, b}]}", or null for a helper that answers a plain value. */
export function fieldsOf(returns) {
  const text = String(returns || '').trim()
  if (text[0] !== '{') return null
  let depth = 0
  let flat = ''
  for (const c of text) {
    if (c === '}' || c === ']') { depth -= 1; if (depth === 0) break }
    if (depth === 1) flat += c
    if (c === '{' || c === '[') depth += 1
  }
  return flat.split(',').map((p) => p.split(':')[0].trim()).filter((p) => /^[A-Za-z_]\w*$/.test(p))
}

const list = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)
/** The known name most likely meant: one that starts the other ("histogram" and "hist"), else the nearest spelling. */
function meantOf(name, names) {
  const low = name.toLowerCase()
  return names.find((n) => n.length > 2 && (low.startsWith(n.toLowerCase()) || (low.length > 2 && n.toLowerCase().startsWith(low)))) || nearest(name, names)
}
const escaped = (s) => s.replace(/\$/g, '\\$')
/** Where the bracket opened at `at` closes, or -1. */
function closeOf(code, at) {
  let depth = 0
  for (let i = at; i < code.length; i += 1) {
    if ('([{'.includes(code[i])) depth += 1
    else if (')]}'.includes(code[i])) { depth -= 1; if (depth === 0) return i }
  }
  return -1
}

/** The name the program gives the bar, or null when it has none or uses that name for something else as well. */
function barName(code) {
  const m = /\bcompute\s*(?::\s*function\s*[\w$]*\s*)?\(\s*([A-Za-z_$][\w$]*)|\bcompute\s*:\s*(?:\(\s*)?([A-Za-z_$][\w$]*)\s*\)?\s*=>/.exec(code)
  const name = m && (m[1] || m[2])
  if (!name) return null
  const rest = code.slice(0, m.index) + ' '.repeat(m[0].length) + code.slice(m.index + m[0].length)
  const n = escaped(name)
  const again = new RegExp(`\\b(?:const|let|var)\\s+${n}\\b|(?:^|[^\\w$.])${n}\\s*=>|\\((?:[^()]*[^\\w$.()])?${n}\\b[^()]*\\)\\s*=>|(?:^|[^\\w$.])${n}\\s*=(?!=)`)
  return again.test(rest) ? null : name
}

/** `[{note, line}]`: the fields the program reads that nothing holds, each once. */
export function unknownFields(source) {
  const code = codeOnly(source)
  const it = barName(code)
  if (!it) return []
  const b = escaped(it)
  const out = []
  const said = new Set()
  const add = (key, at, note) => { if (!said.has(key)) { said.add(key); out.push({ note, line: code.slice(0, at).split('\n').length }) } }
  const members = barMembers()
  const names = members.map((r) => r.name)

  // bar.x
  const own = new Set([...code.matchAll(new RegExp(`(?:^|[^\\w$.])${b}\\s*\\.\\s*([A-Za-z_$][\\w$]*)\\s*(?:[-+*/%&|^?]{0,3}=(?!=)|\\+\\+|--)`, 'g'))].map((m) => m[1]))
  for (const m of code.matchAll(new RegExp(`(?:^|[^\\w$.])${b}\\s*\\??\\.\\s*([A-Za-z_$][\\w$]*)(?!\\s*\\(|[\\w$])`, 'g'))) {
    const name = m[1]
    if (names.includes(name) || own.has(name)) continue
    const known = Object.hasOwn(MEANT, name) ? MEANT[name].replaceAll('bar.', `${it}.`) : null
    const near = known || meantOf(name, names)
    add(`bar.${name}`, m.index, `${it}.${name} is not something a bar holds, so it is always empty. `
      + (near ? `Did you mean ${known || `${it}.${near}`}?` : `Type ${it}. to see what it holds.`))
  }

  // (2026-12-30) bar.input.x where no setting is called x: read as nothing, on every bar
  const settings = settingNamesOf(source)
  if (settings) {
    for (const m of code.matchAll(new RegExp(`(?:^|[^\\w$.])${b}\\s*\\.\\s*input\\s*\\.\\s*([A-Za-z_$][\\w$]*)`, 'g'))) {
      if (settings.includes(m[1])) continue
      const near = nearest(m[1], settings)
      add(`${it}.input.${m[1]}`, m.index + m[0].length - 1, `This program has no setting called ${m[1]}, so ${it}.input.${m[1]} is always empty. `
        + (near ? `Did you mean ${it}.input.${near}?` : 'Declare it in inputs.'))
    }
  }

  // the fields of what a helper answers, and of bar.day and bar.session
  const holds = new Map(taHelpers().map((r) => [r.name, fieldsOf(r.returns)]).filter(([, f]) => f))
  const read = (what, fields, name, at) => {
    if (fields.includes(name)) return
    const near = meantOf(name, fields)
    add(`${what}.${name}`, at, `${what} has no ${name}, so it is always empty. ${near ? `Did you mean ${near}?` : ''}${near && fields.length <= 7 ? ' ' : ''}`
      + (fields.length <= 7 ? `It holds ${list(fields)}.` : near ? '' : `Look it up under Reference to see what it holds.`))
  }
  const FIELD = /^\s*\??\.\s*([A-Za-z_$][\w$]*)/
  for (const m of code.matchAll(new RegExp(`(?:^|[^\\w$.])${b}\\s*\\.\\s*ta\\s*\\.\\s*([A-Za-z]+)\\s*\\(`, 'g'))) {
    const fields = holds.get(m[1])
    if (!fields) continue
    const what = `${it}.ta.${m[1]}(...)`
    const end = closeOf(code, m.index + m[0].length - 1)
    if (end < 0) continue
    const direct = FIELD.exec(code.slice(end + 1))
    if (direct) { read(what, fields, direct[1], end); continue }
    if (!/^\s*(?:[;,\n)}]|$)/.test(code.slice(end + 1).replace(/^[ \t]+/, ''))) continue
    const start = m.index + (/^[A-Za-z_$]/.test(m[0]) ? 0 : 1)
    const before = code.slice(0, start)
    const apart = /\{([^{}]*)\}\s*=\s*$/.exec(before)
    if (apart) { for (const p of apart[1].split(',')) { const n = p.split(/[:=]/)[0].trim(); if (/^[A-Za-z_$][\w$]*$/.test(n)) read(what, fields, n, start) } continue }
    const given = /(?:\b(?:const|let|var)\s+|,\s*)([A-Za-z_$][\w$]*)\s*=\s*$/.exec(before)
    if (!given) continue
    // the variable, when nothing else in the program has its name
    const v = escaped(given[1])
    const uses = [...code.matchAll(new RegExp(`(?:^|[^\\w$.])${v}\\s*=(?![=>])`, 'g'))].length
    if (uses !== 1 || new RegExp(`(?:^|[^\\w$.])${v}\\s*=>|\\((?:[^()]*[^\\w$.()])?${v}\\b[^()]*\\)\\s*(?:=>|\\{)|\\b(?:of|in)\\s+${v}\\b`).test(code)) continue
    for (const u of code.matchAll(new RegExp(`(?:^|[^\\w$.])${v}\\s*\\??\\.\\s*([A-Za-z_$][\\w$]*)`, 'g'))) read(what, fields, u[1], u.index)
  }
  for (const part of ['day', 'session']) {
    const fields = fieldsOf(members.find((r) => r.name === part)?.returns)
    if (fields) for (const m of code.matchAll(new RegExp(`(?:^|[^\\w$.])${b}\\s*\\.\\s*${part}\\s*\\??\\.\\s*([A-Za-z_$][\\w$]*)`, 'g'))) read(`${it}.${part}`, fields, m[1], m.index)
  }
  return out.sort((x, y) => x.line - y.line)
}

/** The notes the Code tab lists: each with its line, a few at most. */
export function unknownFieldNotes(source) {
  return unknownFields(source).slice(0, MAX_FIELD_NOTES).map(({ note, line }) => `Line ${line}: ${note}`)
}
