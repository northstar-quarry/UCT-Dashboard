// app/src/components/chart/builder/authoring/settingsBack.js
//
// ⭐ (2026-12-24) "UNDO" SAYS WHAT CAME BACK. Going back a script version is answered here with no call
// (`workingScript.scriptUndoEntry`), and the answer was one fixed line that named nothing: a member who undid the last
// change could not tell from it what the chart's settings panel now holds. This compares the SETTINGS the two versions
// declare and names, by their labels, the ones that are back, the ones that are gone and the defaults that went back.
//
//   JavaScript  the program's own declaration, `indicator({ inputs: { key: { label, default, ... } } })` (or an array of
//               `{ key, label, default }`), read from its text: literals only, nested objects such as `activeWhen`
//               stepped over
//   Pine        `pineSourceFacts.inputsOf` (the translator's own reader of `x = input.*(...)`)
//
// ⛔ Deterministic, no model, no network. Anything this cannot read (a declaration built in code, a source that does not
// lex) says nothing extra: the fixed line stays as it was.
import { inputsOf as pineInputsOf } from '../pineTranslate/pineSourceFacts.js'

const LIST_MAX = 6
const LABEL_MAX = 40
const VALUE_MAX = 30
const DEPTH_MAX = 6
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

// ─── a small reader of a JavaScript object literal ────────────────────────────────────────────────────────────────────
const IDENT_START = /[A-Za-z_$]/
const IDENT = /[A-Za-z0-9_$]/
const NUM = /[0-9.]/

/** The tokens of a JavaScript text: strings, numbers, names and punctuation (comments dropped), or null when unread. */
function tokensOf(src) {
  const out = []
  let i = 0
  const n = src.length
  while (i < n) {
    const c = src[i]
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i += 1; continue }
    if (c === '/' && src[i + 1] === '/') { const e = src.indexOf('\n', i); i = e < 0 ? n : e; continue }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); if (e < 0) return null; i = e + 2; continue }
    if (c === '\'' || c === '"' || c === '`') {
      let j = i + 1
      let text = ''
      while (j < n && src[j] !== c) {
        if (src[j] === '\\') { text += src[j + 1] || ''; j += 2; continue }
        text += src[j]
        j += 1
      }
      if (j >= n) return null
      // a template with a ${...} part is not a literal
      out.push(c === '`' && text.includes('${') ? { t: 'other', v: text } : { t: 'str', v: text })
      i = j + 1
      continue
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      let j = i
      while (j < n && (NUM.test(src[j]) || ((src[j] === 'e' || src[j] === 'E') && /[0-9+-]/.test(src[j + 1] || '')) || ((src[j] === '+' || src[j] === '-') && (src[j - 1] === 'e' || src[j - 1] === 'E')))) j += 1
      const v = Number(src.slice(i, j))
      out.push(Number.isFinite(v) ? { t: 'num', v } : { t: 'other', v: src.slice(i, j) })
      i = j
      continue
    }
    if (IDENT_START.test(c)) {
      let j = i
      while (j < n && IDENT.test(src[j])) j += 1
      out.push({ t: 'id', v: src.slice(i, j) })
      i = j
      continue
    }
    out.push({ t: 'p', v: c })
    i += 1
  }
  return out
}

const OPAQUE = Object.freeze({ opaque: true })
const OPEN = { '{': '}', '[': ']', '(': ')' }

/** Reads one value at `at`: `{v, at}` with `v` a literal, a plain object, an array or OPAQUE; null when unbalanced. */
function valueAt(toks, at, depth) {
  const k = toks[at]
  if (!k) return null
  if (depth > DEPTH_MAX) return skipValue(toks, at)
  if (k.t === 'p' && k.v === '{') {
    const obj = Object.create(null)   // (a key named __proto__ stays a key)
    let i = at + 1
    for (;;) {
      const key = toks[i]
      if (!key) return null
      if (key.t === 'p' && key.v === '}') return { v: obj, at: i + 1 }
      if (!(key.t === 'id' || key.t === 'str' || key.t === 'num') || !toks[i + 1] || toks[i + 1].v !== ':') {
        // a spread, a method or a shorthand: the object is not a plain literal
        const s = skipValue(toks, at)
        return s && { v: OPAQUE, at: s.at }
      }
      const r = valueAt(toks, i + 2, depth + 1)
      if (!r) return null
      obj[String(key.v)] = r.v
      i = r.at
      if (toks[i] && toks[i].t === 'p' && toks[i].v === ',') i += 1
    }
  }
  if (k.t === 'p' && k.v === '[') {
    const arr = []
    let i = at + 1
    for (;;) {
      const t = toks[i]
      if (!t) return null
      if (t.t === 'p' && t.v === ']') return { v: arr, at: i + 1 }
      const r = valueAt(toks, i, depth + 1)
      if (!r) return null
      arr.push(r.v)
      i = r.at
      if (toks[i] && toks[i].t === 'p' && toks[i].v === ',') i += 1
    }
  }
  const next = toks[at + 1]
  const ends = !next || (next.t === 'p' && (next.v === ',' || next.v === '}' || next.v === ']'))
  if (ends && k.t === 'str') return { v: k.v, at: at + 1 }
  if (ends && k.t === 'num') return { v: k.v, at: at + 1 }
  if (ends && k.t === 'id' && (k.v === 'true' || k.v === 'false')) return { v: k.v === 'true', at: at + 1 }
  if (k.t === 'p' && k.v === '-' && next && next.t === 'num') {
    const after = toks[at + 2]
    if (!after || (after.t === 'p' && (after.v === ',' || after.v === '}' || after.v === ']'))) return { v: -next.v, at: at + 2 }
  }
  return skipValue(toks, at)
}

/** Steps over one expression to the next `,` / `}` / `]` at its own depth: `{v: OPAQUE, at}`, or null when unbalanced. */
function skipValue(toks, at) {
  const stack = []
  let i = at
  for (; i < toks.length; i += 1) {
    const t = toks[i]
    if (t.t !== 'p') continue
    if (OPEN[t.v]) { stack.push(OPEN[t.v]); continue }
    if (t.v === '}' || t.v === ']' || t.v === ')') {
      if (!stack.length) return { v: OPAQUE, at: i }
      if (stack.pop() !== t.v) return null
      continue
    }
    if (t.v === ',' && !stack.length) return { v: OPAQUE, at: i }
  }
  return stack.length ? null : { v: OPAQUE, at: i }
}

const literal = (v) => (typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) ? v : undefined)

/**
 * The settings a JavaScript indicator declares: `[{key, label, default}]` (`default` undefined when it is not a literal),
 * [] when its text never names `inputs`, or null when the declaration cannot be read as a literal.
 */
export function jsSettingsOf(source) {
  if (typeof source !== 'string') return null
  const toks = tokensOf(source)
  if (!toks) return null
  let found = null
  for (let i = 0; i < toks.length; i += 1) {
    const t = toks[i]
    if (t.t !== 'id' || t.v !== 'inputs') continue
    if (toks[i - 1] && toks[i - 1].t === 'p' && toks[i - 1].v === '.') continue
    const colon = toks[i + 1]
    const open = toks[i + 2]
    // a name used any other way (`inputs,` shorthand, `const inputs = ...`) is a declaration this does not read
    if (!colon || colon.v !== ':' || !open || (open.v !== '{' && open.v !== '[')) return null
    if (found) return null
    found = i + 2
  }
  if (found === null) return []
  const r = valueAt(toks, found, 0)
  if (!r || r.v === OPAQUE) return null
  const rows = []
  const add = (key, spec) => {
    if (typeof key !== 'string' || !key || !isObj(spec)) return false
    const label = typeof spec.label === 'string' && spec.label.trim() ? spec.label : key
    rows.push({ key, label, default: literal(spec.default) })
    return true
  }
  if (Array.isArray(r.v)) {
    for (const spec of r.v) if (!add(isObj(spec) ? spec.key : null, spec)) return null
  } else {
    for (const [key, spec] of Object.entries(r.v)) if (!add(key, spec)) return null
  }
  return rows
}

/** The settings a Pine script declares (`pineSourceFacts.inputsOf`), as `[{key, label, default}]`, or null. */
export function pineSettingsOf(source) {
  if (typeof source !== 'string') return null
  let r
  try { r = pineInputsOf(source) } catch { return null }
  if (!r || !r.ok) return null
  return r.inputs.map((p) => {
    const word = typeof p.defaultText === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(p.defaultText.trim()) ? p.defaultText.trim() : undefined
    return { key: p.name, label: typeof p.title === 'string' && p.title.trim() ? p.title : p.name,
      default: literal(p.default) !== undefined && p.default !== null ? p.default : word }
  })
}

/** The settings of one script (`{lane, source}`), or null when they cannot be read. */
export function settingsOfScript(script) {
  if (!script || typeof script.source !== 'string') return null
  if (script.lane === 'js') return jsSettingsOf(script.source)
  if (script.lane === 'pine') return pineSettingsOf(script.source)
  return null
}

// ─── the words ────────────────────────────────────────────────────────────────────────────────────────────────────────
const plain = (s, max) => {
  const t = String(s).replace(/`/g, '').replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1).trim()}…` : t
}
const valueWords = (v) => (typeof v === 'boolean' ? (v ? 'on' : 'off') : v === '' ? 'empty' : plain(v, VALUE_MAX))

/** "A", "A and B", "A, B and C"; past the most it names, "A, B, C, D, E, F and 2 more", never "and 1 more": that one is named. */
export function listWords(names) {
  const shown = names.slice(0, names.length === LIST_MAX + 1 ? names.length : LIST_MAX)
  const more = names.length - shown.length
  if (more > 0) return `${shown.join(', ')} and ${more} more`
  if (shown.length <= 1) return shown.join('')
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`
}

/**
 * What going back from `now` to `back` (two scripts of one lane) did to the settings, as plain sentences ('' when nothing
 * can be read or nothing differs): settings back, settings gone, defaults back to their earlier values.
 */
export function settingsBackWords(now, back) {
  const a = settingsOfScript(now)
  const b = settingsOfScript(back)
  if (!a || !b) return ''
  const nowBy = new Map(a.map((s) => [s.key, s]))
  const backBy = new Map(b.map((s) => [s.key, s]))
  const returned = b.filter((s) => !nowBy.has(s.key)).map((s) => plain(s.label, LABEL_MAX))
  const gone = a.filter((s) => !backBy.has(s.key)).map((s) => plain(s.label, LABEL_MAX))
  const reset = b.filter((s) => {
    const was = nowBy.get(s.key)
    return was && s.default !== undefined && was.default !== undefined && s.default !== was.default
  }).map((s) => `${plain(s.label, LABEL_MAX)}${typeof s.default === 'boolean' ? '' : ' at'} ${valueWords(s.default)}`)
  const out = []
  if (returned.length) out.push(`${returned.length === 1 ? 'Setting' : 'Settings'} back: ${listWords(returned)}.`)
  if (gone.length) out.push(`${gone.length === 1 ? 'Setting' : 'Settings'} gone: ${listWords(gone)}.`)
  if (reset.length) out.push(`${reset.length === 1 ? 'Default' : 'Defaults'} back: ${listWords(reset)}.`)
  return out.join(' ')
}
