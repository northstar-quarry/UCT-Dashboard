/**
 * The day's note on the day's own page. It is the Notebook's daily note, the one place where the words of a day are written: all of it to
 * read, under it what still stands in the day's old boxes, and after a press on "Write" the Notebook's own editor in the same place.
 * Until 2027-01-02 this page had four boxes of its own (DayReflection.jsx, still drawn while the switch is off), so a day had two notes.
 *
 * ⛔ Looking never writes: not an opened day, not the arrow keys. A note is made, and words move, on a press only.
 * ⛔ The server adds the old words to the end of the note, and this device is asked for unsent words of that note first. Where they cannot
 * go in they stay under the note, with a sentence that says why.
 * ⛔ Letters typed before the editor stands here go into the note once; if the page is left first, to the old boxes (lib/dayWords.js).
 * The page gives each day its own copy (its `key`): nothing typed for one day shows on another.
 */
import { Suspense, useCallback, useContext, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useSWRConfig } from 'swr'
import { AuthContext } from '../../../../context/AuthContext'
import { useDayNote } from '../../hooks/useDailyNote'
import usePreferences from '../../../../hooks/usePreferences'
import { todayET } from '../../lib/calendar'
import { DAILY_TEMPLATE_PREF, openDailyNote } from '../../lib/dailyNote'
import { leaveWords, sendAllWords, takeWords, watchWords, wordsLeft, wordsOnTheWay } from '../../lib/dayWords'
import { writeAtEnd } from '../../lib/endOfNote'
import { importWithOneRetry } from '../../lib/lazyChunk'
import { noteHref } from '../../lib/noteHref'
import { openNotebookDb } from '../../lib/offline/notebookDb'
import { holdsUnsentWork, noteHasUnsentWork } from '../../lib/offline/noteHasUnsentWork'
import { settleNoteWrite } from '../../lib/offline/settleNoteWrite'
import { DoorBody, lazyDoor } from '../../../../components/lazyDoor'
import CompassAssistButton from '../../../../components/voice/CompassAssistButton'
import Textarea from '../../../../components/ui/Textarea'
import { reloadHolds } from '../../../../lib/reloadHolds'
import { useReloadHold } from '../../../../lib/useReloadHold'
import Waiting from '../../board/Waiting'
import LoadFailed from '../LoadFailed'
import DayNoteLines from './DayNoteLines'
import p from '../pageParts.module.css'
import styles from './DayNote.module.css'

/** The Notebook's own build file, fetched at the press: the day's page opens without it. */
const editorDoor = lazyDoor(() => importWithOneRetry(() => import('../../surfaces/NotebookSurface'), undefined, (m) => Boolean(m?.NoteInPlace))
  .then((m) => ({ default: m.NoteInPlace })))

/** Why words of the old boxes are not in the note. */
const STAYS = {
  shared: 'Others can read this note, so these words were not added to it.',
  locked: 'This note is locked. Unlock it to add these words.',
  full: 'This note is full. These words stay here.',
  unreadable: 'This note can’t be read right now. These words stay here.',
  unsent: 'Words from this device are still being sent. These are added the next time you write here.',
}
const MAX_CHARS = 10000       // what the old boxes hold, where the letters go if the page is left
const SHOW_ANYWAY_MS = 4000   // the editor has something to say itself then: no connection, a draft to decide on
const WORD_PAUSE_MS = 1500
const SAVING = 'a note being saved'   // the editor's own reason in lib/reloadHolds.js

const hasUnsent = (id) => noteHasUnsentWork(id, { connect: openNotebookDb })
const pause = (ms) => new Promise((done) => setTimeout(done, ms))

/** True once the open editor has sent everything it holds. It is waited for about six seconds. */
async function isAtRest(id) {
  for (let i = 0; i < 30; i += 1) {
    if (!reloadHolds().includes(SAVING) && !holdsUnsentWork(await hasUnsent(id))) return true
    await pause(200)
  }
  return false
}

/** The library throws when it is asked for the view before there is one. */
const standsInPage = (editor) => { try { return editor.view.dom.isConnected } catch { return false } }

/** The editor's top row and toolbar come in above the text: the page scrolls by their height, so the line being written stays put. */
function keepInPlace(editor, was) {
  const text = editor.view.dom
  let at = text.parentElement
  while (at && !(at.scrollHeight > at.clientHeight && /auto|scroll/.test(getComputedStyle(at).overflowY))) at = at.parentElement
  if (at && text.lastElementChild) at.scrollTop += text.lastElementChild.getBoundingClientRect().bottom - was
}

/** Does the open note say this already? Asked again at every change of it. */
function useHolds(editor, line) {
  const watch = useCallback((fn) => {
    editor?.on('update', fn)
    return () => { editor?.off('update', fn) }
  }, [editor])
  return useSyncExternalStore(watch, () => Boolean(line && editor && !editor.isDestroyed && editor.getText().includes(line)))
}

/** @param {string} [options] - the day's option trades in words, which the member puts in with a press */
export default function DayNote({ date, toCome = false, options = '' }) {
  const titleId = useId()
  const navigate = useNavigate()
  const { search } = useLocation()
  const { mutate } = useSWRConfig()
  const { prefs } = usePreferences()
  const { note, old, error, refresh } = useDayNote(date, true)
  const user = useContext(AuthContext)?.user
  const [account] = useState(user?.id ?? null)   // whose page this is: letters left behind go under this name
  const left = useSyncExternalStore(watchWords, () => wordsLeft(account, date))
  const leaving = useSyncExternalStore(watchWords, () => wordsOnTheWay(account, date))

  // null: to read. 'field': pressed, a field takes the letters until the editor can. 'quiet': the editor opens without one. 'write'.
  const [stage, setStage] = useState(null)
  const [openId, setOpenId] = useState(null)   // the note the editor is on
  const [editor, setEditor] = useState(null)   // ...once it takes words
  const [shown, setShown] = useState(false)    // ...or is shown before that
  const [busy, setBusy] = useState(false)
  const [why, setWhy] = useState(null)         // a key of STAYS, 'failed' or 'template'
  const [moved, setMoved] = useState(null)     // the old words that are in the open editor already
  const [text, setText] = useState('')
  const field = useRef(null)
  const heading = useRef(null)
  // What the handlers, the timers and the way out need as it is now, not as it was drawn.
  const at = useRef({ busy: false, gone: false, text: '', composing: false, ready: null, live: null, frame: 0, timer: 0, wrote: false })

  const editing = Boolean(openId) && (stage === 'write' || shown)
  const line = options.split('\n')[0]
  const hasOptions = useHolds(editor, line)
  useReloadHold(stage === 'field', 'words for a day')

  const type = (next) => { at.current.text = next; setText(next) }

  /** Letters that found no editor: out of the field, and to the old boxes of the day. */
  const leave = () => {
    const words = at.current.text
    type('')
    if (!words.trim()) return
    at.current.wrote = true
    leaveWords(account, date, words).then((there) => { if (there && !at.current.gone) refresh() })
  }

  /** The editor can take words. The field keeps the caret until the text stands in the editor: a phone keeps its keyboard open that way. */
  const take = () => {
    const now = at.current
    const ready = now.ready
    if (now.gone || !ready || now.composing) return
    if (!standsInPage(ready)) { takeSoon(); return }
    now.ready = null
    if (!ready.isEditable) { leave(); setShown(true); setStage('quiet'); return }   // it shows why itself
    now.live = ready
    const was = field.current?.getBoundingClientRect().bottom
    flushSync(() => setShown(true))
    if (field.current) {
      writeAtEnd(ready, now.text.trim() ? now.text.split('\n') : [])
      ready.view.focus()
      type('')
      keepInPlace(ready, was)
    }
    flushSync(() => { setEditor(ready); setStage('write') })
    refresh()
  }
  const takeSoon = () => {
    const now = at.current
    clearTimeout(now.timer)
    cancelAnimationFrame(now.frame)
    if (!now.ready) return
    // A word that is being composed is waited for. On Android every word is composed, so a pause ends one too.
    if (now.composing) now.timer = setTimeout(() => { now.composing = false; takeSoon() }, WORD_PAUSE_MS)
    else now.frame = requestAnimationFrame(take)
  }
  // Every save calls this again, and Unlock does: the first call counts, until there is another editor.
  const onReady = (ready) => {
    const now = at.current
    setWhy((w) => (w === 'locked' ? null : w))
    if (now.live && !now.live.isDestroyed) return
    now.ready = ready
    takeSoon()
  }

  /** ⛔ What the server answered goes into the page's stored copy of the note before the editor is there: from an older copy its first save
   *  would meet a newer note, and the words would end in a "(conflicted copy)". */
  const keepCopy = (fresh) => mutate(`/api/j2/notes/${fresh.id}`, { note: fresh }, { revalidate: false })
  /** A copy read some time ago may be older than the note is now: the editor reads it anew. Without a connection it is all there is. */
  const dropCopy = (id) => { if (navigator.onLine !== false) mutate(`/api/j2/notes/${id}`, undefined) }

  const make = async () => {
    const out = await openDailyNote({
      templateId: prefs?.[DAILY_TEMPLATE_PREF] || '', today: () => date, seedToday: date === todayET(),   // the plan's lines are today's
    })
    if (out.templateMissing && !at.current.gone) setWhy('template')
    await keepCopy(out.note)
    return out.note
  }

  /** `pressed`: the member pressed "Add to the note", so the words go in although others can read it. */
  const move = async (pressed) => {
    const res = await fetch('/api/j2/notes/daily/move', {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date, pressed }),
    })
    if (!res.ok) throw new Error(`the old words did not move (${res.status})`)
    const out = await res.json()
    if (out.note) {
      await settleNoteWrite(out.note.id, out.note)
      await keepCopy(out.note)
    }
    return out
  }

  /** The note to open, with the old words in it where they may go, and why they are not. A past day with old words gets its note from them,
   *  any other day without a note gets today's template. Nothing more is asked for once the page is left. */
  const noteToOpen = async (pressed) => {
    let open = note
    if (!open && !(old && date < todayET())) open = await make()
    if (!old) return { open }
    if (open && holdsUnsentWork(await hasUnsent(open.id))) return { open, state: 'unsent' }
    if (at.current.gone) return { open }
    const { state, note: answered } = await move(pressed)
    if (state === 'busy') throw new Error('the server was busy')
    if (state === 'done') setMoved(old)
    return { open: answered ?? open ?? await make(), state }
  }

  const write = async (pressed = false) => {
    const now = at.current
    if (now.busy) return
    now.busy = true
    now.wrote = true
    try {
      if (now.live) {
        // "Add to the note" while it is open: its editor is closed first, or it would save over what the server adds. What was written in
        // it stays to be read meanwhile, and a letter typed during that read is waited for as well.
        setBusy(true)
        const rests = await isAtRest(openId) && (await refresh(), await isAtRest(openId))
        if (now.gone) return
        if (!rests) { setWhy('unsent'); return }
      }
      const locked = note?.locked === true
      now.live = null
      now.ready = null
      flushSync(() => {
        setBusy(true); setWhy(null); setOpenId(null); setEditor(null); setShown(false); setStage(locked ? 'quiet' : 'field')
      })
      const caret = field.current ?? heading.current
      caret.focus()   // inside the press: an iPhone opens its keyboard only then
      if (field.current) type([takeWords(account, date), now.text].filter(Boolean).join('\n'))
      editorDoor.preload().catch(() => {})
      if (note) dropCopy(note.id)
      const { open, state } = await noteToOpen(pressed)
      await editorDoor.preload()
      if (now.gone) return
      if (STAYS[state]) setWhy(state)
      if (locked || state === 'locked' || state === 'unreadable') {
        leave()
        setStage('quiet')
        setShown(true)
      }
      setOpenId(open.id)
    } catch (e) {
      console.error('[calendar] the note of the day did not open', e)
      if (now.gone) return
      setWhy('failed')
      refresh()
    } finally {
      now.busy = false
      if (!now.gone) setBusy(false)
    }
  }

  /** This device holds words of the note that the server does not have: what stands above is older than what the member wrote. The editor
   *  has them and sends them, so it opens by itself. */
  const openByItself = async (id) => {
    const now = at.current
    if (now.busy || now.wrote) return
    now.busy = true
    try {
      setStage('quiet')
      await editorDoor.preload()
      if (now.gone) return
      dropCopy(id)
      if (old) setWhy('unsent')
      now.wrote = true
      setOpenId(id)
    } catch (e) {
      console.error('[calendar] the note with unsent words did not open', e)
      if (!now.gone) setStage(null)
    } finally { now.busy = false }
  }

  // The note may have been locked in its own menu meanwhile. That stops typing, not a change made here, and the change would not be saved.
  const addOptions = () => { if (editor.isEditable) writeAtEnd(editor, options.split('\n')); else setWhy('locked') }

  /** The note went to the Trash from its own menu: the day has none now. */
  const close = () => {
    Object.assign(at.current, { live: null, ready: null })
    setOpenId(null); setEditor(null); setShown(false); setStage(null); setWhy(null); setMoved(null)
    refresh((held) => held && { ...held, note: null })
    requestAnimationFrame(() => heading.current?.focus())
  }

  const latest = useRef(null)
  useEffect(() => { latest.current = { leave, openByItself } })

  useEffect(() => {
    const now = at.current
    now.gone = false
    const sendLeft = () => sendAllWords(account).then((days) => { if (days.includes(date) && !now.gone) refresh() })
    const onHide = () => { if (document.visibilityState === 'hidden') latest.current.leave() }
    // The calendar's marks and the Today card, read again: at once, and when the editor's last save has landed.
    const readAgain = () => mutate((key) => typeof key === 'string' && /^\/api\/j2\/(calendar\?|notes\/daily\?date=)/.test(key))
    const first = setTimeout(sendLeft, 0)   // a moment later: on a page that was just loaded the app names its member after this effect
    window.addEventListener('online', sendLeft)
    document.addEventListener('visibilitychange', onHide)
    return () => {
      now.gone = true
      clearTimeout(first)
      window.removeEventListener('online', sendLeft)
      document.removeEventListener('visibilitychange', onHide)
      latest.current.leave()
      if (!now.wrote) return
      readAgain()
      setTimeout(readAgain, 2000)
    }
  }, [account, date, mutate, refresh])

  const noteId = note?.id
  useEffect(() => {
    if (!noteId) return undefined
    let off = false
    hasUnsent(noteId).then((v) => { if (!off && holdsUnsentWork(v) && v.why !== 'unreadable') latest.current.openByItself(noteId) })
    return () => { off = true }
  }, [noteId])

  useEffect(() => {
    if (!openId || shown) return undefined
    const t = setTimeout(() => setShown(true), SHOW_ANYWAY_MS)
    return () => clearTimeout(t)
  }, [openId, shown])

  // A link to another note inside the editor names it in this page's own address: that note is the Notebook's to open.
  const linked = new URLSearchParams(search).get('note')
  useEffect(() => { if (linked) navigate(`/journal/notebook${search}`, { replace: true }) }, [linked, search, navigate])

  const lines = note?.lines ?? []
  const waiting = old && !(editing && old === moved) ? old : null
  const stays = STAYS[why] ? why : note?.locked ? 'locked' : note?.shared ? 'shared' : null
  const says = waiting || why === 'locked' ? STAYS[stays] : null
  const empty = note !== undefined && !lines.length && !note?.named && !waiting && !left
  const above = editing || lines.length > 0 || note?.named
  const toRead = [
    ...(note?.named && !editing ? [{ kind: 'heading', level: 0, text: note.title }] : []),
    ...(editing ? [] : lines),
    ...(note?.more && !editing ? [{ kind: 'more' }] : []),
    ...(waiting && above ? [{ kind: 'rule' }] : []),
    ...(waiting ?? []).flatMap((part) => [{ kind: 'heading', level: 2, text: part.name }, ...part.lines.map((t) => ({ kind: 'text', text: t }))]),
    ...(left ? left.split('\n').map((t) => ({ kind: 'text', text: t })) : []),
  ]
  const ask = toCome ? 'Write the plan for this day' : 'Write about this day'
  const canAdd = stage === 'write' ? (waiting && (!stays || stays === 'shared')) || (left && !leaving) : waiting && stays === 'shared'
  const failed = why === 'failed' || (left && !leaving && !stage)

  return (
    <section className={`${p.card} ${styles.note}`} aria-labelledby={titleId} data-day-note={editing ? '' : undefined}>
      <div className={styles.head}>
        <h2 id={titleId} ref={heading} tabIndex={-1} className={p.title}>Note</h2>
        <div className={p.acts}>
          {!editing && !empty && note !== undefined && (
            <button type="button" className={p.btn} onClick={() => write()} disabled={Boolean(stage) && why !== 'failed'} aria-busy={busy || undefined}>Write</button>
          )}
          {(editing || note) && <Link className={p.act} to={noteHref(editing ? openId : note.id)}>Open in the Notebook</Link>}
        </div>
      </div>

      {!editing && !failed && <LoadFailed what="your note for this day" error={error} onRetry={refresh} stale={note !== undefined} />}
      {note === undefined && !error && !editing && <Waiting kind="list" />}
      {note?.shared && <p className={p.quiet}>This note is shared. Others may read what you write here.</p>}
      {why === 'template' && editing && <p className={p.quiet} role="status">Your daily template no longer exists, so this note started blank.</p>}

      {openId && (
        <div className={styles.host} data-shown={editing ? '' : undefined} data-named={note?.named ? '' : undefined}>
          <Suspense fallback={null}><DoorBody door={editorDoor} noteId={openId} onReady={onReady} onBack={close} /></Suspense>
        </div>
      )}
      {toRead.length > 0 && <div className={styles.lines}><DayNoteLines lines={toRead} /></div>}
      {(says || canAdd) && (
        <p className={p.quiet} role="status">
          {says}{' '}
          {canAdd && <button type="button" className={p.link} onClick={() => write(true)} disabled={busy}>Add to the note</button>}
        </p>
      )}

      {stage === 'field' && (
        <Textarea
          ref={field}
          className={styles.field}
          data-boxed={empty ? '' : undefined}
          aria-label={ask}
          placeholder={ask}
          value={text}
          rows={Math.min(12, text.split('\n').length)}
          maxLength={MAX_CHARS}
          spellCheck="true"
          onChange={(e) => { type(e.target.value); takeSoon() }}
          onCompositionStart={() => { at.current.composing = true }}
          onCompositionEnd={() => { at.current.composing = false; takeSoon() }}
        />
      )}
      {!stage && empty && <button type="button" className={styles.wide} onClick={() => write()}>{ask}</button>}
      {failed && (
        <p className={p.wrong} role="alert">
          Couldn’t open the note. Your words are still here.{' '}
          <button type="button" className={p.link} onClick={() => write()} disabled={busy}>Try again</button>
        </p>
      )}

      {stage === 'write' && (
        <div className={styles.foot}>
          {line && !hasOptions && (
            <button type="button" className={styles.tool} onClick={addOptions}>Add the day’s option trades</button>
          )}
          <CompassAssistButton className={styles.tool} pageHint={`Daily Notes · ${date}`} />
        </div>
      )}
    </section>
  )
}
