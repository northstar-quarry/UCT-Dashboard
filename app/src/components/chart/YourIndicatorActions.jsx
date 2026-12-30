// app/src/components/chart/YourIndicatorActions.jsx
//
// THE DOORS ON ONE OF THE MEMBER'S OWN INDICATORS, in the Indicators window's "Your indicators" list.
//
// The same calls as the legend chip's menu: Modify (with the UCT Agent, where the member has it),
// Edit formula, Custom copy, and, since Studio lane R1, Run over a list (the Screener's existing
// run flow, opened on this indicator: `pages/screener/scanLink`).
//
// ⭐ SHARE (Indicators backlog 29). Sharing lived only on the formula builder's Share tab, and the
// builder opens a saved indicator on its Formula tab by its own rule, so a row could not land
// there. The row now opens THE SAME PANEL (`builder/SharePanel`: the link, the library listing,
// the saved versions) in a window of its own. One panel, two places to open it; nothing about
// sharing is restated here. The panel is loaded when Share is first pressed, never with the list.
//
// ⭐ SHOW ON MY BOARD (2026-12-28). The save receipt offers it once, at the moment of saving; an indicator saved
// last month had no way onto a board. The row offers the same door (`WorkspaceContext.showIndicatorOnBoard`: the
// output a column shows goes into a My Indicators widget, and the board answers what happened) and says the board's
// own sentence. Where no board supplies the door (a phone, a pop-out, another page) the row does not offer it.
//
// ⭐ USE AS A SCREENER COLUMN, SET AN ALERT (2026-12-29). The save receipt offers both, once; the row, where the
// indicator lives from then on, offered neither. They are the receipt's own doors: the Screener's address with this
// indicator's column added (`screenerColumnHref`), and the chart's own alert form on this indicator
// (`doors.setAlert`), which answers false when it is not on this chart: the row then says what to do first.
// ⭐ ONE LINE, AND MORE (2026-12-30). Ten equal buttons wrapped onto two lines under every name, so five indicators
// filled the window. The line holds change it, be told, run it, send it; More opens the rest in place (a copy, a
// column, the board, its name, deleting it). Closed, they are `hidden`: not drawn, and not a stop for the Tab key.
//
// Its own file so the row's doors can be tested without mounting the whole window. Every button
// stops the click from also adding the row to the chart.
import { lazy, Suspense, useContext, useState } from 'react'

import Sheet from '../mobile/Sheet'
import { scanLink } from '../../pages/screener/scanLink'
import { editDoorOf } from './builder/definitionActions'
import { editDoorWords } from './builder/editDoorWords'
import { insightOf } from './builder/studio/saveInsight'
import { WorkspaceContext } from '../../pages/charts/WorkspaceContext'
import { PIN_LABEL, PIN_TABLE_LABEL, pinSentence, tableKeyOf } from '../../pages/charts/widgets/indicatorsWidgetModel'
import { useIndicatorTableCatalog } from '../../hooks/useIndicatorTables'
import { screenerColumnHref } from '../../pages/watchlist/indicatorColumns'
import { SCREENER_COLUMN_LABEL } from './builder/studio/saveInsight'
import { SET_ALERT_LABEL, ALERT_NEEDS_CHART } from './builder/studio/receiptAlert'

const SharePanel = lazy(() => import('./builder/SharePanel'))

/** Navigation without a router hook: the window also renders inside pop-outs with no router. */
function go(to) {
  try { window.open(to, '_self') } catch { /* the address is the whole action; nothing to recover */ }
}

/** The name the member gave it, wherever this shape of definition keeps it. */
export function nameOfDefinition(def) {
  const meta = def && def.meta
  const name = (def && (def.label || def.name)) || (meta && meta.name) || ''
  return typeof name === 'string' ? name.trim() : ''
}

/** A press or a key inside the share window is not a press on the row behind it. The window is
 *  drawn elsewhere on the page, but React still hands its events to the row it was opened from. */
const quiet = (e) => { e.stopPropagation() }
/** The wrapper that does that takes no room in the row of buttons. */
const NO_BOX = Object.freeze({ display: 'contents' })
/** What More opens starts a line of its own under the everyday doors. */
const REST_LINE = Object.freeze({ display: 'flex', flexWrap: 'wrap', gap: 'inherit', flex: '1 1 100%' })

export default function YourIndicatorActions({ def, doors, className, actionClassName, saidClassName, children = null }) {
  const [sharing, setSharing] = useState(false)
  const [boardSaid, setBoardSaid] = useState('')
  // (2026-12-30) the row is one line: the doors used every day, and the rest under More
  const [more, setMore] = useState(false)
  const workspace = useContext(WorkspaceContext)
  // (2026-12-28) which of the member's indicators can draw a table: the server's own list, asked only over a board
  const tableDefs = useIndicatorTableCatalog(!!(workspace && typeof workspace.showIndicatorOnBoard === 'function'), { fresh: true })
  if (!def || !doors) return null
  // the board's door, where this list is open over a desktop board; the output a column of this indicator shows
  const toBoard = workspace && typeof workspace.showIndicatorOnBoard === 'function' ? workspace.showIndicatorOnBoard : null
  const ownColumn = (insightOf(def) || {}).column || null
  const column = toBoard ? ownColumn : null
  // the Screener's address with that column added: the receipt's "Use as a screener column"
  const columnHref = screenerColumnHref(ownColumn)
  // its table, where its program can draw one: the same door, under the table's own key
  const tableKey = toBoard && tableDefs.some((t) => t && t.def_id === def.id) ? tableKeyOf(def.id) : null
  const stop = (fn) => (e) => { e.stopPropagation(); fn() }
  // a stored indicator has the address the Screener and the share routes both take; a draft has neither
  const runLink = scanLink(def.id)
  const stored = !!runLink
  const name = nameOfDefinition(def)
  // ⭐⭐ (2026-12-21) the hand editor of this kind: the formula builder, a Pine script's script tab, a JavaScript
  // indicator's Code tab ((2026-12-28) it had none). A definition with no maths on it (a bare row) is the formula's.
  const editor = def.compute ? editDoorOf(def) : 'formula'
  return (
    <span className={className} data-testid="your-indicator-actions" data-guide="indicators.yours">
      {typeof doors.canModify === 'function' && doors.canModify() && (
        <button type="button" className={actionClassName} data-testid="your-indicator-modify"
          onClick={stop(() => doors.modify(def.id))}>Modify</button>
      )}
      {editor && (
        <button type="button" className={actionClassName} data-testid="your-indicator-edit"
          onClick={stop(() => doors.editFormula(def.id))}>{editDoorWords(editor).menu}</button>
      )}
      {stored && typeof doors.setAlert === 'function' && (
        <button type="button" className={actionClassName} data-testid="your-indicator-alert"
          title="Be told when it crosses a level or gives a signal: the chart's alert form, on this indicator"
          onClick={stop(() => setBoardSaid(doors.setAlert(def.id) ? '' : ALERT_NEEDS_CHART))}>{SET_ALERT_LABEL}</button>
      )}
      {runLink && (
        <button type="button" className={actionClassName} data-testid="your-indicator-run"
          title="Open the Screener on this indicator, ready to run over a list of symbols"
          onClick={stop(() => go(runLink))}>Run over a list</button>
      )}
      {stored && (
        <button type="button" className={actionClassName} data-testid="your-indicator-share"
          title="Send a link to this indicator, or publish it to the library"
          onClick={stop(() => setSharing(true))}>Share</button>
      )}
      {stored && (
        <button type="button" className={actionClassName} data-testid="your-indicator-more" aria-expanded={more}
          aria-label={`${more ? 'Less' : 'More'} for ${name || 'this indicator'}`}
          onClick={stop(() => setMore((v) => !v))}>{more ? 'Less' : 'More'}</button>
      )}
      <span data-testid="your-indicator-rest" hidden={stored && !more}
        style={!stored ? NO_BOX : more ? REST_LINE : undefined}>
        <button type="button" className={actionClassName} data-testid="your-indicator-copy"
          title="A new, independent indicator of your own — this one stays as it is"
          onClick={stop(() => doors.customCopy(def, {}))}>Custom copy</button>
        {columnHref && (
          <button type="button" className={actionClassName} data-testid="your-indicator-column"
            title="Open the Screener with this indicator added as a column"
            onClick={stop(() => go(columnHref))}>{SCREENER_COLUMN_LABEL}</button>
        )}
        {column && (
          <button type="button" className={actionClassName} data-testid="your-indicator-board"
            title="Show its newest value for a list of symbols, in a My Indicators widget on this board"
            onClick={stop(() => setBoardSaid(pinSentence(toBoard(column))))}>{PIN_LABEL}</button>
        )}
        {tableKey && (
          <button type="button" className={actionClassName} data-testid="your-indicator-board-table"
            title="Show the table it draws for the board's symbol, in a My Indicators widget on this board"
            onClick={stop(() => setBoardSaid(pinSentence(toBoard(tableKey))))}>{PIN_TABLE_LABEL}</button>
        )}
        {/* ⭐ (2026-12-21) the row's own Rename and Delete (`YourIndicatorManage`), handed in by the list */}
        {children}
      </span>
      {boardSaid && (
        <span role="status" className={saidClassName} data-testid="your-indicator-board-said">{boardSaid}</span>
      )}
      {sharing && (
        <span data-testid="your-indicator-share-window" style={NO_BOX} onClick={quiet} onMouseDown={quiet}
          onPointerDown={quiet} onKeyDown={quiet}>
          <Sheet open onClose={() => setSharing(false)} maxWidth={560} labelledByTitle
            title={name ? `Share ${name}` : 'Share this indicator'}>
            <Suspense fallback={<p data-testid="your-indicator-share-loading">Opening…</p>}>
              <SharePanel defId={def.id} defName={name || null} noun="indicator" />
            </Suspense>
          </Sheet>
        </span>
      )}
    </span>
  )
}
