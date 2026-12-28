// app/src/components/chart/pane/AttachedPineDisclosures.jsx
//
// ─── ⭐⭐ T5b — THE DISCLOSURES, ON THE CHART A MEMBER ACTUALLY OPENS ────────
//
// T5 put a member's Pine on a pane inside the BUILDER, with the three
// disclosures beside it. That surface is a harness: it holds the script text in
// React state, translates it on every keystroke, and installs under a throwaway
// id that is uninstalled on unmount. A member closes the sheet and none of it
// survives.
//
// The route a member actually walks is the other one, and it is entirely shipped
// already: `BuilderSheet` saves a document to `/api/user-definitions` →
// `useInstalledUserDefinitions` reads it back on every page load and installs it
// → `IndicatorLibraryDialog` lists it as *Your formula* → `addInstance` writes an
// entry into `chart_settings.indicatorInstances` → the binder draws it. **This
// component is the one thing that route was missing**: on the way through, the
// three sentences the rulings owe a member were dropped on the floor.
//
// ⛔⛔ AND THEY CANNOT BE RE-DERIVED HERE, WHICH IS WHY THEY RIDE ON THE
// DOCUMENT. Measured 2026-09-13: a saved pane document's `compute.source` is
// **126 characters** — the first plot's expression — for a script of 34,378. The
// Pine is not in the artifact and never was; nothing downstream can re-translate
// it, re-read its `alertcondition`, or notice that a `request.security` was
// folded. `memberPaneDefinition` writes `meta.disclosures` at build time and this
// reads them back. The producer owns the wording; this owns nothing but the list.
//
// ⭐ EXCEPT THE ONE SENTENCE THAT NEEDS A NUMBER. `_requirement_tags
// .window_dependent` is the CONDITION on a pane being allowed to serve `ta.cum`
// at all — "the pane additionally shows a disclosure badge naming the bar count
// when the value is DISPLAYED" — and the bar count is knowable only by the chart
// that just drew. So the document carries the TAG and `parse.js::requirementNote`
// still owns the words; the caller supplies the count. Same split `MemberPane`
// makes, and deliberately the same two functions, so the builder and the chart
// cannot disagree about a sentence.
//
// ⛔⛔ THERE IS NO FLAG READ IN THIS FILE, AND THAT IS DELIBERATE — IT IS THE ONE
// PLACE `VITE_PINE_MEMBER_PANE_ENABLED` MUST NOT REACH.
//
// The flag gates the FEATURE: with it off, `MemberPane` returns `null`, the
// attach control does not exist, and no member can put a Pine document on a
// chart. That is what "flag-off is non-vacuous on this route" measures — no pane,
// no instance, nothing in the DOM — and `attachedPineDisclosures.test.jsx` drives
// the real doors to show it.
//
// ⛔ But a DISCLOSURE is an obligation, not a feature, and a flag that can switch
// one off is a flag that can leave a member reading a `ta.cum` series with the
// badge its permission depends on missing. The flag is a BUILD constant: turning
// it off is a deploy, and every definition a member attached while it was on is
// still in their `chart_settings` and still draws. Gating this component would
// mean that deploy silently strips the sentences off drawings that keep drawing.
// So the rule is: the flag decides whether a member can ATTACH one; nothing
// decides whether an attached one discloses.
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { anyPaneScaled, onPaneScaleChange } from '../engine/paneFitNotice'
import { runtimeErrorNoticeFor, onRuntimeErrorNoticeChange } from '../engine/runtimeErrorNotice'
import { runtimeBudgetStoppedFor, retryRuntimeBudgetStops, onRuntimeBudgetStopsChange } from '../engine/runtimeBudgetStops'
import { chartClockNotesFor, onChartClockChange } from '../engine/chartClockNotice'
import { OLDER_BARS_SENTENCE, OLDER_BARS_NOTE, shortOfOlderBars, onOlderBarsChange } from '../engine/olderBars'
import { indexHistoryNotesFor, onIndexHistoryChange } from '../engine/indexHistoryNotice'
import { objectRenderDropsFor, onObjectRenderDropsChange } from '../engine/objectRenderNotice'
import { tradeMarkerNoteFor, onTradeMarkersChange } from '../engine/tradeMarkerNotice'
import { DRAWING_NOTE_NAME, withRenderDrops } from '../engine/ast/objectLoss'
import { TABLES_FIT } from '../engine/objectTableDom'
import * as defaultRegistry from '../engine/nativeRegistry'
import { requirementNote } from '../engine/ast/parse'
import { withoutGuardIds } from '../engine/ast/guardIdText'
import { memberNote } from '../engine/ast/memberNoteText'
import { isHouseCopyMeta } from '../house/houseNames'
import { chartNotesOf, lossCountOf } from './chartNoteList'
import ChartNoteStrip from './ChartNoteStrip'
import { NO_CHANNEL } from '../chartMetaStore'

/** The definitions this chart is actually DRAWING, resolved through the registry.
 *
 *  ⛔ IT READS THE INSTANCES, NOT THE REGISTRY'S LIST. A definition a member
 *  SAVED but has not added to this chart discloses nothing here, because it draws
 *  nothing here — a note about a series that is not on screen is noise, and the
 *  badge's own justification ("when the value is DISPLAYED") says so in as many
 *  words.
 *
 *  ⛔ AND A HIDDEN INSTANCE IS STILL NOT DRAWN. `hidden: true` is the eye toggle;
 *  the series is off. Disclosing it would put a sentence about a fold beside a
 *  chart that shows no folded series. */
function drawnMeta(settings, registry) {
  const instances = (settings && Array.isArray(settings.indicatorInstances))
    ? settings.indicatorInstances : []
  const out = []
  for (const inst of instances) {
    if (!inst || typeof inst !== 'object' || inst.hidden) continue
    const def = typeof registry.getDefinition === 'function'
      ? registry.getDefinition(inst.defId) : null
    if (def && def.meta) out.push(def.meta)
  }
  return out
}

/** `settings` without the instances of UCT's own house indicators (`house/houseNames.js`, owner ruling
 *  2026-11-24): the strip's data notes are read off what this returns. Same object when there is none. */
export function withoutHouseInstances(settings, registry = defaultRegistry) {
  const instances = (settings && Array.isArray(settings.indicatorInstances)) ? settings.indicatorInstances : null
  if (!instances) return settings
  const keep = instances.filter((inst) => {
    if (!inst || typeof inst !== 'object') return true
    const def = typeof registry.getDefinition === 'function' ? registry.getDefinition(inst.defId) : null
    return !(def && isHouseCopyMeta(def.meta))
  })
  return keep.length === instances.length ? settings : { ...settings, indicatorInstances: keep }
}

const nameOf = (def) => (def && def.meta && def.meta.name) || 'This script'
/** The kinds of definition a member adds: the only ones that raise notes here (a shipped indicator raises none). */
const MEMBER_KINDS = new Set(['ast', 'runtime', 'script'])
const retryAll = (ids) => { for (const id of ids) retryRuntimeBudgetStops(id) }

/** Each drawn instance alone, with its definition: `{one, def}`, `one` being `settings` holding only it. */
function drawnOneByOne(settings, registry) {
  const instances = (settings && Array.isArray(settings.indicatorInstances)) ? settings.indicatorInstances : []
  const out = []
  for (const inst of instances) {
    if (!inst || typeof inst !== 'object' || inst.hidden) continue
    const def = typeof registry.getDefinition === 'function' ? registry.getDefinition(inst.defId) : null
    if (def && def.meta) out.push({ one: { ...settings, indicatorInstances: [inst] }, def, inst })
  }
  return out
}
/** The chart-clock notes of these instances, each with the instance that raised it. */
const clockNotesOf = (ids, scope) => ids.flatMap((id) => chartClockNotesFor([id], scope).map((n) => ({ ...n, id })))
/** What the strip may print of a note. ⛔ The one print site: no guard id, no evidence (`noGuardIds` / `memberNoteText` rails). */
const printed = (n) => ({ ...n, full: memberNote(withoutGuardIds(n.note)) })

/** The instance ids this chart is drawing (a hidden instance draws nothing). */
export function attachedInstanceIds(settings) {
  const instances = (settings && Array.isArray(settings.indicatorInstances))
    ? settings.indicatorInstances : []
  return instances
    .filter((inst) => inst && typeof inst === 'object' && !inst.hidden && typeof inst.instanceId === 'string')
    .map((inst) => inst.instanceId)
}

/**
 * ⭐⭐ C43 — THE SCRIPTS ON THIS CHART THAT STOPPED THEMSELVES, AS ROWS.
 *
 * A script whose own `runtime.error` is reached at the member's settings draws
 * NOTHING — TradingView shows the error and an empty pane (measured, see
 * `engine/runtimeErrorStop.js`). An empty pane with no sentence reads as "broken";
 * this is where the member reads the script's own message instead.
 *
 * ⛔ NOT A PROPERTY OF THE DOCUMENT: it depends on this chart's bars and this
 * instance's settings, so it comes from the session store the binder publishes
 * to (`engine/runtimeErrorNotice.js`), never from `meta.disclosures`.
 * ⛔ A hidden instance draws nothing and computes nothing, so it says nothing —
 * the same rule `drawnMeta` keeps.
 *
 * @returns {{name: string, note: string}[]}
 */
export function attachedRuntimeErrors(settings, registry = defaultRegistry, scope = '') {
  const instances = (settings && Array.isArray(settings.indicatorInstances))
    ? settings.indicatorInstances : []
  const out = []
  for (const inst of instances) {
    if (!inst || typeof inst !== 'object' || inst.hidden || typeof inst.instanceId !== 'string') continue
    const sentence = runtimeErrorNoticeFor(inst.instanceId, scope)
    if (!sentence) continue
    const def = typeof registry.getDefinition === 'function' ? registry.getDefinition(inst.defId) : null
    const name = (def && def.meta && def.meta.name) || 'This script'
    // ⭐ (engine 86) a run the time budget stopped is not run again on this chart's next bars: Retry runs it again
    out.push({ name, note: `${name} — ${sentence}`, ...(runtimeBudgetStoppedFor(inst.defId) ? { retry: inst.defId } : {}) })
  }
  return out
}

/** ⭐ (engine 86) — the drawn instances whose run (or run half) the time budget stopped on this page and that no
 *  stop row above already offers to retry: a host document's drawings say their stop on the drops store, so their
 *  Retry rides its own row. */
export function attachedBudgetStops(settings, registry = defaultRegistry, offered = new Set()) {
  const instances = (settings && Array.isArray(settings.indicatorInstances)) ? settings.indicatorInstances : []
  const out = []
  for (const inst of instances) {
    if (!inst || typeof inst !== 'object' || inst.hidden || typeof inst.defId !== 'string') continue
    if (offered.has(inst.defId) || !runtimeBudgetStoppedFor(inst.defId)) continue
    offered.add(inst.defId)
    const def = typeof registry.getDefinition === 'function' ? registry.getDefinition(inst.defId) : null
    const name = (def && def.meta && def.meta.name) || 'This script'
    out.push({ name, note: `${name} — stopped by this chart's time budget, and not run again on its next bars`, retry: inst.defId })
  }
  return out
}

/** ⭐⭐ (2026-12-22) — the drawn strategies whose trade markers are not all on the chart, each with the reason
 *  (`engine/runtime/tradeMarkers.js` owns the words). A bind-time fact, like the stops above: the binder publishes it. */
export function attachedTradeMarkerNotes(settings, registry = defaultRegistry, scope = '') {
  const instances = (settings && Array.isArray(settings.indicatorInstances)) ? settings.indicatorInstances : []
  const out = []
  for (const inst of instances) {
    if (!inst || typeof inst !== 'object' || inst.hidden || typeof inst.instanceId !== 'string') continue
    const sentence = tradeMarkerNoteFor(inst.instanceId, scope)
    if (!sentence) continue
    const def = typeof registry.getDefinition === 'function' ? registry.getDefinition(inst.defId) : null
    const note = `${(def && def.meta && def.meta.name) || 'This script'} — ${sentence}`
    if (!out.some((n) => n.note === note)) out.push({ name: 'Trade markers', note })
  }
  return out
}

/**
 * Does anything drawn on this chart raise a tag whose sentence needs a bar count?
 *
 * ⚠️ NOT A GATE ON COUNTING, AND `ChartPane`'s `noteDrawnBars` header records why:
 * `StockChart` reports the count ONCE, when the bars land, which is before the
 * member adds the indicator — so a host that waited for this to be true would
 * never hear the number at all. Exported for the rails, which use it to say which
 * documents are window-dependent without re-typing `requirementTags`.
 */
export function attachedNeedsBarCount(settings, registry = defaultRegistry) {
  return drawnMeta(settings, registry)
    .some((m) => Array.isArray(m.requirementTags) && m.requirementTags.length > 0)
}

/**
 * Every disclosure the instances on this chart raise, deduped, in list order.
 *
 * ⚠️ DEDUPED BY `name :: note`, ACROSS INSTANCES. Two definitions built from one
 * script — the coexistence case T5b has to demonstrate — carry the SAME alert
 * sentence and the same fold sentence, and rendering each twice reads as two
 * problems. Same key `memberPaneDefinition` dedupes rows with, for the same
 * reason.
 *
 * @param {object|null} settings the member's RESOLVED chart settings
 * @param {object} registry      nativeRegistry (injected in tests)
 * @param {number|null} barsLoaded what the chart actually drew
 * @returns {{name: string, note: string}[]}
 */
export function attachedDisclosures(settings, registry = defaultRegistry, barsLoaded = null,
  dropsFor = objectRenderDropsFor) {
  const out = []
  const seen = new Set()
  const push = (n) => {
    if (!n || typeof n.note !== 'string' || !n.note.trim()) return
    const key = `${n.name} :: ${n.note}`
    if (seen.has(key)) return
    seen.add(key)
    out.push(n)
  }
  // ⭐⭐ P2b — each drawn instance's render drops (`objectRenderNotice.js`) count
  // INTO its drawing note (`objectLoss.js::withRenderDrops`): the document's note
  // with this chart's count added, or a note of its own where the translation lost
  // nothing — so a drawing is never shown as complete while the chart draws less.
  const instances = (settings && Array.isArray(settings.indicatorInstances))
    ? settings.indicatorInstances : []
  for (const inst of instances) {
    if (!inst || typeof inst !== 'object' || inst.hidden) continue
    const def = typeof registry.getDefinition === 'function' ? registry.getDefinition(inst.defId) : null
    const meta = def && def.meta
    if (!meta) continue
    const drops = typeof dropsFor === 'function' && typeof inst.instanceId === 'string'
      ? dropsFor(inst.instanceId) : null
    let merged = false
    for (const n of (Array.isArray(meta.disclosures) ? meta.disclosures : [])) {
      // ⭐⭐ CHART-STATE AWARE (2026-11-17). The document's drawing note is the HOST lane's ("its drawings
      // are not shown ... where this chart can run the script bar by bar, ... made by that run instead").
      // ⚰️ It stood above RS Rating's drawn label on production. Where the binder drew THIS instance's
      // drawings from the run half (`servedByRun`, its own decision), that note is not this chart's truth
      // and is left out; the run's own losses, if any, still get a note of their own (below). Where the run
      // is refused, the binder publishes no `servedByRun` and the note stands with the refusal sentence.
      if (n && n.name === DRAWING_NOTE_NAME && drops && drops.servedByRun === true) continue
      if (drops && !merged && n && n.name === DRAWING_NOTE_NAME) { push(withRenderDrops(n, drops)); merged = true; continue }
      push(n)
    }
    if (drops && !merged) push(withRenderDrops(null, drops))
    for (const tag of (Array.isArray(meta.requirementTags) ? meta.requirementTags : [])) {
      push(requirementNote(tag, barsLoaded))
    }
  }
  return out
}

/**
 * @param {object} props
 * @param {object|null} props.settings   the pane's resolved chart settings
 * @param {number|null} props.barsLoaded the count the chart reported drawing
 * @param {object|null} [props.barsStore] the same count as a channel (`chartMetaStore.createValueChannel`), read instead of
 *   `barsLoaded` and only while something drawn names it (`attachedNeedsBarCount`): a count that moves renders this strip,
 *   never its host, and nothing at all on a chart whose scripts say no count (2026-12-28, press design B item 2)
 * @param {object} [props.registry]
 * @param {string} [props.noticeScope] the scope THIS pane's binder publishes its
 *   bind-time notes under (`createBinder({scope})`, given by `StockChart`'s
 *   `noticeScope`). ⛔ One instance id can be drawn by several binders (a grid
 *   cell, a seeded widget) on other symbols and timeframes; reading by instance
 *   alone put chart A's notes in chart B's strip. `''` is the unscoped binder.
 */
export default function AttachedPineDisclosures({
  settings = null, barsLoaded: hostBars = null, barsStore = null, registry = defaultRegistry, noticeScope = '',
}) {
  // ⭐ THE GENERATION IS IN THE DEPENDENCY LIST BECAUSE THE ROWS ARRIVE LATE.
  // `useInstalledUserDefinitions` installs from SWR, after the first paint, so
  // the render that mounted this pane resolved `getDefinition` to nothing. That
  // number is the one value that changes when the installed set does — the same
  // reason `paneLayout` reads it.
  const generation = typeof registry.registryGeneration === 'function'
    ? registry.registryGeneration() : 0
  // ⭐ P2b — the render drops arrive from the binder after a sync: re-read on change.
  const [dropTick, setDropTick] = useState(0)
  useEffect(() => onObjectRenderDropsChange(() => setDropTick((n) => n + 1)), [])
  // ⭐ (owner ruling 2026-11-24) UCT's own house indicators say nothing here about their data
  // (`house/houseNames.js`): every note below reads `noted`, the settings without them. A script that STOPPED still
  // says so (`stopped` reads the full settings): that row explains an empty pane and offers Retry.
  const noted = useMemo(
    () => withoutHouseInstances(settings, registry),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings, registry, generation],
  )
  const counting = useMemo(
    () => !!barsStore && attachedNeedsBarCount(noted, registry),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [barsStore, noted, registry, generation],
  )
  const channel = counting ? barsStore : NO_CHANNEL
  const counted = useSyncExternalStore(channel.subscribe, channel.get, channel.get)
  const barsLoaded = barsStore ? (counted ?? null) : hostBars
  // one instance at a time, so that each note knows which indicator said it
  const drawn = useMemo(
    () => drawnOneByOne(noted, registry),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [noted, registry, generation],
  )
  const rows = useMemo(
    () => drawn.flatMap(({ one, def }) => attachedDisclosures(one, registry, barsLoaded,
      (id) => objectRenderDropsFor(id, noticeScope)).map((n) => ({ ...n, by: nameOf(def) }))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [drawn, registry, barsLoaded, dropTick, noticeScope],
  )
  // ⭐⭐ R-R — THE ONE DISCLOSURE THAT IS NOT A PROPERTY OF THE DOCUMENT.
  // Whether a table had to be scaled depends on the VIEWPORT, so it cannot ride
  // on `meta.disclosures` with the alert and fold notes; the layer publishes the
  // condition and this reads it. ⛔ The SENTENCE still comes from the manifest —
  // `closedTable.json::_tables_fit.memberNote` — so the wording has one owner.
  const [scaled, setScaled] = useState(() => anyPaneScaled())
  useEffect(() => {
    setScaled(anyPaneScaled())
    return onPaneScaleChange(() => setScaled(anyPaneScaled()))
  }, [])

  // ⭐⭐ C43 — AND THE ONE THAT IS A PROPERTY OF THIS CHART'S BARS: a script's own
  // `runtime.error`, reached. The binder publishes it per instance; this re-reads
  // on change, like the scale notice above.
  const [stopTick, setStopTick] = useState(0)
  useEffect(() => onRuntimeErrorNoticeChange(() => setStopTick((n) => n + 1)), [])
  // ⭐ (engine 86) and the time-budget stops this page remembers (a Retry, or a new stop, re-reads)
  useEffect(() => onRuntimeBudgetStopsChange(() => setStopTick((n) => n + 1)), [])
  const stopped = useMemo(
    () => {
      const rows0 = attachedRuntimeErrors(settings, registry, noticeScope)
      const offered = new Set(rows0.filter((r) => r.retry).map((r) => r.retry))
      return [...rows0, ...attachedBudgetStops(settings, registry, offered)]
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings, registry, generation, stopTick, noticeScope],
  )

  const [markTick, setMarkTick] = useState(0)
  useEffect(() => onTradeMarkersChange(() => setMarkTick((n) => n + 1)), [])
  const markNotes = useMemo(
    () => attachedTradeMarkerNotes(noted, registry, noticeScope),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [noted, registry, generation, markTick, noticeScope],
  )

  // ⭐⭐ C36 — THE OTHER DISCLOSURE THAT IS NOT A PROPERTY OF THE DOCUMENT: an
  // attached indicator whose `time(<timeframe>)` is withheld on THIS chart (it is
  // not daily; its daily bars include a weekend; no capture measured its
  // timeframe). The binder publishes what `interpret.js::periodAnchorMask`
  // decided; the sentence is `CHART_CLOCK_WITHHELD`'s, never written here.
  // ⛔ ONLY THIS PANE'S INSTANCES, and only the ones it draws (`hidden` is off).
  const drawnIds = useMemo(() => attachedInstanceIds(noted), [noted])
  const [clockNotes, setClockNotes] = useState(() => clockNotesOf(drawnIds, noticeScope))
  useEffect(() => {
    const read = () => setClockNotes((prev) => {
      const next = clockNotesOf(drawnIds, noticeScope)
      return prev.length === next.length && prev.every((p, i) => p.id === next[i].id && p.code === next[i].code && p.reason === next[i].reason)
        ? prev : next
    })
    read()
    return onChartClockChange(read)
  }, [drawnIds, noticeScope])

  // ⭐⭐ (2026-11-23) THE INDEX-HISTORY DISCLOSURE: one sentence when an attached instance reads SPX / NDX intraday history
  // from our data vendor's older sessions (`engine/indexHistoryNotice.js` owns the decision and the words).
  const [indexNotes, setIndexNotes] = useState(() => indexHistoryNotesFor(drawnIds, noticeScope))
  useEffect(() => {
    const read = () => setIndexNotes((prev) => {
      const next = indexHistoryNotesFor(drawnIds, noticeScope)
      return prev.length === next.length ? prev : next
    })
    read()
    return onIndexHistoryChange(read)
  }, [drawnIds, noticeScope])

  // ⭐⭐ (2026-12-22) A SCRIPT STILL SHORT OF HISTORY ONCE THIS CHART HAS ASKED FOR ALL IT CAN (`engine/olderBars.js`).
  const [shortIds, setShortIds] = useState(() => shortOfOlderBars(drawnIds, noticeScope).join('\u0000'))
  useEffect(() => {
    const read = () => setShortIds(shortOfOlderBars(drawnIds, noticeScope).join('\u0000'))
    read()
    return onOlderBarsChange(read)
  }, [drawnIds, noticeScope])

  // ⛔ ONCE, however many panes scaled. Two attached documents on one phone are
  // one fact about the screen, not two sentences.
  // ⭐ C43 — a stopped script leads its tier: it is why its pane is empty.
  // ⛔ NO GUARD ID REACHES THE DOM: every note passes `printed`; composers keep their ids for rails.
  // ⛔ A new source of notes goes in this list AND in its dependencies: on a tick none of them changed, so nothing is read.
  const notes = useMemo(() => {
    const defName = (id) => { const at = drawn.find((d) => d.inst.instanceId === id); return at ? nameOf(at.def) : [] }
    const all = [
      ...stopped,
      ...(shortIds ? shortIds.split('\u0000') : []).map((id) => ({ name: 'Older bars', note: OLDER_BARS_SENTENCE, code: OLDER_BARS_NOTE, by: defName(id) })),
      ...rows,
      ...markNotes,
      // C49 — a withheld `request.security` rides the same store; it is named as what it is
      ...clockNotes.map((n) => ({ name: `${n.code.startsWith('request:') ? 'Request' : 'Time'} (${n.code})`, note: n.reason, code: n.code, by: defName(n.id) })),
      ...indexNotes.map((n) => ({ name: 'Index history', note: n.reason, code: n.code })),
      ...(scaled && TABLES_FIT.memberNote ? [{ name: 'Tables', note: TABLES_FIT.memberNote }] : []),
    ]
    return chartNotesOf(all.map(printed), [...new Set([...drawn.map((d) => nameOf(d.def)), ...stopped.map((n) => n.note.split(' — ')[0])])])
  }, [stopped, shortIds, rows, markNotes, clockNotes, indexNotes, scaled, drawn])
  // ⛔ THE SPACE IS THE SAVED SCRIPTS', never the moment's: a note that comes or goes while the chart updates is ordered
  // into it, and the chart above does not move (`ChartNoteStrip.jsx`). One line is kept for a member's quiet indicator.
  const lines = useMemo(() => {
    const saved = drawn.flatMap(({ one, def }) => attachedDisclosures(one, registry, null, null).map((n) => ({ ...n, by: nameOf(def) })))
    return Math.max(lossCountOf(chartNotesOf(saved.map(printed))),
      drawn.some(({ def }) => MEMBER_KINDS.has(def.compute && def.compute.kind)) ? 1 : 0)
  }, [drawn, registry])
  if (!notes.length && !lines) return null
  return <ChartNoteStrip notes={notes} lines={lines} onRetry={retryAll} />
}
