// app/src/components/chart/builder/studio/ScriptCodeView.jsx
//
// ─── THE CODE TAB OF A JAVASCRIPT INDICATOR: EDIT THE PROGRAM BY HAND (2026-12-27) ──────────────────
//
// The dock's Code tab showed a formula's lines (`CodeView.jsx`); a JavaScript indicator had no Code tab, only a
// read-only "View code" block, so its one door was a message to the UCT Agent. Here the member types in the program:
//
//   · the editor is the builder's own (`editor/CodeEditor`, its `js` dialect: `bar.` and `bar.ta.` complete from the
//     engine's own helper table), loaded on demand; until it arrives, and if it never does, the box is a textarea;
//   · while they type, the chart's sandbox looks at it (`check`, a short run) and says what it said;
//   · Apply runs it on every bar (`apply`): it is then drawn on the chart and stands in the conversation like any
//     answer, to be saved, undone or changed again by asking. Nothing is saved here and no model is called.
//
// ⛔ THE DRAFT IS THE DOCK'S (`draft` / `onDraft`), so moving to Chat and back does not lose what was typed.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import CopyCode from '../CopyCode'
import { saveFile, COULD_NOT_SAVE } from '../../../../lib/saveFile'
import ScriptReference from './ScriptReference'
import ScriptInspect from './ScriptInspect'
import ScriptExamples from './ScriptExamples'
import { declareData, declareUse } from '../editor/jsReference'
import { readError } from '../authoring/handEdit'
import { unknownCallHint, nextStepHint } from '../editor/jsErrorHint'
import { unknownFieldNotes } from '../editor/jsUnknownFields'
import { DISCARD_EDITS } from './studioWords'
import { CODE_WORDS, JS_CHECK_MS, fileNameOf, isNotDrawnNote } from './scriptCodeWords'
import { useScriptReadNotes } from './useScriptReadNotes'
import styles from './IndicatorStudio.module.css'

const notesOf = (r) => (r && Array.isArray(r.notes) ? r.notes.filter((n) => typeof n === 'string' && n) : [])
const cannotRun = (message) => `The chart cannot run this: ${message}`
/** A refusal as the status line holds it: the sandbox's words, the line, and the call it could not make when that is why. */
const refused = (text, error) => { const read = readError(error); return { state: 'invalid', text, ...read, hint: unknownCallHint(read, text) || nextStepHint(read, text) } }
/** An apply the dock did not run (a turn in flight, the conversation moved on): its own words, not the sandbox's. */
const notRun = (text, error) => ({ state: 'invalid', text, message: String(error || ''), line: null, hint: '', plain: true })

/** What a failed chunk load resolves to: no editor, so the textarea stays the box. Never a reload (a draft is open). */
const TEXTAREA_FALLBACK = null
function loadCodeEditor() {
  return import('../editor/CodeEditor').then((m) => m.default).catch(() => TEXTAREA_FALLBACK)
}

/** The program as a file, through the app's one download door (`lib/saveFile`: the share sheet in the iOS app). */
async function download(name, text) {
  try { await saveFile(new Blob([text], { type: 'text/javascript' }), fileNameOf(name)); return null } catch (e) { return String((e && e.message) || COULD_NOT_SAVE) }
}

/** What pressing a reference row also lists in the program's declaration: a UCT data read in `data: [ ]`, a saved
 *  indicator in `uses` (a read not listed there is refused at run). `{at, insert}`, or null when nothing is to add. */
function listedBy(row, source) {
  if (!row) return null
  if (row.declare) return declareData(source, row.declare)
  if (row.use) return declareUse(source, row.use)
  return null
}

export default function ScriptCodeView({ source, name = '', runs = true, check, apply, busy = false, draft = null, onDraft,
  onShowChat = null, loadEditor = loadCodeEditor, look = null, readNotes = null, tf = 'D', loadSaved = undefined }) {
  const text = typeof draft === 'string' ? draft : source
  const edited = text !== source
  const [Editor, setEditor] = useState(null)
  useEffect(() => {
    let live = true
    Promise.resolve(loadEditor()).then((E) => { if (live && E) setEditor(() => E) })
    return () => { live = false }
  }, [loadEditor])

  // what the sandbox last said, and of which text: {state: 'valid' | 'invalid' | 'applying' | 'applied', text, ...}.
  // ⛔ It is READ against the text as it stands now (`shown`), so an answer about other text is never shown.
  const [seen, setSeen] = useState(null)
  const turn = useRef(0)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  useEffect(() => {
    if (!edited) return undefined
    const mine = ++turn.current
    const id = setTimeout(async () => {
      let r
      try { r = await check(text) } catch (e) { r = { ok: false, error: String((e && e.message) || e) } }
      if (!alive.current || turn.current !== mine) return
      setSeen(r && r.ok ? { state: 'valid', text, notes: notesOf(r) } : refused(text, r && r.error))
    }, JS_CHECK_MS)
    return () => clearTimeout(id)
  }, [text, edited, check])

  // ⭐ (2026-12-28) WHAT THE CHART COULD NOT HAND THE PROGRAM IT DRAWS (a read with no data, and the server's reason): said
  // under the status while the text IS the program on the chart, so an empty pane is explained without opening anything.
  // The asking is `useScriptReadNotes` (the Chat's card says the same).
  const unreadNotes = useScriptReadNotes(readNotes, source, !edited)

  const said = seen && seen.text === text ? seen : null
  // unedited: only "applied" is still worth saying; edited: what was said of this text, else it is being looked at
  const shown = !edited ? (said && said.state === 'applied' ? said : null)
    : (said && said.state !== 'applied' ? said : { state: 'checking', text })
  const applying = !!(shown && shown.state === 'applying')
  const applyNow = useCallback(async () => {
    if (!edited || busy || applying) return
    const mine = ++turn.current
    setSeen({ state: 'applying', text })
    let r
    try { r = await apply(text) } catch (e) { r = { ok: false, error: String((e && e.message) || e) } }
    if (!alive.current || turn.current !== mine) return
    if (r && r.ok) { setSeen({ state: 'applied', text, notes: notesOf(r) }); onDraft(null) } else setSeen(r && r.notRun ? notRun(text, r.error) : refused(text, r && r.error))
  }, [edited, busy, applying, apply, text, onDraft])

  const type = useCallback((next) => onDraft(next === source ? null : next), [onDraft, source])
  // (2026-12-30) an example program goes in as an edit still to apply, with the editor brought back into view above the list
  const root = useRef(null)
  const openExample = useCallback((program) => {
    type(program)
    if (root.current && typeof root.current.scrollIntoView === 'function') root.current.scrollIntoView({ block: 'start' })
  }, [type])
  const [saveProblem, setSaveProblem] = useState(null)
  // ⭐ the reference's rows go in AT THE CURSOR (over a selection), in whichever box is mounted
  const editorRef = useRef(null)
  const areaRef = useRef(null)
  // ⭐ ...and a UCT data read is also LISTED in the program's `data: [ ]` (a read not listed there is refused at run)
  const insert = useCallback((piece, row = null) => {
    const view = editorRef.current && typeof editorRef.current.view === 'function' ? editorRef.current.view() : null
    if (view) {
      const sel = view.state.selection.main
      const listed = listedBy(row, view.state.doc.toString())
      // (one transaction; the list is left alone when the cursor stands inside it, where two changes would collide)
      const also = listed && (listed.at < sel.from || listed.at > sel.to) ? [{ from: listed.at, insert: listed.insert }] : []
      view.dispatch({ changes: [{ from: sel.from, to: sel.to, insert: piece }, ...also],
        selection: { anchor: sel.from + piece.length + (also.length && listed.at < sel.from ? listed.insert.length : 0) } })
      view.focus()
      return
    }
    const area = areaRef.current
    const from = area && Number.isInteger(area.selectionStart) ? area.selectionStart : text.length
    const to = area && Number.isInteger(area.selectionEnd) ? area.selectionEnd : from
    const listed = listedBy(row, text)
    const also = listed && (listed.at < from || listed.at > to) ? listed : null
    // the later position first, so the earlier one is still where it was
    let next = text
    const edits = [{ at: from, cut: to - from, put: piece }, ...(also ? [{ at: also.at, cut: 0, put: also.insert }] : [])].sort((a, b) => b.at - a.at)
    for (const e of edits) next = next.slice(0, e.at) + e.put + next.slice(e.at + e.cut)
    type(next)
    const caret = from + piece.length + (also && also.at < from ? also.insert.length : 0)
    if (area) setTimeout(() => { try { area.focus(); area.setSelectionRange(caret, caret) } catch { /* the box left */ } }, 0)
  }, [text, type])
  // (2026-12-29) a field nothing holds (`bar.prevClose`) is no error, only always empty: said beside what the run noted,
  // once the typing has paused, and of the program on the chart too
  const fieldNotes = useMemo(() => unknownFieldNotes(text), [text])
  const checkThese = [...new Set([...((shown && shown.notes) || []), ...(!shown || shown.state !== 'checking' ? fieldNotes : [])])]
  // (2026-12-29) the chart ran this very program and drew nothing (its reason is the note below): never "drawn"
  const notDrawn = unreadNotes.some(isNotDrawnNote)
  const status = !shown ? (runs && notDrawn ? { state: 'invalid', text: CODE_WORDS.sameNotDrawn }
    : { state: runs ? 'valid' : 'invalid', text: runs ? CODE_WORDS.same : CODE_WORDS.broken })
    : shown.state === 'invalid' && shown.plain ? { state: 'invalid', text: shown.message }
    : shown.state === 'invalid' ? { state: 'invalid', text: shown.hint ? `${cannotRun(shown.message)}. ${shown.hint}` : cannotRun(shown.message) }
      : shown.state === 'applied' && notDrawn ? { state: 'invalid', text: CODE_WORDS.appliedNotDrawn }
      : shown.state === 'valid' || shown.state === 'applied' ? { state: 'valid', text: CODE_WORDS[shown.state] }
        : { state: 'checking', text: CODE_WORDS[shown.state] }
  // the line the run stopped on, marked in the editor while the text is still the text it was said of
  const lineMarks = useMemo(() => (edited && said && said.state === 'invalid' && Number.isInteger(said.line)
    ? { source: said.text, marks: [{ line: said.line, severity: 'error', message: said.hint || said.message }] } : null), [said, edited])

  return (
    <div ref={root} className={styles.codeView} data-testid="create-indicator-js-code-view" data-edited={edited ? 'true' : 'false'}>
      <div className={styles.cardActions}>
        <button type="button" className={styles.gold} data-testid="create-indicator-js-apply"
          disabled={busy || applying || !edited} onClick={applyNow}>Apply</button>
        <button type="button" className={styles.ghost} data-testid="create-indicator-js-revert"
          disabled={applying || !edited} onClick={() => onDraft(null)}>{DISCARD_EDITS}</button>
        <CopyCode text={text} className={styles.ghost} testId="create-indicator-js-copy" />
        <button type="button" className={styles.ghost} data-testid="create-indicator-js-download"
          onClick={async () => setSaveProblem(await download(name, text))}>Download .js</button>
      </div>
      <p id="studio-js-code-status" className={styles.codeStatus} data-state={status.state} role="status" aria-live="polite"
        data-testid="create-indicator-js-status">
        <span className={styles.codeDot} aria-hidden="true" />
        <span>{status.text}{shown && shown.state === 'applied' && onShowChat && (
          <> <button type="button" className={styles.linkBtn} data-testid="create-indicator-js-show-chat" onClick={onShowChat}>Go to Chat</button></>
        )}</span>
      </p>
      {saveProblem && <p className={styles.replyNote} role="alert" data-testid="create-indicator-js-download-problem">{saveProblem}</p>}
      {checkThese.length > 0 && (
        <ul className={styles.codeNotes} data-testid="create-indicator-js-notes" aria-label="Check these">
          {checkThese.map((n) => <li key={n}>{n}</li>)}
        </ul>
      )}
      {unreadNotes.length > 0 && (
        <ul className={styles.codeNotes} role="status" data-testid="create-indicator-js-read-notes" aria-label="What this chart could not give the program">
          {unreadNotes.map((n) => <li key={n}>{n}</li>)}
        </ul>
      )}
      {Editor ? (
        <Editor ref={editorRef} value={text} onChange={type} dialect="js" lineMarks={lineMarks} onApply={applyNow}
          ariaLabel="The program of this indicator, in JavaScript" testId="create-indicator-js-editor" />
      ) : (
        <textarea ref={areaRef} className={`${styles.codeInput} ${styles.jsCodeInput}`} value={text} spellCheck={false} wrap="off"
          rows={Math.min(28, Math.max(12, text.split('\n').length + 1))}
          aria-label="The program of this indicator, in JavaScript" aria-describedby="studio-js-code-status"
          data-testid="create-indicator-js-code"
          onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); applyNow() } }} />
      )}
      <p className={styles.replyNote}>{CODE_WORDS.hint}</p>
      {typeof look === 'function' && <ScriptInspect text={text} look={look} tf={tf} />}
      <ScriptExamples edited={edited} onOpen={openExample} />
      <ScriptReference onInsert={insert} loadSaved={loadSaved} />
    </div>
  )
}
