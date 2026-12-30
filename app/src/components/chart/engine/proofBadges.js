// app/src/components/chart/engine/proofBadges.js
//
// ─── ⭐⭐ G10 (pillar 5) — THE THREE PROOFS EVERY INDICATOR CARRIES ─────────────────────────────────────────────────
//
// `reports/indicator-ecosystem/FINAL-VISION-AND-PLAN-2026-11-28.md`, pillar 5, "Proof you can trust":
//   * a VERDICT, one of three: matches TradingView (with the capture) / computed from UCT data (with the source and
//     where its history begins) / not yet (with what would unblock it);
//   * a POINT-IN-TIME badge: "No value on this chart uses information that was not public on that bar";
//   * a REPAINT label: non-repainting / preview-repaints / repaints, COMPUTED, never claimed.
//
// ⛔ ONE COMPUTATION, SHOWN EVERYWHERE. Every surface (the chart legend's About page, the library rows, the UCT tab's
// cards, the Builder, a shared indicator's page) renders `proofOf(def, ...)` through `ProofBadges.jsx`; none decides a
// proof itself. And this module decides as little as it can: each answer is READ from the authority that owns it.
//
//   repaint       `repaintVerdict.repaintLabel` over `ast/lint.lintDefinition` (the machine linter; a runtime
//                 document's rows carry the runtime classifier's forward window, `runtime/runtimeRepaint.js`).
//                 ⛔ `meta.repaint` is NEVER read: on the native lane it is a shared default that audited nothing
//                 (docs/decisions/2026-08-06-machine-repaint-linter.md §1). A plot the linter cannot decide makes
//                 the label `not-checked` ("Not checked"), never "Non-repainting".
//   point-in-time DERIVED from three measurements, never declared:
//                   (1) the repaint label: a value that reads a later bar used information that was not public on its
//                       own bar (`preview-repaints` / `repaints` => no);
//                   (2) the freshness reader (`ast/freshness.freshnessFor`): a table scalar is TODAY's snapshot value,
//                       the same at every bar, including bars that closed before it was published (=> no);
//                   (3) the data reads (`otherSymbols.symTickersOf` against `ast/parse.FORMULA_DATA_READS`): every
//                       data family a formula may read is supplied "placed point in time by the host evaluator"; a
//                       plain other-symbol read is that symbol's price bar on the same date.
//                 Only the `ast` lane (a tree UCT reads) and the `runtime` lane (whose classifier enumerates every
//                 read past its own bar) can be checked. Hand-written natives and the server lane are `not-checked`.
//   verdict       `not-yet` only from a refusal the CALLER owns (the Builder's editor status, a definition that does
//                 not validate); `matches-tradingview` only from the SERVED capture verdict (`/api/pine/tv-verdict`,
//                 the evidence ledger's own freshness rule) being `match` for this exact script and engine lane;
//                 otherwise `computed-from-uct`, naming the families read.
//
// Pure and synchronous. The TradingView answer is handed in (`tvVerdictClient.tvVerdictFor`), so a surface renders
// "checking" until it lands and never guesses one.

import { repaintLabel, NOT_CHECKED, CLEAN } from './repaintVerdict.js'
import { freshnessFor } from './ast/freshness.js'
import { astReach, declaredInputs, UNBOUNDED } from './ast/lint.js'
import { scriptUsesOf, usesOfUse, isProgramCopy, nameOfUse } from './jsLane/scriptUses.js'
import { formulaDataReadOf, TABLE } from './ast/parse.js'
import { symTickersOf, isPineOriginDoc } from './otherSymbols.js'
import { computeLaneOf, COMPUTE_LANE } from './computeLane.js'
import { sha256Hex } from './ast/parse.js'
import { DATA_FRESHNESS_CODE } from './ast/interpret.js'
import { chartClockNotesFor } from './chartClockNotice.js'
import { isMemberSeriesTicker, memberSeriesInfo } from './memberSeries.js'

/** H10's own freshness sentences ("... its history here begins ...") the binder published for one drawn instance on
 *  one chart, verbatim: the verdict's history line on the chart. Empty when nothing was served yet. */
export function servedHistoryOf(instanceId, scope = '') {
  if (typeof instanceId !== 'string' || !instanceId) return []
  return chartClockNotesFor([instanceId], scope || '').filter((x) => x && x.code === DATA_FRESHNESS_CODE).map((x) => x.reason)
}

export const VERDICT = Object.freeze({
  MATCHES_TV: 'matches-tradingview',
  COMPUTED: 'computed-from-uct',
  NOT_YET: 'not-yet',
})
/** ⭐ H1 — the verdict's label when the indicator reads the member's own data series. */
export const MEMBER_DATA_LABEL = 'Computed from your data'
export const PIT = Object.freeze({ YES: 'yes', NO: 'no', NOT_CHECKED: 'not-checked' })
export { NOT_CHECKED }

/** The point-in-time badge's own words, one per state (the chip `ProofBadges.jsx` draws, and the Compass's answer). */
export const PIT_TEXT = Object.freeze({ [PIT.YES]: 'Point-in-time', [PIT.NO]: 'Not point-in-time', [PIT.NOT_CHECKED]: 'Point-in-time: not checked' })

/** The badge's own sentence, as pillar 5 writes it. */
export const PIT_SENTENCE = 'No value on this chart uses information that was not public on that bar.'

export const REPAINT_TEXT = Object.freeze({
  'non-repainting': 'Non-repainting',
  'preview-repaints': 'Preview repaints',
  repaints: 'Repaints',
  [NOT_CHECKED]: 'Not checked',
})

const own = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k)

/** Every tree a definition computes from (its plot trees, its scan alias, its object trees). */
function treesOf(def) {
  const c = (def && def.compute) || {}
  const out = []
  if (c.ast && typeof c.ast === 'object') out.push(c.ast)
  if (c.trees && typeof c.trees === 'object') for (const t of Object.values(c.trees)) if (t && typeof t === 'object') out.push(t)
  const o = def && def.objects
  if (o && o.trees && typeof o.trees === 'object') for (const t of Object.values(o.trees)) if (t && typeof t === 'object') out.push(t)
  return out
}

function hasNode(trees, type) {
  const stack = [...trees]
  const seen = new Set()
  while (stack.length) {
    const n = stack.pop()
    if (!n || typeof n !== 'object' || seen.has(n)) continue
    seen.add(n)
    if (Array.isArray(n)) { stack.push(...n); continue }
    if (n.type === type) return true
    for (const v of Object.values(n)) if (v && typeof v === 'object') stack.push(v)
  }
  return false
}

// ─── the Pine script a definition was made from, by hash ─────────────────────────────────────────────────────────────

/** `{shas, lane}` for a definition made from a Pine script whose hash this copy carries, or null.
 *  `lane` is the evidence ledger's lane for the engine path the chart draws it on: a runtime document is the
 *  per-bar runtime pane (`runtime-on`), a host translation is the host lane (`production`). */
export function pineIdentityOf(def) {
  if (!def || typeof def !== 'object') return null
  const lane = computeLaneOf(def)
  if (lane === COMPUTE_LANE.RUNTIME && typeof def.compute.source === 'string' && def.compute.source) {
    const src = def.compute.source
    const lf = src.replace(/\r\n?/g, '\n')
    return { shas: [...new Set([sha256Hex(src), sha256Hex(lf)])], lane: 'runtime-on' }
  }
  const stamp = def.meta && typeof def.meta.pineSourceSha256 === 'string' ? def.meta.pineSourceSha256.toLowerCase() : ''
  if (lane === COMPUTE_LANE.AST && /^[0-9a-f]{64}$/.test(stamp)) return { shas: [stamp], lane: 'production' }
  return null
}

/** Is this a translation of a TradingView (Pine) script at all, hash or no hash? */
function isPine(def) {
  return computeLaneOf(def) === COMPUTE_LANE.RUNTIME || isPineOriginDoc(def)
}

// ─── the data families a definition reads ────────────────────────────────────────────────────────────────────────────

function familiesOf(def) {
  const lane = computeLaneOf(def)
  const fam = ['price bars of the chart symbol']
  if (lane === COMPUTE_LANE.AST) {
    const trees = treesOf(def)
    for (const t of symTickersOf(def)) {
      const r = formulaDataReadOf(t)
      // ⭐ H1 (2026-11-29) — a member's own data series is named as theirs, never as a symbol's price bars
      if (isMemberSeriesTicker(t)) fam.push(`your data series \`${t}\``)
      else fam.push(r ? `${r.words} (\`${t}\`, ${r.family})` : `price bars of ${t}`)
    }
    if (hasNode(trees, 'ltf')) fam.push('intraday bars below the chart timeframe')
    const scalars = (TABLE && TABLE.scalars) || {}
    const named = new Set()
    for (const t of trees) {
      const f = freshnessFor(t, { inputs: declaredInputs(def) })
      for (const s of (f && f.scalars) || []) named.add(s)
    }
    for (const s of [...named].sort()) {
      fam.push(`${(scalars[s] && scalars[s].sentence) || s} (UCT's ${(scalars[s] && scalars[s].cadence) || ''} screener snapshot)`.replace('  ', ' '))
    }
    return fam
  }
  if (lane === COMPUTE_LANE.RUNTIME) return fam
  if (lane === COMPUTE_LANE.SERVER) return [`UCT's stored price history, computed on UCT's server (\`${def.compute.fn}\`)`]
  if (lane === COMPUTE_LANE.SCRIPT) return [...fam, 'any UCT data your script reads']
  return fam
}

// ─── point in time ───────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The first saved formula a program uses that reads bars after its own, at any depth: `{name, forward}`, or null.
 * ⭐⭐ (2026-12-30) The program sees no later bar, but a used formula's column is computed whole and handed to it, so one
 * that marks a pivot tells it that many bars early (`definition_uses.used_ahead`, the server's twin).
 */
export function usedAhead(uses) {
  for (const use of uses) {
    if (isProgramCopy(use)) {
      const inner = usedAhead(usesOfUse(use))
      if (inner) return inner
      continue
    }
    const { forward } = astReach(use.tree)
    if (forward === UNBOUNDED || forward > 0) return { name: nameOfUse(use), forward }
  }
  return null
}

function pointInTimeOf(def, repaint) {
  const lane = computeLaneOf(def)
  const ahead = lane === COMPUTE_LANE.SCRIPT ? usedAhead(scriptUsesOf(def)) : null
  if (ahead) {
    const far = ahead.forward === UNBOUNDED ? 'every bar after it' : ahead.forward === 1 ? 'the bar after it' : `up to ${ahead.forward} bars after it`
    return { state: PIT.NO, why: `${ahead.name}, which it uses, reads ${far}, so on a past bar it can show information that was not public yet. Read it that many bars later in ${ahead.name} itself.` }
  }
  if (repaint.mode === 'preview-repaints' || repaint.mode === 'repaints') {
    const names = repaint.plots.map((p) => p.label)
    return { state: PIT.NO, why: `${names.length ? names.join(', ') : 'A value'} reads bars after the one it is drawn on, so on a past bar it shows information that was not public yet.` }
  }
  if (repaint.mode !== CLEAN) {
    return { state: PIT.NOT_CHECKED, why: repaint.reasons[0] || 'the repaint linter could not read this definition' }
  }
  if (lane === COMPUTE_LANE.RUNTIME) {
    return { state: PIT.YES, why: 'The script reads no bar after its own and no data beyond this chart\'s price bars (the runtime classifier lists every such read).' }
  }
  if (lane !== COMPUTE_LANE.AST) {
    return { state: PIT.NOT_CHECKED, why: 'This compute is hand-written code UCT does not read, so what it reads cannot be checked.' }
  }
  const scalars = (TABLE && TABLE.scalars) || {}
  for (const t of treesOf(def)) {
    const f = freshnessFor(t, { inputs: declaredInputs(def) })
    if (!f || f.mode === 'unknown') return { state: PIT.NOT_CHECKED, why: (f && f.reasons && f.reasons[0]) || 'a part of this formula could not be read' }
    if (f.mode === 'as-of-snapshot') {
      const s = [...(f.scalars || [])][0]
      const words = (s && scalars[s] && scalars[s].sentence) || s || 'a snapshot value'
      return { state: PIT.NO, why: `It reads ${words} from UCT's latest snapshot, the same value on every bar, so past bars show a value that was not public then.` }
    }
  }
  const reads = symTickersOf(def).filter((t) => formulaDataReadOf(t) !== null)
  // ⭐ H1 (2026-11-29) — a member series is placed by the server's rule: a dated value on the day it was public, an
  // undated one from the day UCT recorded it, never earlier (`api/services/member_series.py`)
  const mine = symTickersOf(def).filter((t) => isMemberSeriesTicker(t))
  const base = reads.length
    ? `Every bar reads only bars at or before itself, and each data read (${reads.join(', ')}) is placed on the day it was public.`
    : 'Every bar reads only bars at or before itself.'
  return {
    state: PIT.YES,
    why: mine.length
      ? `${base} Your data (${mine.join(', ')}) is placed on the day each value was public, and a value with no date from the day UCT first recorded it, never earlier.`
      : base,
  }
}

// ─── the TradingView half of the verdict ─────────────────────────────────────────────────────────────────────────────

function captureWords(c) {
  return c ? `${c.id}${c.symbol ? `, ${c.symbol}` : ''}${c.timeframe ? ` ${c.timeframe}` : ''}` : ''
}

/** The sentence for a served capture verdict that is NOT a match (or null while it is unknown). */
function tvSentence(tv, lane) {
  if (!tv) return null
  const c = (tv.captures || [])[0]
  const path = lane === 'runtime-on' ? 'the per-bar runtime pane' : 'the chart\'s host lane'
  switch (tv.state) {
    case 'checking': return 'Checking against TradingView captures...'
    case 'unavailable': return 'Not checked against TradingView here: the capture verdict could not be read.'
    case 'stale': return `Not yet checked against TradingView at today's engine${tv.engine ? ` (${tv.engine})` : ''}: its newest capture (${captureWords(c)}) was graded ${(c && c.verdict) || ''} at engine ${c ? c.engine : '?'}. A regrade at today's engine would settle it.`
    case 'diverge': return `Does not match TradingView yet on ${path}: capture ${captureWords(c)} diverges (${(c && c.reason) || 'see the capture'}).`
    case 'unproven': return `Not proven against TradingView on ${path}: its captures at today's engine could not be compared in full (${captureWords(c)}).`
    case 'none': return `Not yet checked against TradingView: no capture of this exact script on ${path}. A TradingView capture graded MATCH would settle it.`
    default: return null
  }
}

// ─── the proof ───────────────────────────────────────────────────────────────────────────────────────────────────────

const CACHE = new WeakMap()

/** The definition-only half (repaint, point in time, families), cached on the definition object. */
function staticProof(def) {
  const hit = CACHE.get(def)
  if (hit) return hit
  let built
  try {
    const repaint = repaintLabel(def)
    built = { repaint, pit: pointInTimeOf(def, repaint), families: familiesOf(def), identity: pineIdentityOf(def), pine: isPine(def),
      member: computeLaneOf(def) === COMPUTE_LANE.AST ? symTickersOf(def).filter((t) => isMemberSeriesTicker(t)) : [] }
  } catch {
    built = {
      repaint: { mode: NOT_CHECKED, plots: [], reasons: ['this definition could not be read'] },
      pit: { state: PIT.NOT_CHECKED, why: 'this definition could not be read' },
      families: [], identity: null, pine: false, member: [],
    }
  }
  CACHE.set(def, built)
  return built
}

/**
 * The three proofs for one definition.
 *
 * @param {object} def a registered (or about-to-be-registered) definition
 * @param {object} [opts]
 * @param {object|null} [opts.tv] the served capture verdict for `pineIdentityOf(def)` (`tvVerdictClient`), or
 *        `{state: 'checking'}` while it is asked
 * @param {string|null} [opts.blocked] a refusal the CALLER owns (why this does not run yet), verbatim
 * @param {string[]} [opts.servedHistory] the chart's own data notes for this instance (H10's freshness sentence:
 *        "... its history here begins ..."), verbatim
 */
export function proofOf(def, { tv = null, blocked = null, servedHistory = [] } = {}) {
  if (!def || typeof def !== 'object') {
    return {
      verdict: { kind: VERDICT.NOT_YET, label: 'Not yet', detail: blocked || 'This indicator\'s definition could not be read.', unblock: blocked || null },
      pointInTime: { state: PIT.NOT_CHECKED, why: 'no definition' },
      repaint: { mode: NOT_CHECKED, text: REPAINT_TEXT[NOT_CHECKED], plots: [], why: 'no definition' },
    }
  }
  const s = staticProof(def)
  const repaint = { mode: s.repaint.mode, text: REPAINT_TEXT[s.repaint.mode] || REPAINT_TEXT[NOT_CHECKED], plots: s.repaint.plots, why: s.repaint.reasons[0] || '' }
  const pointInTime = { ...s.pit }
  let verdict
  if (typeof blocked === 'string' && blocked.trim()) {
    verdict = { kind: VERDICT.NOT_YET, label: 'Not yet', detail: blocked.trim(), unblock: blocked.trim() }
  } else if (s.pine && s.identity && tv && tv.state === 'match' && Array.isArray(tv.captures) && tv.captures.length) {
    const c = tv.captures[0]
    verdict = {
      kind: VERDICT.MATCHES_TV,
      label: 'Matches TradingView',
      detail: `Graded MATCH against TradingView capture ${captureWords(c)} at engine ${c.engine}${tv.captures.length > 1 ? `, and ${tv.captures.length - 1} more` : ''}.`,
      capture: c,
      captures: tv.captures,
    }
  } else {
    const served = servedHistory.filter((x) => typeof x === 'string' && x.trim())
    // ⭐ H1 (2026-11-29) — an indicator reading the member's own data says so, with where each series' history
    // begins BY NAME (the member's catalog, `memberSeries.memberSeriesInfo`; until it lands, the rule in words)
    const mine = s.member || []
    const memberHistory = mine.map((t) => {
      const info = memberSeriesInfo(t)
      return info ? info.history : `Your series ${t} begins at its first dated value, or the day UCT first recorded it when its source gives no dates.`
    })
    const history = [...memberHistory, ...served]
    verdict = {
      kind: VERDICT.COMPUTED,
      label: mine.length ? MEMBER_DATA_LABEL : 'Computed from UCT data',
      fromMemberData: mine.length > 0,
      detail: `Computed from ${s.families.join('; ')}.`,
      families: s.families,
      history: history.length ? history : ['Price history begins at the first bar UCT holds for the symbol; each data read names where its history begins on the chart that draws it.'],
      tv: s.pine ? (s.identity ? tvSentence(tv || { state: 'checking' }, s.identity.lane)
        : 'Not checked against TradingView: this copy does not carry its script\'s hash, so no capture can be joined to it.') : null,
    }
  }
  return { verdict, pointInTime, repaint }
}
