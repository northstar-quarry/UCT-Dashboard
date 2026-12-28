// The Template library: what UCT and other members shared, inside its own window (library/LibrarySheet.jsx, and
// Customize's door, layout/LayoutLibraryDoor.jsx).
//
// One row at the top: a search field, ONE Filter button and the sort. The Filter menu holds what is shown (everything,
// the authors the member follows, their own shared items, and for an admin the review queue) and the three filters
// (type, trading style, category). Below it, "UCT picks" (featured) above "From members", every item on the same card
// (LibraryCard, the ONE dispatcher; library/ItemCard.jsx draws it): its name, one line, Preview and Use, the rest in
// its "…". An author's page (AuthorView) and the other views take the list's place, each with a way back.
//
// ⛔ An outline's "Use" COPIES it into Your templates (the server does it), then hands the copy to `onUseNow`, the
// SAME door every member template already uses, so a shared outline is never a second way to create a note. Without
// that door the card keeps the copy only ("Add to my templates").
// ⛔ Every failure is a sentence on screen (role="alert"); nothing fails silently.
//
// With the style library's switch (notebook_style_library_enabled) off, only outlines are listed: no type or trading
// style filter, no Following, no author's page.
// ⛔ The library's cards and AuthorView are imported only inside this lazy chunk, so none of the library is in the
// Notebook's first open (R-P3-5). styleLibrary.js is also read by the lazy Styles manager.
// P4b Task 7: Page layouts show only while the list answer says `capabilities.layoutSharing`, and the message host
// renders a message's `action` (Undo) as a button beside its text.
import { Suspense, useEffect, useId, useRef, useState } from 'react'
import {
  GALLERY_CATEGORIES, GALLERY_SORTS, REPORT_REASONS, STATUS_LABELS,
  copyGalleryTemplate, getGalleryTemplate, reportGalleryTemplate,
  unpublishFromGallery, useTemplateGallery,
} from '../../lib/templateGallery'
import {
  EXAMPLE_NOTE_TYPE, LIBRARY_SORTS, TRADING_STYLES, isLinkableStyleItem, offeredItemTypes, previewLibraryStyle,
  useLibraryFeed, useLibraryList,
} from '../../lib/styleLibrary'
import { styleLibraryEnabled } from '../../lib/styleLibraryFlag'
import { NOTEBOOK_EVENTS, trackNotebookEvent } from '../../lib/notebookTelemetry'
import { TOOLBAR_ICON } from '../../lib/notebookIcons'
import TemplatePreview from './TemplatePreview'
import { outlineWithBlockNames } from '../../lib/templateSlots'
// P3b Task 6: a style's Preview, with its examples ("In use"). Imported HERE only, so it ships inside this lazy chunk.
import StyleItemPreview from './styles/StyleItemPreview'
import { refusalSentence } from './StyleLibraryCard'
import LibraryCard from './LibraryCard'
import { useAdminRows } from './GalleryAdminActions'
import AuthorView from './AuthorView'
import { MenuRows, useMenuButton } from './NewNoteMenu'
import lazyChunk from '../../lib/lazyChunk'
import TemplateGalleryReviewPanel from '../../../../components/admin/TemplateGalleryReviewPanel'
import Sheet from '../../../../components/mobile/Sheet'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import UIcon from '../../../../components/ui/UIcon'
import { useHasCoarsePointer } from '../../../../hooks/useBreakpoint'
import LoadFailed from '../LoadFailed'
import styles from './TemplateGallery.module.css'
import p from './library/parts.module.css'
// Notebook widgets wave 11 (Task 11.16): a listed widget, routine or tracker's Use is the adoption sheet, loaded on
// demand, only while wave 11 is on.
import { widgetsWaveOn, doorLostSentence } from '../../lib/notebookWidgetsFlags'
import LibraryCardFacts, { ADOPT_KIND, cardLine } from './library/LibraryCardFacts'
import ItemCard from './library/ItemCard'
// Task 11.18: a listed widget, routine or tracker's Helpful (the 3-day rule's sentence is said under it, W11-R8).
import { useHelpfulToggle } from './useHelpfulToggle'
// An official template's own preview (its outline, then the member's data), the one the New note window opens.
import TemplateDetailSheet from './library/TemplateDetailSheet'

const ALL = ''

/** The Report form: a reason, and anything a moderator should know. */
export function ReportForm({ item, onDone }) {
  const uid = useId()
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [working, setWorking] = useState(false)
  const [error, setError] = useState(null)
  const submit = async (e) => {
    e.preventDefault()
    if (!reason || working) return
    setWorking(true)
    setError(null)
    try {
      const out = await reportGalleryTemplate(item.id, { reason, note })
      onDone(out?.already
        ? `You've already reported “${item.title}”. A moderator will look at it.`
        : `Thanks. A moderator will review “${item.title}”.`)
    } catch (err) {
      setError(refusalSentence(err, "Couldn't send that report. Try again."))
      setWorking(false)
    }
  }
  return (
    <form className={styles.form} onSubmit={submit} aria-label={`Report ${item.title}`}>
      <div className={p.field}>
        <span id={`${uid}-reason`}>Why are you reporting it?</span>
        <ChoiceMenu value={reason} ariaLabel="Why are you reporting it?" onChange={setReason} btnClassName={p.choiceBtn}
          options={[{ value: '', label: 'Choose a reason' }, ...REPORT_REASONS.map((r) => ({ value: r.key, label: r.label }))]} />
      </div>
      <label className={p.field} htmlFor={`${uid}-note`}>
        <span>Anything a moderator should know (optional)</span>
        <textarea id={`${uid}-note`} className={p.input} rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      {error && <p className={p.error} role="alert">{error}</p>}
      <div className={p.actions}>
        <button type="submit" className={`${p.btn} ${p.main}`} disabled={!reason || working}>Send report</button>
      </div>
    </form>
  )
}

/** The Report form in a small window of its own, opened from an item's "…". */
export function ReportSheet({ item, onClose, onDone, returnFocusTo }) {
  return (
    <Sheet open onClose={onClose} title={`Report “${item.title}”`} labelledByTitle maxWidth={420} className={p.window}
      returnFocusTo={returnFocusTo}>
      <ReportForm item={item} onDone={(text) => { onClose(); onDone(text) }} />
    </Sheet>
  )
}

export function GalleryCard({ item, isAdmin, busy, onPreview, onUse, onAdd, onChanged, onMessage, onOpenAuthor }) {
  const uid = useId()
  const [reporting, setReporting] = useState(false)
  const optionsRef = useRef(null)
  // Wave 11 (Task 11.16): a tool type is made the member's through the adoption sheet, which is its preview too (their
  // own data, every choice), so its card has no Preview of its own.
  const adoptKind = widgetsWaveOn(11) ? ADOPT_KIND[item.itemType] : undefined
  const { helped, voting, toggleHelpful, daysNote } = useHelpfulToggle(item, onMessage)
  const helpfulOffered = Boolean(adoptKind) && !item.mine
  const adminRows = useAdminRows({ item, isAdmin, onChanged, onMessage })
  const openAdopt = async () => {
    try {
      const mod = await import('./library/openAdoptSheet')
      mod.openAdoptSheet({ galleryId: item.id, kind: adoptKind })
    } catch {
      onMessage?.({ tone: 'error', text: doorLostSentence() })
    }
  }
  const menu = [
    !adoptKind && onUse && { key: 'add', label: 'Add to my templates', run: () => onAdd(item), disabled: busy },
    helpfulOffered && { key: 'helpful', label: 'Helpful', toggle: true, checked: helped, run: toggleHelpful, disabled: voting },
    !item.mine && !item.firm && item.authorHandle && onOpenAuthor && {
      key: 'author', label: `More from ${item.author}`, run: () => onOpenAuthor(item.authorHandle, item.id),
      render: (props, content) => <button {...props} data-author-door={item.authorHandle}>{content}</button>,
    },
    !item.mine && { key: 'report', label: 'Report', run: () => setReporting(true) },
    ...adminRows,
  ]
  return (
    <ItemCard item={item} line={cardLine(item)} busy={busy} menu={menu} menuRef={optionsRef}
      onPreview={adoptKind ? null : () => onPreview(item)}
      onUse={adoptKind ? openAdopt : () => (onUse || onAdd)(item)} useLabel={adoptKind || onUse ? 'Use' : 'Add to my templates'}
      status={(
        <>
          {helpfulOffered && (
            <p className={daysNote ? p.note : 'sr-only'} id={`${uid}-helpful-days`} role="status" data-helpful-days="">{daysNote}</p>
          )}
          {reporting && <ReportSheet item={item} onClose={() => setReporting(false)} returnFocusTo={optionsRef}
            onDone={(text) => onMessage({ tone: 'ok', text })} />}
        </>
      )} />
  )
}

function statusText(item) {
  if (item.hidden) return 'Hidden by a moderator'
  return STATUS_LABELS[item.status] || item.status
}

// P3b: with the library on, the list is read through the library's hook (the same key), which also reads the server's
// `capabilities.exampleNotes`: an approved or pending style of the author's carries "Add an example note" (ruling
// P3b-R7), and the author's example notes are rows here too, with their status and any reviewer note (P3b-R12).
// The latched switch picks the hook once for the life of the tab, as TemplateGallery's own list does.
const EXAMPLE_ROW_NOTE = 'Example note'
// Loaded on demand, so the door's chunk is named only inside this lazy chunk (AddExampleNoteDoor.jsx says why).
const AddExampleNoteDoor = lazyChunk(() => import('./styles/AddExampleNoteDoor'))

function MySubmissions({ onMessage }) {
  const uid = useId()
  const useMine = styleLibraryEnabled() ? useLibraryList : useTemplateGallery
  const { templates, error, isLoading, refresh, exampleNotes = false } = useMine({ section: 'mine' })
  const [confirm, setConfirm] = useState(null)
  const [working, setWorking] = useState(false)
  // FIN-A11Y (review R4, M-4): Unpublish swaps itself for a confirm row and "Keep it" swaps
  // back; each removes the button that had focus. Focus follows: into the confirm row on
  // "Keep it" (the safe answer), and back to that template's Unpublish button after.
  const listRef = useRef(null)
  const focusRef = useRef(null) // { id, on: 'keep' | 'open' }
  useEffect(() => {
    const want = focusRef.current
    if (!want) return
    const row = [...(listRef.current?.querySelectorAll('[data-gallery-row]') || [])]
      .find((el) => el.getAttribute('data-gallery-row') === want.id)
    const el = row?.querySelector(`[data-gallery-focus="${want.on}"]`)
    if (!el) return
    focusRef.current = null
    el.focus()
  }, [confirm])
  const askUnpublish = (item) => { focusRef.current = { id: item.id, on: 'keep' }; setConfirm(item.id) }
  const keep = (item) => { focusRef.current = { id: item.id, on: 'open' }; setConfirm(null) }
  const unpublish = async (item) => {
    setWorking(true)
    try {
      await unpublishFromGallery(item.id)
      setConfirm(null)
      onMessage({ tone: 'ok', text: `Unpublished “${item.title}”. Copies other members made are theirs and stay.` })
      refresh()
    } catch (err) {
      onMessage({ tone: 'error', text: refusalSentence(err, `Couldn't unpublish “${item.title}”. It is still in the library.`) })
    } finally {
      setWorking(false)
    }
  }
  if (error) return <LoadFailed what="what you shared" error={error} onRetry={refresh} />
  if (isLoading && !templates.length) return <p className={p.note} role="status">Loading what you shared…</p>
  if (!templates.length) {
    return (
      <p className={p.note}>
        {"You haven't shared a template yet. In Manage templates, open a template's options and choose Share."}
      </p>
    )
  }
  return (
    <ul ref={listRef} className={styles.list} aria-label="Shared by you">
      {templates.map((item) => (
        <li key={item.id} className={styles.mine} data-gallery-mine={item.status} data-gallery-row={item.id}>
          <div className={styles.mineHead}>
            <h4 className={p.cardTitle} id={`${uid}-${item.id}`}>{item.title}</h4>
            <span className={styles.status} data-status={item.hidden ? 'hidden' : item.status}>{statusText(item)}</span>
            {item.itemType === EXAMPLE_NOTE_TYPE && <span className={styles.status}>{EXAMPLE_ROW_NOTE}</span>}
            {confirm !== item.id && (
              <span className={styles.mineEnd}>
                {exampleNotes && isLinkableStyleItem(item) && (
                  <span data-example-door="">
                    <Suspense fallback={null}>
                      <AddExampleNoteDoor styleItemId={item.id} describedBy={`${uid}-${item.id}`}
                        onSent={(text) => { onMessage({ tone: 'ok', text }); refresh() }} />
                    </Suspense>
                  </span>
                )}
                <button type="button" className={`${p.btn} ${p.ghost}`} onClick={() => askUnpublish(item)}
                  aria-label={`Unpublish ${item.title}`} data-gallery-focus="open">Unpublish</button>
              </span>
            )}
          </div>
          {/* R-P3-3's client half (final review I-1). An APPROVED row carries a note only after a declined
              update (approve and a new share both clear it), so the author reads why; a held update is said too. */}
          {item.status === 'approved' && item.reviewNote && (
            <p className={p.note}>Your last update was not approved. The listed version is unchanged.</p>
          )}
          {(item.status === 'rejected' || item.status === 'approved') && item.reviewNote && (
            <p className={p.note}>Reviewer: {item.reviewNote}</p>
          )}
          {item.status === 'approved' && item.hasRevision && (
            <p className={p.note}>An update is waiting for review. The listed version stays until then.</p>
          )}
          {confirm === item.id && (
            <div className={p.actions} role="group" aria-label={`Unpublish ${item.title}?`}>
              <span className={p.note}>
                {item.itemType === EXAMPLE_NOTE_TYPE
                  ? `Withdraw the example “${item.title}”? It will no longer show on your template.`
                  : <>Take “{item.title}” out of the library?</>}
              </span>
              <button type="button" className={`${p.btn} ${p.danger}`} disabled={working}
                onClick={() => unpublish(item)}>Unpublish</button>
              <button type="button" className={p.btn} onClick={() => keep(item)} data-gallery-focus="keep">Keep it</button>
            </div>
          )}
        </li>
      ))}
    </ul>
  )
}

/** The heading a view other than the list stands under. */
const VIEW_TITLES = Object.freeze({ following: 'From authors you follow', mine: 'Shared by you', review: 'Review queue' })

export default function TemplateGallery({ onUseNow, busy = false, initialType = '', landNote = null }) {
  const uid = useId()
  const wrapRef = useRef(null)
  // The latched switch: it cannot change for the life of the tab, so the list hook below is chosen once.
  const libraryOn = styleLibraryEnabled()
  const [view, setView] = useState('browse')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState(ALL)
  const [sort, setSort] = useState('newest')
  // The layout half of the type rule is settled by the list answer (the effect below falls back to All); the wave 11
  // half is latched now, so a door can never open the library on a tool type while wave 11 is off (W11-R17).
  const [itemType, setItemType] = useState(() => (libraryOn && offeredItemTypes({ layoutSharing: true }).some((t) => t.key === initialType) ? initialType : ALL))
  const [tradingStyle, setTradingStyle] = useState(ALL)
  const [author, setAuthor] = useState(null) // an authorHandle, while their page is open
  const [preview, setPreview] = useState(null)
  const [message, setMessage] = useState(null) // { tone, text, made? }
  const [using, setUsing] = useState(false)
  const returnTo = useRef(null)
  const coarse = useHasCoarsePointer()
  const filterMenu = useMenuButton()

  // Back from an author's page: focus goes back to the "…" of the card that opened it.
  useEffect(() => {
    if (author || !returnTo.current) return
    const id = returnTo.current
    returnTo.current = null
    const card = [...(wrapRef.current?.querySelectorAll('[data-gallery-id]') || [])].find((el) => el.dataset.galleryId === String(id))
    ;(card?.querySelector('[data-options]') || wrapRef.current?.querySelector('button, input'))?.focus()
  }, [author])

  // P3a Task 11: `library_viewed`, once per view change while the switch is on. The view is the one on screen
  // (an author's page over Browse or Following reads 'author'); the member's own items and the review queue are not
  // library views and send nothing. Changing the type changes what the view shows, so it counts as a change.
  // ⛔ Enums only: never the author's handle, a query or an item.
  // An author's page lists every type whatever Browse had on, so it reads type 'all' (final review M-2).
  // ⚠️ Every open of the library counts ONE 'browse', whatever the member opened it for. Read the browse count as
  // "library opens", not "browsing".
  const libraryView = !libraryOn ? null : author ? 'author' : view === 'browse' || view === 'following' ? view : null
  const libraryType = libraryView === 'author' ? 'all' : (itemType || 'all')
  // The dependency list IS the "once per change": a re-render that moves neither sends nothing.
  useEffect(() => {
    if (libraryView) trackNotebookEvent(NOTEBOOK_EVENTS.LIBRARY_VIEWED, { type: libraryType, view: libraryView })
  }, [libraryView, libraryType])

  const filters = libraryOn ? { q: query, category, sort, type: itemType, tradingStyle } : { q: query, category, sort }
  // Both hooks are one useSWR call over the gallery's list URL; with the switch off it is today's hook.
  const useList = libraryOn ? useLibraryList : useTemplateGallery
  const browsing = view === 'browse' && !author
  const picks = useList({ ...filters, section: 'picks' }, { enabled: browsing })
  const all = useList(filters, { enabled: browsing })
  const feed = useLibraryFeed({ enabled: libraryOn && view === 'following' && !author })
  const adminSeen = picks.isAdmin || all.isAdmin
  // Held while no list is asked (the other views), as the layout switch is below.
  const [isAdmin, setIsAdmin] = useState(false)
  if (adminSeen && !isAdmin) setIsAdmin(true)
  const community = all.templates.filter((t) => !t.featured)
  // P4b: the layout-sharing switch as the last list answer reported it, held while no list is asked (an author's
  // page, Following), so a layout row there renders by the same answer. No answer yet is not "off".
  const sharingAnswer = !libraryOn ? null : all.answered ? all.layoutSharing : picks.answered ? picks.layoutSharing : null
  const [layoutSharing, setLayoutSharing] = useState(false)
  if (sharingAnswer !== null && sharingAnswer !== layoutSharing) setLayoutSharing(sharingAnswer)
  // X11: Page layouts (from `initialType`, or a stale tab) goes back to All once an answer says sharing is
  // off -- or the typed list is refused (a 400 carries no capabilities) and the untyped one then decides.
  const layoutsRefused = itemType === 'page_layout' && (all.error?.status === 400 || picks.error?.status === 400)
  useEffect(() => {
    if (itemType === 'page_layout' && (sharingAnswer === false || layoutsRefused)) setItemType(ALL)
  }, [itemType, sharingAnswer, layoutsRefused])
  const refresh = () => { picks.refresh(); all.refresh() }
  const chooseView = (key) => { setAuthor(null); setView(key) }
  const chooseType = (key) => { setItemType(key); if (key === 'outline') setTradingStyle(ALL) }
  const openAuthor = (handle, itemId) => { if (handle) { returnTo.current = itemId; setAuthor(handle) } }
  const clearFilters = () => { setItemType(ALL); setTradingStyle(ALL); setCategory(ALL) }

  /** Copy an outline into the member's templates, then (Use) make a note from the copy. */
  const copy = async (item, thenUse) => {
    if (using) return
    setUsing(true)
    setMessage(null)
    try {
      const out = await copyGalleryTemplate(item.id)
      setPreview(null)
      if (thenUse) { onUseNow(out.template); return }
      const added = out?.properties?.added || []
      setMessage({
        tone: 'ok',
        text: `Added “${out.template.name}” to your templates.${added.length ? ` New properties: ${added.join(', ')}.` : ''}`,
        made: out.template,
      })
    } catch (err) {
      setMessage({ tone: 'error', text: refusalSentence(err, `Couldn't add “${item.title}” to your templates. Nothing was changed.`) })
    } finally {
      setUsing(false)
    }
  }
  const add = (item) => copy(item, false)
  const use = onUseNow ? (item) => copy(item, true) : null

  const openPreview = async (item) => {
    const base = { label: item.title, subtitle: <LibraryCardFacts item={item} />, useLabel: use ? 'Use' : 'Add to my templates' }
    setPreview({ ...base, body: null, loading: true, onUse: () => {} })
    try {
      const full = await getGalleryTemplate(item.id)
      // W11-R76: a placeholder line is the block's name, never a `{{block:...}}` token (a style: its block list)
      setPreview({ ...base, body: outlineWithBlockNames(full.bodyJson, full.payload?.blocks ?? null), onUse: () => (use || add)(item) })
    } catch (err) {
      setPreview({ ...base, body: null, loadError: refusalSentence(err, "Couldn't load this template."), onUse: () => {} })
    }
  }

  // A style item's Preview: its listed payload composed with the member's OWN data (writes nothing). An official
  // template (it carries a `group`) has the fuller one, TemplateDetailSheet.
  const openStylePreview = async (item) => {
    if (item.group && !item.mine && widgetsWaveOn(11)) { setPreview({ official: item }); return }
    // P3b-F-R8: a style's examples are its author's own, so its author gets no Report control on them.
    const base = { label: item.title, item, style: true, examplesReportable: !item.mine }
    setPreview({ ...base, body: null, loading: true })
    try {
      const out = await previewLibraryStyle(item)
      setPreview({ ...base, body: out?.bodyJson || null, examples: out?.examples || [] })
    } catch (err) {
      setPreview({ ...base, body: null, loadError: refusalSentence(err, "Couldn't load this preview.") })
    }
  }

  const listError = picks.error || all.error
  const loading = (picks.isLoading || all.isLoading) && !picks.templates.length && !all.templates.length
  const nothing = !loading && !listError && !picks.templates.length && !community.length
  const filterCount = [itemType, tradingStyle, category].filter(Boolean).length
  const filtered = Boolean(query.trim() || filterCount)

  const cardProps = {
    libraryOn, layoutSharing, isAdmin, busy: busy || using, onPreview: openPreview, onStylePreview: openStylePreview,
    onUse: use, onAdd: add, onChanged: refresh, onMessage: setMessage, onOpenAuthor: openAuthor, landNote,
  }
  const card = (item) => <LibraryCard key={item.id} {...cardProps} item={item} />
  // No `onAdopted` refresh here: adoptStyle already revalidates every library view once
  // (refreshLibrary), and a second one doubled the list GETs on every adopt (review M-7).
  const renderCards = (items) => <ul className={p.cards}>{items.map(card)}</ul>

  // ── The Filter menu: what is shown, then the three filters, each a second view of the same menu ──
  const pick = (name, list, value, choose, allLabel) => {
    const chosen = list.find((o) => o.key === value)
    return {
      key: name, label: chosen ? `${name}: ${chosen.label}` : name, childLabel: name,
      children: [{ key: ALL, label: allLabel }, ...list].map((o) => ({
        key: o.key || 'all', label: o.label, checked: value === o.key, run: () => choose(o.key),
      })),
    }
  }
  const views = [
    ['browse', 'Everything'], ...(libraryOn ? [['following', VIEW_TITLES.following]] : []),
    ['mine', VIEW_TITLES.mine], ...(isAdmin ? [['review', VIEW_TITLES.review]] : []),
  ]
  const filterItems = [
    { key: 'views', group: 'Show', items: views.map(([key, label]) => ({ key, label, checked: view === key && !author, run: () => chooseView(key) })) },
    ...(browsing ? [
      { key: 'filters', group: 'Filter by', heading: true, items: [
        ...(libraryOn ? [pick('Type', offeredItemTypes({ layoutSharing }), itemType, chooseType, 'All types')] : []),
        ...(libraryOn && itemType !== 'outline' ? [pick('Trading style', TRADING_STYLES, tradingStyle, setTradingStyle, 'All trading styles')] : []),
        pick('Category', GALLERY_CATEGORIES, category, setCategory, 'All categories'),
        ...(filterCount ? [{ key: 'clear', label: 'Clear filters', run: clearFilters }] : []),
      ] },
    ] : []),
  ]

  return (
    <div className={styles.wrap} ref={wrapRef} data-template-community-gallery="">
      <div className={p.searchBar}>
        {browsing ? (
          <div className={p.search}>
            <UIcon name="search" {...TOOLBAR_ICON} className={p.searchIcon} />
            <input
              type="search"
              className={`${p.input} ${p.searchInput}`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search"
              aria-label="Search the Template library"
              autoFocus={!coarse}
            />
            {query && (
              <button type="button" className={`${p.btn} ${p.icon} ${p.searchClear}`} onClick={() => setQuery('')} aria-label="Clear search">
                <UIcon name="x" {...TOOLBAR_ICON} />
              </button>
            )}
          </div>
        ) : (
          <button type="button" className={`${p.btn} ${p.ghost} ${styles.back}`} autoFocus={Boolean(author)}
            onClick={() => { if (author) setAuthor(null); else { chooseView('browse'); filterMenu.triggerProps.ref.current?.focus() } }}>
            <UIcon name="chevronLeft" {...TOOLBAR_ICON} /> {author && view === 'following' ? VIEW_TITLES.following : 'All templates'}
          </button>
        )}
        <span className={p.menuBox}>
          <button type="button" {...filterMenu.triggerProps} className={`${p.btn} ${p.ghost}`} data-tour="library-types"
            aria-label={filterCount ? `Filter, ${filterCount} on` : 'Filter'}>
            <UIcon name="sliders" {...TOOLBAR_ICON} /> Filter
            {(filterCount > 0 || (view !== 'browse' && !author)) && <span className={p.dot} aria-hidden="true" />}
          </button>
          {filterMenu.open && (
            <div {...filterMenu.menuProps} aria-label="Filter">
              <MenuRows menu={filterMenu} items={filterItems} label="Filter" />
            </div>
          )}
        </span>
        {browsing && (
          <ChoiceMenu value={sort} ariaLabel="Sort" title="Sort" onChange={setSort} btnClassName={p.quietChoice}
            options={(libraryOn ? LIBRARY_SORTS : GALLERY_SORTS).map((s) => ({ value: s.key, label: s.label }))} />
        )}

        {/* The bar's last line, so what a press came to is in sight wherever the list is scrolled. Always mounted and
            refilled (FIN-A11Y, review R4 M-16): a status that mounts with its text is often not announced. An error
            is still an alert. */}
        <div
          className={message ? `${styles.message} ${message.tone === 'error' ? styles.bad : ''}` : styles.silent}
          role={message?.tone === 'error' ? 'alert' : 'status'}
          data-gallery-message=""
        >
          {message && (
            <>
              <span>{message.text}</span>
              {message.action && (
                <button type="button" className={p.btn}
                  onClick={() => { const { run } = message.action; setMessage((m) => ({ ...m, action: null })); run() }}>
                  {message.action.label}
                </button>
              )}
              {message.made && onUseNow && (
                <button type="button" className={p.btn} disabled={busy} onClick={() => onUseNow(message.made)}>
                  Make a note from it
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {author && (
        <AuthorView handle={author} onMessage={setMessage} cardProps={cardProps} />
      )}

      {browsing && (
        <>
          {listError && <LoadFailed what="the Template library" error={listError} onRetry={refresh} />}
          {loading && <p className={p.note} role="status">Loading the Template library…</p>}
          {nothing && (
            <p className={p.note} role="status">
              {filtered ? 'No templates match.' : 'Nothing has been shared yet.'}
            </p>
          )}

          {picks.templates.length > 0 && (
            <section className={styles.section} aria-labelledby={`${uid}-picks`}>
              <h3 className={p.label} id={`${uid}-picks`}>UCT picks</h3>
              {renderCards(picks.templates)}
            </section>
          )}
          {community.length > 0 && (
            <section className={styles.section} aria-labelledby={`${uid}-community`}>
              <h3 className={p.label} id={`${uid}-community`}>From members</h3>
              {renderCards(community)}
            </section>
          )}
        </>
      )}

      {view !== 'browse' && !author && (
        <section className={styles.section} aria-labelledby={`${uid}-view`}>
          <h3 className={styles.heading} id={`${uid}-view`}>{VIEW_TITLES[view]}</h3>
          {view === 'following' && (
            feed.error ? (
              <LoadFailed what="what the authors you follow listed" error={feed.error} onRetry={feed.refresh} />
            ) : feed.isLoading && !feed.templates.length ? (
              <p className={p.note} role="status">Loading what the authors you follow listed…</p>
            ) : !feed.templates.length ? (
              <p className={p.note} role="status">{"Follow an author to see their new templates here. An author's page is under More from, in a template's options."}</p>
            ) : renderCards(feed.templates)
          )}
          {view === 'mine' && <MySubmissions onMessage={setMessage} />}
          {view === 'review' && isAdmin && <TemplateGalleryReviewPanel onMessage={setMessage} />}
        </section>
      )}

      <TemplatePreview
        open={Boolean(preview) && !preview.style && !preview.official}
        onClose={() => setPreview(null)}
        title={preview?.label}
        subtitle={preview?.subtitle}
        body={preview?.body}
        onUse={preview?.onUse}
        useLabel={preview?.useLabel}
        busy={busy || using}
        loading={Boolean(preview?.loading)}
        loadError={preview?.loadError || null}
      />
      {/* A style's Preview (P3a Task 9) is its own sheet since P3b Task 6: the same surface, plus "In use". */}
      <StyleItemPreview
        open={Boolean(preview?.style)}
        onClose={() => setPreview(null)}
        item={preview?.item}
        body={preview?.body}
        examples={preview?.examples}
        examplesReportable={Boolean(preview?.examplesReportable)}
        loading={Boolean(preview?.loading)}
        loadError={preview?.loadError || null}
        busy={busy || using}
        landNote={landNote}
        onMessage={setMessage}
      />
      {preview?.official && (
        <TemplateDetailSheet item={preview.official} onClose={() => setPreview(null)} busy={busy || using} landNote={landNote} />
      )}
    </div>
  )
}
