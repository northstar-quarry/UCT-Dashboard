import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import { dateWord } from '../../../../lib/journal-2-0/format'
import plainReason from '../../lib/plainReason'
import LoadFailed, { SaveFailed } from '../LoadFailed'
import RowFold from './RowFold'
import useLinkTargets from './useLinkTargets'
import UIcon from '../../../../components/ui/UIcon'
import useThesisSummary from '../../hooks/useThesisSummary'
import useNoteFacts from '../../hooks/useNoteFacts'
import useNoteExcerpts from '../../hooks/useNoteExcerpts'
import useEvidenceCandidates from '../../hooks/useEvidenceCandidates'
import { isScannedText, SCANNED_TEXT_LABEL, SCANNED_TEXT_HINT }
  from '../../lib/documentProvenance'
import lazyChunk from '../../lib/lazyChunk'
// ⛔ Wave M's canonical source-kind labeller. The picker used to format
// `${documentName} · p.${pageNumber}` itself — a THIRD formatter over one
// truth, and the one place the '· p.2' defect would have survived Wave M.
import { searchResultTitle } from '../../lib/searchResultLabel'
import { notePath } from '../../../../hooks/useNoteBacklinks'
import { SkeletonLine } from '../../../../components/Skeleton'
import rows from './PropertiesSection.module.css'
import styles from './ThesisSection.module.css'

// Tier 1a bytes (perf-budgets.md): the review section is fetched only for a note that IS a thesis (this section renders
// nothing otherwise), never on the Notebook's first open.
const ThesisReviewSection = lazyChunk(() => import('./ThesisReviewSection'))
import Input from '../../../../components/ui/Input'

const THESIS_RESEARCH_TYPES = new Set(['long_thesis', 'short_thesis'])

/** Checkpoint decision 4/39: a note only grows this section once it is
 * genuinely being used as a thesis -- Research type set to Long/Short
 * Thesis, the legacy Wave 3 'thesis' tag, OR it already carries evidence/
 * changelog activity (so the section never vanishes out from under a
 * thesis whose Research type gets cleared later). An ordinary note never
 * shows an "Add evidence" invitation it has no use for (north star:
 * "not administrative," no giant panel on every note). */
/** The server's own `list_candidates` default page size. Named here so the
 *  "showing N most recent" line cannot drift away from what arrives. */
const CANDIDATE_PAGE = 50

// Exported for the editor's one-line details summary (NoteDetailsLine): it says
// "Not reviewed" only for a note this section would actually render, so the two
// can never disagree about whether the note is a thesis.
//
// ⛔⛔ Audit 2026-11-05, spec S2: ONLY THESIS HISTORY COUNTS, never the whole changelog. This read
// `changelog.length > 0`, and the changelog is computed for EVERY note (thesis_changelog.py): a
// Compass verdict matched by the note's ticker, a fact a widget captured, any edit between two
// versions, a linked position. So setting a ticker on a plain note (with a verdict on file for it),
// or a daily recap full of widgets (B12), grew "Not reviewed / Add evidence / Review thesis /
// CHANGELOG". A thesis is: kind Thesis (what the note menu's "Make this a thesis" sets), Research
// Type Long/Short Thesis, the legacy `thesis` tag, evidence, or a changelog event only a thesis
// makes (evidence added/removed, a thesis property changed).
export const THESIS_KIND = 'thesis'
const THESIS_HISTORY_EVENTS = new Set(['evidence_added', 'evidence_removed'])
const THESIS_PROPERTIES = new Set(['builtin:thesis_status', 'builtin:confidence'])
function isThesisHistory(e) {
  if (!e) return false
  if (THESIS_HISTORY_EVENTS.has(e.type)) return true
  if (e.type !== 'property_changed') return false
  if (THESIS_PROPERTIES.has(e.propertyId)) return true
  // Research type moved to or from Long/Short Thesis (an earnings play being set is not a thesis).
  return e.propertyId === 'builtin:research_type'
    && (THESIS_RESEARCH_TYPES.has(e.from) || THESIS_RESEARCH_TYPES.has(e.to))
}
export function isThesisShaped(note, evidence, changelog) {
  if (!note) return false
  const props = note.propertiesJson || {}
  if (THESIS_RESEARCH_TYPES.has(props['builtin:research_type'])) return true
  if (props['builtin:note_kind'] === THESIS_KIND) return true
  // Fix round 1 (review finding 6): a thesis property WITH A VALUE is a thesis, even when the
  // changelog holds no event for it (set before any version checkpoint existed).
  for (const id of THESIS_PROPERTIES) {
    const v = props[id]
    if (v !== undefined && v !== null && v !== '') return true
  }
  if (Array.isArray(note.tags) && note.tags.includes('thesis')) return true
  if (Array.isArray(evidence) && evidence.length > 0) return true
  if (Array.isArray(changelog) && changelog.some(isThesisHistory)) return true
  return false
}

/** Wave J — one document_excerpt evidence row. The evidence edge's own
 * `caption` ("why THIS excerpt supports/opposes THIS thesis") is shown
 * when present, exactly like the fact case; otherwise falls back to the
 * excerpt's own citation line if it happens to already be loaded (this
 * note's own `useNoteExcerpts`) -- neither branch requires a resolved
 * excerpt to click through, since `onOpen` always hits GET /excerpts/{id}
 * regardless (checkpoint decision: an evidence row must open its source
 * even when the excerpt was captured into a DIFFERENT note). */
function ExcerptEvidenceRow({ evidence, localExcerpt, candidate, onOpen }) {
  // The citation is NOT interchangeable with the caption, so it is never
  // replaced by one. The caption answers "why does this support the thesis";
  // the citation answers "which passage, of which source" -- and a thesis whose
  // evidence list reads as four sentences of reasoning with no sources is
  // exactly the thing this wave exists to prevent. Both, in that order, the
  // source dimmed behind the reason.
  //
  // ⛔⛔ WAVE N, found by the §1 downstream audit: this was a FOURTH formatter
  // spelling `${documentName} · p.${pageNumber}`, and it renders inside the
  // THESIS -- the most consequential surface of all. For a web capture that
  // page number is a capture ordinal.
  // ⛔ It also fell through to the literal string "Document excerpt" for a
  // captured passage, because `localExcerpt` comes from the body-refs sidecar a
  // capture is never in. Calling a Reuters clipping a "Document excerpt" is the
  // same category error in words instead of numbers.
  // `candidate` carries `sourceKind` (and `pageNumber: null` for web), so the
  // ONE canonical labeller can answer here too.
  const citation = candidate
    ? searchResultTitle({
        sourceKind: candidate.sourceKind, name: candidate.sourceTitle,
        pageNumber: candidate.pageNumber, sourceUrl: candidate.sourceUrl,
      }, { kind: 'page' })
    : localExcerpt
      ? `${localExcerpt.documentName || 'Document'} · p.${localExcerpt.pageNumber}`
      : null
  // ⛔⛔ WAVE N §10 — GHOST EVIDENCE. When the owning note is PURGED the
  // excerpt is hard-deleted and this edge survives ON PURPOSE (`db.py` says
  // so where the cascade is written: it must "degrade via the same 'no longer
  // available' pattern FinancialFactView already established"). That degrade
  // was never implemented here: the row rendered its caption as if nothing had
  // happened, and clicking it hit a 404 and silently did nothing.
  // ⛔ THE CLIENT CANNOT WORK THIS OUT ALONE — an excerpt captured into
  // ANOTHER note is equally unresolvable from here, and that one IS still
  // real and must stay clickable. `targetAvailable` is the server's answer,
  // computed by the same `_target_exists` that guards attachment.
  if (evidence.targetAvailable === false) {
    return (
      <span className={styles.gone} title="This evidence's source is no longer available">
        {evidence.caption
          ? <>{evidence.caption}<span className={styles.citation}>: source no longer available</span></>
          : "This evidence's source is no longer available"}
      </span>
    )
  }
  return (
    <button type="button" className={styles.link} onClick={onOpen}>
      {evidence.caption || citation || 'Saved evidence'}
      {evidence.caption && citation && (
        <span className={styles.citation}>{`, ${citation}`}</span>
      )}
      {/* ⛔⛔ WAVE P5 — AND IT SAYS SO AFTER THE DECISION TOO: words read off an image are marked in the picker and
          here, where they are re-read weeks later beside the member's own reasoning.
          ⛔ Only where the origin is actually KNOWN: an excerpt captured into another note resolves to nothing here. */}
      {candidate && isScannedText(candidate) && (
        <span className={styles.scanned} title={SCANNED_TEXT_HINT}>{SCANNED_TEXT_LABEL}</span>
      )}
    </button>
  )
}

/** A note as evidence: its title, and why it matters when the member said so. A note that is gone is no door. */
function NoteEvidenceRow({ evidence, onOpen }) {
  const [{ target }] = useLinkTargets([evidence.targetId])
  const gone = evidence.targetAvailable === false || target === null || target?.status === 'trashed'
  const title = target?.title || (gone ? 'Missing note' : 'Linked note')
  const words = <>{title}{evidence.caption && <span className={styles.citation}>{`: ${evidence.caption}`}</span>}</>
  return gone
    ? <span className={styles.gone} title="This note was deleted or is in the Trash">{words}</span>
    : <button type="button" className={styles.link} onClick={onOpen}>{words}</button>
}

function eventLabel(e) {
  switch (e.type) {
    case 'thesis_edited':
      return 'Thesis edited'
    case 'restored': {
      const d = e.restoredFromVersionAt ? dateWord(e.restoredFromVersionAt) : null
      return d ? `Restored to the version from ${d}` : 'Restored an earlier version'
    }
    case 'property_changed': {
      const names = {
        'builtin:thesis_status': 'Status', 'builtin:confidence': 'Confidence',
        'builtin:research_type': 'Research type', 'builtin:review_date': 'Review date',
      }
      const label = names[e.propertyId] || e.propertyId
      return `${label} changed${e.to ? ` to ${e.to}` : ''}`
    }
    case 'evidence_added':
      return `Evidence added (${e.stance})`
    case 'evidence_removed':
      return 'Evidence removed'
    case 'fact_captured':
      return `Captured ${e.factLabel || e.factType} for ${e.ticker}`
    case 'position_linked':
      return `Linked to ${e.symbol || 'a trade'}`
    case 'trade_closed':
      return `Trade closed${e.symbol ? `: ${e.symbol}` : ''}${e.result ? ` (${e.result})` : ''}`
    case 'compass_verdict':
      return `Compass verdict: ${e.label}${e.symbol ? ` for ${e.symbol}` : ''}`
    default:
      return e.type
  }
}

/**
 * Wave G — Thesis Evidence + Thesis Changelog. Sits below PropertiesSection,
 * above the editor body (checkpoint §39), and renders nothing at all for a
 * note that isn't being used as a thesis (see isThesisShaped above).
 *
 * It is three more rows of the note's details (PropertiesSection's rows): the
 * evidence, the reviews, and what changed. "None yet" is said rather than
 * nothing (checkpoint §31): for a thesis that is itself worth knowing.
 */
export default function ThesisSection({ noteId, note, onOpenExcerptSource,
                                        anchorReviewId = null,
                                        onReviewAnchorConsumed = null }) {
  const { evidence, changelog, isLoading, error: summaryError, refresh } = useThesisSummary(noteId)
  const { facts, isLoading: factsLoading, error: factsError, refresh: askFacts } = useNoteFacts(noteId)
  const { excerpts } = useNoteExcerpts(noteId)
  const navigate = useNavigate()

  const [pickerOpen, setPickerOpen] = useState(false)
  const [stance, setStance] = useState('supports')
  const [targetType, setTargetType] = useState('note')
  // ⭐ WAVE N: what this note OWNS that can be evidence — captured web
  // passages included. `useNoteExcerpts` answers "embedded in the body",
  // which is why a capture was invisible here.
  // ⛔ NOT gated on the picker being open. The ATTACHED evidence list needs the
  // same rows to label a captured passage truthfully — gating this on the
  // picker meant a thesis rendered its own evidence as the bare fallback until
  // the member happened to open Add Evidence. One note's own candidates, so
  // the cost is a small scoped query rather than a corpus scan.
  const { candidates, refresh: refreshCandidates } = useEvidenceCandidates(noteId)
  // ⛔⛔ WAVE N §12 — THE PICKER SHOWED 50 OF 120 AND SAID NOTHING.
  // The endpoint is correctly bounded (one note's own material, LIMIT 50) and
  // measured at ~12ms p50 against a 240-capture corpus, so scale is not the
  // problem. Reachability is: a member with more than fifty saved passages in
  // one note could not get to the rest, and nothing on screen said so. The
  // endpoint has taken `q` since Wave N step 1 — the picker simply never
  // offered it. Same defect shape as the candidate list itself: the capability
  // existed and no door opened it.
  // ⭐ A SECOND read, not a replacement: the unfiltered one above labels the
  // ATTACHED rows and must not narrow when the member types. With an empty
  // query both calls resolve to the same URL, so SWR dedupes them to ONE
  // request and the common case costs nothing.
  const [excerptQuery, setExcerptQuery] = useState('')
  const { candidates: excerptCandidates, isLoading: passagesLoading, error: passagesError, refresh: askPassages } = useEvidenceCandidates(noteId, {
    q: excerptQuery,
    enabled: pickerOpen && targetType === 'document_excerpt',
  })
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [searching, setSearching] = useState(false)
  const [answered, setAnswered] = useState('')      // the words the list was looked up for
  const [searchFailed, setSearchFailed] = useState(false)
  const [selected, setSelected] = useState(null)
  const [caption, setCaption] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  // ⛔ WAVE N §14 — ATTACHING MUST BE ANNOUNCED, AND FOCUS MUST LAND SOMEWHERE.
  // On success the picker closes and a row appears further up the page: a
  // sighted member sees it, and a screen-reader user was told nothing and left
  // with focus on <body> because the button they had pressed was unmounted.
  const [announcement, setAnnouncement] = useState('')
  const addTriggerRef = useRef(null)
  // The evidence just taken away, for Undo; and a removal that did not land.
  const [removed, setRemoved] = useState(null)
  const [removeError, setRemoveError] = useState(null)

  useEffect(() => {
    if (targetType !== 'note' || selected || !query.trim()) { setResults([]); return undefined }
    let alive = true
    setSearching(true)
    const t = setTimeout(() => {
      fetch(`/api/j2/notes?q=${encodeURIComponent(query.trim())}&limit=8&sort=updated`, { credentials: 'include' })
        .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json() })
        .then((body) => {
          if (!alive) return
          setResults((body?.notes || []).filter((n) => n.id !== noteId))
          setAnswered(query.trim())
          setSearchFailed(false)
        })
        .catch(() => { if (alive) { setResults([]); setSearchFailed(true) } })
        .finally(() => { if (alive) setSearching(false) })
    }, 300)
    return () => { alive = false; clearTimeout(t) }
  }, [query, targetType, selected, noteId])

  const shaped = useMemo(() => isThesisShaped(note, evidence, changelog), [note, evidence, changelog])

  // Wave 10 F7 (Part A, 5d): a FAILED summary read is not an empty thesis. The editor says it
  // (NoteEditorPage's one LoadFailed line for the note's side reads); an empty evidence list
  // and "no changes yet" here would be false statements, so the section stays out of the way.
  if (isLoading || !shaped || summaryError) return null

  const resetPicker = () => {
    setPickerOpen(false)
    setStance('supports')
    setTargetType('note')
    setQuery('')
    setExcerptQuery('')
    setResults([])
    setSelected(null)
    setCaption('')
    setError(null)
    // Focus returns to the control that opened the picker — never the void.
    // rAF because the trigger only re-mounts once `pickerOpen` is false.
    requestAnimationFrame(() => addTriggerRef.current?.focus())
  }

  const attach = async (body) => {
    const res = await fetch(`/api/j2/notes/${noteId}/evidence`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      const answer = await res.json().catch(() => ({}))
      throw new Error(answer?.detail || '')
    }
    await refresh()
    // ⛔ The candidate list carries `alreadyAttached`, so it must be re-read
    // after a write — otherwise the member can pick the same passage twice
    // and only learn it was a duplicate by being refused.
    await refreshCandidates()
  }

  const submit = async () => {
    if (!selected) return
    setSaving(true)
    setError(null)
    try {
      await attach({ targetType, targetId: selected.id, stance, caption: caption.trim() || null })
      setAnnouncement(`Evidence added as ${stance === 'supports' ? 'supporting' : 'opposing'}.`)
      setRemoved(null)
      resetPicker()
    } catch (e) {
      setError(plainReason(e, 'That did not save. Try again.'))
    } finally {
      setSaving(false)
    }
  }

  const remove = async (row) => {
    setRemoveError(null)
    const ok = await fetch(`/api/j2/evidence/${row.id}`, { method: 'DELETE', credentials: 'include' })
      .then((r) => r.ok !== false, () => false)
    if (ok) setRemoved(row)
    else setRemoveError('That evidence was not removed. Try again.')
    await refresh()
    // Removing evidence frees the candidate again — the picker must say so.
    await refreshCandidates()
  }
  const putBack = async () => {
    const { targetType: type, targetId, stance: side, caption: why } = removed
    try {
      await attach({ targetType: type, targetId, stance: side, caption: why || null })
      setRemoved(null)
    } catch (e) {
      setRemoveError(plainReason(e, 'That evidence was not put back. Try again.'))
    }
  }

  const pickType = (type) => { setTargetType(type); setSelected(null) }

  return (
    <div className={rows.section} data-export-exclude>
      {/* Polite, and outside the picker so it survives the picker unmounting. */}
      {/* ⛔ NAMED. ThesisReviewSection renders its own status region in this
          same subtree, and two anonymous ones leave assistive tech (and any
          probe) unable to say which just spoke — the Wave N harness lost a day
          to exactly that ambiguity. */}
      <div className="sr-only" role="status" aria-live="polite"
           aria-label="Evidence status">{announcement}</div>
      <div className={rows.row}>
        <span className={rows.label}>Evidence</span>
        <div className={styles.cell}>
          {evidence.length > 0 && (
            <ul className={rows.list}>
              {evidence.map((e) => (
                <li key={e.id} className={styles.evidence}>
                  <span className={styles.stance}>{e.stance === 'supports' ? 'Supports' : 'Opposes'}</span>
                  {e.targetType === 'note' ? (
                    <NoteEvidenceRow evidence={e} onOpen={() => navigate(notePath(e.targetId))} />
                  ) : e.targetType === 'document_excerpt' ? (
                    <ExcerptEvidenceRow
                      evidence={e}
                      localExcerpt={excerpts.find((ex) => ex.id === e.targetId)}
                      candidate={candidates.find((c) => c.id === e.targetId)}
                      onOpen={() => onOpenExcerptSource?.(e.targetId)}
                    />
                  ) : (
                    <span className={styles.fact}>{e.caption || 'Captured fact'}</span>
                  )}
                  <button
                    type="button"
                    className={`${rows.iconBtn} ${styles.remove}`}
                    onClick={() => remove(e)}
                    aria-label="Remove evidence"
                    title="Remove evidence"
                  >
                    <UIcon name="x" size={16} gold={false} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {removed && (
            <p className={styles.removed} role="status">
              Evidence removed.
              <button type="button" className={rows.ghostBtn} onClick={putBack}>Undo</button>
            </p>
          )}
          <SaveFailed message={removeError} onDismiss={() => setRemoveError(null)} />
          {!pickerOpen && (
            <button type="button" ref={addTriggerRef} className={rows.addLink}
                    onClick={() => { setAnnouncement(''); setPickerOpen(true) }}>
              <UIcon name="plus" size={16} gold={false} />
              Add evidence
            </button>
          )}
        </div>
        {pickerOpen && (
          <div className={rows.form} role="group" aria-label="Add evidence"
               onKeyDown={(e) => { if (e.key === 'Escape' && !e.isDefaultPrevented()) { e.stopPropagation(); resetPicker() } }}>
            <div className={rows.row}>
              <span className={rows.label}>What</span>
              <span className={rows.control}>
                <ChoiceMenu ariaLabel="Evidence type" value={targetType} onChange={pickType} options={[
                  { value: 'note', label: 'A note' },
                  { value: 'fact', label: 'A captured fact' },
                  { value: 'document_excerpt', label: 'A saved passage' },
                ]} />
              </span>
            </div>
            <div className={rows.row}>
              <span className={rows.label}>Which one</span>
              <div className={styles.which}>
                {selected ? (
                  <div className={styles.selected}>
                    <span>{selected.title || 'Untitled'}</span>
                    <button type="button" className={rows.ghostBtn} onClick={() => setSelected(null)}>Change</button>
                  </div>
                ) : targetType === 'document_excerpt' ? (
                  <>
                    {(excerptCandidates.length >= CANDIDATE_PAGE || excerptQuery) && (
                      <input
                        type="text"
                        className={rows.field}
                        placeholder="Search your captured passages…"
                        aria-label="Search your captured passages"
                        value={excerptQuery}
                        onChange={(e) => setExcerptQuery(e.target.value)}
                      />
                    )}
                    {excerptCandidates.length ? (
                      <ul className={styles.results}>
                        {excerptCandidates.map((c) => {
                          // ⛔ ONE labeller, shared with Search. A web capture reads
                          // "Captured passage · Reuters: NVDA margins (reuters.com)";
                          // a real PDF keeps "NVDA 10-Q · p.47". 'page' rather than
                          // 'excerpt' is deliberate: here the member chooses the capture
                          // itself ("Captured passage"), not its storage ("Saved passage").
                          const label = searchResultTitle(
                            { sourceKind: c.sourceKind, name: c.sourceTitle,
                              pageNumber: c.pageNumber, sourceUrl: c.sourceUrl },
                            { kind: 'page' })
                          return (
                            <li key={c.id}>
                              <button
                                type="button"
                                className={styles.result}
                                disabled={c.alreadyAttached}
                                onClick={() => setSelected({ id: c.id, title: label })}
                              >
                                <span className={styles.candidate}>
                                  {label}{c.alreadyAttached ? ' · already attached' : ''}
                                  {/* ⛔ WAVE P4 §24 — words read off an image are said to be
                                      so before a thesis is staked on them. */}
                                  {isScannedText(c) && (
                                    <span className={styles.scanned} title={SCANNED_TEXT_HINT}>{SCANNED_TEXT_LABEL}</span>
                                  )}
                                </span>
                                {/* ⛔ SOURCE CLAIM AND MEMBER NOTE ARE TWO THINGS. Concatenated,
                                    their own opinion would be filed as a publisher's quotation. */}
                                <span className={styles.source}>
                                  &ldquo;{c.text.slice(0, 90)}{c.text.length > 90 ? '…' : ''}&rdquo;
                                </span>
                                {c.annotation && (
                                  <span className={styles.annotation}>
                                    Your note: {c.annotation.slice(0, 70)}
                                    {c.annotation.length > 70 ? '…' : ''}
                                  </span>
                                )}
                              </button>
                            </li>
                          )
                        })}
                      </ul>
                    ) : passagesError ? (
                      <LoadFailed compact what="the passages saved in this note" error={passagesError} onRetry={askPassages} />
                    ) : passagesLoading ? null : (
                      <p className={styles.hint}>
                        {excerptQuery
                          ? 'No captured passage in this note matches that.'
                          : 'Nothing here yet. Save a passage from the web or from a PDF in this note first.'}
                      </p>
                    )}
                    {/* ⛔ SAY WHAT IS BEING SHOWN. A capped list that looks complete reads as
                        "these are my passages". It never claims a total it does not have. */}
                    {excerptCandidates.length >= CANDIDATE_PAGE && (
                      <p className={styles.hint}>Showing your {CANDIDATE_PAGE} most recent. Search to find an older one.</p>
                    )}
                  </>
                ) : targetType === 'note' ? (
                  <>
                    <Input aria-label="Search notes"
                      type="text"
                      className={rows.field}
                      placeholder="Search notes…"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      autoFocus
                    />
                    {searching && (
                      // G-106: a couple of skeleton rows standing in for result rows, instead of bare text.
                      <div className={styles.searching} role="status" aria-label="Searching…">
                        <SkeletonLine width="75%" height={12} />
                        <SkeletonLine width="55%" height={12} />
                      </div>
                    )}
                    {results.length > 0 && (
                      <ul className={styles.results}>
                        {results.map((n) => (
                          <li key={n.id}>
                            <button type="button" className={styles.result} onClick={() => setSelected({ id: n.id, title: n.title })}>
                              {n.title || 'Untitled'}
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {!searching && searchFailed && <p className={styles.hint} role="alert">Couldn&apos;t search your notes. Type a letter to try again.</p>}
                    {!searching && !searchFailed && answered && answered === query.trim() && results.length === 0 && (
                      <p className={styles.hint} role="status">No note found.</p>
                    )}
                  </>
                ) : facts.length ? (
                  <ul className={styles.results}>
                    {facts.map((f) => (
                      <li key={f.id}>
                        <button
                          type="button"
                          className={styles.result}
                          onClick={() => setSelected({ id: f.id, title: `${f.ticker} ${f.factLabel}` })}
                        >
                          {f.ticker} {f.factLabel}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : factsError ? (
                  <LoadFailed compact what="the live figures in this note" error={factsError} onRetry={askFacts} />
                ) : factsLoading ? null : (
                  <p className={styles.hint}>Nothing here yet. Put a live figure in this note first: type /price.</p>
                )}
              </div>
            </div>
            <div className={rows.row}>
              <span className={rows.label}>It</span>
              <span className={rows.control}>
                <ChoiceMenu ariaLabel="Evidence stance" value={stance} onChange={setStance} options={[
                  { value: 'supports', label: 'Supports the thesis' },
                  { value: 'opposes', label: 'Opposes the thesis' },
                ]} />
              </span>
            </div>
            <div className={rows.row}>
              <span className={rows.label}>Because</span>
              <span className={rows.control}>
                <Input aria-label="Why this matters"
                  type="text"
                  className={rows.field}
                  placeholder="Why (optional)"
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                />
              </span>
            </div>

            {/* ⛔ role=alert: a refusal the member cannot see is a refusal they
                will repeat. The duplicate guard's 400 arrives here. */}
            {error && <div className={rows.error} role="alert">{error}</div>}

            <div className={rows.formActions}>
              <button type="button" className={rows.mainBtn} onClick={submit} disabled={!selected || saving}>
                {saving ? 'Saving…' : 'Add evidence'}
              </button>
              <button type="button" className={rows.ghostBtn} onClick={resetPicker}>Cancel</button>
            </div>
          </div>
        )}
      </div>

      {/* ⛔ WAVE O — THE REVIEW LOOP LIVES WHERE THE RESEARCH IS (§32). The
          member does not open a task app, create a task and link a ticker;
          they are already looking at the thesis and its evidence, so the
          review opens in place already knowing what it is about. It is passed
          the SAME evidence array this section renders, so the counts it shows
          and the rows above it can never disagree. */}
      <Suspense fallback={null}>
        <ThesisReviewSection noteId={noteId} evidence={evidence}
                             anchorReviewId={anchorReviewId}
                             onAnchorConsumed={onReviewAnchorConsumed} />
      </Suspense>

      <div className={rows.row}>
        <span className={rows.label}>Changes</span>
        <div className={styles.cell}>
          {changelog.length === 0 ? <span className={rows.text}>None yet</span> : (
            <RowFold label={changelog.length === 1 ? '1 change' : `${changelog.length} changes`}>
              <ul className={styles.changes}>
                {changelog.map((e, i) => (
                  <li key={`${e.type}-${e.at}-${i}`}>
                    <span className={styles.when}>{dateWord(e.at)}</span>
                    <span>{eventLabel(e)}</span>
                  </li>
                ))}
              </ul>
            </RowFold>
          )}
        </div>
      </div>
    </div>
  )
}
