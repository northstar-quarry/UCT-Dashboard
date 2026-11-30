// PHRASE-READER FREEZE (owner 2026-11-28): "Establish an enforceable architectural boundary against unnecessary new
// phrase-specific routing rules. Allow narrowly justified safety fixes where needed, subject to AUDIT."
//
// The measuring and checking half of the rail (phraseFreeze.test.js runs it; docs/agent/PHRASE_FREEZE.md is the rule).
// Pure functions over source TEXT: no imports, so a node script and the test share one definition.
//
// Per tracked file it counts, outside comments:
//   lines         lines that carry code (a comment-only or blank line never counts)
//   literals      string, template and regex literals (a new word in a word list, a new regex); an action-id string
//                 ('stock.edgarFeed') is a reference, not a phrase, and is not counted
//   alternatives  `|` characters inside literals (a new branch in an existing regex, or in a regex SOURCE string)
// and in capability files the instant-path claims, read from code only (never a comment, never a string):
//   fast          `fast:` / `fast(` entries
//   fastWhole     `fastWhole: true`
// Reformatting (re-indenting, re-wrapping comments, blank lines, comment edits) moves none of these; re-wrapping code
// across more lines moves `lines` only (see compareMetrics: a lines-only rise with no rise in literals / alternatives
// is reported as formatting, not a failure).

const ACTION_ID = /^[a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)+$/

/** Scan JS source into per-character classes. Returns { code, literals, alternatives, lines, codeText }. */
export function scanSource(src) {
  const s = String(src).replace(/\r\n?/g, '\n')
  const n = s.length
  // class per char: 0 = whitespace/unclassified, 1 = code, 2 = comment, 3 = literal
  const cls = new Uint8Array(n)
  let literals = 0
  let alternatives = 0
  let i = 0
  // the previous significant code token, for the regex-vs-division decision
  let prev = ''          // '' (start), 'id', 'kw', 'num', 'lit', or the punctuator text
  // stack of '{' contexts: 'b' = an ordinary brace, 't' = a template literal's `${`
  const stack = []
  const REGEX_AFTER_KW = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await', 'export', 'default'])
  const isIdStart = (c) => /[A-Za-z_$\u00a0-\uffff]/.test(c)
  const isId = (c) => /[A-Za-z0-9_$\u00a0-\uffff]/.test(c)
  const mark = (from, to, k) => { for (let j = from; j < to; j++) cls[j] = /\s/.test(s[j]) ? 0 : k }
  const regexAllowed = () => prev === '' || prev === 'kw' || !(prev === 'id' || prev === 'num' || prev === 'lit' || prev === ')' || prev === ']' || prev === '}' || prev === '++' || prev === '--')

  // read a template literal's text from i (just after ` or a closing } of ${…}) to its end or its next ${
  const templateText = () => {
    const start = i
    while (i < n) {
      const c = s[i]
      if (c === '\\') { i += 2; continue }
      if (c === '`') { i++; mark(start, i, 3); countAlt(start, i); prev = 'lit'; return }
      if (c === '$' && s[i + 1] === '{') { mark(start, i + 2, 3); countAlt(start, i); i += 2; stack.push('t'); prev = '('; return }
      i++
    }
    mark(start, n, 3); countAlt(start, n)
  }
  const countAlt = (from, to) => { for (let j = from; j < to; j++) if (s[j] === '|' && s[j - 1] !== '\\') alternatives++ }

  if (s.startsWith('#!')) { const e = s.indexOf('\n'); i = e < 0 ? n : e; mark(0, i, 2) }
  while (i < n) {
    const c = s[i]
    const d = s[i + 1]
    if (/\s/.test(c)) { i++; continue }
    if (c === '/' && d === '/') { const e = s.indexOf('\n', i); const end = e < 0 ? n : e; mark(i, end, 2); i = end; continue }
    if (c === '/' && d === '*') { const e = s.indexOf('*/', i + 2); const end = e < 0 ? n : e + 2; mark(i, end, 2); i = end; continue }
    if (c === '\'' || c === '"') {
      const start = i
      i++
      while (i < n && s[i] !== c && s[i] !== '\n') i += s[i] === '\\' ? 2 : 1
      i++
      // a capability / action id ('stock.edgarFeed', 'chart.setSetting') is a REFERENCE, not a phrase: listing an action
      // in a routing group is not a new phrase rule, so it never counts as a literal (its line still counts)
      mark(start, i, 3); countAlt(start, i); if (!ACTION_ID.test(s.slice(start + 1, i - 1))) literals++; prev = 'lit'
      continue
    }
    if (c === '`') { literals++; i++; mark(i - 1, i, 3); templateText(); continue }
    if (c === '/' && regexAllowed()) {
      const start = i
      let inClass = false
      i++
      while (i < n && s[i] !== '\n') {
        const r = s[i]
        if (r === '\\') { i += 2; continue }
        if (inClass) { if (r === ']') inClass = false } else if (r === '[') inClass = true
        else if (r === '/') break
        i++
      }
      i++
      while (i < n && /[a-z]/i.test(s[i])) i++
      mark(start, i, 3); countAlt(start, i); literals++; prev = 'lit'
      continue
    }
    if (isIdStart(c)) {
      const start = i
      while (i < n && isId(s[i])) i++
      mark(start, i, 1)
      prev = REGEX_AFTER_KW.has(s.slice(start, i)) ? 'kw' : 'id'
      continue
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(d || ''))) {
      const start = i
      while (i < n && /[0-9A-Za-z_.]/.test(s[i])) i++
      mark(start, i, 1); prev = 'num'
      continue
    }
    // punctuators
    if (c === '{') { stack.push('b'); mark(i, i + 1, 1); i++; prev = '{'; continue }
    if (c === '}') {
      const top = stack.pop()
      mark(i, i + 1, top === 't' ? 3 : 1)
      i++
      if (top === 't') { templateText(); continue }
      prev = '}'
      continue
    }
    const three = s.slice(i, i + 3)
    const two = s.slice(i, i + 2)
    const op = ['===', '!==', '**=', '...', '<<=', '>>=', '&&=', '||=', '??='].includes(three) ? three
      : ['=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>', '**'].includes(two) ? two : c
    mark(i, i + op.length, 1)
    i += op.length
    prev = op
  }

  let lines = 0
  let lineHasCode = false
  const codeChars = []
  for (let j = 0; j < n; j++) {
    const ch = s[j]
    if (ch === '\n') { if (lineHasCode) lines++; lineHasCode = false; codeChars.push('\n'); continue }
    if (cls[j] === 1 || cls[j] === 3) lineHasCode = true
    // code text: code characters as written, every literal / comment character blanked (keeps offsets readable)
    codeChars.push(cls[j] === 1 ? ch : (cls[j] === 0 && /\s/.test(ch) ? ch : ' '))
  }
  if (lineHasCode) lines++
  return { lines, literals, alternatives, codeText: codeChars.join('') }
}

/** The reader metrics of one file's source. */
export function readerMetrics(src) {
  const { lines, literals, alternatives } = scanSource(src)
  return { lines, literals, alternatives }
}

/** The instant-path claims of one capability file's source (code only). */
export function claimMetrics(src) {
  const { codeText } = scanSource(src)
  return {
    fast: (codeText.match(/\bfast\s*[:(]/g) || []).length,
    fastWhole: (codeText.match(/\bfastWhole\s*:\s*true\b/g) || []).length,
  }
}

// Glob → RegExp over app-relative forward-slash paths: `**` + `/` is any directories (or none), `*` stays in one segment.
export function globToRegExp(glob) {
  let out = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*' && glob[i + 1] === '*' && glob[i + 2] === '/') { out += '(?:[^/]+/)*'; i += 2 }
    else if (c === '*') out += '[^/]*'
    else out += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp('^' + out + '$')
}

/** Files that never count: tests, fixtures, test helpers. */
export const isIgnoredPath = (p) => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(p) || /(?:^|\/)(?:__fixtures__|__tests__|testing)\//.test(p)

/**
 * Resolve the baseline's buckets against a list of app-relative paths. Returns { files: Map(path → kind), missing: [] }.
 * A bucket entry with no `*` names ONE file, and that file must exist (a rename out of the bucket is caught).
 */
export function resolveBuckets(baseline, allPaths) {
  const files = new Map()
  const missing = []
  const add = (p, kind) => { if (!isIgnoredPath(p)) files.set(p, kind) }
  for (const b of baseline.buckets || []) {
    for (const pat of b.include || []) {
      if (!pat.includes('*')) { if (allPaths.includes(pat)) add(pat, 'reader'); else missing.push(`${pat} (bucket ${b.id})`); continue }
      const re = globToRegExp(pat)
      for (const p of allPaths) if (re.test(p)) add(p, 'reader')
    }
  }
  const claims = baseline.claims || {}
  for (const pat of claims.include || []) {
    const re = globToRegExp(pat)
    for (const p of allPaths) if (re.test(p) && !isIgnoredPath(p)) files.set(p, files.get(p) === 'reader' ? 'reader+claims' : 'claims')
  }
  return { files, missing }
}

export const READER_METRICS = ['lines', 'literals', 'alternatives']
export const CLAIM_METRICS = ['fast', 'fastWhole']
export const ROUTING_METRICS = ['groups', 'words', 'wordAlternatives']
export const VOCAB_METRICS = ['terms']
const OPTIONAL_EXCEPTION_KEYS = new Set(['date', 'note'])
const EXCEPTION_KEYS = ['file', 'metric', 'delta', 'reason', 'approvedBy', 'pr', 'expires']

// ⛔ ANTI-CREEP (P0.2 freeze-debt record, AUDIT 11-29). An exception is TEMPORARY debt, never a raised ceiling:
//   R1  every entry carries `expires` (YYYY-MM-DD); past it the entry is REJECTED, so its delta stops applying and the grown
//       metric turns the freeze red until it is ratcheted down or re-approved with a new date;
//   R2  an exception on deixis.js needs the OWNER's approval (approvedBy "owner"), not AUDIT's alone;
//   R3  no NEW exception on deixis.js: only a PR on this frozen list may hold one, expiring no later than its listed date.
//       Adding to the list is a rail edit, reviewed by AUDIT and the owner.
export const DEIXIS_FILE = 'app/src/agent/deixis.js'
export const DEIXIS_GRANDFATHERED = Object.freeze({ 3303: '2026-12-21' })
// ⛔ HARD_MAX (AUDIT 11-29, #3349): a per-file CEILING ON THE CEILING for the two files where phrase growth hurts most.
//   deixis.js at its pre-#3303 ceilings; routing.js at its ratcheted ceilings on master (2026-11-29, baseline from
//   a7a7160cfa). An INIT or re-init (PHRASE_FREEZE_INIT=1, or any write of the baseline) may NEVER set a ceiling above
//   these: it is refused. A ratchet only lowers. Exceptions (#3303's grandfathered deixis.js ones) still apply ON TOP of
//   the ceiling, within their expiry; raising HARD_MAX itself is a rail edit (this file), reviewed by AUDIT and the owner.
export const HARD_MAX = Object.freeze({
  'app/src/agent/deixis.js': Object.freeze({ lines: 1199, literals: 660, alternatives: 1515 }),
  'app/src/agent/routing.js': Object.freeze({
    lines: 537, literals: 520, alternatives: 2176, groups: 56, words: 273, wordAlternatives: 2189,
    registeredWords: 567, registeredWordAlternatives: 18393,
  }),
})

/** Every ceiling in `metrics` above its HARD_MAX: [{ file, metric, ceiling, max }]. */
export function hardMaxViolations(metrics, hardMax = HARD_MAX) {
  const out = []
  for (const [file, max] of Object.entries(hardMax || {})) {
    for (const [metric, v] of Object.entries((metrics || {})[file] || {})) {
      if (metric in max && v > max[metric]) out.push({ file, metric, ceiling: v, max: max[metric] })
    }
  }
  return out
}

/**
 * The ceilings a baseline write (the INIT of a bucket, or a ratchet) would leave for the metrics `keep` accepts. INIT
 * takes the measurement; a ratchet only lowers. Either way a ceiling above HARD_MAX is REFUSED (throws), never written.
 */
export function nextCeilings({ baselineMetrics, measured, ceiling, exceptions = [], init = false, keep = () => true, hardMax = HARD_MAX }) {
  const part = init ? measured : ratchetDown(measured, ceiling, exceptions)
  const next = mergeMetrics(baselineMetrics, part, keep)
  const over = hardMaxViolations(next, hardMax)
  if (over.length) {
    throw new Error('refusing to write the baseline: a ceiling above HARD_MAX (raising it is a rail edit, AUDIT + owner):\n  ' +
      over.map(r => `${r.file} ${r.metric}: ${r.ceiling} > ${r.max}`).join('\n  '))
  }
  return next
}

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/
const isIsoDay = (v) => {
  const m = typeof v === 'string' ? ISO_DAY.exec(v) : null
  if (!m) return false
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3]
}
/** Today as YYYY-MM-DD (UTC): the day an `expires` date is compared with. */
export const todayIso = () => new Date().toISOString().slice(0, 10)
const prNumber = (pr) => (Number.isInteger(pr) ? pr : Number(String(pr).replace(/^#/, '')))

/** Validate the exceptions array; returns { ok: [...], errors: [...] }. A malformed or expired entry is never applied.
 *  `today` (YYYY-MM-DD) defaults to the real date; tests pass a fixed one. */
export function validateExceptions(exceptions, knownMetrics, { today = todayIso() } = {}) {
  const errors = []
  const ok = []
  if (exceptions == null) return { ok, errors }
  if (!Array.isArray(exceptions)) return { ok, errors: ['`exceptions` must be an array'] }
  exceptions.forEach((e, k) => {
    const where = `exceptions[${k}]`
    if (!e || typeof e !== 'object' || Array.isArray(e)) { errors.push(`${where}: not an object`); return }
    const bad = []
    for (const key of Object.keys(e)) if (!EXCEPTION_KEYS.includes(key) && !OPTIONAL_EXCEPTION_KEYS.has(key)) bad.push(`unknown key "${key}"`)
    for (const key of EXCEPTION_KEYS) if (!(key in e)) bad.push(`missing "${key}"`)
    if (typeof e.file !== 'string' || !e.file) bad.push('file must be a tracked app-relative path')
    else if (!knownMetrics[e.file]) bad.push(`file "${e.file}" is not tracked by the freeze`)
    else if (!knownMetrics[e.file].includes(e.metric)) bad.push(`metric "${e.metric}" is not one of ${knownMetrics[e.file].join(', ')} for ${e.file}`)
    if (!Number.isInteger(e.delta) || e.delta < 1) bad.push('delta must be a positive integer (the exact allowed increase)')
    if (typeof e.reason !== 'string' || e.reason.trim().length < 20) bad.push('reason must say why this is a narrowly justified safety fix (20+ characters)')
    if (e.approvedBy !== 'AUDIT' && e.approvedBy !== 'owner') bad.push('approvedBy must be "AUDIT" or "owner"')
    if (!(Number.isInteger(e.pr) && e.pr > 0) && !(typeof e.pr === 'string' && /^#?[1-9][0-9]*$/.test(e.pr))) bad.push('pr must be the PR number (e.g. 3120 or "#3120")')
    // R1: an exception is temporary
    if (!isIsoDay(e.expires)) bad.push('expires must be a real date, YYYY-MM-DD (an exception is temporary debt)')
    else if (e.expires < today) bad.push(`expired on ${e.expires}: ratchet the metric down, or re-approve the exception with a new date`)
    if (e.file === DEIXIS_FILE) {
      // R2: deixis.js is the owner's
      if (e.approvedBy !== 'owner') bad.push('a deixis.js exception requires the owner (approvedBy "owner"), not AUDIT alone')
      // R3: no new deixis.js exception
      const cap = DEIXIS_GRANDFATHERED[prNumber(e.pr)]
      if (!cap) bad.push(`no new deixis.js exceptions: PR ${e.pr} is not on the grandfathered list (${Object.keys(DEIXIS_GRANDFATHERED).join(', ')})`)
      else if (isIsoDay(e.expires) && e.expires > cap) bad.push(`no new deixis.js exceptions: PR ${e.pr}'s exception may not expire after ${cap}`)
    }
    if (bad.length) errors.push(`${where}: ${bad.join('; ')}`)
    else ok.push(e)
  })
  return { ok, errors }
}

/** Sum of the approved deltas per "file\u0000metric". */
export function exceptionAllowance(exceptions) {
  const m = new Map()
  for (const e of exceptions) { const k = `${e.file}\u0000${e.metric}`; m.set(k, (m.get(k) || 0) + e.delta) }
  return m
}

/**
 * Compare measured metrics to the baseline. `measured` and `baseline` are { file: { metric: n } }; an absent value is 0.
 * Returns { increases, covered, decreases, formatting } — increases FAIL; covered = within an approved exception;
 * formatting = a `lines` rise in a reader file whose literals and alternatives did not rise (re-wrapped code).
 */
export function compareMetrics(measured, baseline, exceptions = []) {
  const allow = exceptionAllowance(exceptions)
  const increases = []
  const covered = []
  const decreases = []
  const formatting = []
  const files = new Set([...Object.keys(measured), ...Object.keys(baseline)])
  for (const file of [...files].sort()) {
    const now = measured[file] || {}
    const was = baseline[file] || {}
    const metrics = new Set([...Object.keys(now), ...Object.keys(was)])
    for (const metric of [...metrics].sort()) {
      const a = now[metric] || 0
      const b = was[metric] || 0
      if (a < b) { decreases.push({ file, metric, baseline: b, measured: a }); continue }
      if (a === b) continue
      const extra = allow.get(`${file}\u0000${metric}`) || 0
      const row = { file, metric, baseline: b, measured: a, delta: a - b, allowed: extra }
      if (a <= b + extra) { covered.push(row); continue }
      if (metric === 'lines' && 'literals' in now && (now.literals || 0) <= (was.literals || 0) && (now.alternatives || 0) <= (was.alternatives || 0)) {
        formatting.push(row)
        continue
      }
      increases.push(row)
    }
  }
  return { increases, covered, decreases, formatting }
}

/**
 * Ratchet DOWN only: a new metrics map where every value that fell is lowered (never below what the exceptions still
 * cover), a file that no longer exists is dropped, and nothing is ever raised. Throws if anything is over its limit.
 */
export function ratchetDown(measured, baseline, exceptions = []) {
  const cmp = compareMetrics(measured, baseline, exceptions)
  if (cmp.increases.length) throw new Error('refusing to ratchet: metrics are ABOVE the baseline (the ratchet only lowers)')
  const allow = exceptionAllowance(exceptions)
  const out = {}
  for (const file of Object.keys(baseline).sort()) {
    if (!(file in measured)) continue
    out[file] = {}
    for (const metric of Object.keys(baseline[file])) {
      const b = baseline[file][metric]
      const a = measured[file][metric] || 0
      const extra = allow.get(`${file}\u0000${metric}`) || 0
      out[file][metric] = Math.min(b, Math.max(0, a - extra))
    }
  }
  return out
}

/** Only the metrics `keep(metric)` accepts (files left with none drop out). Two test files own disjoint metric sets. */
export function filterMetrics(map, keep) {
  const out = {}
  for (const [file, m] of Object.entries(map || {})) {
    const sub = Object.fromEntries(Object.entries(m).filter(([k]) => keep(k)))
    if (Object.keys(sub).length) out[file] = sub
  }
  return out
}

/** `base` with every metric `keep` accepts replaced by `part`'s (the other test file's metrics are kept as they are). */
export function mergeMetrics(base, part, keep) {
  const out = filterMetrics(base, (k) => !keep(k))
  for (const [file, m] of Object.entries(part)) out[file] = { ...(out[file] || {}), ...m }
  return Object.fromEntries(Object.keys(out).sort().map(f => [f, out[f]]))
}

/** Registered-catalog routing metrics, owned by phraseFreeze.routing.test.js (it registers every capability). */
export const REGISTERED_METRICS = ['registeredWords', 'registeredWordAlternatives']

/** The rule, printed with every failure. */
export const FREEZE_RULE = [
  'PHRASE-READER FREEZE (owner 2026-11-28; docs/agent/PHRASE_FREEZE.md): the deterministic phrase readers, the instant-path',
  'claims and the routing words may not grow. New understanding goes through the model path (the catalog + the planner),',
  'not a new phrase rule. A narrowly justified SAFETY fix that must add reader code is allowed only with an entry in',
  'app/src/agent/qa/phraseFreeze.baseline.json `exceptions`: { file, metric, delta, reason, approvedBy: "AUDIT" | "owner", pr },',
  'covering exactly the increase, which AUDIT verifies in review.',
].join('\n')
