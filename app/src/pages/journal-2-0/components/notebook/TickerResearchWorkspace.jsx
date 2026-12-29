import { Suspense, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import UIcon from '../../../../components/ui/UIcon'
import useTickerResearch from '../../hooks/useTickerResearch'
import InAppLink from '../../../../components/InAppLink'
import LoadFailed, { SaveFailed } from '../LoadFailed'
import { createNoteViaApi, createNoteFromTemplateViaApi } from '../../lib/noteCreation'
import { createTradeCanvasNote, tradeCanvasEnabled } from '../../lib/tradeCanvasCreate'
import { createEarningsPrepNote, earningsPrepEnabled } from '../../lib/earningsPrep'
import { notePath } from '../../../../hooks/useNoteBacklinks'
import lazyChunk from '../../lib/lazyChunk'
import { TOOLBAR_ICON } from '../../lib/notebookIcons'
import { openSpanningCitation } from '../../lib/openCitation'
import { SOURCE_WEB } from '../../lib/searchResultLabel'
import { notebookTickerHref } from '../../lib/notebookTickerLink'
import { transcriptCaptureEnabled } from '../../lib/researchCapture'
import { tweetImportEnabled } from '../../lib/tweetImport'
import AskPanel from './AskPanel'
import DocumentPreviewSheet from './DocumentPreviewSheet'
import CapturedSourceSheet from './CapturedSourceSheet'
import { MenuRows, useMenuButton } from './NewNoteMenu'
import PageHead from './PageHead'
import { whenText } from './whenText'
import { SkeletonLine } from '../../../../components/Skeleton'
import p from './library/parts.module.css'
import s from './page.module.css'

// The two windows of the "Add" menu, loaded when they are asked for (docs/notebook/perf-budgets.json).
const SaveTranscriptPassage = lazyChunk(() => import('./SaveTranscriptPassage'))
const ImportTweetSheet = lazyChunk(() => import('./ImportTweetSheet'))

const DOC_STATUS_LABEL = {
  pending: 'Processing…',
  processing_failed: "Text couldn't be processed",
  no_text: 'No extractable text',
}

const STATUS_LABEL = { watching: 'Watching', active: 'Active', invalidated: 'Invalidated', closed: 'Closed' }

function NoteRow({ note, onOpen }) {
  const status = note.propertiesJson?.['builtin:thesis_status']
  return (
    <li>
      <button type="button" className={s.row} onClick={() => onOpen(note)}>
        <span className={s.rowTitle}>{note.title?.trim() || 'Untitled'}</span>
        <span className={s.rowEnd}>
          {status && <span className={s.word}>{STATUS_LABEL[status] || status}</span>}
          <span>{whenText(note.updatedAt)}</span>
        </span>
      </button>
    </li>
  )
}

function fmtFactValue(value, unit) {
  if (unit === 'usd_per_share' || unit === 'usd') {
    return typeof value === 'number'
      ? `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : String(value)
  }
  return String(value)
}

/** One part of the page: its name, what goes with it at the right, and its rows. */
function Part({ title, end = null, children }) {
  return (
    <section className={s.section} aria-label={title}>
      <div className={s.sectionHead}>
        <h3 className={s.sectionTitle}>{title}</h3>
        {end && <span className={s.sectionEnd}>{end}</span>}
      </div>
      {children}
    </section>
  )
}

/** The other ways to start something on this ticker, in one menu beside "New note". `items`: MenuRows' items. */
function AddMenu({ items, disabled }) {
  const menu = useMenuButton()
  const rows = items.filter(Boolean)
  return (
    <span className={p.menuBox}>
      <button type="button" {...menu.triggerProps} className={p.btn} disabled={disabled} data-research-add="">
        Add <UIcon name="chevronDown" {...TOOLBAR_ICON} />
      </button>
      {menu.open && <div {...menu.menuProps} aria-label="Add"><MenuRows menu={menu} items={rows} label="Add" /></div>}
    </span>
  )
}

/**
 * Wave H — the Ticker Research Workspace (checkpoint decision 6/8). A
 * dynamic VIEW over existing notes/theses/facts/trade-links for one
 * security -- never a duplicate store (directive §15/§66). Reused as-is
 * from TWO entry surfaces (checkpoint decision 6): this component, mounted
 * both by the standalone `/journal/notebook/research/:symbol` route AND as
 * `/research/:sym`'s "My Research" bridge tab.
 */
export default function TickerResearchWorkspace({ symbol, onOpenNote, showBackLink = true }) {
  const { summary, error, refresh } = useTickerResearch(symbol)
  const navigate = useNavigate()
  const [creating, setCreating] = useState(false)
  const [showPastTheses, setShowPastTheses] = useState(false)
  const [previewDoc, setPreviewDoc] = useState(null)
  const [capturedSource, setCapturedSource] = useState(null)
  const [actionError, setActionError] = useState('')
  const [adding, setAdding] = useState('')   // the open window of the "Add" menu: 'transcript' | 'tweet' | ''

  const openNote = (note) => (onOpenNote ? onOpenNote(note) : navigate(notePath(note.id)))

  // ⛔ AN EXCERPT CITATION USED TO BE A DEAD CLICK. Its navigation is
  // `{kind:'excerpt', excerpt_id, document_id, page_number}` -- no `note_id` --
  // and this handler only knew `note_id`. It now goes through the ONE excerpt
  // transport every Ask host shares (`lib/openCitation.js`): a PDF passage opens
  // at its page with the passage emphasised, a captured web passage opens as a
  // captured passage, and anything that cannot be opened RETURNS its sentence
  // for AskPanel to show inside itself -- this page's own alert line sits behind
  // the Ask Sheet's scrim on touch.
  const openCitation = (source, _resolved, { signal } = {}) => openSpanningCitation(source, {
    signal, openNote, openDocument: setPreviewDoc, openCapturedSource: setCapturedSource,
  })

  // ⛔ These two used to be `alert(\`Could not create note: ${e.message}\`)`.
  // Two defects in one line: a raw provider/backend exception rendered to a
  // member (Wave B removed that class elsewhere; Wave H reintroduced it here),
  // and a native `alert()` — the modal the scorecard already names as the
  // trust-eroding pattern. The copy now says what happened and what is still
  // true of the member's data, in the house idiom, and the exception goes to
  // the console where an engineer can read it.
  const handleNewNote = async () => {
    setCreating(true)
    setActionError('')
    try {
      const note = await createNoteViaApi({ ticker: symbol })
      openNote(note)
    } catch (e) {
      console.error('[research] create note failed', e)
      setActionError("Couldn't create that note. Nothing was saved — try again.")
    } finally {
      setCreating(false)
    }
  }

  const handleNewThesis = async () => {
    setCreating(true)
    setActionError('')
    try {
      const note = await createNoteFromTemplateViaApi('thesis', { ticker: symbol })
      openNote(note)
    } catch (e) {
      console.error('[research] create thesis failed', e)
      setActionError("Couldn't start that thesis. Nothing was saved — try again.")
    } finally {
      setCreating(false)
    }
  }

  // Wave 11 lane 11D: "Plan this trade" -- a trade-plan canvas for this ticker,
  // opened with a live daily chart of it already on the board. Dark behind the
  // canvas gate (latched); off, the button does not render.
  const canvasOn = tradeCanvasEnabled()
  const handlePlanTrade = async () => {
    setCreating(true)
    setActionError('')
    try {
      const note = await createTradeCanvasNote({ ticker: symbol })
      openNote(note)
    } catch (e) {
      console.error('[research] create trade plan failed', e)
      setActionError("Couldn't start that trade plan. Nothing was saved — try again.")
    } finally {
      setCreating(false)
    }
  }

  // Wave 13 lane 13C: "Earnings prep" -- a prep note on this ticker, drafted from what UCT
  // holds (report date, implied move, the last four reactions, the stored recap, the member's
  // own notes and trades). Dark behind its gate (latched); off, the button does not render.
  // ⛔ The note exists only because this button was pressed (decision R5).
  const prepOn = earningsPrepEnabled()
  const handlePrep = async () => {
    setCreating(true)
    setActionError('')
    try {
      const note = await createEarningsPrepNote({ symbol })
      openNote(note)
    } catch (e) {
      console.error('[research] create earnings prep failed', e)
      setActionError(e?.status === 429 && e.message
        ? e.message
        : "Couldn't draft that earnings prep note. Nothing was saved — try again.")
    } finally {
      setCreating(false)
    }
  }

  const { identity, notes = [], activeTheses = [], pastTheses = [], facts = [], documents = [], tradeSummary } = summary || {}
  const name = identity?.symbol || symbol
  const isEmpty = !!summary && !notes.length && !activeTheses.length && !pastTheses.length && !documents.length
  const openPositions = tradeSummary?.openPositions || 0
  const closedTrades = tradeSummary?.closedTrades || 0
  const addWindow = {
    open: true, onClose: () => setAdding(''), symbol: name, notes: [...activeTheses, ...notes], onSaved: refresh, onOpenNote: openNote,
  }

  return (
    <div className={s.page} data-embedded={showBackLink ? undefined : ''} data-export-exclude data-menus="theme" data-research-page="">
      <PageHead back={showBackLink ? { to: '/journal/notebook', label: 'Back to Notebook' } : null}
        title={name} sub={identity?.displayName || ''}>
        {/* The scope is PRESELECTED. The member is already inside NVDA
            Research, so they should not have to type "NVDA" or configure a
            filter to ask about it. */}
        {/* ⛔ `onOpenNote` was never an AskPanel prop, so every citation in
            "This research" was a dead click. Citations navigate through
            `onNavigate`, into `openCitation` above. */}
        <AskPanel scope="security" target={name}
                  onOpenNote={openNote}
                  onNavigate={openCitation} />
        <AddMenu disabled={creating} items={[
          { key: 'thesis', label: 'New thesis', run: handleNewThesis },
          canvasOn && { key: 'plan', label: 'Plan this trade', run: handlePlanTrade },
          prepOn && { key: 'prep', label: 'Earnings prep', run: handlePrep },
          transcriptCaptureEnabled() && { key: 'transcript', label: 'Save from a transcript', run: () => setAdding('transcript') },
          tweetImportEnabled() && { key: 'tweet', label: 'Import a tweet', run: () => setAdding('tweet') },
        ]} />
        <button type="button" className={`${p.btn} ${p.main}`} onClick={handleNewNote} disabled={creating}>New note</button>
      </PageHead>
      <SaveFailed message={actionError} onDismiss={() => setActionError('')} className={s.notice} />

      {/* Wave 10 F7 (Part A, 5d): a failed read used to leave the loading skeleton up for good. */}
      {!summary && error ? <LoadFailed what={`your research on ${name}`} error={error} onRetry={refresh} /> : (
        <div className={s.card}>
          {!summary ? (
            <div className={p.stack} role="status" aria-label="Loading…">
              <SkeletonLine width="24%" height={13} />
              <SkeletonLine width="85%" height={13} />
              <SkeletonLine width="65%" height={13} />
            </div>
          ) : (
            <>
              {isEmpty && (
                <p className={s.empty}>
                  Nothing about {name} yet. <button type="button" className={p.link} onClick={handleNewNote} disabled={creating}>Write a note</button> and it shows here.
                </p>
              )}
              {activeTheses.length > 0 && (
                <Part title={activeTheses.length > 1 ? 'Active theses' : 'Active thesis'}>
                  <ul className={s.rows}>{activeTheses.map((n) => <NoteRow key={n.id} note={n} onOpen={openNote} />)}</ul>
                </Part>
              )}
              {pastTheses.length > 0 && (
                <section className={s.section} aria-label="Past theses">
                  <button type="button" className={s.fold} aria-expanded={showPastTheses} onClick={() => setShowPastTheses((on) => !on)}>
                    <UIcon name={showPastTheses ? 'chevronDown' : 'chevronRight'} {...TOOLBAR_ICON} />
                    Past theses ({pastTheses.length})
                  </button>
                  {showPastTheses && <ul className={s.rows}>{pastTheses.map((n) => <NoteRow key={n.id} note={n} onOpen={openNote} />)}</ul>}
                </section>
              )}
              {notes.length > 0 && (
                <Part title="Notes" end={<InAppLink className={s.go} href={notebookTickerHref(symbol)}>View all</InAppLink>}>
                  <ul className={s.rows}>{notes.map((n) => <NoteRow key={n.id} note={n} onOpen={openNote} />)}</ul>
                </Part>
              )}
              {documents.length > 0 && (
                <Part title="Documents">
                  <ul className={s.rows}>
                    {documents.map((d) => {
                      // ⛔ WAVE N §9: a captured web page is listed here too, and
                      // its `attachmentUrl` is a `web:<sha256>` identity, not a
                      // file. It opens its note -- the honest floor Search uses for
                      // a web hit -- never the PDF viewer.
                      const viewable = (d.status === 'ready' || d.status === 'no_text')
                        && d.sourceKind !== SOURCE_WEB
                      return (
                        <li key={d.id}>
                          <button type="button" className={s.row}
                            onClick={() => (viewable
                              ? setPreviewDoc({ href: d.attachmentUrl, name: d.name })
                              : openNote({ id: d.noteId }))}>
                            <span className={s.rowTitle}>{d.name || 'Document'}</span>
                            <span className={s.rowEnd}>
                              {d.status === 'ready' && d.pageCount != null && (
                                <span>{d.pageCount} page{d.pageCount === 1 ? '' : 's'}</span>
                              )}
                              {DOC_STATUS_LABEL[d.status] && <span>{DOC_STATUS_LABEL[d.status]}</span>}
                              <span>{whenText(d.createdAt)}</span>
                            </span>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                </Part>
              )}
              {facts.length > 0 && (
                <Part title="Captured facts">
                  <ul className={s.rows}>
                    {facts.map((f) => (
                      <li key={f.id}>
                        <button type="button" className={s.row} onClick={() => openNote({ id: f.noteId })}>
                          <span className={s.rowTitle}>{f.factLabel}</span>
                          <span className={s.rowEnd}>
                            <span className={s.value}>{/* privacy: a company's reported figure, market data */ fmtFactValue(f.value, f.unit)}</span>
                            <span>{whenText(f.observedAt)}</span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </Part>
              )}
              {(openPositions > 0 || closedTrades > 0) && (
                <Part title="Your trades" end={<InAppLink className={s.go} href="/journal/trades">Open Trades</InAppLink>}>
                  <p className={s.empty}>
                    {openPositions > 0 && <span>{openPositions} open position{openPositions > 1 ? 's' : ''}</span>}
                    {openPositions > 0 && closedTrades > 0 && ', '}
                    {closedTrades > 0 && <span>{closedTrades} closed trade{closedTrades > 1 ? 's' : ''}</span>}
                  </p>
                </Part>
              )}
            </>
          )}
        </div>
      )}

      {adding && (
        <Suspense fallback={null}>
          {adding === 'tweet' ? <ImportTweetSheet {...addWindow} /> : <SaveTranscriptPassage {...addWindow} />}
        </Suspense>
      )}
      <DocumentPreviewSheet
        open={!!previewDoc}
        href={previewDoc?.href}
        name={previewDoc?.name}
        page={previewDoc?.page}
        onClose={() => setPreviewDoc(null)}
        /* The viewer emphasises an excerpt only if it is HANDED that excerpt. */
        excerpts={previewDoc?.emphasizeExcerpt ? [previewDoc.emphasizeExcerpt] : []}
        emphasizeExcerptId={previewDoc?.emphasizeExcerptId}
        documentId={previewDoc?.documentId}
        onOpenNote={openNote}
      />
      <CapturedSourceSheet
        open={!!capturedSource}
        excerpt={capturedSource}
        onClose={() => setCapturedSource(null)}
        onOpenOwningNote={capturedSource ? () => {
          const id = capturedSource.noteId
          setCapturedSource(null)
          openNote({ id })
        } : null}
      />
    </div>
  )
}
