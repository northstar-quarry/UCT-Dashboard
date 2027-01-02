/**
 * Notebook widget — an in-charts window onto the user's Journal 2.0 Notebook, so
 * they can read AND edit their notes (and start new ones in existing folders) while
 * other widgets are up. Opening a note fetches the FULL note (the list endpoint
 * returns summaries with no body) and mounts the same TipTap editor the Notebook
 * uses, with autosave — so typing here writes straight to the real note. If the
 * editor can't mount, it degrades to a read-only render + an "Open in Journal" link.
 *
 * The list view mirrors the Journal notebook's NESTED folder tree (folders inside
 * folders, notes as leaf rows) rather than a flat dropdown, so a deep structure like
 * "Model Books By Year › 1700's › <notes>" shows the same way it does in the Journal.
 *
 * Appearance (canvas + text color) is a per-widget ⚙ blob like the other widgets;
 * the selected folder + open note persist per-widget via opts, and the widget
 * follows the app theme until customized.
 */
import { useDockedSettingsState } from '../density/widgetDock'
import { Component, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import usePreferences from '../../../hooks/usePreferences'
// (2026-12-02) a keyed reader (hooks/usePreferences `keys`): this renders again only when one of these changes, not on
// every save of any preference (the board saves its layout and linked tickers while the member works)
const PREF_KEYS = ['theme']
import usePlacedTheme from '../../../hooks/usePlacedTheme'
import { menuThemeVars } from '../../../utils/dividerColor'
import UIcon from '../../../components/ui/UIcon'
import useKeepOnScreen from '../../../hooks/useKeepOnScreen'
import NewsSettingsPanel from './NewsSettingsPanel'
import useJ2Notes, { useJ2Note } from '../../journal-2-0/hooks/useJ2Notes'
import useJ2NoteFolders from '../../journal-2-0/hooks/useJ2NoteFolders'
import { buildFolderTree } from '../../journal-2-0/components/notebook/FolderSidebar'
import { buildExtensions } from '../../journal-2-0/lib/tiptap'
import {
  noteContentGuardOptions, isUnreadable, replaceDocument, useUnreadableNote,
} from '../../journal-2-0/lib/noteContentGuard'
import { noteIsLocked } from '../../journal-2-0/lib/lockedNote'
import { declaredNotebookSchema } from '../../journal-2-0/lib/notebookSchema'
import { conflictedCopyTitle } from '../../journal-2-0/lib/offline/noteCopy'
import UnreadableNoteNotice from '../../journal-2-0/lib/UnreadableNoteNotice'
import LoadFailed from '../../journal-2-0/components/LoadFailed'
import {
  mergeNotebookWidgetSettings, notebookWidgetStyleVars, notebookDefaultsForTheme,
} from './notebookWidgetSettings'
import { FooterShotButton } from '../share/WidgetShotButton'
import styles from './NotebookWidget.module.css'
import { useWidgetDoor } from '../widgetDoors'
import { createPortal } from 'react-dom'
import { useUctHeaderSlotAlways, useUctControlsSlot, useUctRowIsSub } from '../uctHeaderSlot'
// LOCAL PREVIEW fakes (dev only, only while the local account has no notes) — remove before shipping.

const AUTOSAVE_MS = 800
const AGAIN_MS = 10_000      // a save that did not get through is tried again
const EMPTY_BODY = { type: 'doc', content: [] }
/** What the Notebook's own page says (CHANGED_ELSEWHERE_MESSAGE there; NotebookWidget.save.test.jsx holds the two together). */
const CHANGED_ELSEWHERE = 'This note was changed somewhere else. Your version is kept as a separate note, marked “(conflicted copy)”.'

const sameWords = (a, b) => (a.title || '').trim() === (b.title || '').trim()   // the server trims a title
  && JSON.stringify(a.bodyJson || EMPTY_BODY) === JSON.stringify(b.bodyJson || EMPTY_BODY)

const newerOf = (a, b) => (b.updatedAt > a.updatedAt ? b : a)

async function askNotes(path, init) {
  const res = await fetch(`/api/j2/notes${path}`, { credentials: 'include', ...init })
  if (!res.ok) throw Object.assign(new Error(`${res.status}`), { status: res.status })
  return res.json()
}

/** The server can have made a copy and only its answer got lost. */
async function copyIsThere(copy) {
  const { notes = [] } = await askNotes('?sort=created&limit=10')
  for (const { id, title } of notes) if (title === copy.title && sameWords((await askNotes(`/${id}`)).note, copy)) return true
  return false
}

/** No Undo leads back over this moment: after a newer version was taken in, it would put the old text over the newest words. */
function forgetSteps(editor) {
  const steps = editor.state.plugins.find((plugin) => plugin.key === 'history$')
  if (steps) editor.view.dispatch(editor.state.tr.setMeta(steps, { historyState: steps.spec.state.init() }))
}

function fmtWhen(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

// If the TipTap editor throws while mounting (missing provider, bad node), fall back
// to a read-only render + the Journal deep-link instead of crashing the widget.
class EditorBoundary extends Component {
  constructor(props) { super(props); this.state = { failed: false } }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? this.props.fallback : this.props.children }
}

// Fetches the FULL note (the list gives summaries with no body), then mounts the
// live editor once it's loaded (so the title/body init synchronously — no state-sync
// effect). Keyed on noteId by the caller, so switching notes remounts cleanly.
function NoteEditor({ noteId, journalUrl, onBack, board = false, meta = null }) {
  const { note, error, isLoading, update, refresh } = useJ2Note(noteId)
  const [again, setAgain] = useState(false)      // "Try again" says "Trying…" itself, and keeps the keyboard
  // (2027-01-02) One read that failed left "Loading…" standing for good: nothing asks again by itself (shouldRetryOnError is off). And what failed on
  // an earlier visit is no answer while the note is being read anew.
  if (!note) return !error || (isLoading && !again) ? <div className={styles.empty}>Loading…</div> : (
    <div className={styles.notRead}>
      <LoadFailed what="this note" error={error} onRetry={() => { setAgain(true); return refresh() }} />
      {!board && <button type="button" className={styles.footBack} onClick={onBack}>‹ Notes</button>}
    </div>
  )
  return <NoteEditorInner note={note} update={update} refresh={refresh} journalUrl={journalUrl} onBack={onBack} board={board} meta={meta} />
}

// The live, editable note — the Notebook's TipTap editor + autosave of title + body.
// `board` (the /charts UCT frame): the title in the display face with the note's folder
// path + last edit under it, and the footer as ‹ Notes · Saved · / Insert · Open in Journal.
//
// (2027-01-02) Every save names the version of the note it came from. Before, this editor sent its whole copy however old it
// was, and words written since in the Notebook or on the Calendar's day were gone. Now the server refuses an old copy: when only
// the folder or a tag had changed it is sent again, else the member's version becomes a note of its own and the newest is shown.
// And with nothing unsaved here, a newer version is taken in as soon as it is there.
function NoteEditorInner({ note, update, refresh, journalUrl, onBack, board = false, meta = null }) {
  const [title, setTitle] = useState(note.title || '')
  const [status, setStatus] = useState('')   // '' | 'saving' | 'saved' | 'failed'
  const [changedElsewhere, setChangedElsewhere] = useState(false)
  const titleRef = useRef(note.title || '')
  const saveTimer = useRef(null)
  const scheduleRef = useRef(() => {})
  const commitRef = useRef(async () => {})
  const takeInRef = useRef(() => {})
  const baseRef = useRef(note)               // the version the words on screen came from
  const edits = useRef({ made: 0, saved: 0 })
  const asked = useRef(null)                 // the newest words a save was asked for: an editor that is closed can be read no more
  const copies = useRef([])                  // the copies that were asked for
  const queue = useRef(Promise.resolve())    // one save at a time: two at once would name the same version, and the second be refused
  const unanswered = useRef([])              // what was sent and got no answer: the server may have it all the same
  const [copying, setCopying] = useState(false)   // the copy is being made: neither the title nor the text takes a letter

  const editor = useEditor({
    extensions: buildExtensions(),
    // ⛔ S1/H14: content this bundle cannot read LOCKS the editor instead of
    // opening it empty: saved over the note, an empty stand-in would blank it.
    ...noteContentGuardOptions(),
    content: note.bodyJson || EMPTY_BODY,
    onUpdate: () => scheduleRef.current(),
  }, [])
  const unreadable = useUnreadableNote(editor)
  // ⛔ (2027-01-02) The member's own lock. The server takes the words all the same and leaves it to the editor (lib/lockedNote.js), and this one
  // did not look: a locked note could be written in from the board. A save that was refused can know of the lock before the page does.
  const [readBySave, setReadBySave] = useState(note)
  const locked = noteIsLocked(newerOf(note, readBySave))
  const noteNow = useRef(note)
  useEffect(() => { noteNow.current = note }, [note])
  // While a copy is being made the text stays closed, also when the note is unlocked meanwhile: a letter typed then would be in no note.
  useEffect(() => { if (editor && !copying && !isUnreadable(editor)) editor.setEditable(!locked, false) }, [editor, locked, copying])

  // Ref-latched (updated in an effect, not during render) so the frozen onUpdate
  // closure + the setTimeout always run against the LATEST editor/update.
  useEffect(() => {
    scheduleRef.current = () => {
      if (isUnreadable(editor)) return        // S1: a locked note saves nothing
      edits.current.made += 1
      setStatus('saving')
      later(AUTOSAVE_MS)
    }
    const later = (ms) => {
      if (saveTimer.current) clearTimeout(saveTimer.current)
      saveTimer.current = setTimeout(() => commitRef.current(), ms)
    }
    takeInRef.current = (newest) => {
      baseRef.current = newest
      titleRef.current = newest.title || ''
      setTitle(titleRef.current)
      const at = editor.state.selection.from
      if (!replaceDocument(editor, newest.bodyJson || EMPTY_BODY, { emitUpdate: false })) return
      forgetSteps(editor)
      if (editor.isFocused) editor.commands.setTextSelection(Math.min(at, editor.state.doc.content.size))
    }
    commitRef.current = (leaving = false) => {
      if (saveTimer.current) clearTimeout(saveTimer.current)
      saveTimer.current = null
      if (!editor || isUnreadable(editor)) return queue.current
      // Read now: an editor that is being closed is empty by the time its turn comes, and of a closed one there is what was asked for last.
      const mine = (editor.isDestroyed && asked.current) || { title: titleRef.current, bodyJson: editor.getJSON() }
      asked.current = mine
      const upTo = edits.current.made
      const send = async () => {
        try {
          baseRef.current = (await update({ ...mine, baseUpdatedAt: baseRef.current.updatedAt }, { leaving })) || baseRef.current
          unanswered.current = []
        } catch (e) {
          if (!e?.status || e.status >= 500) unanswered.current = [...unanswered.current.filter((v) => !sameWords(v, mine)), mine].slice(-20)
          throw e
        }
      }
      // `more`: how often it is sent again on top of a note that has the same words. It can be changed once more meanwhile (its folder, a tag), and
      // a page that is older than the note's form is refused every time: then the words become a copy too.
      const changed = async (more = 3) => {
        const { note: newest } = await askNotes(`/${note.id}`)
        setReadBySave(newest)
        if (sameWords(newest, mine)) { baseRef.current = newest; return }
        if (more && [baseRef.current, ...unanswered.current].some((v) => sameWords(newest, v))) {
          baseRef.current = newest
          try { await send() } catch (e) { if (e?.status !== 409) throw e; await changed(more - 1) }
          return
        }
        // No letter may fall between the copy and the newest version.
        const open = !editor.isDestroyed      // closed by a lock too: the letters typed just before it stand only here
        if (open) { editor.setEditable(false, false); setCopying(true) }
        try {
          const last = open ? { title: titleRef.current, bodyJson: editor.getJSON() } : asked.current
          const own = !sameWords(last, baseRef.current)   // a letter that was typed and taken back leaves nothing to keep
          const copy = { ...last, title: conflictedCopyTitle(last.title), folderId: newest.folderId || null }
          if (own && (!copies.current.some((c) => sameWords(c, copy)) || !await copyIsThere(copy))) {
            copies.current.push(copy)
            await askNotes('', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(copy) })
          }
          if (saveTimer.current) clearTimeout(saveTimer.current)
          saveTimer.current = null
          edits.current.saved = edits.current.made
          if (open) takeInRef.current(newest)
          if (own) setChangedElsewhere(true)
          refresh?.()
        } finally {
          if (open) setCopying(false)
          if (open && !isUnreadable(editor)) editor.setEditable(!noteIsLocked(newerOf(noteNow.current, newest)), false)
        }
      }
      queue.current = queue.current.then(async () => {
        if (edits.current.saved >= upTo) return           // kept as a copy meanwhile
        try {
          try { await send() } catch (e) { if (e?.status !== 409) throw e; await changed() }
          edits.current.saved = Math.max(edits.current.saved, upTo)
          if (edits.current.saved === edits.current.made) setStatus('saved')
        } catch (e) {
          setStatus('failed')
          // The line is down, or the server restarts: also when the note was closed meanwhile. A note that is gone or too long stays refused.
          if ((!e?.status || e.status >= 500) && !saveTimer.current) later(AGAIN_MS)
        }
      })
      return queue.current
    }
  })

  const onTitle = (v) => { setTitle(v); titleRef.current = v; scheduleRef.current() }

  // A newer version, and nothing unsaved here: show it.
  const unsaved = () => edits.current.saved < edits.current.made
  useEffect(() => {
    if (!editor || unsaved() || !(note.updatedAt > baseRef.current.updatedAt)) return
    if (sameWords(note, baseRef.current)) baseRef.current = note
    else takeInRef.current(note)
  }, [note, editor, copying])
  useEffect(() => {
    const look = () => { if (document.visibilityState !== 'hidden' && !unsaved()) refresh?.() }
    // ⛔ (2027-01-02) The page is put away, perhaps for good: what waits for its save goes now. Closing the tab within 0.8 seconds lost the last words.
    const away = (e) => { if (saveTimer.current && (e.type === 'pagehide' || document.visibilityState === 'hidden')) commitRef.current(true) }
    window.addEventListener('focus', look)
    window.addEventListener('pagehide', away)
    document.addEventListener('visibilitychange', look)
    document.addEventListener('visibilitychange', away)
    return () => {
      window.removeEventListener('focus', look)
      window.removeEventListener('pagehide', away)
      document.removeEventListener('visibilitychange', look)
      document.removeEventListener('visibilitychange', away)
    }
  })
  useEffect(() => { declaredNotebookSchema() }, [])   // a save names it, and the last one of a page cannot wait for it

  // What is not saved goes now, on unmount / note switch (this instance is per-note): also when a save is on its way, it may fail.
  useEffect(() => () => {
    if (saveTimer.current || unsaved()) commitRef.current()
  }, [])

  // ⛔ (2027-01-02) A press into the empty space under the text goes on at its end. The caret went where it had stood last, and in a note that was
  // just opened that is before the first letter. A selection that was drawn in the text and let go down there still has the keyboard: it stays.
  // The lists and windows of the text ("@", "/") hang on <body>, but React brings their presses here too: those are none of ours, and the caret at
  // the end would close the list. (What is gone from the page by now was pressed in the text or not, nobody can tell: it gets the keyboard, no more.)
  const goOn = (e) => {
    const here = e.currentTarget.contains(e.target)
    if (!editor || (!here && e.target.isConnected)) return
    const below = here && editor.isEditable && !editor.view.hasFocus() && e.clientY > editor.view.dom.getBoundingClientRect().bottom
    if (below) editor.view.dispatch(editor.state.tr)   // TipTap's TrailingNode: an empty line after a chart that stands last, or the next letter would replace the chart
    editor.chain().focus(below ? 'end' : null).run()
  }

  const says = status === 'saving' ? 'Saving…' : status === 'failed' ? 'Not saved' : locked ? 'Locked' : null
  const toUnlock = says === 'Locked' ? 'Unlock it in the Journal to write in it' : undefined

  const notice = changedElsewhere && (
    <div className={styles.changedElsewhere} role="status">
      <span>{CHANGED_ELSEWHERE}</span>
      <button type="button" className={board ? styles.uFootBtn : styles.footBack} onClick={() => setChangedElsewhere(false)}>OK</button>
    </div>
  )

  if (board) {
    return (
      <div className={styles.editorPane}>
        {unreadable && <UnreadableNoteNotice editor={editor} />}
        {notice}
        <div className={styles.editorScroll} onClick={goOn}>
          <input
            className={styles.uEdTitle}
            readOnly={unreadable || copying || locked}
            value={title}
            onChange={e => onTitle(e.target.value)}
            onClick={e => e.stopPropagation()}
            placeholder="Untitled note"
            aria-label="Note title"
          />
          {meta && <div className={styles.uEdMeta}>{meta}</div>}
          {editor
            ? <EditorContent editor={editor} className={styles.editorBody} />
            : <div className={styles.empty}>Loading…</div>}
        </div>
        <div className={styles.uFoot} data-chrome="footer">
          <button type="button" className={styles.uFootBtn} onClick={onBack}>
            <UIcon name="chevronLeft" size={12} gold={false} /> Notes
          </button>
          <span className={`${styles.uSaved}${!says && status === 'saved' ? ' ' + styles.uSavedOn : ''}`} title={toUnlock} aria-live="polite">
            {says ?? (status === 'saved' ? <><UIcon name="check" size={11} gold={false} /> Saved</> : '')}
          </span>
          <span className={styles.spacer} />
          {!unreadable && !locked && (
            <button type="button" className={styles.uFootBtn} title="Insert a block (same as typing /)"
              onClick={() => editor?.chain().focus().insertContent('/').run()}>/ Insert</button>
          )}
          <a className={styles.uFootBtn} href={journalUrl} target="_blank" rel="noreferrer">
            <UIcon name="popOut" size={11} gold={false} /> Open in Journal
          </a>
        </div>
      </div>
    )
  }

  return (
    <div className={styles.editorPane}>
      {unreadable && <UnreadableNoteNotice editor={editor} />}
      {notice}
      <input
        className={styles.editorTitle}
        readOnly={unreadable || copying || locked}
        value={title}
        onChange={e => onTitle(e.target.value)}
        placeholder="Untitled note"
        aria-label="Note title"
      />
      <div className={styles.editorScroll} onClick={goOn}>
        {editor
          ? <EditorContent editor={editor} className={styles.editorBody} />
          : <div className={styles.empty}>Loading…</div>}
      </div>
      <div className={styles.editorFoot}>
        <button type="button" className={styles.footBack} onClick={onBack}>‹ Notes</button>
        <span className={styles.saveStatus} title={toUnlock}>{says ?? (status === 'saved' ? 'Saved ✓' : '')}</span>
        <a className={styles.editLink} href={journalUrl} target="_blank" rel="noreferrer">
          <UIcon name="link" size={12} /> Open in Journal
        </a>
      </div>
    </div>
  )
}

// ── Nested folder tree (mirrors the Journal notebook's FolderSidebar) ──
function Chevron({ open }) {
  return (
    <svg className={`${styles.chevron}${open ? ' ' + styles.chevronOpen : ''}`} width="9" height="9" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
function FolderGlyph() {
  return (
    <svg className={styles.folderGlyph} width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 6.5a2 2 0 0 1 2-2h3.3l1.8 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
    </svg>
  )
}

function NoteLeaf({ note, depth, active, onOpen }) {
  return (
    <button
      type="button"
      className={`${styles.treeNote}${active ? ' ' + styles.treeRowActive : ''}`}
      style={{ paddingLeft: 8 + depth * 14 }}
      onClick={() => onOpen(note.id)}
      title={note.title?.trim() || 'Untitled note'}
    >
      <UIcon name="journal" size={11} gold={false} />
      <span className={styles.treeNoteTitle}>{note.title?.trim() || 'Untitled note'}</span>
    </button>
  )
}

function FolderNode({ node, depth, expanded, onToggle, selectedFolder, onSelectFolder, notesByFolder, openNoteId, onOpenNote }) {
  const folderNotes = notesByFolder.get(node.id) || []
  const isOpen = expanded.has(node.id)
  const hasChildren = node.children.length > 0 || folderNotes.length > 0
  return (
    <div className={styles.treeNodeWrap}>
      <div className={styles.treeFolderRow} style={{ paddingLeft: depth * 14 }}>
        {hasChildren ? (
          <button type="button" className={styles.treeChevBtn} onClick={() => onToggle(node.id)} aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${node.name}`} aria-expanded={isOpen}>
            <Chevron open={isOpen} />
          </button>
        ) : <span className={styles.treeChevSpacer} aria-hidden="true" />}
        <button
          type="button"
          className={`${styles.treeFolder}${selectedFolder === node.id ? ' ' + styles.treeRowActive : ''}`}
          onClick={() => { onSelectFolder(node.id); onToggle(node.id) }}
        >
          <FolderGlyph />
          <span className={styles.treeFolderName}>{node.name}</span>
          {folderNotes.length > 0 && <span className={styles.treeCount}>{folderNotes.length}</span>}
        </button>
      </div>
      {isOpen && hasChildren && (
        <div>
          {node.children.map(child => (
            <FolderNode
              key={child.id}
              node={child}
              depth={depth + 1}
              expanded={expanded}
              onToggle={onToggle}
              selectedFolder={selectedFolder}
              onSelectFolder={onSelectFolder}
              notesByFolder={notesByFolder}
              openNoteId={openNoteId}
              onOpenNote={onOpenNote}
            />
          ))}
          {folderNotes.map(n => (
            <NoteLeaf key={n.id} note={n} depth={depth + 1} active={openNoteId === n.id} onOpen={onOpenNote} />
          ))}
        </div>
      )}
    </div>
  )
}

// ── Board (UCT frame) tree: the Watchlist library-rail look — 30px rows, the selected
// folder (where New puts a note) in the grey highlight with the gold rail, counts that
// include sub-folders, and each note's last edit on the right. Same data + handlers. ──
function fmtShort(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(now) - day(d)) / 86400000)
  if (diff === 0) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  if (diff === 1) return 'Yesterday'
  return d.toLocaleDateString(undefined, d.getFullYear() === now.getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })
}
function UFolderRow({ id, name, depth, open, canOpen, on, count, onClick }) {
  return (
    <button type="button" data-chrome-row="" className={`${styles.uRow} ${styles.uFolder}${on ? ' ' + styles.uRowOn : ''}`}
      style={{ paddingLeft: 6 + depth * 14 }} onClick={onClick} aria-expanded={canOpen ? open : undefined}
      data-folder-id={id}>
      <span className={styles.uChev} aria-hidden="true">{canOpen && <Chevron open={open} />}</span>
      <FolderGlyph />
      <span className={styles.uName}>{name}</span>
      {on && <span className={styles.uTarget}>New notes go here</span>}
      {count > 0 && <span className={styles.uCount}>{count}</span>}
    </button>
  )
}
function UNoteRow({ note, depth, onOpen }) {
  const t = note.title?.trim() || 'Untitled note'
  return (
    <button type="button" data-chrome-row="" className={`${styles.uRow} ${styles.uNote}`} style={{ paddingLeft: 22 + depth * 14 }}
      onClick={() => onOpen(note.id)} title={t}>
      <UIcon name="document" size={12} gold={false} />
      <span className={styles.uName}>{t}</span>
      <span className={styles.uWhen}>{fmtShort(note.updatedAt || note.createdAt)}</span>
    </button>
  )
}
function UFolderNode({ node, depth, expanded, onToggle, selectedFolder, onSelectFolder, notesByFolder, deepCount, onOpenNote }) {
  const folderNotes = notesByFolder.get(node.id) || []
  const isOpen = expanded.has(node.id)
  const canOpen = node.children.length > 0 || folderNotes.length > 0
  return (
    <>
      <UFolderRow id={node.id} name={node.name} depth={depth} open={isOpen} canOpen={canOpen}
        on={selectedFolder === node.id} count={deepCount.get(node.id) || 0}
        onClick={() => { onSelectFolder(node.id); onToggle(node.id) }} />
      {isOpen && node.children.map(child => (
        <UFolderNode key={child.id} node={child} depth={depth + 1} expanded={expanded} onToggle={onToggle}
          selectedFolder={selectedFolder} onSelectFolder={onSelectFolder} notesByFolder={notesByFolder}
          deepCount={deepCount} onOpenNote={onOpenNote} />
      ))}
      {isOpen && folderNotes.map(n => <UNoteRow key={n.id} note={n} depth={depth + 1} onOpen={onOpenNote} />)}
    </>
  )
}
// The search term marked in a title / snippet (plain text in, React out — no HTML).
function Marked({ text, q }) {
  const s = String(text || '')
  const term = q.trim()
  if (!term) return s
  const parts = s.split(new RegExp(`(${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'ig'))
  return parts.map((p, i) => (i % 2 ? <mark key={i} className={styles.uMark}>{p}</mark> : p))
}

export default function NotebookWidget({ opts, onOptsChange }) {   // `color` unused — not symbol-scoped
  // ── Appearance settings (⚙), theme-adaptive like the other widgets ──
  const { prefs } = usePreferences(true, { keys: PREF_KEYS })
  const placedTheme = usePlacedTheme()
  const settings = useMemo(
    () => mergeNotebookWidgetSettings(opts?.settings ?? notebookDefaultsForTheme(placedTheme)),
    [opts?.settings, prefs.theme],
  )
  const [settingsOpen, setSettingsOpen] = useDockedSettingsState()   // Widget Settings window (density/widgetDock)
  const settingsBtnRef = useRef(null)
  const rootRef = useRef(null)
  const patchSettings = useCallback(
    (patch) => onOptsChange?.({ ...(opts || {}), settings: { ...settings, ...patch } }),
    [opts, settings, onOptsChange],
  )
  const resetSettings = useCallback(() => onOptsChange?.({ ...(opts || {}), settings: null }), [opts, onOptsChange])
  const rootStyle = useMemo(() => notebookWidgetStyleVars(settings), [settings])
  const menuVars = useMemo(() => {
    const canvas = settings.bgMode === 'gradient' ? (settings.bgGradient?.top || settings.bg) : settings.bg
    return menuThemeVars(canvas) || {}
  }, [settings])

  // ── Per-widget navigation state (persisted via opts) ──
  // folderId = which folder is the "new note" target + highlighted (or '__unfiled__').
  const folderId = opts?.folderId || ''
  const openNoteId = opts?.noteId || null
  const setFolder = useCallback(
    (fid) => onOptsChange?.({ ...(opts || {}), folderId: fid || undefined }),
    [opts, onOptsChange],
  )
  const openNote = useCallback(
    (id) => onOptsChange?.({ ...(opts || {}), noteId: id || undefined }),
    [opts, onOptsChange],
  )

  const { folders } = useJ2NoteFolders()
  const [q, setQ] = useState('')
  // Fetch the WHOLE note set (no folder filter) so the tree can nest every note
  // under its folder. Server-side search still narrows when a query is typed.
  // Owner 11-15: the WHOLE note set, not the server's default first 100 — the tree nests every
  // note, so pages of 500 (the server's cap) are pulled until there are no more; the footer
  // counts the server's true total.
  const { notes, refresh, total: notesTotal, hasMore: notesHasMore, loadMore: loadMoreNotes, isLoadingMore: notesLoadingMore, loadMoreError: notesLoadError } =
    useJ2Notes({ q: q.trim() || undefined, sort: 'updated', limit: 500 })
  useEffect(() => {
    if (notesHasMore && !notesLoadingMore && !notesLoadError) loadMoreNotes?.()
  }, [notesHasMore, notesLoadingMore, notesLoadError, loadMoreNotes])
  const noteCount = Number.isFinite(notesTotal) ? notesTotal : notes.length
  // UCT frame (/charts board): the title row and the window-control group to draw into.
  const uctRow = useUctHeaderSlotAlways('notebook')
  const uctCtrls = useUctControlsSlot()
  const uctRowIsSub = useUctRowIsSub()   // a tabbed slot: the tab says "Notebook"
  const onBoard = !!uctRow && !!uctCtrls
  const openNoteRow = useMemo(() => notes.find(n => n.id === openNoteId) || null, [notes, openNoteId])
  // C3-201 (pl-exec round 5): the notes this widget lists, as its own rows open them (openNote → opts.noteId), for the Agent
  // C3-202 (round 6): the notes as the widget lists them, and its New control (newNote, below) for a create
  useWidgetDoor(() => ({
    options: () => ({ note: notes.map(n => ({ value: n.id, label: n.title?.trim() || 'Untitled note' })) }),
    read: () => ({ notes: notes.map(n => ({ id: n.id, name: n.title?.trim() || 'Untitled note' })) }),
    // ONE operation, as its own New control (AUDIT S1-A: never a reconcile of the list it is handed)
    write: (key, v) => { if (key === 'notes' && v && v.op === 'create') newNoteRef.current?.() },
  }))

  const tree = useMemo(() => buildFolderTree(folders), [folders])
  const notesByFolder = useMemo(() => {
    const m = new Map()
    for (const n of notes) {
      if (!n.folderId) continue
      if (!m.has(n.folderId)) m.set(n.folderId, [])
      m.get(n.folderId).push(n)
    }
    for (const list of m.values()) list.sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')))
    return m
  }, [notes])
  const unfiledNotes = useMemo(() => notes.filter(n => !n.folderId), [notes])
  // Board: a folder's count includes its sub-folders' notes; and a folder's path (root → it).
  const deepCount = useMemo(() => {
    const m = new Map()
    const walk = (node) => {
      let c = (notesByFolder.get(node.id) || []).length
      for (const ch of node.children) c += walk(ch)
      m.set(node.id, c)
      return c
    }
    tree.forEach(walk)
    return m
  }, [tree, notesByFolder])
  const folderPath = useCallback((fid) => {
    const byId = new Map(folders.map(f => [f.id, f]))
    const out = []
    let f = fid ? byId.get(fid) : null
    while (f && out.length < 20) { out.unshift(f); f = f.parentId != null ? byId.get(f.parentId) : null }
    return out
  }, [folders])

  // Folder expand/collapse (local; the widget re-mounts rarely).
  const [expanded, setExpanded] = useState(() => new Set())
  const toggleExpanded = useCallback((id) => {
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }, [])

  // ── New blank note → open it straight in the editor (in the selected folder) ──
  const [creating, setCreating] = useState(false)
  const newNoteRef = useRef(null)
  // `target` (board New menu): a folder id, or '__unfiled__'; anything else (a click event,
  // the Agent's call) uses the selected folder as before.
  const newNote = async (target) => {
    if (creating) return
    setCreating(true)
    try {
      const f = typeof target === 'string' ? target : folderId
      const fid = f && f !== '__unfiled__' ? f : null
      const res = await fetch('/api/j2/notes', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(fid ? { folderId: fid } : {}),
      })
      if (!res.ok) throw new Error(`${res.status}`)
      const body = await res.json()
      await refresh()
      if (body?.note?.id) openNote(body.note.id)
    } catch (e) {
      alert(`Could not create note: ${e.message || e}`)
    } finally {
      setCreating(false)
    }
  }

  newNoteRef.current = newNote
  const journalUrl = openNoteId ? `/journal/notebook?note=${encodeURIComponent(openNoteId)}` : '/journal/notebook'

  // Board New menu (New → in the selected folder, or pick another).
  const [newMenuOpen, setNewMenuOpen] = useState(false)
  const newMenuRef = useRef(null)
  const newMenuPopRef = useRef(null)
  useKeepOnScreen(newMenuPopRef, newMenuOpen, newMenuRef)
  useEffect(() => {
    if (!newMenuOpen) return undefined
    const onDown = (e) => { if (!newMenuRef.current?.contains(e.target)) setNewMenuOpen(false) }
    const onKey = (e) => { if (e.key === 'Escape') setNewMenuOpen(false) }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('pointerdown', onDown, true); document.removeEventListener('keydown', onKey) }
  }, [newMenuOpen])

  if (onBoard) {
    const folderName = (fid) => (!fid || fid === '__unfiled__' ? 'Unfiled' : (folders.find(f => f.id === fid)?.name || 'Unfiled'))
    const targetName = folderName(folderId)
    const openPath = openNoteRow ? folderPath(openNoteRow.folderId) : []
    const goFolder = (fid) => {
      setExpanded(prev => { const next = new Set(prev); folderPath(fid).forEach(f => next.add(f.id)); return next })
      onOptsChange?.({ ...(opts || {}), folderId: fid, noteId: undefined })
    }
    const gearBtn = (
      <button
        ref={settingsBtnRef}
        type="button"
        className={`${styles.uIc}${settingsOpen ? ' ' + styles.uIcOn : ''}`}
        data-guide="widget.settings" onClick={() => setSettingsOpen(o => !o)}
        title="Notebook settings" aria-label="Notebook settings"
      ><UIcon name="gear" size={14} gold={false} /></button>
    )
    const titleRow = openNoteId ? (
      <nav className={styles.uCrumb} aria-label="Note location">
        <button type="button" className={styles.uCrumbBtn} onClick={() => openNote(null)} title="Back to notes" aria-label="Back to notes">
          <UIcon name="chevronLeft" size={12} gold={false} /><span className={styles.uCrumbBack}>Notes</span>
        </button>
        {openPath.map(f => (
          <span key={f.id} className={styles.uCrumbPath}>
            <span className={styles.uCrumbSep} aria-hidden="true">/</span>
            <button type="button" className={styles.uCrumbBtn} onClick={() => goFolder(f.id)}>{f.name}</button>
          </span>
        ))}
        <span className={styles.uCrumbSep} aria-hidden="true">/</span>
        <span className={styles.uCrumbCur}>{openNoteRow?.title?.trim() || 'Untitled note'}</span>
      </nav>
    ) : <span className={styles.uTitle}>Notebook</span>
    const otherFolders = [{ id: '__unfiled__', name: 'Unfiled' }, ...folders].filter(f => f.id !== (folderId || '__unfiled__'))
    const meta = openNoteRow ? (
      <>
        <span className={styles.uMetaPath}><FolderGlyph /> {openPath.map(f => f.name).join(' › ') || 'Unfiled'}</span>
        {(openNoteRow.updatedAt || openNoteRow.createdAt) && <span>Edited {fmtShort(openNoteRow.updatedAt || openNoteRow.createdAt)}</span>}
      </>
    ) : null

    return (
      <div ref={rootRef} className={`${styles.root} ${styles.uRoot}`} style={rootStyle}>
        {/* tabbed slot (owner 11-14): no plain "Notebook" row under the tab — only an open note's path */}
        {!(uctRowIsSub && !openNoteId) && createPortal(titleRow, uctRow)}
        {createPortal(gearBtn, uctCtrls)}
        {settingsOpen && (
          <NewsSettingsPanel
            title="Notebook settings"
            widgetType="notebook"
            textHint="notes & headers"
            showPerf={false}
            extraSections={[{ label: 'Header', rows: [{ key: 'headerColor', label: 'Header color', hint: 'folder & title' }] }]}
            settings={settings}
            onChange={patchSettings}
            onReset={resetSettings}
            onClose={() => setSettingsOpen(false)}
            gearEl={settingsBtnRef.current}
            hostEl={rootRef.current}
            themeVars={menuVars}
            uct
          />
        )}

        {openNoteId ? (
          <EditorBoundary
            key={openNoteId}
            fallback={
              <div className={styles.reader}>
                <div className={styles.readerTitle}>{openNoteRow?.title || 'Untitled note'}</div>
                <div className={styles.empty}>The in-widget editor couldn’t open this note.</div>
                <a className={styles.editLink} href={journalUrl} target="_blank" rel="noreferrer">
                  <UIcon name="link" size={12} /> Open in Journal
                </a>
              </div>
            }
          >
            <NoteEditor noteId={openNoteId} journalUrl={journalUrl} onBack={() => openNote(null)} board meta={meta} />
          </EditorBoundary>
        ) : (
          <>
            <div className={styles.uSearchRow} data-chrome="search">
              <label className={styles.uSearch}>
                <UIcon name="search" size={13} gold={false} />
                <input placeholder="Search notes…" aria-label="Search notes" value={q} onChange={e => setQ(e.target.value)} />
              </label>
              <div className={styles.uNewWrap} ref={newMenuRef}>
                <button type="button" className={styles.uNewBtn} data-guide="notebook.new" disabled={creating}
                  onClick={() => setNewMenuOpen(o => !o)} aria-haspopup="menu" aria-expanded={newMenuOpen}
                  title={`New note in ${targetName}`}>
                  <UIcon name="plus" size={12} gold={false} /> New
                  <span className={styles.uNewInto}>· {targetName}</span>
                  <span className={styles.uNewCar} aria-hidden="true"><UIcon name="chevronDown" size={12} gold={false} /></span>
                </button>
                {newMenuOpen && (
                  <div ref={newMenuPopRef} className={styles.uMenu} role="menu" style={menuVars}>
                    <button type="button" role="menuitem" className={styles.uMenuItem}
                      onClick={() => { setNewMenuOpen(false); newNote(folderId || '__unfiled__') }}>
                      <span className={styles.uMenuGlyph}><UIcon name="plus" size={12} gold={false} /></span>
                      New note<small>in {targetName}</small>
                    </button>
                    {otherFolders.length > 0 && <div className={styles.uMenuSep} />}
                    {otherFolders.length > 0 && <div className={styles.uMenuLabel}>Or put it in</div>}
                    <div className={styles.uMenuScroll}>
                      {otherFolders.map(f => (
                        <button key={f.id} type="button" role="menuitem" className={styles.uMenuItem}
                          onClick={() => { setNewMenuOpen(false); newNote(f.id) }}>
                          <span className={styles.uMenuCheck}><FolderGlyph /></span>
                          <span className={styles.uName}>{folderPath(f.id).map(x => x.name).join(' › ') || f.name}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className={styles.uBody}>
              {q.trim() ? (
                notes.length === 0 ? (
                  <div className={styles.empty}>No notes match.</div>
                ) : (
                  <>
                    <div className={styles.uGroup}>{notes.length} {notes.length === 1 ? 'note matches' : 'notes match'} “{q.trim()}”<span>all folders</span></div>
                    {notes.map(n => (
                      <button key={n.id} type="button" className={styles.uResult} onClick={() => openNote(n.id)}>
                        <span className={styles.uResTitle}>
                          <span className={styles.uName}><Marked text={n.title?.trim() || 'Untitled note'} q={q} /></span>
                          <span className={styles.uWhen}>{fmtShort(n.updatedAt || n.createdAt)}</span>
                        </span>
                        {n.bodyPlain && <span className={styles.uResSnip}><Marked text={n.bodyPlain} q={q} /></span>}
                        <span className={styles.uResFolder}>{folderPath(n.folderId).map(f => f.name).join(' › ') || 'Unfiled'}</span>
                      </button>
                    ))}
                  </>
                )
              ) : (
                <div className={styles.uTree}>
                  <UFolderRow id="__unfiled__" name="Unfiled" depth={0} open={expanded.has('__unfiled__')}
                    canOpen={unfiledNotes.length > 0} on={folderId === '__unfiled__'} count={unfiledNotes.length}
                    onClick={() => { setFolder('__unfiled__'); toggleExpanded('__unfiled__') }} />
                  {expanded.has('__unfiled__') && unfiledNotes.map(n => <UNoteRow key={n.id} note={n} depth={0} onOpen={openNote} />)}
                  {tree.map(node => (
                    <UFolderNode key={node.id} node={node} depth={0} expanded={expanded} onToggle={toggleExpanded}
                      selectedFolder={folderId} onSelectFolder={setFolder} notesByFolder={notesByFolder}
                      deepCount={deepCount} onOpenNote={openNote} />
                  ))}
                  {tree.length === 0 && unfiledNotes.length === 0 && (
                    <div className={styles.empty}>No notes yet. Start one with New.</div>
                  )}
                </div>
              )}
            </div>

            <div className={styles.uFoot} data-chrome="footer">
              <span className={styles.uFootCount}><b>{noteCount}</b> {noteCount === 1 ? 'note' : 'notes'}{!q.trim() && ` · ${folders.length} ${folders.length === 1 ? 'folder' : 'folders'}`}</span>
              <span className={styles.spacer} />
              <a className={styles.uFootBtn} href={journalUrl} target="_blank" rel="noreferrer">
                <UIcon name="popOut" size={11} gold={false} /> Open in Journal
              </a>
              <FooterShotButton />
            </div>
          </>
        )}
      </div>
    )
  }

  return (
    <div ref={rootRef} className={styles.root} style={rootStyle}>
      {settingsOpen && (
        <NewsSettingsPanel
          title="Notebook settings"
          widgetType="notebook"
          textHint="notes & headers"
          showPerf={false}
          extraSections={[{ label: 'Header', rows: [{ key: 'headerColor', label: 'Header color', hint: 'folder & title' }] }]}
          settings={settings}
          onChange={patchSettings}
          onReset={resetSettings}
          onClose={() => setSettingsOpen(false)}
          gearEl={settingsBtnRef.current}
          hostEl={rootRef.current}
          themeVars={menuVars}
        />
      )}

      {/* ── Header ── */}
      <div className={styles.bar}>
        {openNoteId ? (
          <button type="button" className={styles.backBtn} onClick={() => openNote(null)} title="Back to notes">
            <UIcon name="collapse" size={13} /> Notes
          </button>
        ) : (
          <span className={styles.brand}><UIcon name="journal" size={15} /> Notebook</span>
        )}
        <span className={styles.spacer} />
        <a className={styles.gearBtn} href={journalUrl} target="_blank" rel="noreferrer" title="Open in the Journal notebook">
          <UIcon name="link" size={13} />
        </a>
        <button
          ref={settingsBtnRef}
          type="button"
          className={`${styles.gearBtn}${settingsOpen ? ' ' + styles.gearBtnActive : ''}`}
          data-guide="widget.settings" onClick={() => setSettingsOpen(o => !o)}
          title="Notebook widget settings"
          aria-label="Notebook widget settings"
        ><UIcon name="gear" size={13} /></button>
      </div>

      {/* ── Body ── */}
      {openNoteId ? (
        <EditorBoundary
          key={openNoteId}
          fallback={
            <div className={styles.reader}>
              <div className={styles.readerTitle}>{openNoteRow?.title || 'Untitled note'}</div>
              <div className={styles.empty}>The in-widget editor couldn’t open this note.</div>
              <a className={styles.editLink} href={journalUrl} target="_blank" rel="noreferrer">
                <UIcon name="link" size={12} /> Open in Journal
              </a>
            </div>
          }
        >
          <NoteEditor noteId={openNoteId} journalUrl={journalUrl} onBack={() => openNote(null)} />
        </EditorBoundary>
      ) : (
        <>
          <div className={styles.toolbar}>
            <input className={styles.search} placeholder="Search notes…" aria-label="Search notes" value={q} onChange={e => setQ(e.target.value)} />
            <button type="button" className={styles.newBtn} data-guide="notebook.new" onClick={newNote} disabled={creating} title="New note">
              <UIcon name="plus" size={13} /> New
            </button>
          </div>

          {q.trim() ? (
            // Flat search results across every folder.
            notes.length === 0 ? (
              <div className={styles.empty}>No notes match.</div>
            ) : (
              <div className={styles.list}>
                {notes.map(n => (
                  <button key={n.id} type="button" className={styles.noteRow} onClick={() => openNote(n.id)}>
                    <span className={styles.noteTitle}>{n.title?.trim() || 'Untitled note'}</span>
                    {n.bodyPlain && <span className={styles.noteSnippet}>{n.bodyPlain}</span>}
                    <span className={styles.noteMeta}>{fmtWhen(n.createdAt)}</span>
                  </button>
                ))}
              </div>
            )
          ) : (
            // Nested folder tree (matches the Journal notebook layout).
            <div className={styles.tree}>
              {/* Unfiled — folderless notes, togglable like a folder. */}
              <div className={styles.treeFolderRow}>
                {unfiledNotes.length > 0 ? (
                  <button type="button" className={styles.treeChevBtn} onClick={() => toggleExpanded('__unfiled__')} aria-label="Toggle unfiled" aria-expanded={expanded.has('__unfiled__')}>
                    <Chevron open={expanded.has('__unfiled__')} />
                  </button>
                ) : <span className={styles.treeChevSpacer} aria-hidden="true" />}
                <button
                  type="button"
                  className={`${styles.treeFolder}${folderId === '__unfiled__' ? ' ' + styles.treeRowActive : ''}`}
                  onClick={() => { setFolder('__unfiled__'); toggleExpanded('__unfiled__') }}
                >
                  <FolderGlyph />
                  <span className={styles.treeFolderName}>Unfiled</span>
                  {unfiledNotes.length > 0 && <span className={styles.treeCount}>{unfiledNotes.length}</span>}
                </button>
              </div>
              {expanded.has('__unfiled__') && unfiledNotes.map(n => (
                <NoteLeaf key={n.id} note={n} depth={1} active={openNoteId === n.id} onOpen={openNote} />
              ))}

              {tree.map(node => (
                <FolderNode
                  key={node.id}
                  node={node}
                  depth={0}
                  expanded={expanded}
                  onToggle={toggleExpanded}
                  selectedFolder={folderId}
                  onSelectFolder={setFolder}
                  notesByFolder={notesByFolder}
                  openNoteId={openNoteId}
                  onOpenNote={openNote}
                />
              ))}

              {tree.length === 0 && unfiledNotes.length === 0 && (
                <div className={styles.empty}>No notes yet — start one with New.</div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}
