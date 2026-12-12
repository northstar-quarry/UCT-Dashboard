// app/src/components/chart/engine/settingForm.js
//
// ─── ⭐⭐ EVERY INPUT A PINE SCRIPT DECLARES IS A SETTING (2026-12-12) ─────────────────────────────
//
// A simple script is saved as FORMULAS, and the formula lane keeps an input as a setting only where it is a threshold or a
// window it can point at (`paramInputs.js`). ⚰️ Any other one (a look-back offset, a pivot's sides, a source) was written into the
// formula as a fixed number: 388 of 1,167 saved builds lost a setting their script declares.
//
// The document now records what it folded (`meta.scriptInputs`, the specs the bar-by-bar lane reads from the same script). Here:
//   * on load each is declared as an ordinary input (`fromSource`; never stored: `stripParamInputs`);
//   * at the defaults NOTHING changes: the saved formulas compute, and no script is read;
//   * a changed one is written into the script where its default stood, and the formulas the member door builds from THAT script
//     are drawn (`ordinaryForm.formOfSource`, the one way a script is rebuilt in this app), under the same id, plots and settings.
// ⛔ A value that cannot be applied is refused BY NAME, never drawn as the old one under the new setting.
// ⛔ The server cannot rebuild a script: an alert on a copy with one changed is refused there (`alert_user_series.py`).
import { blockStatements, lexPine, parseWholeExpression } from './ast/pine.js'
import { ORDINARY_PENDING, formOfSource } from './ordinaryForm.js'

export const SCRIPT_SETTING_GUARD = 'setting:script-input'

/** ⛔ A setting's key is never the script's bare variable name: `ln`, `high` or `close` is a word of the formula language, and an
 *  input of that name refuses the whole indicator. `name` is the variable; the key is this. */
const KEY = 'script_'
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x)
const entriesOf = (def) => (def && isObj(def.meta) && Array.isArray(def.meta.scriptInputs) ? def.meta.scriptInputs : [])
  .filter((s) => isObj(s) && typeof s.key === 'string' && s.key && typeof s.name === 'string' && s.default !== undefined)

export const OWNER_ONLY = 'Only the indicator’s owner can change this.'
/** ⭐ A copy whose script this member cannot read (shared with them): its settings stand, locked, with the reason. The mark
 *  is this page's own and is never saved (`stripParamInputs`). */
export function withScriptLock(def, readable) {
  return readable !== false || !entriesOf(def).length ? def : { ...def, meta: { ...def.meta, scriptInputsLocked: true } }
}

/** The document with the inputs its formulas folded declared as settings (idempotent; a key already declared is left alone). */
export function withScriptInputs(def) {
  const have = new Set(((def && def.inputs) || []).map((i) => i && i.key))
  const locked = !!(def && def.meta && def.meta.scriptInputsLocked)
  // (a run half declares the inputs its drawings read by their bare names: never a second time here)
  const add = entriesOf(def).filter((s) => !have.has(s.key) && !have.has(s.name)).map((s) => ({ ...s, fromSource: s.key,
    ...(locked ? { locked: OWNER_ONLY } : {}) }))
  if (!add.length) return def
  return { ...def, inputs: inScriptOrder([...(Array.isArray(def.inputs) ? def.inputs : []), ...add], def.meta.scriptInputOrder) }
}

/** The inputs as the script declares them, after the ones that are not the script's (a line's colour and width), which keep their places.
 *  ⚰️ The folded ones stood at the end: "Bars back" under five others, though the script asks for it first. */
function inScriptOrder(inputs, order) {
  if (!Array.isArray(order) || !order.length) return inputs
  const at = new Map(order.map((k, i) => [k, i]))
  const place = (i) => (i ? at.get(i.key) ?? at.get(`${KEY}${i.key}`) : undefined)       // (a run half's input: the bare name)
  const own = inputs.filter((i) => place(i) !== undefined).sort((a, b) => place(a) - place(b))
  return [...inputs.filter((i) => place(i) === undefined), ...own]
}

/** The keys of a document's settings in the order the script declares them: a name the document keys by itself, by a folded length's
 *  parameter (`names`: key -> the script's variable), or by this module. */
export function scriptInputOrder(source, inputs, names) {
  const byName = new Map()
  for (const i of inputs || []) if (i && i.key) byName.set(i.name || names.get(i.key) || i.key, i.key)
  const out = []
  let toks
  try { toks = lexPine(String(source || '').replace(/\r\n?/g, '\n')).tokens } catch { return out }
  let call = -1
  for (let i = 0; i < toks.length; i += 1) {
    if (!isInputCall(toks, i)) continue
    call += 1
    const key = byName.get(isP(toks[i - 1], '=') && toks[i - 2] ? toks[i - 2].value : null) || byName.get(`call${call}`)
    if (key && !out.includes(key)) out.push(key)
  }
  return out
}

const isP = (t, v) => !!t && t.kind === 'punct' && t.value === v
const isInputCall = (toks, i) => !!toks[i] && toks[i].kind === 'ident' && /^input(\.\w+)?$/.test(String(toks[i].value)) && isP(toks[i + 1], '(')
/** The default of the input call whose name is token `i`: its place and kind, or null when it is not one token (or a signed one).
 *  It is the first argument, or `defval=` wherever it stands (`input(title="On", type=input.bool, defval=true)`, Pine v4's habit). */
function defaultOfCall(toks, i) {
  let at = i + 2
  let depth = 0
  for (let j = i + 1; j < toks.length; j += 1) {
    if (isP(toks[j], '(')) depth += 1
    else if (isP(toks[j], ')')) { depth -= 1; if (!depth) break } else if (depth === 1 && toks[j].value === 'defval' && isP(toks[j + 1], '=')) { at = j + 2; break }
  }
  if (at === i + 2 && toks[at] && toks[at].kind === 'ident' && isP(toks[at + 1], '=')) return null      // `input(title=…` with no default
  const last = isP(toks[at], '-') ? at + 1 : at
  const end = toks[last + 1]
  return toks[last] && end && (isP(end, ',') || isP(end, ')')) ? { from: toks[at].index, to: end.index, kind: toks[last].kind } : null
}

/** What an input call says of itself: its title and its limits. */
function wordsOfCall(toks, i) {
  let depth = 0
  let j = i + 1
  for (; j < toks.length; j += 1) { if (isP(toks[j], '(')) depth += 1; else if (isP(toks[j], ')')) { depth -= 1; if (!depth) break } }
  let node = null
  try { node = parseWholeExpression(toks.slice(i, j + 1)) } catch { node = null }
  const args = (node && node.args) || []
  const arg = (name, at) => { const a = args.find((x) => x && x.name === name) || (at === undefined ? null : args.filter((x) => x && !x.name)[at]); return a ? a.value : null }
  const num = (v) => (v && v.type === 'number' ? v.value : undefined)
  const title = arg('title', 1)
  return { label: title && title.type === 'string' ? String(title.value).trim() : '',
    limits: Object.fromEntries([['min', num(arg('minval'))], ['max', num(arg('maxval'))], ['step', num(arg('step'))]].filter(([, v]) => v !== undefined)) }
}

/** A bar series a source setting may be. */
const SOURCES = Object.freeze(['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4', 'hlcc4'])
/** ⭐ `src = input(hl2, title="Source")`: a source written with no type, which the spec reader skips by name. */
function untypedSource(source, name) {
  let toks
  try { toks = lexPine(source).tokens } catch { return null }
  const i = toks.findIndex((t, k) => t.kind === 'ident' && t.value === name && isP(toks[k + 1], '=') && isInputCall(toks, k + 2))
  const span = i < 0 || toks[i + 2].value !== 'input' ? null : defaultOfCall(toks, i + 2)
  const text = span ? source.slice(span.from, span.to).trim() : ''
  return SOURCES.includes(text) ? { key: name, type: 'enum', default: text, options: [...SOURCES], label: wordsOfCall(toks, i + 2).label || name } : null
}

/** ⭐ The inputs written INSIDE another call (`ta.rsi(close, input.int(14, "Length"))`), which have no variable to be named by: each with
 *  its place among the script's input calls (`call`). Only a titled number or switch: anything else has no word to show. */
function inlineInputs(source) {
  const out = []
  let toks
  try { toks = lexPine(source).tokens } catch { return out }
  let call = -1
  for (let i = 0; i < toks.length; i += 1) {
    if (!isInputCall(toks, i)) continue
    call += 1
    if (isP(toks[i - 1], '=') && toks[i - 2] && toks[i - 2].kind === 'ident' && !isP(toks[i - 3], '(') && !isP(toks[i - 3], ',')) continue   // `name = input…`
    const { label, limits } = wordsOfCall(toks, i)
    const span = defaultOfCall(toks, i)
    const text = span ? source.slice(span.from, span.to).replace(/\s+/g, '') : ''
    const value = /^(true|false)$/.test(text) ? text === 'true' : Number(text)
    if (!label || text === '' || (typeof value === 'number' && !Number.isFinite(value))) continue
    const type = typeof value === 'boolean' ? 'bool' : toks[i].value === 'input.int' || (toks[i].value === 'input' && Number.isInteger(value) && !text.includes('.')) ? 'int' : 'float'
    out.push({ key: `${KEY}call${call}`, name: `call${call}`, call, type, label, default: value, ...limits })
  }
  return out
}

/** `key = input*( <default>`: where the default stands in `source`, or null when it is not one token on one such line. */
function defaultSpan(source, key, call) {
  if (Number.isInteger(call)) {
    let n = -1
    try {
      const { tokens: all } = lexPine(source)
      for (let i = 0; i < all.length; i += 1) if (isInputCall(all, i)) { n += 1; if (n === call) return defaultOfCall(all, i) }
    } catch { /* unreadable */ }
    return null
  }
  let found = null
  const { tokens, indents } = lexPine(source)
  const visit = (list) => {
    for (const st of list || []) {
      const toks = st.header || []
      for (let i = 0; i + 3 < toks.length; i += 1) {
        if (!(toks[i].kind === 'ident' && toks[i].value === key && isP(toks[i + 1], '=') && isInputCall(toks, i + 2))) continue
        found = found ? false : defaultOfCall(toks, i + 2) || false
      }
      if (st.sub && st.sub.length) visit(st.sub)
    }
  }
  try { visit(blockStatements(tokens, indents, 0)) } catch { return null }
  return found || null
}

const textOf = (spec, v) => {
  if (spec.type === 'bool') return typeof v === 'boolean' ? String(v) : null
  if (spec.type === 'int' || spec.type === 'float') return typeof v === 'number' && Number.isFinite(v) ? String(v) : null
  if (spec.type === 'color') return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toUpperCase() : null
  if (spec.bare) return typeof v === 'string' && /^[a-z]\w*$/.test(v) ? v : null      // a source: a bar series' own name
  return typeof v === 'string' && !/["\\\n]/.test(v) ? `"${v}"` : null
}

/** The script with one input's default written as `value`, or null when it cannot be placed. */
export function withInputValue(source, spec, value) {
  const src = String(source || '').replace(/\r\n?/g, '\n')
  const next = textOf(spec, value)
  const span = next === null ? null : defaultSpan(src, spec.name, spec.call)
  return span ? src.slice(0, span.from) + next + src.slice(span.to) : null
}

/** Is this colour read once, as ONE plotted line's `color =`? Then it is that line's own Colour setting already. */
function oneLinesColour(source, name) {
  const { tokens } = lexPine(source)
  const reads = tokens.map((t, i) => [t, i]).filter(([t, i]) => t.kind === 'ident' && t.value === name
    && !(tokens[i + 1] && tokens[i + 1].value === '=' && tokens[i + 2] && /^input(\.|$)/.test(String(tokens[i + 2].value))))
  if (reads.length !== 1) return false
  const at = reads[0][1]
  if (!(tokens[at - 1] && tokens[at - 1].value === '=' && tokens[at - 2] && tokens[at - 2].value === 'color')) return false
  let depth = 0
  for (let i = at - 1; i > 0; i -= 1) {
    const v = tokens[i].kind === 'punct' ? tokens[i].value : null
    if (v === ')') depth += 1
    else if (v === '(') { if (depth === 0) return /^(plot|plotshape|plotchar|plotarrow|hline)$/.test(String(tokens[i - 1].value)); depth -= 1 }
  }
  return false
}

/** What a build records: the inputs `source` declares (`read`: `runtimeInputSpecsOf`'s answer) that `declared` (the document as it loads) does not offer. */
export function foldedInputsOf(source, read, declared, manifest) {
  const src = String(source || '').replace(/\r\n?/g, '\n')
  const specs = [...((read && read.specs) || []), ...((read && read.skipped) || []).filter((k) => k.call === 'input').map((k) => untypedSource(src, k.key)).filter(Boolean)]
  const have = new Set((declared || []).map((i) => i && i.key))
  const params = new Set((declared || []).map((i) => i && i.fromParam).filter(Boolean))
  for (const [id, m] of Object.entries(manifest || {})) if (params.has(id) && m && m.sourceName) have.add(m.sourceName)
  const out = []
  for (const spec of specs) {
    if (have.has(spec.key) || (spec.type === 'color' && oneLinesColour(source, spec.key))) continue
    const span = defaultSpan(src, spec.key)
    if (!span) continue
    // (`session` is a type of the bar-by-bar document alone: here it is the text the script holds)
    const base = { ...spec, key: `${KEY}${spec.key}`, name: spec.key }
    // (Pine v4's `type=input.bool` is read as 1 / 0; the script holds `true` / `false`, and so does the setting)
    const word = src.slice(span.from, span.to).trim()
    if (/^(true|false)$/.test(word) && spec.type !== 'bool') { out.push({ ...base, type: 'bool', default: word === 'true' }); continue }
    const entry = spec.type !== 'color' && span.kind === 'ident' && typeof spec.default === 'string' ? { ...base, bare: true }
      : spec.type === 'session' ? { ...base, type: 'string' } : base
    if (withInputValue(source, entry, spec.default) !== null) out.push(entry)
  }
  for (const entry of inlineInputs(src)) if (withInputValue(source, entry, entry.default) !== null) out.push(entry)
  return out
}

/** Why `value` is not one this setting takes, in the member's words, or null. */
function refusedValue(s, value) {
  const name = s.label || s.key
  if (s.type === 'int' || s.type === 'float') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return `${name} must be a number`
    if (s.type === 'int' && !Number.isInteger(value)) return `${name} must be a whole number`
    if (typeof s.min === 'number' && value < s.min) return `${name} must be at least ${s.min}`
    if (typeof s.max === 'number' && value > s.max) return `${name} must be at most ${s.max}`
  }
  if (s.type === 'color' && !/^#[0-9a-f]{6}$/i.test(String(value))) return `${name} must be a colour`
  if (Array.isArray(s.options) && !s.options.some((o) => (Array.isArray(o) ? o[0] : isObj(o) ? o.value : o) === value)) {
    return `${name} has no choice called ${String(value)}`
  }
  return null
}

let _read = null
const _scripts = new Map()                 // `id@version` -> the script | null (not readable here)
/** `read(id) => Promise<script | null>`: the member's own saved script. `landed()` when one arrives. */
let _landed = () => {}
export function registerScriptReader(read, landed) {
  _read = typeof read === 'function' ? read : null
  _landed = typeof landed === 'function' ? landed : () => {}
  _scripts.clear()
}
function scriptOf(def) {
  if (!_read) return null
  const at = `${def.id}@${def.version ?? ''}`
  if (!_scripts.has(at)) {
    _scripts.set(at, ORDINARY_PENDING)
    const read = _read
    const land = (s) => { if (read === _read) { _scripts.set(at, typeof s === 'string' && s.trim() ? s : null); _landed() } }
    Promise.resolve().then(() => read(def.id)).then(land, () => land(null))
  }
  return _scripts.get(at)
}

const lines = (def) => (def.plots || []).filter((p) => isObj(p) && p.hidden !== true).map((p) => `${p.key}:${p.style || 'line'}`).sort().join('|')
const _as = new WeakMap()
/** The rebuilt form as THIS document: same id, version and name. Null when it draws other lines (then it is another indicator). */
function asDocument(def, form) {
  let by = _as.get(def)
  if (!by) { by = new WeakMap(); _as.set(def, by) }
  if (!by.has(form)) {
    by.set(form, lines(def) !== lines(form) ? null : { ...form, id: def.id, version: def.version, compute: { ...form.compute, rev: def.compute.rev },
      meta: { ...form.meta, ...(def.meta && def.meta.name ? { name: def.meta.name } : {}) } })
  }
  return by.get(form)
}

/**
 * What this instance's settings draw: null (nothing folded was changed: the document itself), `{def}`, `{pending: true}`, or
 * `{refused}` (the sentence a member reads).
 */
export function formForSettings(def, inputs) {
  if (!def || !def.compute || def.compute.kind !== 'ast' || !isObj(inputs)) return null
  const moved = entriesOf(def).filter((s) => inputs[s.key] !== undefined && inputs[s.key] !== null && inputs[s.key] !== s.default)
  if (!moved.length) return null
  for (const s of moved) { const why = refusedValue(s, inputs[s.key]); if (why) return { refused: why } }
  const names = moved.map((s) => s.label || s.key).join(', ')
  const script = scriptOf(def)
  if (script === ORDINARY_PENDING) return { pending: true }
  if (script === null) return { refused: `${names} can’t be changed here: only the indicator’s owner can change it` }
  let text = script
  for (const s of moved) { text = text === null ? null : withInputValue(text, s, inputs[s.key]) }
  const form = text === null ? null : formOfSource(text)
  if (form === ORDINARY_PENDING) return { pending: true }
  const out = form && asDocument(def, form)
  return out ? { def: out } : { refused: `the script can’t be drawn with ${moved.map((s) => `${s.label || s.key} at ${String(inputs[s.key])}`).join(' and ')}` }
}

const _views = new WeakMap()
/** The registry a chart reads, each instance answered by the document its settings draw. */
export function registryForSettings(registry) {
  if (!registry || typeof registry.getDefinition !== 'function') return registry
  if (!_views.has(registry)) {
    const base = (inst) => (typeof registry.definitionFor === 'function' ? registry.definitionFor(inst) : registry.getDefinition(inst.defId))
    _views.set(registry, { ...registry,
      definitionFor: (inst) => {
        const def = base(inst)
        const form = formForSettings(def, inst.inputs)
        return form && form.def ? installed(registry, form.def) || def : def
      } })
  }
  return _views.get(registry)
}
const _installed = new WeakMap()
function installed(registry, form) {
  if (typeof registry.validateUserDefinitions !== 'function') return form
  if (!_installed.has(form)) _installed.set(form, registry.validateUserDefinitions([form]).defs[0] || null)
  return _installed.get(form)
}
