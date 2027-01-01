import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { UNSAFE_NavigationContext } from 'react-router-dom'
import useCardMenu from '../../../lib/cardMenu'
import { embedAutoCaption } from '../../../lib/widgetEmbedCore'
import {
  BUILT_KIND, DEFS_URL, FAILED_SENTENCE, getJson, postJson, runBuilt, builtRefreshParams, failureText,
  loadShelf, placedShelfRev,
} from '../../../lib/builtWidgets'
import { OFFLINE_SENTENCE } from '../../../lib/notebookWidgetsFetch'
import SnapshotFrame, { useSnapshotFrame, snapshotStyles as s } from './SnapshotFrame'
import NumberView from './builtViews/NumberView'
import TableView from './builtViews/TableView'
import TableAlt from './builtViews/TableAlt'
import CompareView from './builtViews/CompareView'
import BarView from './builtViews/BarView'
import LineView from './builtViews/LineView'
import ScatterView from './builtViews/ScatterView'
import HeatView from './builtViews/HeatView'
import InAppLink from '../../../../../components/InAppLink'
import ListView from './builtViews/ListView'
import ProgressView from './builtViews/ProgressView'
import DrillPanel from './builtViews/DrillPanel'
import HowMadeSheet, { UPDATED_VERSION } from './builtViews/HowMadeSheet'
import { CoverageNote, Footnotes, FigureNote, SmallKey } from './builtViews/Counts'
import { DRAWN, LOG_TRADE_HREF, progressNoticeOf, w10Of, VIEWS_WITH_STOP, tableCarriesStop } from './builtViews/builtModel'
import usePrivatePayload from './builtViews/usePrivatePayload'
import { widgetsWaveOn } from '../../../lib/notebookWidgetsFlags'
import styles from './BuiltWidgetEmbed.module.css'

/**
 * Notebook widgets phase 2 (wave 8, Tasks 8.13-8.14): a widget the member BUILT, placed in a note.
 *
 * ⛔ A SNAPSHOT, like every phase 1 kind: it renders from `attrs.params` alone and never fetches on mount. See it
 * now and Change re-run it through the frame (`useSnapshotFrame('builtWidget')` -> lib/builtWidgets.js), and the
 * server echoes every key the note keeps. Its own rows ("Show as table", how it is made, managing it) join the frame's
 * in the card's one "…" (lib/cardMenu.js).
 *
 * One view per `params.view`, each pure inline SVG or HTML (never a chart engine). "Show as table" (TableAlt) lays
 * out the same rows as a plain HTML table, for every view that is not one already. Enter or a click on a number,
 * bar, point, cell or row opens the rows behind it (DrillPanel, which is the only request a view makes, and only
 * then); a public page draws no drill.
 *
 * ⛔ A public page (the W10.7 / W8.7 walk fix): `shareView` draws this body from the params the SERVER reduced and
 * relabelled (public_note_payload), never from the archived image, which is a picture of the member's editor. It
 * draws only the result and the title: no author control (the frame's rows are absent with `editable` false; Show as
 * table and the widget's own rows are absent here), no drill, and no summary, subtitle or scope label, whose words can
 * name the member's filters. Those three stay hidden in the editor too while `share === true`.
 */
const VIEWS = {
  number: NumberView, compare: CompareView, table: TableView, bar: BarView, line: LineView,
  scatter: ScatterView, heat: HeatView, list: ListView, progress: ProgressView,
}
export const SAVED_COPY_SENTENCE = 'Running from the saved copy in this note.'
/** The row that brings an archived widget back to the member's list. */
export const RESTORE_ROW = 'Restore this archived widget'
const PUT_BACK_FAILED = Object.freeze({ failed: 'It could not be put back. Try again.', offline: "You're offline, so it was not put back." })
/** The menu's read failed, or the browser is offline: the member is told the check did not happen. */
export const CHECK_FAILED_SENTENCE = "Couldn't check for updates."
/** A 404 while wave 8 is dark is the wave, not the widget (lib/builtWidgets FAILURE_COPY.unavailable). */
export const UNAVAILABLE_SENTENCE = 'Not available right now.'

const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** How an empty closed-trades widget's sentence ends (the engine's words, as in board/EngineWidget.jsx). */
const ASKS = 'log a trade.'
/** The engine's name for "no account chosen" (widget_engine/payload.py S_ALL_ACCOUNTS): what a card reads unless it says otherwise. */
const ALL_ACCOUNTS = 'All my accounts'

/** The member's subtitle from the frozen plan (display.subtitle), or ''. */
const subtitleOf = (p) => (isRecord(p.def?.display) && typeof p.def.display.subtitle === 'string'
  ? p.def.display.subtitle.trim() : '')

/** What a placed widget adds to its card's "…": Show as table (`table`: on, off, or null for a view that has none), and,
 *  for the member who built it (`mine`), How this is made, Manage this widget, and what GET /{defId} says about the
 *  widget itself (an update, an archived widget, or a widget that is gone), read when the menu is first reached for. It
 *  draws the "How this is made" window and what bringing a widget back came to. */
function BuiltRows({ params, editor, getPos, onApplyLatest, table, onTable, mine }) {
  // The app router's history, when this widget is drawn inside it (null in a render outside any router): My tools
  // opens on its own root, so its note links move the router through this (`useNavigate` throws outside a router).
  const routerHistory = useContext(UNSAFE_NavigationContext)?.navigator
  const [status, setStatus] = useState(null)       // null | loading | {ok, def} | missing | dark | paid | error
  const [how, setHow] = useState(false)
  const [message, setMessage] = useState(null)     // {text, bad}
  const buttonRef = useRef(null)                   // the card's "…", which every window here gives the focus back to
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const defId = typeof params.defId === 'string' && params.defId ? params.defId : null
  const shelf = defId !== null && defId.startsWith('shelf:')

  const load = () => {
    if (!defId) { setStatus({ kind: 'missing' }); return }
    setStatus({ kind: 'loading' })
    if (shelf) {
      // A firm example is not the member's widget: the one shelf read says whether a newer revision exists.
      loadShelf().then((map) => {
        if (mounted.current) setStatus({ kind: 'shelf', entry: map.get(defId) || null })
      }, (e) => {
        if (!mounted.current) return
        // A 404 while wave 8 is dark is the wave; a 402 is the plan; anything else is a check that did not happen.
        if (e?.code === 'unavailable') setStatus({ kind: 'dark' })
        else if (e?.code === 'paid') setStatus({ kind: 'paid' })
        else setStatus({ kind: 'error' })
      })
      return
    }
    getJson(`${DEFS_URL}/${encodeURIComponent(defId)}`).then((got) => {
      if (!mounted.current) return
      if (got.ok) setStatus({ kind: 'ok', def: got.data })
      // A 404 is a widget that is gone, unless wave 8 is dark: then it is the wave (and nothing is "gone").
      else if (got.code === 'unavailable') setStatus({ kind: widgetsWaveOn(8) ? 'missing' : 'dark' })
      // A 402 is the member's plan, not a failed check: it says so (wave 8 consolidation), never "Couldn't check".
      else if (got.code === 'paid') setStatus({ kind: 'paid' })
      else setStatus({ kind: 'error' })
    })
  }
  const reach = () => {
    if (status === null || status.kind === 'error' || status.kind === 'dark' || status.kind === 'paid') load()
  }

  const def = status?.kind === 'ok' && isRecord(status.def) ? status.def : null
  const placed = Math.max(Number.isInteger(params.defRev) ? params.defRev : 0,
    Number.isInteger(def?.placedRev) ? def.placedRev : 0)
  // A shelf placement with no `defRev` ran revision 1 (W10-R5). Derived at render, so once an update is applied the
  // new `defRev` in the params removes the control.
  const entry = status?.kind === 'shelf' ? status.entry : null
  const latest = shelf
    ? (entry && entry.rev > placedShelfRev(params) ? entry : null)
    : (def && Number.isInteger(def.rev) && def.rev > placed ? def : null)
  const archived = def?.archived === true

  const edit = async () => {
    setHow(false)
    try {
      const mod = await import('../widgetBuilder/openWidgetBuilder.js')
      // Focus comes back to the "…" when the builder closes without placing anything (Task 8.15 fix 1, I-9).
      mod.openWidgetBuilder({ editor, from: { defId, getPos }, returnFocus: buttonRef.current })
    } catch { /* the builder could not load: nothing opens */ }
  }
  const manage = async () => {
    try {
      const mod = await import('../myTools/openMyTools.js')
      mod.openMyTools({ editor, defId, ...(routerHistory ? { navigate: (to) => routerHistory.push(to) } : {}) })
    } catch { /* My tools could not load: nothing opens */ }
  }
  const restore = async () => {
    const got = await postJson(`/${encodeURIComponent(defId)}/unarchive`, {})
    if (!mounted.current) return
    setMessage(got.ok ? { text: 'It is back in your widgets.' } : { text: failureText(got.code, got.message, PUT_BACK_FAILED), bad: true })
    if (got.ok) setStatus((st) => (st?.kind === 'ok' ? { ...st, def: { ...st.def, archived: false } } : st))
  }

  const said = {
    missing: SAVED_COPY_SENTENCE, dark: UNAVAILABLE_SENTENCE, error: CHECK_FAILED_SENTENCE, paid: failureText('paid'),
  }[status?.kind]
  const act = useRef(null)
  useEffect(() => { act.current = { reach, manage, restore } })
  const call = useCallback((what) => act.current?.[what](), [])
  const hasUpdate = !!latest
  useCardMenu(useMemo(() => {
    const look = (button) => { buttonRef.current = button; setHow(true) }
    return [
      table !== null && { label: 'Show as table', tick: table, run: () => onTable(!table) },
      ...(mine ? [
        { label: 'How this is made', icon: 'info', line: true, reach: () => call('reach'), run: look },
        { label: 'Manage this widget', icon: 'wrench', run: () => call('manage') },
        hasUpdate && { label: UPDATED_VERSION, icon: 'refresh', run: look },
        archived && { label: RESTORE_ROW, icon: 'refresh', run: () => call('restore') },
        said && { label: said, icon: 'info', off: true, run: () => {} },
      ] : []),
    ].filter(Boolean)
  }, [table, onTable, mine, hasUpdate, archived, said, call]))

  return (
    <>
      {message && <p className={message.bad ? s.message : s.note} role="status">{message.text}</p>}
      {how && (
        <HowMadeSheet open onClose={() => { setHow(false); buttonRef.current?.focus() }} summary={params.summary}
          shelf={shelf} onEdit={edit} placedPlan={isRecord(params.def) ? params.def : null}
          latest={latest} onApply={latest ? () => onApplyLatest(latest.rev) : undefined} />
      )}
    </>
  )
}

export default function BuiltWidgetEmbed({
  attrs, height = 260, editable = false, onUpdateParams, uid, editor = null, getPos = null, shareView = false,
  chartWidth,
}) {
  const p = attrs?.params || {}
  const { shown, masked } = usePrivatePayload(p, shareView)      // what is drawn; everything that is kept or asked for is `p`
  const frame = useSnapshotFrame(BUILT_KIND, attrs, { editable, onUpdateParams, uid })
  const [asTable, setAsTable] = useState(false)
  const [drill, setDrill] = useState(null)        // {cell, what, opener, n}
  const drillSeq = useRef(0)
  // Focus goes back to the mark AFTER the drill has unmounted: a Sheet restores focus to whatever held it when it
  // opened (the editor, after a click), and this effect runs after that cleanup, so the mark always wins.
  const refocus = useRef(null)
  useEffect(() => {
    if (drill || !refocus.current) return
    const el = refocus.current
    refocus.current = null
    if (el.isConnected && typeof el.focus === 'function') el.focus()
  }, [drill])
  const closeDrill = (back) => {
    refocus.current = back ? drill?.opener || null : null
    setDrill(null)
  }
  // The write after an awaited run reads the CURRENT params and host (as useSnapshotFrame's refresh does), so a
  // share switch made while the run was out wins and a note that turned read-only gets no write.
  const paramsRef = useRef(p)
  paramsRef.current = p
  const writeRef = useRef(null)
  writeRef.current = frame.editable ? onUpdateParams : null

  const view = typeof p.view === 'string' && Object.hasOwn(VIEWS, p.view) ? p.view : 'number'
  const empty = typeof p.empty === 'string' && p.empty && !p.tooLarge ? p.empty : null
  const asks = !!empty && p.sourceKey === 'closed_trades' && empty.endsWith(ASKS)
  const shared = p.share === true
  // The name often carries the period already ("Net P&L, all time"): what it says is not said again.
  const title = String(frame.title || '')
  const period = typeof p.rangeLabel === 'string' && p.rangeLabel ? title.toLowerCase().lastIndexOf(`, ${p.rangeLabel.toLowerCase()}`) : -1
  const subtitle = shared ? '' : subtitleOf(p)
  const extra = Number(p.truncated) > 0 ? `${p.truncated} more not shown.` : ''
  // One line at the foot, for what the name leaves open: one account and not all of them, a period the name does not say, rows
  // left out. Where the numbers come from is the member's own choice (How this is made, in the card's menu): not said on every card.
  const sourceLine = [shared || p.scopeLabel === ALL_ACCOUNTS ? null : p.scopeLabel, period < 0 ? p.rangeLabel : null, extra]
    .filter((x) => typeof x === 'string' && x).join(' · ') || null
  // Show as table is a row on the member's own page; a public page draws the result only (the W8.7 walk fix).
  const canToggle = !empty && view !== 'table' && !shareView
  const canDrill = !shareView && !empty
  const onDrill = canDrill
    ? (cell, what, opener) => {
      // The mark whose panel is already open: leave it open (never close and reopen it).
      if (drill && opener && drill.opener === opener) return
      drillSeq.current += 1
      setDrill({ cell, what, opener, n: drillSeq.current })
    }
    : null

  const applyLatest = async (rev) => {
    const got = await runBuilt({ ...paramsRef.current, defRev: rev })
    if (!got.ok) return { ok: false, text: failureText(got.code, got.message, { offline: OFFLINE_SENTENCE }) }
    const write = writeRef.current
    if (typeof write !== 'function') return { ok: false, text: FAILED_SENTENCE }
    write(builtRefreshParams(paramsRef.current, got.data))
    return { ok: true }
  }

  const View = VIEWS[view]
  let body
  // Which body was drawn, recorded BY the branch that draws it (fix round 1, m3): what the body already says is read
  // from this, never re-derived beside it.
  let drawn
  if (empty) {
    drawn = 'empty'
    body = (
      <p className={s.empty}>
        {/* "…, or log a trade." is the link's own words: said once, as on a board (board/EngineWidget.jsx) */}
        {asks ? empty.slice(0, -ASKS.length) : empty}
        {asks ? <><InAppLink className={s.link} href={LOG_TRADE_HREF}>{ASKS.slice(0, -1)}</InAppLink>.</>
          : p.sourceKey === 'closed_trades' && <>{' '}<InAppLink className={s.link} href={LOG_TRADE_HREF}>Log a trade</InAppLink></>}
      </p>
    )
  } else if (asTable && canToggle) {
    drawn = 'table'
    body = <TableAlt params={shown} onDrill={onDrill} board />
  } else {
    drawn = 'view'
    body = <View params={shown} onDrill={onDrill} width={chartWidth} title={period > 0 ? title.slice(0, period) : title} board />
    if (masked && DRAWN.has(view)) body = <div data-private-chart="">{body}</div>
  }
  // Wave 10 (Task 10.18): each server sentence is said ONCE. A goal widget with no goal shows its notice in place of
  // the bar; a number or compare view puts the stop-after line under its figure, and their table carries it as a
  // column. Whatever the drawn body did not say is said here, under it.
  const noticeInBody = drawn === 'view' && view === 'progress' && progressNoticeOf(p) !== null
  const stop = w10Of(p).stop
  const stopInBody = (drawn === 'view' && VIEWS_WITH_STOP.has(view)) || (drawn === 'table' && tableCarriesStop(view))
  const stopNote = stop?.line && !stopInBody ? { id: 'built-stop-note', text: stop.line, atRule: stop.atRule } : null

  return (
    <div style={{ height }} role="figure" aria-label={embedAutoCaption(attrs)} data-testid="built-widget-embed">
      <SnapshotFrame {...frame} share={frame.share && !shareView} sourceDetail={null} sourceLine={sourceLine}>
        <div className={styles.wrap} data-jboard="" data-masked={masked ? '' : undefined}>
          <BuiltRows params={p} editor={editor} getPos={getPos} onApplyLatest={applyLatest}
            table={canToggle ? asTable : null} onTable={setAsTable} mine={frame.editable && !shared && !shareView} />
          {subtitle && <p className={styles.subtitle}>{subtitle}</p>}
          {body}
          {!empty && <SmallKey params={p} view={view} asTable={drawn === 'table'} />}
          {!empty && view !== 'number' && view !== 'compare' && view !== 'progress' && <CoverageNote params={p} board />}
          {stopNote && <FigureNote note={stopNote} />}
          {typeof p.notice === 'string' && p.notice && !noticeInBody && <p className={styles.notice}>{p.notice}</p>}
          {!empty && <Footnotes params={p} />}
          {drill && (
            <DrillPanel key={drill.n} params={p} cell={drill.cell} what={drill.what} opener={drill.opener}
              onClose={closeDrill} detached />
          )}
        </div>
      </SnapshotFrame>
    </div>
  )
}
