// Manage templates (Notebook P1, spec P1.4; follow-up C: the one room for templates). One list of the member's own
// templates, then the built-in ones, then their own note types. A press on a template of theirs edits it, on a built-in
// one shows it; everything else that can be done with it is in its "…". The editor, "Used in" and the archive question
// each take the list's place, with a way back, so the window shows one thing at a time.
// ⛔ Everything here is a CREATING door: it renders nothing while journalStylesEnabled() is off, and the
// hook fails closed on the same gate. A note that already holds a style's blocks is never affected.
// ⛔ Offline (the list came from the saved copy): reading works, every write control is disabled.
// ⛔ A sentence the SERVER worded (a kind still in use, a refused name) is shown as written; the browser's
//    "Failed to fetch" and a bare "500" never are (./styleErrors.js).
// Focus: opening a page moves focus to its heading; leaving it returns focus to the control that opened it; after Delete
// focus lands on Undo, after Undo on the restored row. The status line is sticky, so it is seen where the member is.
// The Template library (only while styleLibraryEnabled()): "Template library" opens it (LibraryDoor), a template of the
// member's own can be shared to it (ShareStyleForm), and a copy that is behind its listed version is listed first, with
// the button that opens LibraryUpdateSheet.
// ⛔ `?libraryUpdate=<styleId>` (the bell notice's link; NotebookTab opens this manager on `?styles=1` and strips
//    only `styles`) is read HERE, by LibraryUpdateParam, never in NotebookTab: it opens the update sheet for that
//    copy only when the copy is in this member's own Updates list, so a server-written link to someone else's
//    style, or to a copy already up to date, opens nothing and shows nothing broken. The param is then cleared.
//    ⛔ It matches against a FRESH read of that list (fix round 1, I-1): the list lives in the app-wide SWR cache,
//    so a copy that fell behind after the member last opened this manager is not in the cached answer.
// ⛔ After "Update my copy" focus goes to the updated copy's row (I-2): the Review update button that opened the
//    sheet is removed with its Updates row, and restoring focus to it would drop the member on <body>.
// ⛔ Share is not offered on any style that carries library provenance (`sourceGalleryId`): an adopted copy, its
//    duplicate, or a style saved from a note made with one (rulings P3a-T10-R3/R5/R6; the server refuses them too).
// P5 Task 5 (ruling P5-R-C12): "How do you trade?" (StarterPackOffer) sits above the list while R-P5-5 holds, and
//    "Starter packs" in the window's own "…" opens it whenever the starter-packs switch is on, whatever the member
//    answered before.
// While wave 11 is on, "Show" switches the list: Active, Archived, Recently deleted. The last two are
//    myTools/TemplateList.jsx (Restore, Delete with the typed name, "Kept until").
//    `show` / `showKey` (NotebookTab, from `?styles=1&show=` or a link in the New note window): read once per opening,
//    'archived' or 'deleted' opens that list, 'plain' or 'daily' lands on the plain templates; anything else opens Active.
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useInRouterContext, useSearchParams } from 'react-router-dom'
import useSWR, { mutate as globalMutate } from 'swr'
import { focusableWithin } from '../../../../../components/mobile/useFocusTrap'
import UIcon, { UICON_NAMES } from '../../../../../components/ui/UIcon'
import usePreferences from '../../../../../hooks/usePreferences'
import { widgetsWaveOn } from '../../../lib/notebookWidgetsFlags'
import { archiveTemplate, listTemplates, templateUsedIn } from '../../../lib/templateLibrary'
import ChoiceMenu from '../../../../../components/chart/ChoiceMenu'
import LoadFailed from '../../LoadFailed'
import TemplateList, { ArchivePanel, BACK_LABEL } from '../myTools/TemplateList'
import UsedInList from '../myTools/UsedInList'
import PanelHead from '../myTools/PanelHead'
import { actionFailure, creditText, usedInText, usedOf } from '../myTools/myToolsLib'
import { PLAIN_COPY, PlainTemplatesManage } from '../MemberTemplates'
import ItemRow from '../library/ItemRow'
import MoreMenu from '../library/MoreMenu'
import { inOpenList } from '../library/openList'
import Window from '../library/Window'
import { holdSheetKeys } from '../sheetKeys'
import { AuthContext } from '../../../../../context/AuthContext'
import useJournalStyles from '../../../hooks/useJournalStyles'
import { journalStylesEnabled } from '../../../lib/journalStylesFlag'
import { styleLibraryEnabled } from '../../../lib/styleLibraryFlag'
import { useStyleUpdates } from '../../../lib/styleLibrary'
import { kindIcon } from '../../../lib/noteKinds'
import {
  applyMappingOffer, createJournalStyle, createKind, deleteJournalStyle, deleteKind, getJournalStyle,
  getMappingOffer, MAX_STYLE_NAME_CHARS as MAX_STYLE_NAME, restoreJournalStyle, setDefaultJournalStyle, stylesOfKind,
  updateKind,
} from '../../../lib/journalStyles'
import StyleEditor from './StyleEditor'
import LibraryDoor from './LibraryDoor'
import ShareStyleForm from './ShareStyleForm'
import LibraryUpdateSheet from './LibraryUpdateSheet'
import StarterPackOffer, { useStarterPackOffer } from './StarterPackOffer'
import StylePreview, { useStylePreview } from './StylePreview'
import KindIconPicker from './KindIconPicker'
import { logIfUnexpected, reportError } from './styleErrors'
import { markOfferApplied, offerApplied } from './offerApplied'
import p from '../library/parts.module.css'
import styles from './StylesManager.module.css'
import { useReloadHold } from '../../../../../lib/useReloadHold'

const MAX_KIND_NAME = 40                           // note_kinds.MAX_KIND_NAME_CHARS
/** The manager's three views (follow-up C), keyed as My tools' list reads them. */
export const MANAGER_VIEWS = Object.freeze([['live', 'Active'], ['archived', 'Archived'], ['deleted', 'Recently deleted']])
/** What `show` may open as a view; anything else (unknown, absent) opens Active. */
const viewOf = (show) => (show === 'archived' || show === 'deleted' ? show : 'live')
/** Fix round 1 (1): what Archive asks while the template's notes are not known (never "no notes"). */
const ARCHIVE_UNKNOWN_SENTENCE = 'Archive this template? Notes that use it keep it.'
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`
const dismissed = (v) => String(v ?? '').replace(/^"|"$/g, '') === 'dismissed'
const newDraftStyle = (kindId) => ({ id: null, name: '', kindId, outlineTemplateId: null, outlineBodyJson: null, blocks: [], properties: {} })
const iconFor = (kind) => (UICON_NAMES.includes(kindIcon(kind)) ? kindIcon(kind) : 'document')
const copyName = (name) => {
  const suffix = ' copy'
  return name.length + suffix.length > MAX_STYLE_NAME ? name.slice(0, MAX_STYLE_NAME - suffix.length) + suffix : name + suffix
}

/** Reads `?libraryUpdate=<styleId>` once, hands it up, and takes it out of the URL (replace, no new entry).
 *  Rendered only inside a router, so the manager itself still renders without one. */
function LibraryUpdateParam({ onFound }) {
  const [params, setParams] = useSearchParams()
  const id = params.get('libraryUpdate')
  useEffect(() => {
    if (!id) return
    onFound(id)
    setParams((prev) => { const p = new URLSearchParams(prev); p.delete('libraryUpdate'); return p }, { replace: true })
  }, [id, onFound, setParams])
  return null
}

export default function StylesManager({ open, onClose, blockedNoteIds = [], show = null, showKey = 0, onUsePlain = null, onLandNote = null }) {
  const on = journalStylesEnabled()
  const libraryOn = styleLibraryEnabled()
  // Read per render (the flag is latched per tab, so it never flips under an open manager), as MyToolsSheet does.
  const viewsOn = widgetsWaveOn(11)
  const inRouter = useInRouterContext()
  const { data, error, isLoading, mutate } = useJournalStyles({ enabled: open })
  // The member's own templates with their "Used in" counts (the picker's list has none): My tools' live list.
  const { data: usage, error: usageError, mutate: refreshUsage } = useSWR(open && on && viewsOn ? 'journal-styles:usage' : null,
    async () => {
      const got = await listTemplates('live')
      return got.ok && Array.isArray(got.data.styles) ? got.data.styles : []
    }, { shouldRetryOnError: false, revalidateOnFocus: false })
  // Fix round 1 (1): a count is KNOWN only when this read answered for that id. Unknown (still loading, failed, absent)
  // is never 0: Archive then asks, after reading that template's own notes (`askArchive`).
  const usageById = new Map((usage || []).filter((s) => s && s.id).map((s) => [s.id, s]))
  const usedById = new Map([...usageById].map(([id, s]) => [id, usedOf(s)]))
  const [view, setView] = useState(() => viewOf(show))
  const [aside, setAside] = useState(null)             // { kind: 'usedIn' | 'archive', s, checking? } in the list's place
  const asideSeq = useRef(0)                            // a new number per panel opened: a late usage read lands only on its own panel
  const [asideError, setAsideError] = useState('')
  const viewRef = useRef(null)
  const ownHeadRef = useRef(null)
  const preview = useStylePreview()                     // a built-in template, shown
  const [plainServed, setPlainServed] = useState(-1)   // the ask (`showKey`) the Plain templates group already landed
  // `show` is read once per opening (and again when a door asks again: `showKey`).
  useEffect(() => {
    if (!open) return
    setView(viewOf(show))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, showKey])
  const { updates, refresh: refreshUpdates } = useStyleUpdates({ enabled: open && on })
  const [sharing, setSharing] = useState(null)          // the style row a Share form is open for
  const [updating, setUpdating] = useState(null)        // the adopted copy whose update sheet is open
  const [linkedUpdate, setLinkedUpdate] = useState(null) // ?libraryUpdate=, waiting for the Updates list
  // The deep link opens the sheet only for a copy in this member's own Updates list (never another's style), read
  // afresh: a cached answer can predate the update the bell is about. Cleared after one look, so a dismissed
  // sheet never reopens on a later render.
  useEffect(() => {
    if (!linkedUpdate) return undefined
    let live = true
    const want = linkedUpdate
    Promise.resolve(refreshUpdates()).then(
      (fresh) => {
        if (!live) return
        if ((fresh?.updates || []).some((u) => u.styleId === want)) setUpdating(want)
        setLinkedUpdate(null)
      },
      () => { if (live) setLinkedUpdate(null) },
    )
    return () => { live = false }
  }, [linkedUpdate, refreshUpdates])
  const { data: offerData, error: offerError } = useSWR(
    open && on ? 'journal-styles:mapping-offer' : null, () => getMappingOffer(), { shouldRetryOnError: false })
  const { prefs, setPref } = usePreferences()
  const starter = useStarterPackOffer(open ? data : undefined, open)
  // Round 2, B2: opened at the plain templates (`show` 'plain' or 'daily'), what holds focus there is brought into view
  // once everything drawn ABOVE it has arrived: the member's own templates, their "Used in" words, the starter-pack card
  // and the Research type offer. The group's own focus landing scrolls when ITS list answers, which can be before those,
  // and a list arriving above then pushed it out of view. Once per ask, and not at all when focus has already left the
  // group (the member moved on).
  const plainInView = useRef(-1)
  const plainAsk = show === 'plain' || show === 'daily'
  const aboveDrawn = Boolean(data) && starter.settled && (!viewsOn || usage !== undefined || usageError !== undefined)
    && (offerData !== undefined || offerError !== undefined)
  useEffect(() => {
    if (!open || !plainAsk || !aboveDrawn || plainInView.current === showKey) return
    plainInView.current = showKey
    const group = titleRef.current?.closest('[role="dialog"]')?.querySelector('[data-plain-templates]')
    if (!group) return
    const here = group.contains(document.activeElement)
    if (plainServed === showKey && !here) return
    ;(here ? document.activeElement : group).scrollIntoView?.({ block: 'center' })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `plainServed` is read, not watched
  }, [open, plainAsk, aboveDrawn, showKey])
  const userId = useContext(AuthContext)?.user?.id

  const [editing, setEditing] = useState(null)          // { style, seq } while the editor is open
  const openSeq = useRef(0)                             // a new number per opening: Discard must remount the editor even for the same style
  const [editorDirty, setEditorDirty] = useState(false)
  useReloadHold(!!editing && editorDirty, 'an unsaved style')         // lib/quietReload.js
  const [confirmDiscard, setConfirmDiscard] = useState(null)   // { then } while the discard question is up
  const [undo, setUndo] = useState(null)                // { id } of the style just deleted
  const [status, setStatus] = useState('')
  const [problem, setProblem] = useState('')
  const [kindProblem, setKindProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const [adding, setAdding] = useState(false)           // the "Add a note type" form is open
  const [newKind, setNewKind] = useState({ name: '', icon: 'document' })
  const [renaming, setRenaming] = useState(null)        // { id, name }
  const [confirmKind, setConfirmKind] = useState(null)  // id of the kind a Delete is waiting on
  // Focus ENTERS the dialog through its first tabbable control (the Sheet's Close button, as the
  // Keyboard shortcuts dialog does), so NVDA says "Journal styles dialog": focused on the Sheet's panel
  // itself it spoke the name with no role (NVDA row 28, 2026-10-14, production). NOT the title heading:
  // a tabIndex=-1 element is outside useFocusTrap's list, so a first Shift+Tab escaped the modal. The
  // Sheet only focuses its panel when nothing inside already has focus, so this wins its frame.
  const titleRef = useRef(null)
  // Fix round 1 (2g): where focus goes on close. The element that opened the manager, while it is still on the page;
  // when it went away (a link inside the New note window, which closes as the manager opens), never
  // the page itself. Read at close time by the Sheet (`current`).
  // Final fix 2c: where focus was is read during render as the Sheet reads it (memoised on `open`, so once per opening
  // and before any child takes focus), and kept in the ref by an effect: no ref is written during render.
  const focusAtOpen = useMemo(() => (open && typeof document !== 'undefined' ? document.activeElement : null), [open])
  const openedFrom = useRef(null)
  useEffect(() => { if (open) openedFrom.current = focusAtOpen }, [open, focusAtOpen])
  // Final fix I1: the fallbacks prefer a control drawn at EVERY width: the More menu that holds "Manage templates" (on
  // a phone "+ New" is in the page but `display: none`, so focusing it lands on <body>), then "+ New", then the page's
  // own heading (the Daily brief's), then <main> (a note is open: the list's controls are not drawn).
  const returnFocus = useMemo(() => ({
    get current() {
      const o = openedFrom.current
      if (o && o.isConnected && o !== document.body) return o
      return document.querySelector('[data-tour="styles-button"]') || document.querySelector('[data-start-note]')
        || document.querySelector('[data-focus-fallback]') || document.querySelector('main[tabindex="-1"]')
    },
  }), [])
  useEffect(() => {
    if (!open) return
    if (show === 'plain' || show === 'daily') return     // follow-up C: a door asked for the Plain templates group
    const dialog = titleRef.current?.closest('[role="dialog"]')
    focusableWithin(dialog)[0]?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `show` is read at the opening only
  }, [open])
  // Fix round 1 (2f): Escape in Active's "Used in" or Archive panel goes back one level (focus to the row's button), as
  // it does in Archived and Recently deleted (TemplateList); the next Escape closes the manager (the Sheet's own). Held
  // through the same key set TemplateList holds (sheetKeys.js, `myTools.tabEscape`), only while a panel is open, and
  // only while this manager is the topmost sheet (a Preview or share sheet over it handles its own Escape).
  const asideOpen = Boolean(aside)
  const closeAsideRef = useRef(null)
  useEffect(() => {
    if (!asideOpen) return undefined
    const onKey = (e) => {
      if (e.key !== 'Escape' || inOpenList(e.target)) return
      const panel = titleRef.current?.closest('[data-sheet-panel]')
      const panels = document.querySelectorAll('[data-sheet-panel]')
      if (!panel || panels[panels.length - 1] !== panel) return
      e.preventDefault()
      e.stopPropagation()
      closeAsideRef.current?.()
    }
    return holdSheetKeys('myToolsTab', onKey)
  }, [asideOpen])
  const [offerDone, setOfferDone] = useState(false)     // the offer was applied (also kept in offerApplied.js, which outlives this tab)

  const editorHeadRef = useRef(null)
  const openerRef = useRef(null)
  const undoRef = useRef(null)
  const keepEditingRef = useRef(null)
  const rowEls = useRef({})
  const kindRowEls = useRef({})
  const confirmYesRef = useRef(null)
  const newBtnRef = useRef(null)
  const addKindRef = useRef(null)
  const running = useRef(false)
  const pendingFocus = useRef(null)                     // { type: 'opener' | 'undo' | 'row' | 'kindRow' | 'addKind' | 'newTemplate' | 'tab', id? }

  // The editor opened: bring it to the member.
  useEffect(() => {
    const h = editorHeadRef.current
    if (!editing || !h) return
    h.focus()
    h.scrollIntoView?.({ block: 'start' })
  }, [editing])
  useEffect(() => { if (confirmDiscard) keepEditingRef.current?.focus() }, [confirmDiscard])
  useEffect(() => { if (error) logIfUnexpected(error) }, [error])        // a first-load bug of ours: logged once, not per render
  useEffect(() => { if (confirmKind) confirmYesRef.current?.focus() }, [confirmKind])
  // Focus a moved target once it exists (Undo appears, a restored row comes back, the opener is still there).
  useEffect(() => {
    const pf = pendingFocus.current
    if (!pf) return
    if (pf.type === 'opener') {
      pendingFocus.current = null
      // "New template" is drawn anew when the list comes back.
      ;(openerRef.current?.isConnected ? openerRef.current : newBtnRef.current)?.focus()
    } else if (pf.type === 'undo') {
      if (undoRef.current) { pendingFocus.current = null; undoRef.current.focus() }
    } else if (pf.type === 'row') {
      const li = rowEls.current[pf.id]
      if (li) { pendingFocus.current = null; (li.querySelector('button:not(:disabled)') || li).focus() }
    } else if (pf.type === 'kindRow') {
      const b = kindRowEls.current[pf.id]?.querySelector('[data-options]')
      if (b) { pendingFocus.current = null; b.focus() }
    } else if (pf.type === 'addKind') {
      if (addKindRef.current) { pendingFocus.current = null; addKindRef.current.focus() }
    } else if (pf.type === 'newTemplate') {
      if (newBtnRef.current) { pendingFocus.current = null; newBtnRef.current.focus() }
    } else if (pf.type === 'tab') {
      const b = viewRef.current?.querySelector('button')
      if (b) { pendingFocus.current = null; b.focus() }
    }
  })

  if (!on) return null

  const shownView = viewsOn ? view : 'live'
  const kinds = data?.kinds || []
  const ownKinds = kinds.filter((k) => !k.builtin)
  const offline = data?.fromCache === true
  const locked = busy || offline
  const offer = offerData?.offer
  const showOffer = Boolean(offer) && !offline && !offerDone && !offerApplied(userId) && !dismissed(prefs?.notebook_kind_mapping)

  /** Any action but Undo ends the Undo line ("kept until the next action or close"). One at a time. */
  const run = async (fn, { keepUndo = false } = {}) => {
    if (running.current) return
    running.current = true
    setBusy(true); setProblem(''); setKindProblem(''); setStatus('')
    pendingFocus.current = null
    if (!keepUndo) setUndo(null)
    try { await fn() } catch (e) { setProblem(reportError(e)) } finally { running.current = false; setBusy(false) }
  }
  const finish = () => {
    setUndo(null); setStatus(''); setProblem(''); setKindProblem(''); setEditing(null); setConfirmDiscard(null); setConfirmKind(null)
    setAside(null); setAsideError(''); setAdding(false); preview.close()
    // Final fix M4: the next opening starts on Active (a `show` it carries is applied by the opening's own effect), so
    // a view the member closed on is never mounted again for one render (with its list read).
    setView('live')
    starter.reset()
    onClose()
  }
  /** A note made from here is the next thing on screen: the manager closes, then the note opens. */
  const leavingFor = (go) => (go ? (made, meta) => { finish(); go(made, meta) } : null)
  /** Closing over an editor with unsaved changes asks first, in the page (never window.confirm). */
  const close = () => guard(finish)
  /** Anything that would replace or close the editor asks first when it holds unsaved changes. */
  const guard = (then) => {
    if (editing && editorDirty) { setConfirmDiscard({ then }); return }
    then()
  }
  const closeEditor = () => {
    setEditing(null); setEditorDirty(false); setConfirmDiscard(null)     // a waiting discard question has nothing left to ask about
    pendingFocus.current = { type: 'opener' }
  }
  const discard = () => {
    const then = confirmDiscard?.then
    setConfirmDiscard(null); setEditorDirty(false)
    then?.()
  }

  const openEditor = (style, opener) => { setAside(null); openerRef.current = opener || null; openSeq.current += 1; setEditing({ style, seq: openSeq.current }) }
  const editStyle = (s, opener) => run(async () => {
    const out = await getJournalStyle(s.id)
    openEditor(out.style, opener)
  })
  const duplicate = (s, opener, { thenEdit = true } = {}) => run(async () => {
    const full = (await getJournalStyle(s.id)).style
    const body = { name: copyName(full.name), kindId: full.kindId, blocks: full.blocks || [], properties: full.properties || {} }
    if (full.outlineTemplateId) body.outlineTemplateId = full.outlineTemplateId
    if (full.outlineBodyJson) body.outlineBodyJson = full.outlineBodyJson
    // P3a-T10-R6: the server carries the original's community-library provenance to the copy.
    if (!full.builtin) body.duplicateOf = full.id
    const out = await createJournalStyle(body, { via: 'duplicate' })
    await mutate()
    if (viewsOn) refreshUsage()
    if (thenEdit) openEditor(out.style, opener); else setStatus('Template duplicated.')
  })
  const makeDefault = (s) => run(async () => {
    await setDefaultJournalStyle(s.id)
    await mutate()
    setStatus(`“${s.name}” is now the default.`)
  })
  const remove = (s) => run(async () => {
    await deleteJournalStyle(s.id)
    await mutate()
    if (viewsOn) refreshUsage()
    if (editing?.style?.id === s.id) { setEditing(null); setEditorDirty(false); setConfirmDiscard(null) }
    if (aside?.s?.id === s.id) setAside(null)
    pendingFocus.current = { type: 'undo' }            // the row that held focus is gone: Undo is the next stop
    setUndo({ id: s.id, name: s.name })
  })
  // Follow-up C: Archive. A template in notes asks first, with the sentence that says its notes keep it (ArchivePanel);
  // one in no note archives at once.
  const archiveNow = (s) => run(async () => {
    setAsideError('')
    const list = stylesOfKind(data, s.kindId)
    const at = list.findIndex((x) => x.id === s.id)
    const next = list[at + 1] || list[at - 1]
    const got = await archiveTemplate(s.id)
    if (!got.ok) {
      const text = actionFailure(got)
      if (aside?.kind === 'archive') setAsideError(text); else setProblem(text)
      return
    }
    if (editing?.style?.id === s.id) { setEditing(null); setEditorDirty(false); setConfirmDiscard(null) }
    setAside(null)
    await mutate()
    refreshUsage()
    pendingFocus.current = next ? { type: 'row', id: next.id } : { type: 'newTemplate' }
    setStatus(`Archived “${s.name}”. Restore it from Archived.`)
  })
  const askArchive = (s, opener) => guard(() => {
    if (!usedById.has(s.id)) { askArchiveUnknown(s, opener); return }
    if (usedById.get(s.id) > 0) openAside('archive', s, opener)
    else archiveNow(s)
  })
  // Fix round 1 (1): the list's count is unknown, so the panel opens at once, reads this template's own notes, and
  // asks with the real count; a failed read still asks (no number). Archive happens only on the panel's own button.
  const askArchiveUnknown = (s, opener) => {
    const seq = openAside('archive', { ...s, usedIn: null }, opener, { checking: true })
    templateUsedIn(s.id).then((got) => {
      if (asideSeq.current !== seq) return
      const n = got.ok && Array.isArray(got.data?.notes) ? got.data.notes.length : null
      setAside((a) => (a && asideSeq.current === seq ? { ...a, checking: false, s: { ...a.s, usedIn: n } } : a))
    })
  }
  /** One page at a time in the list's place: the editor, or a row's "Used in" list or Archive question. */
  const openAside = (kind, s, opener, extra = {}) => {
    setEditing(null); setEditorDirty(false); setConfirmDiscard(null); setAsideError('')
    openerRef.current = opener || null
    asideSeq.current += 1
    const usedIn = Object.hasOwn(s, 'usedIn') && s.usedIn === null ? null : (usedById.get(s.id) || 0)
    setAside({ kind, ...extra, s: { ...s, usedIn } })
    return asideSeq.current
  }
  const closeAside = () => {
    asideSeq.current += 1
    setAside(null); setAsideError('')
    pendingFocus.current = { type: 'opener' }
  }
  closeAsideRef.current = closeAside
  /** Another view: the Undo line and any panel belong to the view left behind. */
  const showView = (v) => {
    // Final fix M1: through the discard question, "Discard changes" and the list it sat in both go away, so focus goes
    // to the control that chose the list (never left on <body> inside the dialog).
    const asks = Boolean(editing && editorDirty)
    guard(() => {
      setEditing(null); setEditorDirty(false); setConfirmDiscard(null)
      setAside(null); setUndo(null); setStatus(''); setProblem('')
      setView(v)
      if (asks) pendingFocus.current = { type: 'tab', id: v }
    })
  }
  // What a row's "…" does runs with that button as the place to come back to.
  const optionsOf = (id) => rowEls.current[id]?.querySelector('[data-options]') || null
  const restore = () => run(async () => {
    await restoreJournalStyle(undo.id)
    await mutate()
    if (viewsOn) refreshUsage()
    pendingFocus.current = { type: 'row', id: undo.id }
    setUndo(null)
    setStatus('Template restored.')
  }, { keepUndo: true })
  const saved = (s) => {
    setUndo(null); setProblem('')
    setStatus(s?.name ? `Saved “${s.name}”.` : 'Saved the template.')
    closeEditor()
    mutate()
    if (viewsOn) refreshUsage()
  }

  const addKind = (e) => {
    e.preventDefault()
    if (!newKind.name.trim()) { setKindProblem('Give the note type a name.'); return }
    run(async () => {
      try {
        await createKind({ name: newKind.name.trim(), icon: newKind.icon })
      } catch (err) { setKindProblem(reportError(err)); return }
      setNewKind({ name: '', icon: 'document' })
      setAdding(false)
      await mutate()
      pendingFocus.current = { type: 'addKind' }
      setStatus('Note type added.')
    })
  }
  const saveRename = (e) => {
    e.preventDefault()
    run(async () => {
      try {
        await updateKind(renaming.id, { name: renaming.name.trim() })
      } catch (err) { setKindProblem(reportError(err)); return }
      setRenaming(null)
      await mutate()
      setStatus('Note type renamed.')
    })
  }
  const removeKind = (k) => run(async () => {
    setConfirmKind(null)
    const at = ownKinds.findIndex((x) => x.id === k.id)
    const next = ownKinds[at + 1] || ownKinds[at - 1]
    let out
    try { out = await deleteKind(k.id) } catch (err) { setKindProblem(reportError(err)); pendingFocus.current = { type: 'kindRow', id: k.id }; return }       // the server's own sentence
    await mutate()
    pendingFocus.current = next ? { type: 'kindRow', id: next.id } : { type: 'addKind' }
    const n = out?.purgedDeletedStyles || 0
    setStatus(n ? `Note type deleted. ${plural(n, 'template you had deleted', 'templates you had deleted')} for it ${n === 1 ? 'was' : 'were'} removed for good.` : 'Note type deleted.')
  })

  const applyOffer = () => run(async () => {
    const ids = Array.from(blockedNoteIds || [])
    const asked = offer?.total ?? 0
    const out = await applyMappingOffer(ids)
    const count = out.count ?? (out.notes || []).length
    const skipped = out.skipped || []
    const lockedN = skipped.filter((s) => (s.reason ?? 'locked') === 'locked').length
    // Held back for unsent offline work: what the response says, and whatever it left unaccounted for
    // among the notes the offer counted (the excluded ids are never sent to the server's count).
    const unsent = skipped.length - lockedN + (ids.length ? Math.max(0, asked - count - skipped.length) : 0)
    setOfferDone(true)                                  // never ask again: the server still counts the notes it skipped
    markOfferApplied(userId)                            // ...and not on the next visit either (this tab remounts)
    globalMutate((k) => typeof k === 'string' && k.startsWith('/api/j2/notes'))
    setStatus(
      `Set the note type on ${plural(count, 'note', 'notes')}.`
      + (lockedN ? ` ${plural(lockedN, 'locked note', 'locked notes')} ${lockedN === 1 ? 'was' : 'were'} left as ${lockedN === 1 ? 'it was' : 'they were'}.` : '')
      + (unsent ? ` ${plural(unsent, 'note', 'notes')} with unsent changes ${unsent === 1 ? 'was' : 'were'} left for later.` : ''))
  })
  // A literal key, so usePreferences.additionsOnly can see which preference this writes (both the read and
  // the write are pinned by StylesManager.test.jsx's "Not now" case).
  const notNow = () => { setPref('notebook_kind_mapping', 'dismissed') }

  const inPage = Boolean(editing || aside)              // the editor, "Used in" or the archive question, in the list's place
  const nameOf = new Map(kinds.map((k) => [k.id, k.name]))
  const iconOf = new Map(kinds.map((k) => [k.id, iconFor(k)]))
  const all = kinds.flatMap((k) => stylesOfKind(data, k.id))
  const own = all.filter((s) => !s.builtin)
  const builtIn = all.filter((s) => s.builtin)
  // Which type a template is for, and whether new notes of that type start from it: said only where there is a choice.
  const typeFact = (s) => {
    const type = nameOf.get(s.kindId)
    if (s.isDefault && stylesOfKind(data, s.kindId).length > 1) return type === s.name ? 'Default' : `Default for ${type}`
    return type === s.name ? null : type
  }
  const defaultRow = (s) => !s.isDefault && { key: 'default', label: 'Set as default', run: () => makeDefault(s) }
  const ownRow = (s) => {
    const used = usedById.has(s.id) ? usedById.get(s.id) : null
    return (
      <ItemRow key={s.id} liRef={(el) => { if (el) rowEls.current[s.id] = el; else delete rowEls.current[s.id] }}
        icon={iconOf.get(s.kindId)} name={s.name} nameProps={{ 'data-template-name': '' }}
        facts={[typeFact(s), viewsOn && used !== null && usedInText(used), viewsOn && creditText(usageById.get(s.id))]}
        label={`Edit ${s.name}`} disabled={offline} onPress={(e) => { const opener = e.currentTarget; guard(() => editStyle(s, opener)) }}
        side={(
          <MoreMenu name={s.name} disabled={offline} items={[
            { key: 'duplicate', label: 'Duplicate', run: () => duplicate(s, optionsOf(s.id), { thenEdit: false }) },
            defaultRow(s),
            libraryOn && !s.sourceGalleryId && { key: 'share', label: 'Share to the Template library', run: () => setSharing(s) },
            used > 0 && { key: 'used', label: usedInText(used), run: () => guard(() => openAside('usedIn', s, optionsOf(s.id))) },
            viewsOn && { key: 'archive', label: 'Archive', run: () => askArchive(s, optionsOf(s.id)) },
            { key: 'delete', label: 'Delete', className: p.bad, run: () => remove(s) },
          ]} />
        )} />
    )
  }
  const builtInRow = (s) => (
    <ItemRow key={s.id} liRef={(el) => { if (el) rowEls.current[s.id] = el; else delete rowEls.current[s.id] }}
      icon={iconOf.get(s.kindId)} name={s.name} nameProps={{ 'data-template-name': '' }} facts={[typeFact(s)]}
      label={`Show ${s.name}`} onPress={() => preview.show(s)}
      side={(
        <MoreMenu name={s.name} disabled={offline} items={[
          { key: 'edit', label: 'Duplicate to edit', run: () => guard(() => duplicate(s, optionsOf(s.id))) },
          defaultRow(s),
        ]} />
      )} />
  )
  const kindRow = (k) => {
    if (renaming?.id === k.id) {
      return (
        <form className={p.renameRow} onSubmit={saveRename} aria-label={`Rename ${k.name}`}>
          <input type="text" className={p.input} aria-label={`New name for ${k.name}`} value={renaming.name} maxLength={MAX_KIND_NAME}
            autoFocus onChange={(e) => setRenaming({ ...renaming, name: e.target.value })} />
          <button type="submit" className={`${p.btn} ${p.main}`} disabled={locked}>Save name</button>
          <button type="button" className={p.btn}
            onClick={() => { pendingFocus.current = { type: 'kindRow', id: k.id }; setRenaming(null) }}>Cancel</button>
        </form>
      )
    }
    if (confirmKind === k.id) {
      return (
        <div className={`${p.actions} ${p.inset}`} role="group" aria-label={`Delete the note type ${k.name}?`}>
          <span className={p.note}>{`Delete the note type “${k.name}”? Templates you deleted that used it are removed permanently.`}</span>
          <button type="button" ref={confirmYesRef} className={`${p.btn} ${p.danger}`} disabled={locked}
            aria-label={`Yes, delete note type ${k.name}`} onClick={() => removeKind(k)}>Delete</button>
          <button type="button" className={p.btn} aria-label={`Keep note type ${k.name}`}
            onClick={() => { pendingFocus.current = { type: 'kindRow', id: k.id }; setConfirmKind(null) }}>Keep</button>
        </div>
      )
    }
    return (
      <div className={p.row}>
        <span className={p.rowMain} data-plain-row="">
          <UIcon name={iconFor(k)} size={16} gold={false} className={p.rowIcon} />
          <span className={p.rowName}>{k.name}</span>
        </span>
        <MoreMenu name={k.name} disabled={offline} items={[
          { key: 'rename', label: 'Rename', run: () => { setKindProblem(''); setConfirmKind(null); setRenaming({ id: k.id, name: k.name }) } },
          { key: 'delete', label: 'Delete', className: p.bad, run: () => { setKindProblem(''); setRenaming(null); setConfirmKind(k.id) } },
        ]} />
      </div>
    )
  }

  return (
    <Window open={open} onClose={close} title={<h2 ref={titleRef} style={{ margin: 0, font: 'inherit' }} data-tour="styles-manager">Manage templates</h2>}
      maxWidth={640} steady returnFocusTo={returnFocus}>
      <div className={styles.wrap}>
        {open && libraryOn && inRouter && <LibraryUpdateParam onFound={setLinkedUpdate} />}
        <div className={styles.stickyTop} data-empty={undo || status || problem || confirmDiscard ? undefined : 'true'}>
          <div role="status" aria-live="polite">
            {undo ? (
              <p className={p.band}>
                <span>{viewsOn ? `Deleted “${undo.name}”. Moved to Recently deleted.` : `Deleted “${undo.name}”.`}</span>
                <button type="button" ref={undoRef} className={p.btn} onClick={restore} disabled={busy}>Undo</button>
              </p>
            ) : status ? <p className={p.band}>{status}</p> : null}
          </div>
          {confirmDiscard && (
            <section className={p.band} aria-label="Unsaved changes">
              <span>Discard your unsaved changes to this template?</span>
              <button type="button" ref={keepEditingRef} className={p.btn}
                onClick={() => { setConfirmDiscard(null); document.getElementById('js-name')?.focus() }}>Keep editing</button>
              <button type="button" className={`${p.btn} ${p.danger}`} onClick={discard}>Discard changes</button>
            </section>
          )}
          {problem && <p role="alert" className={p.error}>{problem}</p>}
        </div>

        {!inPage && (
          <div className={p.bar}>
            <button type="button" ref={newBtnRef} className={`${p.btn} ${p.main}`} disabled={offline || !kinds.length} data-tour="styles-new"
              onClick={(e) => {
                const opener = e.currentTarget
                setUndo(null); setStatus(''); setView('live'); openEditor(newDraftStyle(kinds[0]?.id), opener)
              }}>
              <UIcon name="plus" size={16} gold={false} /> New template
            </button>
            {libraryOn && <LibraryDoor label="Template library" className={p.btn} library={{ onUseNow: leavingFor(onUsePlain), landNote: leavingFor(onLandNote) }} />}
            <span className={p.barEnd}>
              {viewsOn && (
                <span ref={viewRef}>
                  <ChoiceMenu value={shownView} ariaLabel="Show" btnClassName={p.quietChoice} onChange={showView}
                    options={MANAGER_VIEWS.map(([k, label]) => ({ value: k, label }))} />
                </span>
              )}
              <MoreMenu name="Manage templates" label="Options for your templates"
                items={[starter.on && { key: 'packs', label: 'Starter packs', run: () => { showView('live'); starter.open() } }]} />
            </span>
          </div>
        )}

        {/* Final fix I2: keyed by the view, so a page opened in Archived ("Delete", "Used in") never survives
            the switch to Recently deleted: each view starts on its own list. */}
        {shownView !== 'live' ? (
          <TemplateList key={shownView} filter={shownView} onCloseAll={finish} onChanged={() => { mutate(); refreshUsage() }} />
        ) : (
          <>
            {editing && (
              <>
                <PanelHead title={editing.style.id ? 'Edit template' : 'New template'} backLabel={BACK_LABEL} headRef={editorHeadRef}
                  focusHeading={false} onBack={() => guard(closeEditor)} />
                <StyleEditor key={editing.seq} style={editing.style} kinds={kinds} offline={offline}
                  onSaved={saved} onCancel={closeEditor} onDirtyChange={setEditorDirty} />
              </>
            )}
            {!editing && aside?.kind === 'usedIn' && (
              <UsedInList d={aside.s} kind="template" onBack={closeAside} onNavigate={finish} backLabel={BACK_LABEL} />
            )}
            {!editing && aside?.kind === 'archive' && (
              <ArchivePanel d={aside.s} onBack={closeAside} onArchive={archiveNow} busy={busy} error={asideError}
                checking={Boolean(aside.checking)}
                sentence={aside.s.usedIn === null && !aside.checking ? ARCHIVE_UNKNOWN_SENTENCE : null} />
            )}

            {/* Fix round 1 (2c): always drawn (hidden behind a page), so the plain templates, which read their own list,
                keep ONE place whether the other templates' read is loading, failed or answered. */}
            <div className={styles.lists} hidden={inPage} data-starter-offer={starter.settled ? 'settled' : 'deciding'}>
              {offline && (data || !error) && (
                <p className={p.note}>You are offline. These are the templates saved on this device. Making or changing a template needs a connection.</p>
              )}
              {data && starter.show && <StarterPackOffer onClose={starter.close} offline={offline} />}
              {showOffer && (
                <section className={p.band} aria-label="Set Note type from Research type">
                  <span className={p.bandText}>{`You have ${plural(offer.total, 'note', 'notes')} with a Research type. Set their Note type to match?`}</span>
                  <span className={p.actions}>
                    <button type="button" className={p.btn} onClick={applyOffer} disabled={locked}>Set note types</button>
                    <button type="button" className={`${p.btn} ${p.ghost}`} onClick={notNow}>Not now</button>
                  </span>
                </section>
              )}
              {libraryOn && updates.length > 0 && (
                <section className={p.group} aria-labelledby="js-library-updates">
                  <div className={p.groupHead}><h3 id="js-library-updates" className={p.label}>Updates from the Template library</h3></div>
                  <ul className={p.list}>
                    {updates.map((u) => (
                      <ItemRow key={u.styleId} icon="library" name={u.styleName} facts={['Changed by its author']}
                        side={(
                          <button type="button" className={p.btn} disabled={locked} onClick={() => setUpdating(u.styleId)}
                            aria-label={`Review the update to ${u.styleName}`}>Review update</button>
                        )} />
                    ))}
                  </ul>
                </section>
              )}

              <div className={styles.lists} data-tour="styles-kinds">
                <section className={p.group} aria-labelledby="js-own-templates">
                  <div className={p.groupHead}><h3 id="js-own-templates" ref={ownHeadRef} tabIndex={-1} className={p.label}>Your templates</h3></div>
                  {isLoading && !data && <p className={`${p.note} ${p.inset}`}>Loading your templates…</p>}
                  {error && !data && <LoadFailed what="your templates" error={error} onRetry={() => mutate()} />}
                  {own.length > 0 && <ul className={p.list}>{own.map(ownRow)}</ul>}
                  <PlainTemplatesManage busy={locked} headRef={ownHeadRef}
                    empty={data && own.length === 0 ? PLAIN_COPY.empty : null}
                    onUse={onUsePlain ? (t) => guard(() => { finish(); onUsePlain(t) }) : null}
                    focusAsk={plainAsk && plainServed !== showKey ? { target: show, n: showKey } : null}
                    onLanded={() => setPlainServed(showKey)} />
                </section>
                {builtIn.length > 0 && (
                  <section className={p.group} aria-labelledby="js-built-in">
                    <div className={p.groupHead}><h3 id="js-built-in" className={p.label}>Built-in templates</h3></div>
                    <ul className={p.list}>{builtIn.map(builtInRow)}</ul>
                  </section>
                )}
              </div>

              {data && (
                <section className={p.group} aria-labelledby="js-own-kinds">
                  <div className={p.groupHead}>
                    <h3 id="js-own-kinds" className={p.label}>Your note types</h3>
                    <button type="button" ref={addKindRef} className={`${p.btn} ${p.ghost}`} aria-expanded={adding} disabled={offline}
                      onClick={() => { setKindProblem(''); setAdding((v) => !v) }}>Add a note type</button>
                  </div>
                  {adding && (
                    <form className={`${p.stack} ${p.inset}`} onSubmit={addKind} aria-label="Add a note type">
                      <label className={p.field}>
                        New note type name
                        <input id="js-kind-name" className={p.input} type="text" value={newKind.name} maxLength={MAX_KIND_NAME} autoFocus
                          onChange={(e) => setNewKind({ ...newKind, name: e.target.value })} />
                      </label>
                      <KindIconPicker value={newKind.icon} onChange={(icon) => setNewKind((k) => ({ ...k, icon }))} />
                      <div className={p.actions}>
                        <button type="submit" className={`${p.btn} ${p.main}`} disabled={locked}>Add note type</button>
                      </div>
                    </form>
                  )}
                  {ownKinds.length === 0 && !adding && (
                    <p className={`${p.note} ${p.inset}`}>A note type of your own gets its own templates and its own row in New note.</p>
                  )}
                  <ul className={p.list}>
                    {ownKinds.map((k) => (
                      <li key={k.id} ref={(el) => { if (el) kindRowEls.current[k.id] = el; else delete kindRowEls.current[k.id] }}>{kindRow(k)}</li>
                    ))}
                  </ul>
                  {kindProblem && <p role="alert" className={`${p.error} ${p.inset}`}>{kindProblem}</p>}
                </section>
              )}
            </div>
          </>
        )}
      </div>
      <StylePreview preview={preview} />
      {sharing && (
        <ShareStyleForm style={sharing} onClose={() => setSharing(null)}
          onShared={(sentence) => { setSharing(null); setUndo(null); setProblem(''); setStatus(sentence) }} />
      )}
      {updating && (
        <LibraryUpdateSheet styleId={updating} onClose={() => setUpdating(null)}
          onApplied={(st) => {
            setUpdating(null); setUndo(null); setProblem('')
            pendingFocus.current = { type: 'row', id: st?.id || updating }
            const name = st?.name || 'your copy'
            setStatus(`Updated “${name}”.`)
          }} />
      )}
    </Window>
  )
}
