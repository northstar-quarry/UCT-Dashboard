// Notebook import wizard — drop an export (Notion/Obsidian/Evernote/plain
// files, zipped or not) -> auto-detect -> preview -> commit -> summary.
// Spec: docs/superpowers/specs/2026-08-11-notebook-import-design.md (Task 14)
//
// ⭐ Competitive-audit UX #16 (2026-09-22): Craft and Roam are named in the
// drop-hint text below even though `lib/importer/registry.js`'s ADAPTERS has
// no dedicated adapter for either — both export to plain Markdown (a
// standard, documented feature of each), which genericAdapter already
// handles, same as any other Markdown/Text/HTML/Word export. This was a
// gap in the HINT TEXT, not in what the importer actually accepts: a member
// bringing Craft or Roam content in today already succeeds via the generic
// path, but had no way to know that without trying it — the two connector
// tiles rendered just above this dropzone (ConnectTilesCompact) already
// name Craft/Roam as recognized providers, so the file-drop text naming
// neither read as an inconsistency, not as "unsupported."
//
// The files, the review (one tree of folders and notes, each with a tick), the run and the report are one window that
// keeps its size; what can be pressed next is at its foot. The report is ImportReport.jsx.
//
// Every `lib/importer/*` module is loaded via a dynamic `import()` INSIDE the
// handlers below, on purpose: those modules pull in fflate/markdown-it/
// mammoth/tiptap's `generateJSON`, which would otherwise ride along in the
// Notebook tab's main chunk for every user who never imports anything.
import { Component, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { reportError } from '../../../../../lib/errorBeacon'
import ChoiceMenu from '../../../../../components/chart/ChoiceMenu'
import UIcon from '../../../../../components/ui/UIcon'
import { useIsTouch } from '../../../../../hooks/useBreakpoint'
import useJ2NoteFolders from '../../../hooks/useJ2NoteFolders'
import ConnectTilesCompact from '../../connectors/ConnectTilesCompact'
import CaptureDoors from '../CaptureDoors'
import Window from '../library/Window'
import p from '../library/parts.module.css'
import s from '../page.module.css'
import ExportGuide from './ExportGuide'
import ImportReport from './ImportReport'
import { ARRIVED_OUTCOMES, chartsBusy, REPORT_TITLES, reportKind } from './importWords'
import styles from './ImportWizard.module.css'
import HelpAnswerLink from '../HelpAnswerLink'
import { NOTEBOOK_EVENTS, trackNotebookEvent } from '../../../lib/notebookTelemetry'

// ---------------------------------------------------------------------------
// Best-effort client-side content hash — used ONLY to estimate the
// "unchanged" bucket in the preview. The confirm endpoint computes its own
// SHA-256 fingerprint server-side (api/services/journal_two/notes.py
// `_import_payload_hash`) and that is what actually decides create/update/
// skip; this is a UX estimate, not a source of truth, so any mismatch just
// shows a doc as "update" instead of "unchanged" — never the reverse.
// ---------------------------------------------------------------------------

function jsonStringEscape(s) {
  let out = '"'
  for (const ch of s) {
    const code = ch.codePointAt(0)
    if (ch === '"') out += '\\"'
    else if (ch === '\\') out += '\\\\'
    else if (code === 0x08) out += '\\b'
    else if (code === 0x0c) out += '\\f'
    else if (code === 0x0a) out += '\\n'
    else if (code === 0x0d) out += '\\r'
    else if (code === 0x09) out += '\\t'
    else if (code < 0x20 || code > 0x7e) {
      if (code > 0xffff) {
        const c = code - 0x10000
        const hi = 0xd800 + (c >> 10)
        const lo = 0xdc00 + (c & 0x3ff)
        out += `\\u${hi.toString(16).padStart(4, '0')}\\u${lo.toString(16).padStart(4, '0')}`
      } else {
        out += `\\u${code.toString(16).padStart(4, '0')}`
      }
    } else {
      out += ch
    }
  }
  return `${out}"`
}

function canonicalJson(value) {
  if (value === null || value === undefined) return 'null'
  const t = typeof value
  if (t === 'number' || t === 'boolean') return JSON.stringify(value)
  if (t === 'string') return jsonStringEscape(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (t === 'object') {
    const keys = Object.keys(value).sort()
    return `{${keys.map((k) => `${jsonStringEscape(k)}:${canonicalJson(value[k])}`).join(',')}}`
  }
  return 'null'
}

async function computeImportHash(doc) {
  if (!globalThis.crypto?.subtle) return null
  const basis = canonicalJson({
    title: doc.title || '',
    subtitle: doc.subtitle || null,
    bodyJson: doc.bodyJson || {},
    tags: [...(doc.tags || [])].sort(),
    ticker: doc.ticker || null,
    folderPath: doc.folderPath || [],
    updatedAt: doc.updatedAt || '',
  })
  try {
    const bytes = new TextEncoder().encode(basis)
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
  } catch {
    return null
  }
}

async function classifyDocs(docs, existingMap) {
  const status = {}
  for (const doc of docs) {
    const ex = existingMap[doc.importKey]
    if (!ex) { status[doc.importKey] = 'create'; continue }
    const hash = ex.importHash ? await computeImportHash(doc) : null
    status[doc.importKey] = hash && hash === ex.importHash ? 'unchanged' : 'update'
  }
  return status
}

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

function hasLikelyArchive(fileList) {
  return [...(fileList || [])].some((f) => /\.zip$/i.test(f?.name || ''))
}

/** Why the files were not read, in plain words. `checking`: they were, and the look for notes already here failed. */
function readableError(err, checking) {
  if (err?.name === 'ImportLimitError') return err.message
  return checking
    ? 'Your Notebook could not be checked for notes that are already in it. Nothing was imported. Try again in a moment.'
    : 'These files could not be read. They may be damaged, or of a kind the import does not know.'
}

// Above this converted-HTML size a single note costs seconds on the main
// thread (measured: ~3.5s for 534 KB). Notes this big get named in the
// progress line so the pause is attributed rather than mistaken for a hang.
const LARGE_NOTE_HTML_CHARS = 150_000

// ⛔⛔ NEVER yield with `setTimeout` inside the per-note conversion loop.
//
// MEASURED (2026-09-05): Chrome INTENSIVELY THROTTLES chained timers in a
// hidden tab — a one-off `setTimeout(0)` still returns in ~0ms, which is
// exactly why a spot check misses this, but a timer chained from the
// previous timer's callback is clamped to ONE PER MINUTE. Switching the
// loop from "yield every 10 notes" to "yield every note" therefore turned a
// backgrounded 15-note import into a 246-SECOND one: 15 updates, ~60,000ms
// apart. A member who switches tabs while UCT imports is the normal case,
// not the exotic one.
//
// `MessageChannel` posts a macrotask that is NOT part of the timer budget,
// so it still lets the browser paint and handle input between notes but is
// not subject to background clamping. This is the same mechanism React's
// own scheduler uses, and for the same reason. `setTimeout` remains only as
// a fallback for environments without MessageChannel (jsdom provides it, so
// the tests exercise the real path).
function yieldToBrowser() {
  if (typeof MessageChannel === 'function') {
    return new Promise((resolve) => {
      const ch = new MessageChannel()
      ch.port1.onmessage = () => {
        ch.port1.close()
        resolve()
      }
      ch.port2.postMessage(0)
    })
  }
  return new Promise((resolve) => setTimeout(resolve))
}

function phaseLabel(phase) {
  if (phase === 'convert') return 'Converting notes'
  if (phase === 'confirm') return 'Saving notes'
  if (phase === 'commit') return 'Adding pictures and links'
  return 'Working'
}

function pluralize(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

// A member migrating a decade of Evernote/Notion arrives with thousands of
// notes (measured: 5,000 unvirtualized rows stalled every checkbox click for
// several seconds and froze the tab mid-render — Task 3,
// docs/superpowers/plans/2026-09-02-closing-the-transfer-gap.md). The notes
// list below is virtualized specifically for that reason: only the rows
// scrolled into view are ever mounted, so the DOM node count — and the cost
// of every single checkbox toggle — stays flat regardless of import size.
// Fixed row heights (not `measureElement`) match the existing virtualized
// idiom in `pages/screener/shell/VirtualResults.jsx`; names are truncated
// to one line (`.name`) so a real height never disagrees with these.
// ⛔ Touch tier is <=1024px, NOT <=640px (see CLAUDE.md) — the CSS module's
// own `@media (max-width: 1024px)` block floors `.pick` to
// the 44px tap target, so the estimate must switch with `useIsTouch()` or a
// touch viewport's REAL rows (44px) disagree with the virtualizer's assumed
// height and start overlapping.
const NOTE_ROW_H = 28
const NOTE_ROW_H_TOUCH = 44

/** Two folder paths in reading order: a folder, then what is in it. */
function byPath(a, b) {
  for (let i = 0; i < Math.min(a.path.length, b.path.length); i += 1) {
    const d = a.path[i].localeCompare(b.path[i])
    if (d) return d
  }
  return a.path.length - b.path.length
}

/** The rows of the review: each folder of the files with the keys of every note under it (its own and its subfolders'),
 *  then its own notes. Notes in no folder come last, under a row of their own when there are folders. */
export function importTree(docs) {
  const folders = new Map()
  const at = (path) => {
    const key = JSON.stringify(path)
    if (!folders.has(key)) folders.set(key, { key, path, keys: [], docs: [] })
    return folders.get(key)
  }
  const loose = []
  for (const d of docs) {
    const path = d.folderPath || []
    if (!path.length) { loose.push(d); continue }
    for (let i = 1; i <= path.length; i += 1) at(path.slice(0, i)).keys.push(d.importKey)
    at(path).docs.push(d)
  }
  const rows = []
  for (const f of [...folders.values()].sort(byPath)) {
    rows.push({ key: f.key, name: f.path[f.path.length - 1], depth: f.path.length - 1, keys: f.keys })
    for (const d of f.docs) rows.push({ key: d.importKey, doc: d, depth: f.path.length })
  }
  if (loose.length && rows.length) rows.push({ key: '[]', name: 'No folder', depth: 0, keys: loose.map((d) => d.importKey) })
  const depth = rows.length ? 1 : 0
  for (const d of loose) rows.push({ key: d.importKey, doc: d, depth })
  return rows
}

/** A tick that takes or leaves every note it stands for (`name`: which those are): on, off, or in between. */
function PickAll({ name, keys, left, onPick }) {
  const out = left.size ? keys.reduce((n, k) => n + (left.has(k) ? 1 : 0), 0) : 0
  const some = out > 0 && out < keys.length
  return (
    <input type="checkbox" aria-label={name} checked={out === 0} ref={(el) => { if (el) el.indeterminate = some }}
      onChange={() => onPick(keys, out > 0)} />
  )
}

// ---------------------------------------------------------------------------
// error boundary — a conversion crash must not take down the Notebook tab
// ---------------------------------------------------------------------------

// Exported (only) so its P1-1 fallback copy has direct, isolated test
// coverage without needing to force a real crash through the full wizard's
// multi-step flow -- ImportWizard itself remains the only intended caller.
export class ImportWizardBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    console.error('ImportWizard crashed', error, info)
    // Wave 6 (controller wiring, lane F's beacon): the scrubbed report reaches
    // /api/client-errors, so an import crash on a member's device is seen.
    reportError(error, { kind: 'boundary', componentStack: info?.componentStack })
  }

  render() {
    if (this.state.error) {
      return (
        <div className={p.stack}>
          <p className={styles.lead}>Something went wrong while importing.</p>
          {/* P1-1: never the raw JS exception. Nothing was deleted by a crash here -- only the conversion UI itself
              failed -- so the honest line is what to do about it. */}
          <p className={p.note}>
            Nothing was deleted. Check your Notebook for what came through, then import the same files again for the rest.
          </p>
          <div><button type="button" className={p.btn} onClick={this.props.onClose}>Close</button></div>
        </div>
      )
    }
    return this.props.children
  }
}

/** A source by its short name: "Files", not "Files (Markdown, Text, HTML, Word)". */
const shortSource = (label) => String(label || '').replace(/ \(.*\)$/, '')
const importFolderName = (label) => `Imported from ${shortSource(label)}`
/** The folder an earlier import of this source made: by its short name, or by the long one imports used before. */
const findImportFolder = (roots, label) => (label
  ? roots.find((f) => f.name === importFolderName(label)) || roots.find((f) => f.name === `Imported from ${label}`) || null
  : null)

// ---------------------------------------------------------------------------
// main component
// ---------------------------------------------------------------------------

// `returnFocusTo` (optional, Plan F Task 10 review M-1): handed to Sheet, which focuses it on close
// instead of whatever held focus at open. Unset, Sheet's default restore runs, as before.
// `onShow(folderId)` (optional): goes to the folder the notes landed in, from the report.
export default function ImportWizard({ open, onClose, onImported, onShow, initialRecover = false, returnFocusTo }) {
  const isTouch = useIsTouch()
  const { folders, create: createFolder } = useJ2NoteFolders()

  const [step, setStep] = useState('drop') // drop | scanning | preview | running | summary | error
  const [scanMessage, setScanMessage] = useState('')
  const [error, setError] = useState(null)   // {text, retry: import again (true) or choose other files}
  const [guideOpen, setGuideOpen] = useState(false)
  const [dragOver, setDragOver] = useState(false)

  const [sourceLabel, setSourceLabel] = useState('')
  // Wave 10 (10D, R-16): WHICH adapter read the files, for `import_used` — its id
  // (a closed list, the registry's own), never the label or anything the files said.
  const sourceIdRef = useRef('')
  const [docs, setDocs] = useState([])
  const [docStatus, setDocStatus] = useState({})
  const [warnings, setWarnings] = useState([])
  // The notes the member unticked, by importKey (stable across a re-scan of the same source). A folder's tick takes or
  // leaves the notes under it, so this is the ONE answer to what is left out (`visibleDocs` below).
  const [excludedNotes, setExcludedNotes] = useState(() => new Set())
  const [destChoice, setDestChoice] = useState('__new__')

  const [progress, setProgress] = useState(null)
  const [summaryResult, setSummaryResult] = useState(null)
  // Audit 2026-11-05, spec S5 (B9): the folder the batch actually landed in, named at confirm time
  // (null = Unfiled, when no destination could be resolved).
  const [summaryDest, setSummaryDest] = useState(null)   // {id, name}
  // Plan B Task 11: "Re-import to recover missing pictures and links" (server `mode: "recover"`).
  // Component state only, off by default, never persisted: it is a per-import choice.
  // Plan F Task 10: `initialRecover` (the one-time repair notice's door) seeds it on each OPEN; the
  // box itself still shows only once a re-import is possible (`canRecover`), and `recoverOn` gates
  // what is sent, so a first import is never sent in recover mode.
  const [recoverMode, setRecoverMode] = useState(Boolean(open && initialRecover))
  // The running step's Stop. `stopRef` is what `runImport`'s `isCancelled` reads between items;
  // `stopping` only drives the button's label while the item in flight finishes.
  const stopRef = useRef(false)
  const [stopping, setStopping] = useState(false)
  // Fix round 1, M2: Stop pressed while notes were still being converted (nothing sent yet).
  const [stoppedEarly, setStoppedEarly] = useState(false)

  // ── post-migration enrichment (spec §8.1) ────────────────────────────────
  // `enrichScan`: null (not yet run) | {status: 'scanning'|'ready'|'none'|'dismissed'|'taken', candidates, scanned}
  // `enrichApply`: null | {status: 'applying'|'done'|'undoing'|'undone', done, total, records, failures}
  // `records` holds {noteId, ticker, embedId} — `embedId` is the chart's own id, which is
  // what `removeChartEmbeds` needs to take out ONLY that chart (see lib/importer/enrichment.js).
  const [enrichScan, setEnrichScan] = useState(null)
  const [enrichApply, setEnrichApply] = useState(null)

  const fileInputRef = useRef(null)
  const dirInputRef = useRef(null)
  const notesListRef = useRef(null)

  // Cancel token for the async scan/confirm pipelines. Sheet's Escape handler
  // (and the backdrop, when enabled) call onClose unconditionally — if that
  // happens mid-scan or mid-confirm, `open` flips false, resetAll() bumps this
  // ref, and the still-in-flight pipeline (which is running against the SAME
  // mounted component instance, not a fresh one) checks it after every await
  // and bails before touching state again. Without this, a cancelled scan can
  // still land setDocs/setStep('preview') — or worse, a cancelled confirm can
  // still call onImported — after the user believed they'd backed out.
  const generationRef = useRef(0)

  const resetAll = useCallback(() => {
    generationRef.current += 1
    setStep('drop')
    setScanMessage('')
    setError(null)
    setGuideOpen(false)
    setDragOver(false)
    setSourceLabel('')
    sourceIdRef.current = ''
    setDocs([])
    setDocStatus({})
    setWarnings([])
    setExcludedNotes(new Set())
    setDestChoice('__new__')
    setProgress(null)
    setSummaryResult(null)
    setRecoverMode(false)
    stopRef.current = false
    setStopping(false)
    setStoppedEarly(false)
    setEnrichScan(null)
    setEnrichApply(null)
  }, [])

  // Fresh state every time the wizard is reopened.
  useEffect(() => {
    if (!open) resetAll()
    else setRecoverMode(Boolean(initialRecover))
  }, [open, resetAll]) // eslint-disable-line react-hooks/exhaustive-deps -- seeded on OPEN only, never mid-import

  // Sheet calls this unconditionally on Escape (it doesn't consult
  // dismissOnBackdrop) — no-op it during scanning/running so Escape can't
  // race the pipeline the same way the backdrop guard already prevents a
  // stray click from doing.
  const handleSheetClose = useCallback(() => {
    if (step === 'scanning' || step === 'running') return
    onClose?.()
  }, [step, onClose])

  // ── scan pipeline (drop -> preview) ──────────────────────────────────────

  const beginScan = useCallback(async (getExpanded, archiveHint) => {
    const gen = generationRef.current
    const cancelled = () => generationRef.current !== gen

    setStep('scanning')
    setError(null)
    // Render the scanning state FIRST, then defer the heavy work past a
    // paint — expandArchives runs unzipSync synchronously and can freeze the
    // tab for the duration of a large export with no chance to repaint.
    setScanMessage(archiveHint
      ? 'Unpacking the zip. A large one can take a moment…'
      : 'Reading your files…')
    await new Promise((r) => setTimeout(r, 0))
    if (cancelled()) return
    let checking = false
    try {
      const { files: vfiles, warnings: expandWarnings } = await getExpanded()
      if (cancelled()) return

      const { detectAdapter } = await import('../../../lib/importer/registry')
      const { adapter } = await detectAdapter(vfiles)
      if (cancelled()) return
      setScanMessage(`Reading ${adapter.label}…`)

      // `parseImport` = `adapter.parse` + the ONE post-parse pass (links, media) on every doc.
      const { parseImport } = await import('../../../lib/importer/postParse')
      const { docs: rawDocs, warnings: parseWarnings } = await parseImport(adapter, vfiles, {
        isCancelled: cancelled,
        onProgress: (at) => {
          if (cancelled()) return
          setScanMessage(`Reading ${adapter.label}: ${at.done} of ${at.total}…`)
        },
      })
      if (cancelled()) return

      // The preview only needs a title/folder/verdict per note — full HTML ->
      // TipTap body conversion (`htmlToNote`, the real per-note cost: a
      // DOMParser sanitize pass + `generateJSON`) is NOT one of those, and
      // measured (profile below) it was the entire two-minute stall: a
      // 5,000-note first-time import converted every body up front, before
      // even asking the server which importKeys already exist. A 'create'
      // verdict (no existing note to compare against — the common case for
      // exactly the decade-of-history import this is about) needs no
      // fingerprint at all; only a genuine re-import match needs the hash
      // that `classifyDocs` computes FROM a converted body. So: check
      // existing-ness first (importKey only, no bodyJson needed), convert
      // ONLY the notes that need a hash to decide update-vs-unchanged, and
      // leave the rest unconverted — `bodyJson` is filled in lazily, per
      // visible note, right before confirm (see handleConfirm), so a note
      // the member excludes on this screen never pays this cost at all.
      checking = true
      const { checkExisting } = await import('../../../lib/importer/commit')
      const { existing, truncated, checked, total } = await checkExisting(rawDocs)
      if (cancelled()) return
      // audit B1: the server tells us honestly when it could not check every
      // note for a duplicate — surface that instead of letting the tail
      // silently reclassify as "create" and duplicate an existing note.
      const checkWarnings = truncated
        ? [`Only the first ${checked.toLocaleString()} of ${total.toLocaleString()} notes could be ` +
           'checked against your Notebook. The rest come in as new notes even if they are already in it.']
        : []

      const { htmlToNote } = await import('../../../lib/importer/convert')
      if (cancelled()) return
      const needsHash = rawDocs.filter((d) => existing[d.importKey]?.importHash)
      let hashed = 0
      for (const doc of needsHash) {
        const { bodyJson, bodyPlain } = htmlToNote(doc.html)
        doc.bodyJson = bodyJson
        doc.bodyPlain = bodyPlain
        hashed += 1
        if (hashed % 10 === 0) {
          setScanMessage(`Comparing with your notes: ${hashed} of ${needsHash.length}…`)
          await new Promise((r) => setTimeout(r))
          if (cancelled()) return
        }
      }

      const status = await classifyDocs(rawDocs, existing)
      if (cancelled()) return

      setDocs(rawDocs)
      setDocStatus(status)
      setWarnings([...expandWarnings, ...parseWarnings, ...checkWarnings])
      setSourceLabel(adapter.label)
      sourceIdRef.current = adapter.id
      setExcludedNotes(new Set())
      setStep('preview')
    } catch (err) {
      if (cancelled()) return
      console.error('[import] reading failed', err)
      setError({ text: readableError(err, checking), retry: false })
      setStep('error')
    }
  }, [])

  const handleInputFiles = useCallback(async (fileList) => {
    if (!fileList || fileList.length === 0) return
    const archiveHint = hasLikelyArchive(fileList)
    await beginScan(async () => {
      const intake = await import('../../../lib/importer/intake')
      const vfiles0 = intake.fromFileList(fileList)
      return intake.expandArchives(vfiles0)
    }, archiveHint)
  }, [beginScan])

  const handleNativeDrop = useCallback(async (dataTransfer) => {
    if (!dataTransfer) return
    const archiveHint = hasLikelyArchive(dataTransfer.files)
    await beginScan(async () => {
      const intake = await import('../../../lib/importer/intake')
      const vfiles0 = await intake.collectDropped(dataTransfer)
      return intake.expandArchives(vfiles0)
    }, archiveHint)
  }, [beginScan])

  // ── drag & drop handlers (dropzone) ──────────────────────────────────────

  const onDragEnter = (e) => {
    if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); setDragOver(true) }
  }
  const onDragOver = (e) => {
    if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); setDragOver(true) }
  }
  const onDragLeave = (e) => {
    if (e.currentTarget.contains(e.relatedTarget)) return
    setDragOver(false)
  }
  const onDrop = (e) => {
    e.preventDefault()
    setDragOver(false)
    handleNativeDrop(e.dataTransfer)
  }

  // ── derived preview data ─────────────────────────────────────────────────

  // The set that actually gets imported. previewCounts/mediaCount/folderCount and the confirm payload (`handleConfirm`
  // below) all read this same value, so there is exactly one definition of "what's left out" for the whole review.
  const visibleDocs = useMemo(() => docs.filter((d) => !excludedNotes.has(d.importKey)), [docs, excludedNotes])

  const previewCounts = useMemo(() => {
    const c = { create: 0, update: 0, unchanged: 0 }
    for (const d of visibleDocs) {
      const s = docStatus[d.importKey] || 'create'
      c[s] += 1
    }
    return c
  }, [visibleDocs, docStatus])

  // Plan B Task 11: recover is offered only when this drop matches notes already imported, and
  // it is ON only while offered: unchecking those notes withdraws it, and the box with it.
  const canRecover = previewCounts.update + previewCounts.unchanged > 0
  const recoverOn = recoverMode && canRecover

  const mediaCount = useMemo(
    () => visibleDocs.reduce((n, d) => n + (d.media?.length || 0), 0),
    [visibleDocs]
  )
  const folderCount = useMemo(() => {
    const set = new Set()
    for (const d of visibleDocs) if (d.folderPath?.length) set.add(d.folderPath.join('/'))
    return set.size
  }, [visibleDocs])

  // Notes the member left out on the review — a deliberate choice, not something that
  // went wrong. Named on the arrival screen anyway (spec §9: "is it *all*
  // here?") so the counts on that screen always reconcile against `docs`.
  const excludedCount = docs.length - visibleDocs.length

  // The arrival screen's per-folder breakdown (spec §9: "counts by
  // notebook/folder"). DERIVED, at render time, from the same two values the
  // rest of the summary reads — `visibleDocs` (what was actually submitted)
  // crossed with `summaryResult.outcomes` (what the server actually did with
  // each one) — never restated from the preview's pre-import `docStatus`
  // guess, which can disagree with reality (a 'create' can still fail).
  // `arrived + unchanged + attention` always sums to the folder's row count;
  // a note with no server-reported outcome yet (summaryResult is null,
  // mid-run) simply isn't counted anywhere until it resolves.
  const folderBreakdown = useMemo(() => {
    if (!summaryResult) return []
    const map = new Map()
    // Live audit 2026-11-03 (F3): a note that arrived holding a notice (a file that did not
    // come over) or whose final save failed needs attention, not "arrived"; `attentionKeys`
    // is runImport's own list of those. ⚰️ The column read "—" beside a "Couldn't be copied"
    // row for the same note. Each note still counts in exactly one column.
    const attention = new Set(summaryResult.attentionKeys || [])
    for (const d of visibleDocs) {
      // ⛔ S5 (B9): a note's row is where it LANDED -- under the destination folder, its source
      // folders nested inside it (notes.ensure_folder_path). This read the source path alone, so
      // a batch imported into a chosen folder was reported as "Unfiled".
      const path = d.folderPath?.length ? d.folderPath.join(' / ') : ''
      const label = summaryDest
        ? (path ? `${summaryDest.name} / ${path}` : summaryDest.name)
        : (path || 'Unfiled')
      if (!map.has(label)) map.set(label, { label, arrived: 0, unchanged: 0, attention: 0 })
      const bucket = map.get(label)
      const outcome = summaryResult.outcomes?.[d.importKey]
      // A recovered note was rebuilt from this export (it arrived); a note kept as the member
      // edited it was left exactly as it was (unchanged). Plan B Task 11.
      if (ARRIVED_OUTCOMES.has(outcome)) {
        if (attention.has(d.importKey)) bucket.attention += 1
        else bucket.arrived += 1
      }
      else if (outcome === 'skipped' || outcome === 'kept_edited') bucket.unchanged += 1
      else if (outcome === 'failed' || outcome === 'batch_failed' || outcome === 'unfinished') bucket.attention += 1
    }
    return [...map.values()].sort((a, b) => a.label.localeCompare(b.label))
  }, [visibleDocs, summaryResult, summaryDest])

  const rootFolders = useMemo(() => folders.filter((f) => !f.parentId), [folders])

  const existingImportedFolder = useMemo(() => findImportFolder(rootFolders, sourceLabel), [rootFolders, sourceLabel])

  // Once a root folder already named "Imported from {label}" is known (e.g. a
  // re-import of the same source), snap the still-default '__new__' choice to
  // it so the select shows the REAL folder as selected instead of a
  // duplicate-looking "create new" option pointing at a name that already
  // exists. Only auto-switches away from the untouched default — never
  // overrides an explicit user pick.
  useEffect(() => {
    if (step !== 'preview' || destChoice !== '__new__' || !existingImportedFolder) return
    setDestChoice(existingImportedFolder.id)
  }, [step, destChoice, existingImportedFolder])

  const pickRows = useMemo(() => importTree(docs), [docs])
  const allKeys = useMemo(() => docs.map((d) => d.importKey), [docs])
  /** Take (`on`) or leave the notes with these keys. */
  const pickNotes = (keys, on) => setExcludedNotes((prev) => {
    const next = new Set(prev)
    for (const k of keys) { if (on) next.delete(k); else next.add(k) }
    return next
  })

  const noteRowH = isTouch ? NOTE_ROW_H_TOUCH : NOTE_ROW_H
  const rowVirtualizer = useVirtualizer({
    count: pickRows.length,
    getScrollElement: () => notesListRef.current,
    estimateSize: () => noteRowH,
    overscan: 12,
    // @tanstack/virtual-core's DEFAULT observeElementRect reads
    // offsetWidth/offsetHeight once, synchronously, then relies on
    // ResizeObserver for anything after — and jsdom both reports 0 for those
    // (no real layout engine) AND this repo's global test-setup stubs
    // ResizeObserver as a permanent no-op, so the default locks onto a 0×0
    // viewport forever and getVirtualItems() comes back empty: every note
    // row silently vanishes under vitest even though the data is there. A
    // real browser always measures `.notesList`'s genuine size (CSS caps it
    // well under the window's) before this matters, so falling back to an assumed
    // size only ever engages where there is truly nothing real to measure.
    observeElementRect: (instance, cb) => {
      const element = instance.scrollElement
      if (!element) return undefined
      const read = () => {
        const rect = element.getBoundingClientRect()
        cb({ width: rect.width || 400, height: rect.height || 4000 })
      }
      read()
      const RO = instance.targetWindow?.ResizeObserver
      if (!RO) return () => {}
      const observer = new RO(() => read())
      observer.observe(element)
      return () => observer.unobserve(element)
    },
  })

  // ── confirm (preview -> running -> summary) ──────────────────────────────

  const lookupFolderIdByName = useCallback(async (name) => {
    try {
      const res = await fetch('/api/j2/note-folders', { credentials: 'include' })
      if (res.ok) {
        const data = await res.json()
        const match = (data.folders || []).filter((f) => f.name === name && !f.parentId).pop()
        if (match) return match.id
      }
    } catch {
      // best-effort — fall through to unfiled
    }
    return null
  }, [])

  const resolveDestFolderId = useCallback(async () => {
    if (destChoice !== '__new__') return destChoice || null
    const name = importFolderName(sourceLabel)
    // Check what we already have BEFORE creating — this is the whole fix for
    // "re-importing the same source misfiles every note to Unfiled": a second
    // import of the same source reuses the "Imported from {label}" folder the
    // FIRST import created, rather than trying (and 400ing on the name
    // collision) to create it again.
    const already = findImportFolder(rootFolders, sourceLabel)
    if (already) return already.id
    try {
      await createFolder(name)
    } catch {
      // Creation failed — most likely a race where the folder was created
      // between our `rootFolders` read and now (or the backend 400'd on a
      // name collision it saw that we didn't). Look it up rather than giving
      // up and silently routing the whole batch to Unfiled.
      return lookupFolderIdByName(name)
    }
    // useJ2NoteFolders().create() doesn't return the created row (it POSTs
    // then revalidates via SWR mutate()) — read it back by name.
    return lookupFolderIdByName(name)
  }, [destChoice, sourceLabel, rootFolders, createFolder, lookupFolderIdByName])

  const handleConfirm = useCallback(async () => {
    const gen = generationRef.current
    const cancelled = () => generationRef.current !== gen

    // M2: a Stop before anything was sent (during conversion) goes back to the preview.
    const stopBeforeSaving = () => {
      stopRef.current = false
      setStopping(false)
      setProgress(null)
      setStoppedEarly(true)
      setStep('preview')
    }

    setStep('running')
    setProgress(null)
    setStoppedEarly(false)
    stopRef.current = false
    setStopping(false)
    await new Promise((r) => setTimeout(r, 0))
    if (cancelled()) return
    try {
      // Bodies deferred out of the scan step (see beginScan) get converted
      // here, lazily, over ONLY the notes the member is actually importing
      // (`visibleDocs` — folder exclusion + per-note exclusion already
      // applied). Anything excluded on the preview screen never pays this
      // cost at all. Real, honest progress (not a spinner) for whatever
      // conversion work is left — this is the "the wait is real" case: the
      // server needs every imported note's bodyJson, so this cannot be
      // skipped, only moved to the point it's actually needed.
      const needsBody = visibleDocs.filter((d) => !d.bodyJson)
      if (needsBody.length > 0) {
        const { htmlToNote } = await import('../../../lib/importer/convert')
        if (cancelled()) return
        let done = 0
        for (const doc of needsBody) {
          // Fix round 1, M2: Stop works during conversion too. Nothing has been sent yet, so
          // stopping here returns to the preview with nothing saved.
          if (stopRef.current) { stopBeforeSaving(); return }
          // ⛔ Paint BEFORE converting, and yield EVERY note -- not every 10.
          //
          // MEASURED (2026-09-05, 534 KB Evernote note): `htmlToNote` is a
          // single synchronous 3.5s main-thread block, because both
          // `sanitizeHtml` (DOMParser) and TipTap's `generateJSON` parse HTML
          // through the DOM. Batching the yield every 10 notes meant a
          // notebook whose last five notes were large ran ~17s with no
          // repaint and no counter movement -- the certification saw the
          // counter sit at "70/75" while the tab was unresponsive, which a
          // member reasonably reads as a crash.
          //
          // Yielding per note cannot make one large note faster (the DOM is
          // required, so this cannot move to a Worker without replacing the
          // HTML parser), but it does two things that matter: the counter
          // advances for every note, and the browser regains the main thread
          // between notes instead of only every tenth one. `isLarge` names
          // the one case where a single note still costs seconds, so the
          // pause is explained instead of looking like a freeze.
          const isLarge = (doc.html || '').length > LARGE_NOTE_HTML_CHARS
          setProgress({
            phase: 'convert',
            done,
            total: needsBody.length,
            note: doc.title || '',
            large: isLarge,
          })
          await yieldToBrowser()
          if (cancelled()) return
          if (stopRef.current) { stopBeforeSaving(); return }

          const { bodyJson, bodyPlain } = htmlToNote(doc.html)
          doc.bodyJson = bodyJson
          doc.bodyPlain = bodyPlain
          done += 1
        }
        setProgress({ phase: 'convert', done, total: needsBody.length })
        await yieldToBrowser()
        setProgress(null)
      }

      if (stopRef.current) { stopBeforeSaving(); return }
      const destFolderId = await resolveDestFolderId()
      if (cancelled()) return
      setSummaryDest(destFolderId
        ? { id: destFolderId, name: rootFolders.find((f) => f.id === destFolderId)?.name || importFolderName(sourceLabel) }
        : null)
      const { runImport } = await import('../../../lib/importer/commit')
      if (cancelled()) return
      const result = await runImport({
        source: sourceLabel,
        destFolderId,
        docs: visibleDocs,
        mode: recoverOn ? 'recover' : undefined,
        // Closing the wizard OR pressing Stop stops the work itself, between items -- not only
        // the screen updates (Plan B Task 11).
        isCancelled: () => cancelled() || stopRef.current,
        onProgress: (at) => {
          if (cancelled()) return
          setProgress(at)
        },
      })
      if (cancelled()) return
      setEnrichScan(null)
      // "Try the rest again": the charts put in before can still be undone, as this window said.
      setEnrichApply((prev) => (prev?.status === 'done' && prev.records.length > 0 ? prev : null))
      setSummaryResult(result)
      setStep('summary')
      // Wave 10 (10D, R-16): the import finished — the adapter and three counts.
      trackNotebookEvent(NOTEBOOK_EVENTS.IMPORT_USED, {
        source: sourceIdRef.current,
        created: result?.created,
        updated: result?.updated,
        failed: Array.isArray(result?.failures) ? result.failures.length : undefined,
      })
      onImported?.()
    } catch (err) {
      if (cancelled()) return
      console.error('[import] saving failed', err)
      setError({ text: 'The import stopped before it was finished. Try again: a note that is in your Notebook already is not added twice.', retry: true })
      setStep('error')
    }
  }, [resolveDestFolderId, sourceLabel, visibleDocs, recoverOn, onImported, rootFolders])

  const handleStop = useCallback(() => {
    stopRef.current = true
    setStopping(true)
  }, [])

  // ── post-migration enrichment (spec §8.1) ────────────────────────────────
  // Fires once per completed import, automatically — it is a READ-ONLY scan
  // (no note is touched), so there is nothing to opt into yet at this point.
  // The opt-in gate is `handleApplyEnrichment` below, which is the one thing
  // that actually writes anything.
  useEffect(() => {
    if (step !== 'summary' || !summaryResult || enrichScan !== null) return
    const ids = summaryResult.importedNoteIds || []
    if (ids.length === 0) {
      setEnrichScan({ status: 'none', candidates: [], scanned: 0 })
      return
    }
    const gen = generationRef.current
    setEnrichScan({ status: 'scanning', candidates: [], scanned: 0 })
    ;(async () => {
      try {
        const { scanForTickers } = await import('../../../lib/importer/enrichment')
        const result = await scanForTickers(ids)
        if (generationRef.current !== gen) return
        setEnrichScan({ status: result.candidates.length > 0 ? 'ready' : 'none', ...result })
      } catch {
        // Best-effort: a failed scan just means no offer this time — it is
        // never worth blocking or re-litigating the arrival screen over.
        if (generationRef.current !== gen) return
        setEnrichScan({ status: 'none', candidates: [], scanned: 0 })
      }
    })()
  }, [step, summaryResult, enrichScan])

  const handleDismissEnrichment = useCallback(() => {
    setEnrichScan((prev) => (prev ? { ...prev, status: 'dismissed' } : prev))
  }, [])

  // Opt-in, one click, per-(note,ticker) — a note mentioning two tickers
  // gets two charts. Every success is recorded with that chart's own id, which is what
  // `handleUndoEnrichment` needs to take out ONLY what was put in from here.
  const handleApplyEnrichment = useCallback(async () => {
    if (!enrichScan || enrichScan.status !== 'ready' || enrichScan.candidates.length === 0) return
    const gen = generationRef.current
    const jobs = []
    for (const c of enrichScan.candidates) {
      for (const ticker of c.tickers) jobs.push({ noteId: c.id, title: c.title, ticker })
    }
    const before = enrichApply?.status === 'done' ? enrichApply.records : []
    setEnrichScan((prev) => ({ ...prev, status: 'taken' }))
    setEnrichApply({ status: 'applying', done: 0, total: jobs.length, records: before, failures: [] })
    const { addChartEmbed } = await import('../../../lib/importer/enrichment')
    const records = [...before]
    const failures = []
    for (const job of jobs) {
      try {
        const embedId = await addChartEmbed(job.noteId, job.ticker)
        records.push({ noteId: job.noteId, ticker: job.ticker, embedId })
      } catch (err) {
        failures.push({ name: `${job.title} (${job.ticker})`, reason: err?.message || String(err) })
      }
      if (generationRef.current !== gen) return
      setEnrichApply({ status: 'applying', done: records.length - before.length + failures.length, total: jobs.length,
        records: [...records], failures: [...failures] })
    }
    if (generationRef.current !== gen) return
    setEnrichApply({ status: 'done', done: jobs.length, total: jobs.length, records, failures })
  }, [enrichScan, enrichApply])

  // A real undo: takes the charts out of every touched note, one write a note
  // (lib/importer/enrichment.js::removeChartEmbeds), not a client-side hide.
  // Available as long as this screen is open.
  const handleUndoEnrichment = useCallback(async () => {
    if (!enrichApply || enrichApply.records.length === 0) return
    const gen = generationRef.current
    setEnrichApply((prev) => ({ ...prev, status: 'undoing' }))
    const { removeChartEmbeds } = await import('../../../lib/importer/enrichment')
    const undoFailures = []
    for (const noteId of new Set(enrichApply.records.map((r) => r.noteId))) {
      const charts = enrichApply.records.filter((r) => r.noteId === noteId)
      try {
        await removeChartEmbeds(noteId, charts.map((c) => c.embedId))
      } catch (err) {
        undoFailures.push(...charts.map((c) => ({ name: c.ticker, reason: err?.message || String(err) })))
      }
    }
    if (generationRef.current !== gen) return
    setEnrichApply((prev) => ({ ...prev, status: 'undone', undoFailures }))
  }, [enrichApply])

  // Recover rebuilds unchanged notes too, so with it on they count as work to do.
  const importTotal = previewCounts.create + previewCounts.update + (recoverOn ? previewCounts.unchanged : 0)
  const summaryArrived = summaryResult
    ? summaryResult.created + summaryResult.updated + (summaryResult.recovered || 0)
    : 0
  // Fix round 1, M-3: of those, the ones the folder rows count as needing attention (an
  // arrived note runImport lists in `attentionKeys`), so the headline and the rows agree.
  const summaryArrivedAttention = summaryResult
    ? [...new Set(summaryResult.attentionKeys || [])]
      .filter((k) => ARRIVED_OUTCOMES.has(summaryResult.outcomes?.[k])).length
    : 0
  const kind = summaryResult ? reportKind(summaryResult, summaryArrived) : null

  const sheetTitle = {
    drop: 'Import notes',
    scanning: 'Import notes',
    preview: 'Review your import',
    running: 'Importing…',
    // M3: a stopped run is not "complete", and one that saved nothing says so.
    summary: REPORT_TITLES[kind],
    error: 'Import notes',
  }[step]

  const importWords = `Import ${pluralize(visibleDocs.length, 'note')}`
  const again = (words) => <button type="button" className={`${p.btn} ${p.main}`} onClick={handleConfirm} disabled={chartsBusy(enrichApply)}>{words}</button>
  const footer = step === 'preview' ? (
    <>
      <button type="button" className={`${p.btn} ${p.ghost}`} onClick={() => setStep('drop')}>Back</button>
      <button type="button" className={`${p.btn} ${p.main}`} onClick={handleConfirm} disabled={importTotal === 0}>
        {importTotal === 0 ? 'Nothing to import' : importWords}
      </button>
    </>
  ) : step === 'running' ? (
    // Plan B Task 11: Stop really stops. The file in flight finishes (or times out), then nothing more is sent; what was
    // saved stays saved.
    <button type="button" className={p.btn} onClick={handleStop} disabled={stopping}>{stopping ? 'Stopping…' : 'Stop import'}</button>
  ) : step === 'summary' ? (
    kind === 'failed' || kind === 'unsure' ? again('Try again')
      : kind === 'stopped' ? again('Import the rest')
        : (
          <>
            {kind === 'partly' && <button type="button" className={p.btn} onClick={handleConfirm} disabled={chartsBusy(enrichApply)}>Try the rest again</button>}
            {onShow && (
              <button type="button" className={`${p.btn} ${p.main}`} onClick={() => onShow(summaryDest?.id ?? '__unfiled__')}>Show the notes</button>
            )}
          </>
        )
  ) : step === 'error' ? (
    <>
      {error?.retry && <button type="button" className={`${p.btn} ${p.ghost}`} onClick={() => setStep('preview')}>Back</button>}
      {error?.retry ? again('Try again')
        : <button type="button" className={`${p.btn} ${p.main}`} onClick={() => setStep('drop')}>Choose other files</button>}
    </>
  ) : null

  return (
    <Window
      open={open}
      onClose={handleSheetClose}
      variant={isTouch ? 'fullscreen' : 'modal'}
      title={sheetTitle}
      maxWidth={640}
      steady
      returnFocusTo={returnFocusTo || undefined}
      dismissOnBackdrop={step !== 'scanning' && step !== 'running'}
      footer={footer}
    >
      <ImportWizardBoundary onClose={onClose}>
        {step === 'drop' && (
          <div className={p.stack}>
            <ConnectTilesCompact />
            <div
              className={`${styles.dropzone} ${dragOver ? styles.dropzoneActive : ''}`}
              onDragEnter={onDragEnter}
              onDragOver={onDragOver}
              onDragLeave={onDragLeave}
              onDrop={onDrop}
            >
              {/* S14: this feature's "?" opens its own Quick Answer. */}
              <p className={styles.lead}>
                {isTouch ? 'Choose your export' : 'Drop your export here'}
                <HelpAnswerLink faqId="notebook-import" topic="importing notes" />
              </p>
              <p className={p.note}>
                A zip, a folder or single files, from Notion, Obsidian, Evernote, Craft or Roam, or plain Markdown, text,
                HTML or Word.
              </p>
              <div className={styles.dropButtons}>
                <button type="button" className={`${p.btn} ${p.main}`} onClick={() => fileInputRef.current?.click()}>Choose files</button>
                <button type="button" className={p.btn} onClick={() => dirInputRef.current?.click()}>Choose a folder</button>
              </div>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              multiple
              data-testid="import-file-input"
              // Wave 8 (8A, axe `label`): named like the editor's own hidden
              // file inputs; the visible door is the "Choose files" button.
              aria-label="Files to import"
              className={styles.hiddenInput}
              onChange={(e) => {
                // `e.target.files` is a LIVE FileList backed by the input's
                // current value — clearing `value` (so picking the same
                // file twice still fires onChange) empties it in place.
                // Snapshot to a plain array FIRST, or the clear races the
                // read and handleInputFiles sees zero files every time.
                const files = Array.from(e.target.files || [])
                e.target.value = ''
                handleInputFiles(files)
              }}
            />
            <input
              ref={dirInputRef}
              type="file"
              multiple
              webkitdirectory=""
              data-testid="import-dir-input"
              aria-label="Folder to import"
              className={styles.hiddenInput}
              onChange={(e) => {
                // Same live-FileList hazard as import-file-input above.
                const files = Array.from(e.target.files || [])
                e.target.value = ''
                handleInputFiles(files)
              }}
            />

            <div>
              <button type="button" className={s.fold} onClick={() => setGuideOpen((v) => !v)} aria-expanded={guideOpen}>
                <UIcon name={guideOpen ? 'chevronDown' : 'chevronRight'} size={16} gold={false} />
                How do I get my export file?
              </button>
              {guideOpen && <ExportGuide />}
            </div>

            {/* P0.8: the other ways in (email, the browser extension, an iPhone Shortcut) live in
                Settings; this points at them from the one screen about getting notes in. */}
            <CaptureDoors />
          </div>
        )}

        {step === 'scanning' && (
          <div className={styles.busy}>
            <div className={styles.spinner} aria-hidden="true" />
            <p className={styles.lead}>{scanMessage}</p>
          </div>
        )}

        {step === 'preview' && (
          <div className={p.stack}>
            <div>
              <p className={styles.lead}>
                {`${pluralize(docs.length, 'note')} from ${shortSource(sourceLabel)}`}
                {folderCount > 0 && `, in ${pluralize(folderCount, 'folder')}`}
                {mediaCount > 0 && `, with ${pluralize(mediaCount, 'picture or file').replace('picture or files', 'pictures or files')}`}
              </p>
              {canRecover && (
                <p className={p.note}>
                  {[previewCounts.create && `${previewCounts.create} new`,
                    previewCounts.update && `${previewCounts.update} changed since the last import`,
                    previewCounts.unchanged && `${previewCounts.unchanged} already in your Notebook`].filter(Boolean).join(', ')}
                </p>
              )}
              {stoppedEarly && <p className={p.warn} role="status">Import stopped before anything was saved. Nothing was added to your Notebook.</p>}
            </div>

            <div className={p.setting}>
              <span className={p.settingName}>Put them in</span>
              {/* "Imported from X" is offered as a new folder only while there is none: once it exists it is one of the
                  folders below, chosen by default (the snap effect above). */}
              <ChoiceMenu ariaLabel="Folder to import into" value={destChoice} onChange={setDestChoice}
                options={[
                  ...(existingImportedFolder ? [] : [{ value: '__new__', label: importFolderName(sourceLabel) }]),
                  ...rootFolders.map((f) => ({ value: f.id, label: f.name })),
                ]} />
            </div>

            {/* Plan B Task 11: only on a re-import (some notes already exist). The server never
                overwrites a note edited since its import, in either mode; the help line says so. */}
            {canRecover && (
              <div>
                <label className={p.tick}>
                  <input type="checkbox" data-testid="import-recover-mode" checked={recoverMode}
                    onChange={(e) => setRecoverMode(e.target.checked)} aria-describedby="import-recover-help" />
                  Bring back missing pictures and links
                </label>
                <p id="import-recover-help" className={`${p.note} ${styles.underTick}`}>
                  Notes you have not changed since they were imported are built again from these files. Notes you have
                  edited stay as they are.
                </p>
              </div>
            )}

            <div>
              <label className={`${styles.pick} ${styles.pickAll}`}>
                <PickAll name="All notes" keys={allKeys} left={excludedNotes} onPick={pickNotes} />
                <span className={styles.name}>All notes</span>
                <span className={styles.count} data-testid="import-picked">{visibleDocs.length} of {docs.length}</span>
              </label>
              <div className={styles.notesList} ref={notesListRef}>
                <div style={{ position: 'relative', height: rowVirtualizer.getTotalSize(), width: '100%' }}>
                  {rowVirtualizer.getVirtualItems().map((vi) => {
                    const row = pickRows[vi.index]
                    if (!row) return null
                    const place = { position: 'absolute', top: vi.start, left: 0, right: 0, height: vi.size, paddingLeft: `${(row.depth + 1) * 24}px` }
                    return row.doc ? (
                      <label key={row.key} style={place} className={styles.pick}>
                        <input type="checkbox" checked={!excludedNotes.has(row.key)}
                          onChange={() => pickNotes([row.key], excludedNotes.has(row.key))} />
                        <span className={styles.name}>{row.doc.title || 'Untitled'}</span>
                      </label>
                    ) : (
                      <label key={row.key} style={place} className={`${styles.pick} ${styles.pickFolder}`} data-import-folder={row.name}>
                        <PickAll name={row.name} keys={row.keys} left={excludedNotes} onPick={pickNotes} />
                        <span className={styles.name}>{row.name}</span>
                        <span className={styles.count} aria-hidden="true">{row.keys.length}</span>
                      </label>
                    )
                  })}
                </div>
              </div>
            </div>

            {warnings.length > 0 && (
              <section aria-label="Before you import">
                <h3 className={s.sectionTitle}>Before you import</h3>
                <ul className={styles.lines}>{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
              </section>
            )}
          </div>
        )}

        {step === 'running' && (
          <div className={styles.busy}>
            <div className={styles.spinner} aria-hidden="true" />
            <p className={styles.lead}>
              {progress ? `${phaseLabel(progress.phase)}: ${progress.done} of ${progress.total}` : 'Starting the import…'}
            </p>
            {progress && progress.total > 0 && (
              <div className={styles.progressTrack}>
                <div className={styles.progressFill}
                  style={{ width: `${Math.min(100, Math.round((progress.done / progress.total) * 100))}%` }} />
              </div>
            )}
            {/* Honest, non-fabricated detail: the note actually being
                converted, and -- only when it is genuinely large -- why
                this one is taking a moment. Never a fake percentage. */}
            {progress?.phase === 'convert' && progress.note && (
              <p className={p.note}>
                {progress.large
                  ? `“${progress.note}” is a large note, so this one can take a few minutes. You can leave this window open.`
                  : `“${progress.note}”`}
              </p>
            )}
            {/* Plan B Task 11: within one note, which of its files is going over now. */}
            {progress?.phase === 'commit' && progress.note != null && progress.itemTotal > 0 && (
              <p className={p.note} aria-live="polite" data-testid="import-item-progress">
                {`“${progress.note || 'Untitled'}”, file ${progress.itemDone + 1} of ${progress.itemTotal}`}
              </p>
            )}
          </div>
        )}

        {step === 'summary' && summaryResult && (
          <ImportReport
            result={summaryResult} kind={kind} docs={visibleDocs} folders={folderBreakdown} arrived={summaryArrived}
            attention={summaryArrivedAttention} excluded={excludedCount} warnings={warnings}
            scan={enrichScan} apply={enrichApply} onApply={handleApplyEnrichment} onDismiss={handleDismissEnrichment}
            onUndo={handleUndoEnrichment}
          />
        )}

        {step === 'error' && error && <p className={p.error} role="alert">{error.text}</p>}
      </ImportWizardBoundary>
    </Window>
  )
}
