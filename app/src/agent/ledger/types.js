// ── M1 REQUEST LEDGER · THE FROZEN INTERFACE (PR1; design C:/w/M1-DESIGN-2026-11-28.md §1, AUDIT-signed 11-28) ──────────
//
// Every type of the four M1 parts lives here — the ledger (PR1), per-step targets (PR2a/PR2b), task accounting (PR3),
// execution verification (PR4) — and the boundary types the data worker implements (DataProvider, ComputeOp, ResultStore).
// PR1 FREEZES this file: the type shapes, STEP_TAG, the enums below and the method names on `Ledger` (LEDGER_METHODS).
// A later PR that needs a change here says so to AUDIT (a diff review), never silently.
//
// Runtime values are frozen; the rest is JSDoc. Nothing in this file reads the board, the member's words or the network.

/** @typedef {'off' | 'shadow' | 'on'} LedgerMode */
/** @typedef {{ start: number, end: number }} Span  offsets into row.message (the typed words) — never text */
/** @typedef {'model' | 'stepPlan' | 'compound' | 'whole' | 'rewrite' | 'derived' | 'click' | 'plan' | 'none'} SpanSource
 *   plan  (IC-5) a child step of a provider's plan (study.run → N steps): it inherits its parent's span */
/**
 * @typedef {'write' | 'read' | 'query' | 'compute' | 'answer' | 'undo' | 'control' | 'correction'} StepKind
 *   write       changes workspace state through runtime.commitPlan (today's ops)
 *   read        fetches data through a DataProvider (MD-1 gateway) → a ResultHandle
 *   query       a capability `query: true` answered from a target snapshot
 *   compute     a deterministic operator over handles (rank / filter / exclude / top / calc) → a ResultHandle
 *   answer      a reply built from handles or knowledge (UCT's presenters, never the model's values)
 *   undo        the Undo stack (doUndo / undoTurn)
 *   control     confirm / cancel / pick (approve, dismiss, chooseTarget)
 *   correction  recorded only in M1 (P0.2 revert ops, NL-1 `correction`)
 */
/** @typedef {'done' | 'asked' | 'refused' | 'unsupported'} Outcome */
/**
 * @typedef {'applied' | 'noop' | 'answered' | 'undone' | 'undeclared'
 *   | 'question' | 'card' | 'pick'
 *   | 'rail' | 'policy' | 'protected' | 'stale' | 'excluded' | 'failed' | 'limit'
 *   | 'dependency' | 'stopped' | 'member-cancelled' | 'step-target' | 'verify-mismatch' | 'busy' | 'taken-back' | 'abandoned'
 *   | 'no-capability' | 'repair-dropped' | 'data-unavailable' | 'not-acted-on' | 'not-planned' | 'partial-planned'} Cause
 */
/** @typedef {string} StepId  's1', 's2' … unique within a row */
/** @typedef {{ row: string, step: StepId }} OpTag  the value under STEP_TAG */
/** @typedef {'fast' | 'model' | 'card' | 'followup' | 'approved' | 'local' | 'v2' | 'undo' | 'error' | 'repair'} PathTag */
/** @typedef {'send' | 'undo' | 'approve' | 'dismiss' | 'choice' | 'openChart' | 'door' | 'busy' | 'notice'} Entry
 *   notice  a system line the panel shows by itself at mount (the interrupted-change notice): no member action, one closed row */
/** @typedef {'planned' | 'gated' | 'running' | 'waiting' | 'terminal'} StepStatus
 *   waiting = asked (a card or a question is open); it becomes terminal when the resuming row settles, or when withdrawn */

// ── (a) the ledger: row, step, census (PR1) ─────────────────────────────────────────────────────────────────────────
/**
 * @typedef {Object} LedgerRow
 * @property {1} v
 * @property {string} id                       the open turn's id (trace.currentTurnId()); a row opened with no turn gets its own
 * @property {LedgerMode} mode                 decided once at open
 * @property {Entry} entry
 * @property {number} at
 * @property {{ len: number, h: string } | null} message   length + a 32-bit hash; the text lives only in browser memory
 * @property {PathTag[]} paths
 * @property {{ row: string, steps: StepId[] }} [resumes]  an Apply / pick / answer continuing an earlier row's asked step(s)
 * @property {Step[]} steps
 * @property {Span[]} remainder                PR3: content words no step span covers
 * @property {{ pushes: Record<string, number>, records: Record<string, number>, unattributed: number, late: number }} census
 * @property {{ outcome: Outcome | 'partial', counts: Record<Outcome, number> }} [final]
 * @property {boolean} closed
 */
/**
 * @typedef {Object} Step
 * @property {StepId} id
 * @property {StepKind} kind
 * @property {Span | null} span                null only for a click entry
 * @property {SpanSource} spanSource
 * @property {string[]} actions                capability names (for an answer, the answering capability)
 * @property {TargetRef[]} targets             §1.3 (PR2a)
 * @property {DepRef[]} depends_on             §1.4 (PR3)
 * @property {OutputHandle} [output]           §1.6
 * @property {StepStatus} status
 * @property {StepId} [parent]                 (IC-5) the step this one is a child of (one op, N accounted steps)
 * @property {{ outcome: Outcome, cause: Cause, kinds: string[] }} [outcome]   kinds = the record() kinds attributed to this step
 * @property {boolean} [saved]                 false when the step is on screen but NOT saved (never counts as done: S2).
 *                                             THE SOURCE OF TRUTH for saved:false; an AccountingBlock line copies it (lines[].saved)
 * @property {Verification} [verify]           §1.5 (PR4)
 */
/** @typedef {{ kind: StepKind, span: Span | null, spanSource: SpanSource, actions?: string[], depends_on?: DepRef[], parent?: StepId }} StepSeed
 *   (IC-5) a seed with `parent` and span null inherits the parent's span */

/**
 * The one object every hook site calls. In 'off' mode it is NOOP (ledger.js): frozen, every method returns undefined
 * and changes nothing.
 * @typedef {Object} Ledger
 * @property {LedgerMode} mode
 * @property {boolean} on                      mode === 'on' (enforce) — unreachable in PR1 (S9)
 * ── lifecycle (PR1)
 * @property {(entry: Entry, message: string | null, opts?: { resumes?: LedgerRow['resumes'] }) => void} open
 * @property {() => LedgerRow | null} close    idempotent at depth 0; a nested open/close pair (an entry inside an entry) only counts depth
 * @property {(entry: Entry, message?: string | null) => void} busy   a member action dropped by the lock: one closed row, refused/busy
 * @property {() => string | null} rowId       the open row's id (captured by a closure for a late event)
 * @property {(rowId: string | null, event?: { kind: string, ok?: boolean }) => void} late
 *   a late event (a save or a chart fault after the row closed): appended to THAT row (census.late++); the synchronous
 *   pushes / records that follow it in the same tick are attributed to that row too
 * @property {() => void} clear                a conversation switch (newChat / openConversation) drops every row
 * @property {() => void} abandon              (AUDIT 11-29) this owner (one useAgent) UNMOUNTED: its open row is closed, every step
 *   with no outcome refused/abandoned; what its still-running turn says lands on that row as late events — never an orphan,
 *   never another owner's row
 * @property {() => void} attach               this owner is mounted (again: React StrictMode runs cleanup + setup once)
 * ── census funnels (PR1): every member-visible line and every outcome passes these
 * @property {(item: { role: string, id?: string }) => void} onPush        from push()
 * @property {(body: { outcomeData?: { kind?: string } }) => void} onRecord from record()
 * @property {(env: { disposition: string, ops?: unknown[], items?: unknown[] }, path: PathTag, refMap?: object) => void} onEnvelope   (PR2b: refMap places the items' claimed refs)
 * @property {(path: PathTag, ops?: object[]) => void} onPath              an execution's path (and the ops it runs)
 * @property {(kind: string) => void} note     an outcome said with no record() (a push-only line): a key of OUTCOME_MAP
 * ── steps (PR1 seeds; PR2b adds the model source)
 * @property {(steps: StepSeed[], ops?: object[]) => StepId[]} seed   `ops` (optional): ops[i] belongs to steps[i] (tagged)
 * @property {(step: StepId | StepId[] | null) => void} enter   the step(s) a nested execute() runs for (the loops; the not-done lines)
 * @property {(step: StepId, facts: { targets?: TargetRef[], verify?: Verification }) => void} annotate   PR2a / PR4: a step's
 *   targets and verification, kept CONTENT-FREE on the row (targets: kind, ref id, method only — no quote text; verify: the
 *   booleans / enums of Verification, never `data`). Anything else is dropped. Also what a registered verify() returns.
 * @property {(step: StepId, kind: string) => void} assign   PR3: an outcome the ACCOUNTING decides (an OUTCOME_MAP key, e.g. the reserved
 *   'dependency-stopped' | 'step-refused' | 'step-noop' | 'step-waits-card'). It joins the step's evidence and the worst still
 *   wins (AUDIT rev 2: only TOWARD not-done); 'step-noop' only on a step whose own recorded evidence is a noop
 * @property {<T extends object>(ops: T[], step: StepId | null) => T[]} tag   sets STEP_TAG (a no-op when off); step null = current()
 * @property {(op: object) => StepId | null} stepOf
 * @property {() => StepId | null} current
 * ── PR2 / PR3 / PR4 (stubs in PR1 that return null)
 * @property {(ops: object[], ctx: TargetCtx) => TargetCheck | null} checkTargets      §1.3 (PR2a)
 * @property {(step: StepId | null) => ({ ok: true } | { ok: false, because: DepStop }) | null} canRun   §1.4 (PR3)
 * @property {(item: LandedItem) => void} onLanded                                     §1.5 (PR4, from commitPlan)
 * @property {() => ({ onLanded: (item: LandedItem) => void } | undefined)} commitHooks  the commitPlan options (PR4)
 * @property {(host: object) => Promise<Verification[]> | null} verify                §1.5 (PR4)
 * @property {() => AccountingBlock | null} accounting                                 §1.4 (PR3)
 * @property {(ctx: { ops: object[] }) => Span[] | null} remainder                     §1.4 (PR3, the model path beside notDoneRef)
 */

/** The method names on `Ledger`, frozen by PR1 (the NOOP and the hook census are built from this list). */
export const LEDGER_METHODS = Object.freeze([
  'open', 'close', 'busy', 'rowId', 'late', 'clear', 'abandon', 'attach',
  'onPush', 'onRecord', 'onEnvelope', 'onPath', 'note',
  'seed', 'enter', 'tag', 'stepOf', 'current', 'assign', 'annotate',
  'checkTargets', 'canRun', 'onLanded', 'commitHooks', 'verify', 'accounting', 'remainder',
])
/** The methods later PRs implement; in PR1 they are stubs returning null (or undefined for the void ones). */
export const LATER_METHODS = Object.freeze({ checkTargets: 'PR2a', canRun: 'PR3', accounting: 'PR3', remainder: 'PR3', onLanded: 'PR4', commitHooks: 'PR4', verify: 'PR4' })
// (PR3 / PR4 implement theirs WITHOUT editing ledger.js: registerAccounting({ canRun, accounting, remainder }) and
//  registerVerifier({ onLanded, commitHooks, verify, late? }) — each receives the open row as peekRow() exports it, settled first;
//  late(row, event) receives the CLOSED row a late event lands on (event undefined = a chart fault, { kind: 'save-late', ok }
//  = a late save), synchronously, and may return Verification[] which is recorded on that row)

// ── (b) per-step intent and target (PR2a / PR2b) ────────────────────────────────────────────────────────────────────
/**
 * @typedef {Object} TargetRef
 * @property {'chart' | 'widget' | 'list' | 'indicator' | 'drawing' | 'layout' | 'workspace' | 'dataset'} kind
 * @property {string | null} ref               the live ref, or an alias / '$s1.chart' for a step that creates it
 * @property {Span | null} quote               the words inside the step span that name it
 * @property {'named' | 'click' | 'pronoun' | 'set' | 'created' | 'answer' | 'only' | 'unresolved'} method
 * @property {{ step?: StepId, memory?: 'subject' | 'lastChange' | 'created' }} [antecedent]
 * @property {{ members: string[], excluded: string[] }} [set]
 * @property {'model' | 'reader'} [claimedBy]
 */
/** @typedef {{ host: object, typed: string, disposition: 'apply' | 'propose', path: PathTag, pickedRefs?: string[], subjectAt?: string | null }} TargetCtx */
/**
 * @typedef {{ ok: true, methods: Record<StepId, TargetRef['method'][]> }
 *   | { ask: { text: string, choices: { ref: string, label: string, ops: object[] }[] }, rule: 'T1' | 'T2' }
 *   | { card: { note: string }, rule: 'T1' | 'T2' | 'T3' }
 *   | { decline: 'step-target' }} TargetCheck
 */

// ── (c) complete task accounting (PR3) ──────────────────────────────────────────────────────────────────────────────
/** @typedef {{ step: StepId, field: 'chart' | 'indicator' | 'result' | 'done', projection?: { top?: number, column?: string } }} DepRef
 *   (rev 5) inside ONE seed() call a seed may write { sibling: i, field } for an EARLIER sibling (index i < its own): ledger.seed
 *   resolves it to that sibling's StepId; the exported DepRef is always { step, field, projection? } (closed) */
/** @typedef {{ dep: StepId, depOutcome: Outcome, depCause: Cause }} DepStop */
/** @typedef {string} TemplateId */
/**
 * @typedef {Object} AccountingBlock
 * @property {string} row
 * @property {{ step: StepId, span: Span | null, outcome: Outcome, cause: Cause, template: TemplateId, saved?: boolean }[]} lines
 * @property {Span[]} remainder
 * @property {Outcome | 'partial'} final
 */

// ── (d) execution verification (PR4) ───────────────────────────────────────────────────────────────────────────────
/** @typedef {{ row: string, step: StepId | null, kind: string, ref: string, realRef?: string, patch: unknown, virtual: boolean, at: number }} LandedItem */
/**
 * @typedef {Object} Verification
 * @property {StepId} step
 * @property {boolean} checked                 false when no postcondition exists for this kind ("not checked", never "done")
 * @property {boolean} inPlace
 * @property {boolean} onTarget
 * @property {'yes' | 'no' | 'unknown'} saved
 * @property {StepId} [supersededBy]
 * @property {'fault' | 'save'} [late]
 * @property {DataVerification} [data]
 */
/**
 * @typedef {Object} DataVerification
 * @property {string} source
 * @property {string | null} as_of
 * @property {string} fetched_at
 * @property {'live' | 'delayed' | 'periodic' | 'historical' | 'unavailable'} freshness
 * @property {boolean} stale
 * @property {'ok' | 'partial' | 'refused'} status
 * @property {unknown | null} coverage
 * @property {{ from: string, to: string }} [range]
 * @property {number} rowCount
 * @property {string} handle                   never row values
 * @property {{ statusOk: boolean, freshnessMeets: boolean, rangeCovered: boolean, rowsMatchHandle: boolean }} checks
 */

// ── §1.6 the boundary for data steps (implemented by the DATA worker; M1 only calls it) ───────────────────────────────
/** @typedef {'tickerList' | 'table' | 'series' | 'scalar' | 'chart' | 'indicator'} HandleType */
/**
 * @typedef {Object} OutputHandle
 * @property {HandleType} type
 * @property {string} ref                      'rs:<row>:<step>' | chart ref | instance id
 * @property {{ columns: { key: string, type: string }[] }} [schema]
 * @property {number} [rowCount]
 * @property {DataVerification} [meta]
 */
/**
 * @typedef {Object} DataProvider            registered by the data worker; M1 only calls it
 * @property {string} kind                     an MD-1 kind, e.g. 'scan.run', 'earnings.calendar'
 * @property {'read' | 'query'} stepKind
 * @property {(params: object, ctx: { turnId: string, row: string, step: StepId }) => Promise<{ handle: OutputHandle | null, envelope: DataVerification, refusal?: string }>} read
 */
/**
 * @typedef {Object} ComputeOp               deterministic; no model; no network
 * @property {string} name                     'rank' | 'filter' | 'exclude' | 'top' | 'join' | 'calc' | …
 * @property {Record<string, HandleType>} inputs
 * @property {(inputs: Record<string, OutputHandle>, args: object, store: ResultStore) => OutputHandle} run
 */
/**
 * @typedef {Object} ResultStore             browser memory, per conversation; cleared by newChat / openConversation
 * @property {(handle: OutputHandle, rows: unknown[]) => void} put
 * @property {(ref: string) => unknown[] | null} get      UCT's presenters and compute ops only
 * @property {(ref: string, opts?: { forModel?: boolean }) => ({ type: HandleType, rowCount?: number, columns?: string[] })} describe
 *   (IC-7) with { forModel: true } it returns the POLICY PROJECTION (policy.project_for_model) and DEFAULT-DENIES: a ref with
 *   no policy entry is 'none', and 'none' is { type } only — no rowCount, no columns. Without forModel: UCT's own view.
 */
/** @typedef {'none' | 'shape' | 'full'} ModelProjection  (IC-7) what project_for_model grants: none = { type } only */
export const MODEL_PROJECTIONS = Object.freeze(['none', 'shape', 'full'])
/**
 * (IC-7) The default-deny projection of a describe() for the model. `grant` is project_for_model's answer for the ref;
 * anything but 'shape' / 'full' (missing, unknown) is 'none' → { type } only. 'shape' adds the columns; 'full' adds the count.
 */
export function projectDescribeForModel(desc, grant) {
  const g = MODEL_PROJECTIONS.includes(grant) ? grant : 'none'
  const type = desc?.type
  if (g === 'none') return { type }
  if (g === 'shape') return { type, columns: Array.isArray(desc?.columns) ? [...desc.columns] : [] }
  return { type, columns: Array.isArray(desc?.columns) ? [...desc.columns] : [], rowCount: Number.isInteger(desc?.rowCount) ? desc.rowCount : 0 }
}

// ── runtime values (frozen) ─────────────────────────────────────────────────────────────────────────────────────────
/** The Symbol an op carries its step under. Spread / Object.assign copy it; JSON drops it (never on the wire). */
export const STEP_TAG = Symbol('uct.ledger.step')

export const LEDGER_MODES = Object.freeze(['off', 'shadow', 'on'])
export const MODE_RANK = Object.freeze({ off: 0, shadow: 1, on: 2 })
export const OUTCOMES = Object.freeze(['done', 'asked', 'refused', 'unsupported'])
export const CAUSES = Object.freeze({
  // 'undeclared' (PR-B, AUDIT-1): an answer whose intent the model did not declare (asked_for missing or invalid) — still an
  // answer, counted done exactly as `answered`, but never mistaken for a DECLARED information answer
  done: Object.freeze(['applied', 'noop', 'answered', 'undone', 'undeclared']),
  asked: Object.freeze(['question', 'card', 'pick']),
  refused: Object.freeze(['rail', 'policy', 'protected', 'stale', 'excluded', 'failed', 'limit', 'dependency', 'stopped',
    'member-cancelled', 'step-target', 'verify-mismatch', 'busy', 'taken-back', 'abandoned']),
  // 'partial-planned' (PR-B, AUDIT-1): the part of a request its own planner declared but never planned — its OWN cause, never
  // folded into the generic no-capability bucket (which it would inflate)
  unsupported: Object.freeze(['no-capability', 'repair-dropped', 'data-unavailable', 'not-acted-on', 'not-planned', 'partial-planned']),
})
export const ALL_CAUSES = Object.freeze(Object.values(CAUSES).flat())
export const STEP_KINDS = Object.freeze(['write', 'read', 'query', 'compute', 'answer', 'undo', 'control', 'correction'])
export const SPAN_SOURCES = Object.freeze(['model', 'stepPlan', 'compound', 'whole', 'rewrite', 'derived', 'click', 'plan', 'none'])
/** (AUDIT P3) the ONLY kinds note() accepts: a closed enum, never free text. */
export const NOTE_KINDS = Object.freeze(['too-many-parts'])
export const STEP_STATUSES = Object.freeze(['planned', 'gated', 'running', 'waiting', 'terminal'])
export const ENTRIES = Object.freeze(['send', 'undo', 'approve', 'dismiss', 'choice', 'openChart', 'door', 'busy', 'notice'])
// 'repair' (12-06, DESIGN-PLAN-REPAIR-1206.md): the model's plan for this request went through UCT's ONE repair round (server or browser)
export const PATH_TAGS = Object.freeze(['fast', 'model', 'card', 'followup', 'approved', 'local', 'v2', 'undo', 'error', 'repair'])
export const TARGET_KINDS = Object.freeze(['chart', 'widget', 'list', 'indicator', 'drawing', 'layout', 'workspace', 'dataset'])
export const TARGET_METHODS = Object.freeze(['named', 'click', 'pronoun', 'set', 'created', 'answer', 'only', 'unresolved'])
export const HANDLE_TYPES = Object.freeze(['tickerList', 'table', 'series', 'scalar', 'chart', 'indicator'])
export const FINAL_OUTCOMES = Object.freeze([...OUTCOMES, 'partial'])
