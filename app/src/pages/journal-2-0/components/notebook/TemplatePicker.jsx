// The New note window's content: everything a note can start from, as ONE list of rows under ONE search field.
//
// In order: Blank note; the note types, the ones used last first (styles/KindSection.jsx, handed in by the host while
// its switch is on); the member's own templates (MemberTemplates.jsx); the ready-made templates of the catalog, folded
// while the note types are shown; the other ways to start (a voice note, a trade-plan canvas, an import, a review
// draft, a setup page); and the door to the Template library. A search looks through all of them at once.
//
// Every row is a PickerRow (`data-template-card`): one press starts the note, and "Preview" beside it (a sibling
// control, never inside it) shows the note first, read-only. Picking a ready-made template hands `onPick` the
// catalog's own object; every note is still made by the host's one create door.
//
// Keyboard:
//   * Tab walks every row; the arrow keys, Home and End move between rows (onRowsKeyDown).
//   * With `autoFocusSearch` (the window asks for it) the search field holds focus on open. Up and Down there move a
//     virtual "active row" and Enter presses it, through the row's OWN onClick. Real focus never leaves the field, so
//     Left, Right, Home and End stay the text caret's (SEARCH_MOVES). A query aims at the first match, never at a row
//     that is always there (`data-template-anchor`: Blank); a query matching nothing aims at nothing.
//   * The field points assistive technology at that row (aria-activedescendant), and a polite line says what Enter
//     opens. A finger has no Enter: there the line says how many matches are left instead.
//
// The catalog (lib/notebookTemplates.js) is large, so it is asked for on demand (lib/templatesLoader.js) and this
// module is a lazy chunk of its own; until the catalog is here TemplatePickerSkeleton holds the window's shape. The
// Template library's window and UCT's official templates load on demand too.
import { cloneElement, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { loadTemplates, loadedTemplates } from '../../lib/templatesLoader'
import TemplatePickerSkeleton from './TemplatePickerSkeleton'
import PickerRow, { RowSide } from './TemplatePickerRow'
import MemberTemplates from './MemberTemplates'
import TemplatePreview from './TemplatePreview'
import { templateGalleryEnabled } from '../../lib/templateGallery'
import { styleLibraryEnabled } from '../../lib/styleLibraryFlag'
import { widgetsWaveOn } from '../../lib/notebookWidgetsFlags'
import { trackMenuRow } from '../../lib/notebookTelemetry'
import { REVIEW_PERIODS } from '../../lib/reviewPeriods'
import { TOOLBAR_ICON } from '../../lib/notebookIcons'
import lazyChunk from '../../lib/lazyChunk'
import UIcon from '../../../../components/ui/UIcon'
import { useHasCoarsePointer } from '../../../../hooks/useBreakpoint'
import LibrarySheet from './library/LibrarySheet'
import p from './library/parts.module.css'
import styles from './TemplatePicker.module.css'

const TemplateLibrarySection = lazyChunk(() => import('./library/TemplateLibrarySection'))

const CARD = '[data-template-card]'
const MOVES = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }
// ⛔ From the SEARCH FIELD only Up and Down drive the list: Left, Right, Home and End are the text caret's.
const SEARCH_MOVES = { ArrowDown: 1, ArrowUp: -1 }
/** The words a row is known by: its accessible name. */
const cardName = (el) => (el?.getAttribute('aria-label') || el?.textContent || '').trim()

// The settle before the touch count is spoken: PoliteStatus.jsx's SETTLE_MS, for the same reason (a live region
// announces a CHANGE, so the text is set once the children have reported, not in the commit before they do).
const TOUCH_SETTLE_MS = 60
// How long the window waits for a list still loading (the note types, "Your templates", the official templates) before
// it speaks, and says "Nothing matches", with what it has: long enough for an ordinary request on a phone connection to
// land, short enough that the member still hears the answer to THAT search.
const TOUCH_COUNT_WAIT_MS = 3000
const touchMatchWords = (n) => (n === 1 ? '1 match.' : `${n} matches.`)

/** Case-insensitive substring match over a template's searchable text. */
function templateMatches(tpl, q) {
  if (!q) return true
  const hay = [tpl.label, tpl.description, tpl.when, ...(tpl.tags || [])].join(' ').toLowerCase()
  return hay.includes(q)
}

/** Arrow / Home / End move focus between the rows (enabled ones only). */
function onRowsKeyDown(e) {
  const from = e.target.closest?.(CARD)
  if (!from) return
  const cards = [...e.currentTarget.querySelectorAll(CARD)].filter((c) => !c.disabled)
  const at = cards.indexOf(from)
  if (at < 0) return
  let to = null
  if (e.key in MOVES) to = cards[Math.min(cards.length - 1, Math.max(0, at + MOVES[e.key]))]
  else if (e.key === 'Home') to = cards[0]
  else if (e.key === 'End') to = cards[cards.length - 1]
  if (!to) return
  e.preventDefault()
  to.focus()
}

// What the window shows when the catalog could not load (the retry included). Every other way to start still works,
// and a status line says why the ready-made templates are missing.
const NO_CATALOG = Object.freeze({ FAMILIES: Object.freeze([]), templatesByFamily: () => [] })
const NO_STARTS = Object.freeze({})
const NO_KINDS = Object.freeze([])

/** The catalog module as soon as it is here: synchronously when it already arrived, else after the load. */
function useTemplateCatalog() {
  const [catalog, setCatalog] = useState(loadedTemplates)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (catalog) return undefined
    let alive = true
    loadTemplates().then(
      (mod) => { if (alive) setCatalog(mod) },
      () => { if (alive) setFailed(true) },
    )
    return () => { alive = false }
  }, [catalog])
  return { catalog, failed }
}

export default function TemplatePicker(props) {
  const { catalog, failed } = useTemplateCatalog()
  if (catalog) return <TemplatePickerBody {...props} catalog={catalog} />
  if (failed) return <TemplatePickerBody {...props} catalog={NO_CATALOG} catalogFailed />
  return <TemplatePickerSkeleton />
}

/** What a list inside the window shows for the search: `null` while it is still loading, 0 while it is not drawn. */
function useShown(drawn) {
  const [n, setN] = useState(null)
  return { n: drawn ? (n || 0) : 0, known: !drawn || n !== null, report: setN }
}

// `onPickMember` adds "Your templates". `onManageTemplates(place)` is the host's door to the template manager.
// `onLandNote(note)` is the host's door for a note the Template library's Use already made (close the window, open it).
// `starts` holds the host's other doors, each absent while its switch is off: `onVoice`, `onCanvas`, `onImport`,
// `onReview(period)`, and `reviewing` while a review drafts. `recentKinds`: the ids of the note types used last.
function TemplatePickerBody({
  onPick, onPickMember, onLandNote, onManageTemplates = null, busy = false, autoFocusSearch = false,
  kindSection = null, recentKinds = NO_KINDS, starts = NO_STARTS, catalog, catalogFailed = false,
}) {
  const { FAMILIES, templatesByFamily } = catalog
  const navigate = useNavigate()
  const uid = useId()
  const wrapRef = useRef(null)
  const [query, setQuery] = useState('')
  const [filtered, setFiltered] = useState(false)      // false until the member first searches
  // A coarse pointer, not a narrow width: an iPad with a keyboard attached still reads as coarse, and there the keys
  // keep working; only the spoken hint is gone, and the field does not take focus (a phone would raise its keyboard).
  const coarse = useHasCoarsePointer()
  const [touchSaid, setTouchSaid] = useState('')       // the touch live line, set once its count has settled
  // Which row the search field's Enter presses. Painted via `data-active`, never via real focus.
  const [activeIdx, setActiveIdx] = useState(0)
  const [searchFocused, setSearchFocused] = useState(false)
  const [activeCard, setActiveCard] = useState(null)   // { id, name } | null
  const [targetName, setTargetName] = useState(null)   // the Enter target, focused or not
  const cardSeq = useRef(0)
  const [preview, setPreview] = useState(null)         // { label, subtitle, body, onUse } | null
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [readyOpen, setReadyOpen] = useState(false)
  const [reviewsOpen, setReviewsOpen] = useState(false)

  const visibleCards = () => (wrapRef.current
    ? [...wrapRef.current.querySelectorAll(CARD)].filter((c) => !c.disabled)
    : [])

  const q = query.trim().toLowerCase()
  const families = useMemo(
    () => FAMILIES
      .map((f) => ({ ...f, items: templatesByFamily(f.key).filter((t) => templateMatches(t, q)) }))
      .filter((f) => f.items.length > 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [q, catalog],
  )
  const readyCount = families.reduce((n, f) => n + f.items.length, 0)
  // The ready-made templates wait behind their own row while the note types are the way in; a search opens them.
  const folded = Boolean(kindSection) && !q && !readyOpen

  // The Template library is a window of its own. While it can open, UCT's official templates live in it and only a
  // search brings them here; without it they are listed here.
  const doorOn = templateGalleryEnabled() || styleLibraryEnabled()
  const officialOn = widgetsWaveOn(11) && (!doorOn || Boolean(q))

  // The other ways to start, each while the host has a door for it and the search finds its words.
  const finds = (...words) => !q || words.join(' ').toLowerCase().includes(q)
  const ways = {
    voice: Boolean(starts.onVoice) && finds('Voice note record upload audio Desk session'),
    canvas: Boolean(starts.onCanvas) && finds('Trade-plan canvas board chart levels'),
    import: Boolean(starts.onImport) && finds('Import notes Notion Obsidian Evernote files'),
    reviews: Boolean(starts.onReview) && finds('Draft a review recap', ...REVIEW_PERIODS.map((r) => r.label)),
    setup: finds('Document a setup playbook'),
  }
  const wayCount = q ? Object.values(ways).filter(Boolean).length : 0
  const showReviews = ways.reviews && (reviewsOpen || Boolean(q))

  // How many rows each list shows for this search; a list still loading is not an answer.
  const kinds = useShown(Boolean(kindSection))
  const own = useShown(Boolean(onPickMember))
  const [officialShown, setOfficialShown] = useState({ n: 0, known: false })
  const onOfficialMatches = useCallback((n, known = true) => {
    setOfficialShown((prev) => (prev.n === n && prev.known === known ? prev : { n, known }))
  }, [])
  const officialCount = officialOn ? officialShown.n : 0
  const allKnown = kinds.known && own.known && (!officialOn || officialShown.known)
  const total = readyCount + kinds.n + own.n + officialCount + wayCount
  // ⛔ BOUNDED: a request that never answers must not keep the window silent for good. TOUCH_COUNT_WAIT_MS after the
  // first search with a list still unknown, `gaveUp` lets both lines below speak what IS known (a late answer changes
  // the number, which is spoken again).
  const [gaveUp, setGaveUp] = useState(false)
  useEffect(() => {
    if (!filtered || allKnown || gaveUp) return undefined
    const t = setTimeout(() => setGaveUp(true), TOUCH_COUNT_WAIT_MS)
    return () => clearTimeout(t)
  }, [filtered, allKnown, gaveUp])
  const nothingFound = Boolean(q) && !catalogFailed && total === 0 && (allKnown || gaveUp)

  // The touch live line: said only once every list has answered this search and after a short settle, so a number that
  // is about to change is never spoken; and only once the member has searched, so opening announces nothing.
  const touchReady = coarse && filtered && (allKnown || gaveUp)
  useEffect(() => {
    if (!touchReady) return undefined
    const t = setTimeout(() => setTouchSaid(q && total ? touchMatchWords(total) : ''), TOUCH_SETTLE_MS)
    return () => clearTimeout(t)
  }, [touchReady, total, q])

  // ⛔ A query aims at the first MATCH, never at Blank, which is always there: a member who typed "thesis" and pressed
  // Enter gets the thesis. No match aims at nothing (-1), so Enter then does nothing.
  const firstMatch = () => visibleCards().findIndex((el) => !el.hasAttribute('data-template-anchor'))
  useEffect(() => {
    setActiveIdx(q ? firstMatch() : (visibleCards().length ? 0 : -1))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q])
  // A list that answers after the search still gives Enter its target.
  useEffect(() => {
    if (q) setActiveIdx((i) => (i < 0 ? firstMatch() : i))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, total])

  // Paints the row Enter would press, only while the search field holds focus (a focused row has its own ring).
  useEffect(() => {
    const list = visibleCards()
    list.forEach((el, i) => {
      if (searchFocused && i === activeIdx) el.setAttribute('data-active', 'true')
      else el.removeAttribute('data-active')
    })
    const el = activeIdx >= 0 ? list[activeIdx] : null
    if (el && !el.id) { cardSeq.current += 1; el.id = `${uid}card${cardSeq.current}` }
    const name = el ? cardName(el) : null
    setTargetName((prev) => (prev === name ? prev : name))
    const next = el && searchFocused ? { id: el.id, name } : null
    setActiveCard((prev) => (prev?.id === next?.id && prev?.name === next?.name ? prev : next))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIdx, searchFocused, q, total, folded, showReviews])

  function onSearchKeyDown(e) {
    if (e.key in SEARCH_MOVES) {
      const list = visibleCards()
      if (!list.length) return
      e.preventDefault()
      const to = Math.min(list.length - 1, Math.max(0, activeIdx + SEARCH_MOVES[e.key]))
      setActiveIdx(to)
      list[to]?.scrollIntoView?.({ block: 'nearest' })
    } else if (e.key === 'Enter') {
      const list = visibleCards()
      if (!list.length || activeIdx < 0 || activeIdx >= list.length) return
      e.preventDefault()
      list[activeIdx]?.click()   // the row's OWN onClick, never a second way to pick
    }
  }

  const openReadyPreview = (tpl) => setPreview({
    label: tpl.label,
    subtitle: tpl.when,
    body: tpl.build({}),
    onUse: () => { setPreview(null); onPick(tpl) },
  })
  // A press on a counted row says which one it was (`menu_row_used`), then runs.
  const start = (run) => (e) => { trackMenuRow('new', e.currentTarget.dataset.row); run() }

  return (
    // The keys are handled for the row buttons inside (see onRowsKeyDown).
    <div className={styles.wrap} ref={wrapRef} id={`${uid}cards`} onKeyDown={onRowsKeyDown} data-template-gallery="">
      <div className={p.searchBar}>
        <div className={p.search}>
          <UIcon name="search" {...TOOLBAR_ICON} className={p.searchIcon} />
          <input
            type="search"
            className={`${p.input} ${p.searchInput}`}
            value={query}
            onChange={(e) => { setFiltered(true); setQuery(e.target.value) }}
            onKeyDown={onSearchKeyDown}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            placeholder="Search"
            aria-label="Search templates"
            aria-autocomplete="list"
            aria-controls={`${uid}cards`}
            aria-activedescendant={activeCard?.id}
            aria-describedby={coarse ? undefined : `${uid}keys`}
            autoFocus={autoFocusSearch && !coarse}
          />
          {!coarse && (
            <span id={`${uid}keys`} className="sr-only">
              Up and Down choose a template. Enter opens it.
            </span>
          )}
          {/* Always mounted, so a change of text is announced (a status that mounts with its text is often skipped).
              A live region, not role="status": the "Nothing matches" line below is the one status this window has. */}
          <span className="sr-only" aria-live="polite" data-template-search-status="">
            {coarse
              ? touchSaid
              : targetName ? `Enter opens ${targetName}.` : (q ? 'No template matches. Enter does nothing.' : '')}
          </span>
          {query && (
            <button type="button" className={`${p.btn} ${p.icon} ${p.searchClear}`}
              onClick={() => { setFiltered(true); setQuery('') }} aria-label="Clear search">
              <UIcon name="x" {...TOOLBAR_ICON} />
            </button>
          )}
        </div>
      </div>

      <PickerRow icon="document" name="Blank note" data-row="blank" data-template-anchor="" disabled={busy}
        onClick={start(() => onPick(null))} />

      {nothingFound && <p className={`${p.note} ${styles.nothing}`} role="status">No templates match “{query.trim()}”.</p>}

      {kindSection && cloneElement(kindSection, { query: q, recent: recentKinds, onMatches: kinds.report })}

      {onPickMember && (
        <MemberTemplates onPick={onPickMember} busy={busy} query={q} onPreview={setPreview} onMatches={own.report}
          onManage={onManageTemplates} />
      )}

      {officialOn && (
        <Suspense fallback={null}>
          <TemplateLibrarySection query={q} busy={busy} navigate={navigate}
            onMatches={onOfficialMatches} landNote={onLandNote} />
        </Suspense>
      )}

      {catalogFailed && (
        <p className={`${p.note} ${styles.nothing}`} role="status" data-template-catalog-failed="">
          The ready-made templates could not load. Reload the page to try again; everything else here still works.
        </p>
      )}

      {kindSection && !q && readyCount > 0 && (
        <PickerRow icon="library" name="Ready-made templates" hint={`${readyCount} to pick from`} end={readyOpen ? 'chevronDown' : 'chevronRight'}
          aria-expanded={readyOpen} onClick={() => setReadyOpen((o) => !o)} data-ready-made="" data-template-anchor="" />
      )}
      {!folded && families.map((fam) => (
        <section key={fam.key} className={p.group}>
          <div className={p.groupHead}>
            <h3 className={p.label} id={`${uid}-family-${fam.key}`}>{fam.label}</h3>
          </div>
          <div role="group" aria-labelledby={`${uid}-family-${fam.key}`}>
            {fam.items.map((tpl) => (
              <PickerRow key={tpl.key} name={tpl.label} hint={tpl.description} disabled={busy}
                data-template-key={tpl.key} onClick={() => onPick(tpl)}
                side={(
                  <RowSide onClick={() => openReadyPreview(tpl)} disabled={busy} aria-label={`Preview ${tpl.label}`}>
                    Preview
                  </RowSide>
                )} />
            ))}
          </div>
        </section>
      ))}

      {(ways.voice || ways.canvas || ways.import || ways.reviews || ways.setup) && (
        <section className={p.group} aria-labelledby={`${uid}-ways`}>
          <div className={p.groupHead}><h3 className={p.label} id={`${uid}-ways`}>Other ways to start</h3></div>
          {ways.voice && (
            <PickerRow icon="mic" name="Voice note" hint="Record, upload, or use a Desk session" disabled={busy}
              data-tour="new-note-voice" data-row="voice" onClick={start(starts.onVoice)} />
          )}
          {ways.canvas && (
            <PickerRow icon="board" name="Trade-plan canvas" hint="A chart, your levels and notes on one board" disabled={busy}
              onClick={starts.onCanvas} />
          )}
          {ways.import && (
            <PickerRow icon="upload" name="Import notes" hint="From Notion, Obsidian, Evernote or files" disabled={busy}
              data-row="import" onClick={start(starts.onImport)} />
          )}
          {ways.reviews && (
            <PickerRow icon="edit" name="Draft a review" hint="Written from your trades, for you to edit" disabled={busy}
              end={showReviews ? 'chevronDown' : 'chevronRight'} aria-expanded={showReviews}
              data-tour="review-drafts-open" data-row="reviews" onClick={start(() => setReviewsOpen((o) => !o))} />
          )}
          {showReviews && REVIEW_PERIODS.map(({ period, label }) => {
            const row = {
              name: label, sub: true, disabled: busy || Boolean(starts.reviewing), 'data-row': `review_${period}`,
              onClick: start(() => starts.onReview(period)),
            }
            if (period === 'daily') return <PickerRow key={period} {...row} data-tour="review-drafts-daily" />
            if (period === 'weekly') return <PickerRow key={period} {...row} data-tour="review-drafts-weekly" />
            return <PickerRow key={period} {...row} />
          })}
          {ways.setup && (
            <PickerRow icon="patterns" name="Document a setup" hint="A Playbook page with annotated charts and rules" disabled={busy}
              data-template-anchor={q ? undefined : ''} onClick={() => navigate('/model-book?view=builder')} />
          )}
        </section>
      )}

      {doorOn && !q && (
        <PickerRow icon="community" name="Browse the Template library" hint="From UCT and other members" end="chevronRight"
          aria-haspopup="dialog" data-community-gallery-door="" data-tour="template-gallery-door" data-template-anchor=""
          onClick={() => setLibraryOpen(true)} />
      )}
      {libraryOpen && (
        <LibrarySheet onClose={() => setLibraryOpen(false)} onUseNow={onPickMember} landNote={onLandNote} busy={busy} />
      )}

      <TemplatePreview
        open={Boolean(preview)}
        onClose={() => setPreview(null)}
        title={preview?.label}
        subtitle={preview?.subtitle}
        body={preview?.body}
        onUse={preview?.onUse}
        busy={busy}
        loading={Boolean(preview?.loading)}
        loadError={preview?.loadError || null}
      />
    </div>
  )
}
