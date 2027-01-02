// Support (UCT Signature, docs/uct-signature-style.md; rebuilt 2026-12-09).
//
// What the page is for, in the order a member needs it: find the answer yourself (search + quick answers), see where
// your own reports stand (and whether we replied), and only then write to us. Every write says how it went: a sent
// message opens its own thread with a confirmation, and a failed send, reply, reopen, upload or vote says so in words.
//
// Three views live in the URL so back/forward and refresh keep your place: the list (default), `?view=new` (the form,
// `?prefill=` seeds its subject) and `?t=<id>` (one conversation). A half-written new message and a half-written
// reply are kept on this device (pages/support/supportDrafts.js), so All reports, Back, a refresh or a closed tab
// never loses them.
//
// One way to write in (2026-12-26): the page's single action is the form, "Write to us". A problem on a page is
// reported from that page through Help, which sends the page's details; the reports card says so in one line.
//
// Release 2 (2026-12-23): the list is "Your reports". Every conversation has a number ("Report 1042") and one of the
// server's words for where it stands (Sent, Seen, Looking into it, We replied, Answered, Fixed, Planned, Not planned).
// ⛔ A member never reads "ticket", "resolved" or "in progress" on this page, FAQ answers included
// (Support.words.test.jsx). The routes and the code keep their old names; the words on screen do not.
import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from 'react'
import { Link, useSearchParams, useLocation } from 'react-router-dom'
import UIcon from '../components/ui/UIcon'
import ChoiceMenu from '../components/chart/ChoiceMenu'
import { useAuth } from '../context/AuthContext'
import { CheckRow } from './settings/SettingsKit'
import { isAppVisible } from '../lib/deskVisibility'
import SupportTime from '../components/ui/SupportTime'
import { stampDate } from '../lib/supportTime'
import {
  ADD_PICTURES, ADD_PICTURES_NAME, MIGHT_ANSWER_TITLE, NEW_REPLY_JUMP, NEW_REPLY_SPOKEN, PICTURE_KIND_REFUSED, PICTURE_ONLY_WORDS,
  SIGNED_OUT_SEND, STANDING_PROMISE, WHAT_WE_SENT, isSignedOut, picturesNotUploaded, replyPromise, replyPromiseLine,
  tooManyPictures,
} from '../lib/supportWords'
import { notebookFlag } from './journal-2-0/lib/offline/notebookFlags'
import { TOUR_START_STATE } from './journal-2-0/components/notebook/onboarding/tourControl'
import { replayableTours, startPath, startState, tourLive } from './journal-2-0/components/notebook/onboarding/tourRegistry'
import { checklistEnabled } from './journal-2-0/components/notebook/onboarding/gettingStartedPref'
import usePreferences from '../hooks/usePreferences'
import { TOURS_PREF } from './journal-2-0/components/notebook/onboarding/tourSeenState'
import { whatsNewTours } from './journal-2-0/components/notebook/onboarding/tourEligibility'
import { WHATS_NEW_COPY } from './journal-2-0/components/notebook/onboarding/tourOfferCopy'
import FeatureStatusStrip from '../components/featureStatus/FeatureStatusStrip'
import { SkipLinkPortal } from '../components/skipLinks'
import { tourProgress, TOUR_PROGRESS } from './journal-2-0/components/notebook/onboarding/tourProgress'
import { armedCapabilities, capabilityLine, PREVIEW_COPY } from './journal-2-0/components/notebook/onboarding/capabilityList'
import {
  ANSWER_PREFIX, HELP_SEARCH_ID, NEW_TICKET_HREF, QUICK_ANSWERS_ID, WALKTHROUGHS_ID,
} from '../components/helpAnchors'
import { mutate as swrMutate } from 'swr'
import { SUPPORT_UNREAD_KEY } from '../hooks/useSupportUnread'
import styles from './Support.module.css'
import { canSellOnWeb } from '../lib/billingMode'
import { platformCopy } from '../lib/appPlatformCopy'
import { SUPPORT_MESSAGE_MAX, SUPPORT_SUBJECT_MAX, refusalLine } from '../lib/supportLimits'
import { feedbackMenuMounted, openReport } from '../components/feedbackDoor'
import { REPORT_KINDS, SEND_FAILED, reportLabel } from '../components/help/reportCopy'
import { collectReportContext } from '../components/help/reportContext'
import {
  ACCEPTED_IMAGE_TYPES, FIX_ASK, FIX_NO, FIX_YES, FIX_YES_FAILED, FIX_YES_HEARD, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES,
  RATING_OPTIONS, STILL_WRONG_MESSAGE, STILL_WRONG_NEXT, asksIfFixed, closedLine, confirmFixed, extractDiagnostics,
  fetchRecording, hasFinePointer, hasNewReply, isClosed, markSeen, recordingHolder, releaseAll, reportNote, restAfterSend,
  splitUrgent, uploadAll,
  isAcceptedPicture,
} from '../lib/supportThread'
import { knownIssueLine } from '../components/help/knownIssue'
import { watchPictures } from '../components/help/pictureDrop'
import ClipChip from '../components/help/recording/ClipChip'
import { onRecordingArrived } from '../components/help/reportOutbox'
import useSupportStatus from '../hooks/useSupportStatus'
import PictureSheet, { PICTURE_DELETED } from './support/PictureSheet'
import { claimFirstRunStage } from '../components/firstRun/firstRunStage'
import { listedParts, partWorks, statusSummary, statusTone } from './support/statusSummary'
import {
  SENDING_SETTLES_MS, clearReplySending, formDraft, formSendId, keepFormDraft, keepFormSendId, keepReplyDraft, markReplySending,
  replyDraft, replySending,
} from './support/supportDrafts'

// Kept as this module's exports: the tests and the Help chunks read them from the page. The reply-time promise is
// one sentence everywhere (lib/supportWords.js); it is handed on from here for the readers that took it from the page.
export { closedLine, hasNewReply, reportNote, replyPromise }

const CONTACT_EMAIL = 'patrick@uctintelligence.com'   // one address everywhere: /help, Terms, Privacy (pages/Help.jsx CONTACT)
/** The page's one action, said the same in the header, on the contact card and as the form's title. */
export const WRITE_TO_US = 'Write to us'
/** Where a problem on a page is best reported, and why: one quiet line on the reports card. */
export const REPORT_FROM_PAGE = 'Something wrong on a page? Report it from that page through Help. It sends the page details for you.'

const CATEGORIES = [
  { value: 'question', label: 'Question' },
  { value: 'bug', label: 'Something is broken' },
  { value: 'account', label: 'Account or billing' },
  { value: 'feature', label: 'Feature idea' },
  { value: 'other', label: 'Something else' },
]

function categoryLabel(cat) {
  if (cat === 'general') return 'General'
  return CATEGORIES.find(c => c.value === cat)?.label || cat || 'General'
}

/** Where a report stands, in the SERVER's word (`status_word`: Sent, Seen, Looking into it, We replied, Answered,
 *  Fixed, Planned, Not planned). This page never turns a status into a word: a row that carries none shows no chip.
 *  A quiet chip: green for Fixed alone, one step brighter when the last word is ours. */
function StatusWord({ word }) {
  if (!word) return null
  const tone = word === 'Fixed' ? styles.badgeDone : word === 'We replied' ? styles.badgeOurs : ''
  return <span className={`${styles.badge} ${tone}`} data-status-word="">{word}</span>
}







function AttachmentPicker({ files, setFiles, label }) {
  const inputRef = useRef(null)
  const wrapRef = useRef(null)
  const [dragActive, setDragActive] = useState(false)
  const [error, setError] = useState('')
  // A picture pasted while typing in the box this picker stands beside, or dropped anywhere on its form or its
  // conversation (the nearest [data-picture-root]), is taken here: the same checks, the same words. A file dropped
  // beside the drop area used to open in the tab, over the page. Pasted words stay the box's own (pictureDrop.js).
  const addRef = useRef(null)
  useEffect(() => {
    const wrap = wrapRef.current
    return watchPictures(wrap?.closest?.('[data-picture-root]') || wrap, {
      accepts: () => true,
      onFiles: (list) => addRef.current?.(list),
      onOver: (on) => setDragActive(on),
    })
  }, [])

  const addFiles = (list) => {
    setError('')
    const additions = []
    for (const file of list) {
      if (!file.type.startsWith('image/')) { setError('Only images can be attached.'); continue }
      // (a dropped or pasted file is not held to the picker's list: one the server would refuse is said here)
      if (!isAcceptedPicture(file)) { setError(PICTURE_KIND_REFUSED); continue }
      if (file.size > MAX_ATTACHMENT_BYTES) { setError(`"${file.name}" is over 5 MB.`); continue }
      additions.push({ id: Math.random().toString(36).slice(2), file, previewUrl: URL.createObjectURL(file) })
    }
    setFiles(prev => {
      const remaining = Math.max(0, MAX_ATTACHMENTS - prev.length)
      if (remaining < additions.length) setError(tooManyPictures(MAX_ATTACHMENTS))
      return [...prev, ...additions.slice(0, remaining)]
    })
  }
  useEffect(() => { addRef.current = addFiles })
  const onPick = (e) => { addFiles(Array.from(e.target.files || [])); e.target.value = '' }
  const onDrop = (e) => {
    e.preventDefault(); setDragActive(false)
    if (files.length >= MAX_ATTACHMENTS) return
    const items = Array.from(e.dataTransfer?.files || [])
    if (items.length) addFiles(items)
  }
  const onPaste = (e) => {
    const items = Array.from(e.clipboardData?.items || [])
      .filter(i => i.kind === 'file' && i.type.startsWith('image/'))
      .map(i => i.getAsFile())
      .filter(Boolean)
    if (items.length) { e.preventDefault(); addFiles(items) }
  }
  const remove = (id) => {
    setFiles(prev => {
      const removed = prev.find(p => p.id === id)
      if (removed) { try { URL.revokeObjectURL(removed.previewUrl) } catch { /* already released */ } }
      return prev.filter(p => p.id !== id)
    })
  }

  return (
    <div className={styles.attachWrap} ref={wrapRef}>
      <div
        className={`${styles.attachDrop} ${dragActive ? styles.attachDropActive : ''}`}
        onDragOver={e => { e.preventDefault(); setDragActive(true) }}
        onDragLeave={() => setDragActive(false)}
        onDrop={onDrop}
        onPaste={onPaste}
        tabIndex={0}
        role="button"
        aria-label={ADD_PICTURES_NAME}
        onClick={() => inputRef.current?.click()}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inputRef.current?.click() } }}
      >
        <UIcon name="paperclip" size={14} gold={false} />
        <span className={styles.attachText}>
          <span className={styles.attachMain}>{ADD_PICTURES}</span>
          <span className={styles.attachHint}>Drop, paste or choose images. Up to {MAX_ATTACHMENTS}, 5 MB each.</span>
        </span>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={ACCEPTED_IMAGE_TYPES}
          hidden
          onChange={onPick}
          aria-label={label}
        />
      </div>
      {error && <div className={styles.noteBad} role="alert">{error}</div>}
      {files.length > 0 && (
        <ul className={styles.attachThumbs}>
          {files.map(p => (
            <li key={p.id} className={styles.attachThumb}>
              <img src={p.previewUrl} alt="" />
              <span className={styles.attachName}>{p.file.name}</span>
              <button type="button" className={styles.attachRemove} onClick={() => remove(p.id)} aria-label={`Remove ${p.file.name}`}>
                <UIcon name="x" size={12} gold={false} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// A picture opens full size in the app's sheet (pages/support/PictureSheet.jsx), above the phone's top bar.
function MessageBubble({ m, attachments, recording, receipt, onDeletePicture }) {
  const [showDiag, setShowDiag] = useState(false)
  const [copied, setCopied] = useState(false)
  // { item, from }: the picture that is open, and the thumbnail that opened it (focus goes back there)
  const [picture, setPicture] = useState(null)
  const { body, diag } = extractDiagnostics(m.message)
  const fromUs = m.sender_role === 'admin'
  const copyDiag = async () => {
    if (!diag) return
    try {
      await navigator.clipboard.writeText(diag)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch { /* clipboard refused: the text is on screen to select */ }
  }
  const closePicture = useCallback(() => setPicture(null), [])
  // The member's own picture can be deleted from its sheet (never one of ours): PictureSheet asks first, and the
  // delete is their press. Once it is gone the thumbnail that opened the sheet is gone too, so focus goes to the
  // message it was under, and a line there says what happened.
  const bubbleRef = useRef(null)
  const [pictureGone, setPictureGone] = useState(false)
  const focusMessage = useRef(false)   // once, for the delete that just happened (a picture closed later goes back to its thumbnail)
  const deletePicture = useCallback(async (item) => {
    const ok = await onDeletePicture(item)
    if (ok) { focusMessage.current = true; setPictureGone(true); setPicture(null) }
    return ok
  }, [onDeletePicture])
  useEffect(() => {
    if (picture || !focusMessage.current) return
    focusMessage.current = false
    bubbleRef.current?.focus({ preventScroll: true })
  }, [picture])
  return (
    <li ref={bubbleRef} tabIndex={-1} className={`${styles.msg} ${fromUs ? styles.msgUs : styles.msgYou}`} data-message-id={m.id}>
      <div className={styles.msgMeta}>
        <span className={styles.msgSender}>{fromUs ? (m.display_name ? `${m.display_name} · UCT support` : 'UCT support') : 'You'}</span>
        <SupportTime className={styles.msgTime} value={m.created_at} />
      </div>
      {body && <div className={styles.msgText}>{body}</div>}
      {diag && (
        <div className={styles.diagBlock}>
          <button type="button" className={styles.diagToggle} onClick={() => setShowDiag(s => !s)} aria-expanded={showDiag}>
            <UIcon name={showDiag ? 'chevronDown' : 'chevronRight'} size={12} gold={false} />
            {WHAT_WE_SENT}
          </button>
          {showDiag && (
            <>
              <pre className={styles.diagCode}>{diag}</pre>
              <button type="button" className={styles.btnQuiet} onClick={copyDiag} aria-label={copied ? 'Copied' : 'Copy what we sent'}>
                <UIcon name={copied ? 'check' : 'copy'} size={12} gold={false} />
                {copied ? 'Copied' : 'Copy'}
              </button>
            </>
          )}
        </div>
      )}
      {attachments?.length > 0 && (
        <div className={styles.msgAttachments}>
          {attachments.map(a => (
            <button
              key={a.id}
              type="button"
              className={styles.msgAttachThumb}
              onClick={(e) => setPicture({ item: a, from: e.currentTarget })}
              aria-label={`Open picture ${a.filename || ''}`.trim()}
              style={{ aspectRatio: a.width && a.height ? `${a.width} / ${a.height}` : undefined }}
            >
              <img src={a.url} alt="" loading="lazy" />
            </button>
          ))}
        </div>
      )}
      {/* the short recording a report can carry: under its first message, as in the report box */}
      {recording ? <ClipChip recording={recording} /> : null}
      {receipt && <div className={styles.receipt}><UIcon name="check" size={11} gold={false} /> {receipt}</div>}
      {pictureGone && <div className={styles.receipt} role="status" data-picture-deleted="">{PICTURE_DELETED}</div>}
      {picture && (
        <PictureSheet item={picture.item} returnFocusTo={picture.from} onClose={closePicture}
          onDelete={!fromUs && onDeletePicture ? deletePicture : undefined} />
      )}
    </li>
  )
}

const STATUS_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'open', label: 'Open' },
  { value: 'closed', label: 'Closed' },
]

// ── Self-serve knowledge base ─────────────────────────────────────────────
//
// One entry = one help article. Each carries:
//   id       — stable identifier used for helpfulness votes + URL fragments
//   topic    — coarse routing key that matches page paths for contextual boost
//              (e.g. "journal" articles rise when the user came from /journal)
//   group    — the Quick answers heading it sits under (Notebook and joystick articles group by topic)
//   q        — the question, phrased as the user would type it
//   keywords — extra tokens the article-suggestion search matches on (never
//              shown; keep them lowercase and specific)
//   a        — the answer JSX (uses <Link> to deep-link into Settings sections)
//
// This is the source of truth for both "Quick answers" AND the article
// suggestions that appear inline on the new-ticket form. If you add an
// article here, both surfaces pick it up.
// ── Notebook articles: what decides whether a gated one is shown ─────────────
//
// ⛔ AN ARTICLE ABOUT A DARK DOOR DESCRIBES A DOOR THAT IS NOT THERE. An article
// carrying `when` is shown only while `when()` is true, read at render from the
// payload flags the auth responses latch (`lib/offline/notebookFlags.js`); an
// unlatched flag reads as not-true, which hides the article — the safe direction.
// Sentences about a door inside an otherwise-live article use the same reads.
const notebookOn = (key) => notebookFlag(key) === true
const sharingLinksOn = () => notebookOn('j2_share_links_enabled')
const publishingOn = () => notebookOn('notebook_publish_enabled')
const onboardingOn = () => notebookOn('notebook_onboarding_enabled')

/** "Take the tour" — only where the tour exists. Opens the Notebook with the tour. */
function TourLink() {
  if (!onboardingOn()) return null
  return (
    <> <Link to="/journal/notebook" state={TOUR_START_STATE}>Take the tour</Link> to see
      where everything is.</>
  )
}

function ShareLinkSentence() {
  if (!sharingLinksOn()) return null
  return (
    <> <strong>Share link</strong> makes a read-only link to the note that anyone with the
      link can open.</>
  )
}

function PublishSentence() {
  if (!publishingOn()) return null
  return (
    <> <strong>Publish to the web</strong> turns the note into a public page.</>
  )
}

/** How a phone sends a page into the Notebook, in the words of where this is read (App Store 2.3.10: inside an app
 *  an answer never names another platform; these answers are also offered in the Help panel on every page). The
 *  website and the desktop app keep the sentence they always had. Inside the iPhone, iPad or Android app the way in
 *  is that app's own entry in the Share menu, "UCT Notebook". Read at render, like the sentences above. */
function PhoneCaptureSentence() {
  if (platformCopy().inApp) {
    return (
      <> On this device, open <strong>Share</strong> on a page or a post in any app and
        choose <strong>UCT Notebook</strong>; whatever you share lands in the Notebook.</>
    )
  }
  return (
    <> On an Android
      phone, add the site to your home screen; it then appears in your phone's <strong>Share</strong>{' '}
      menu, and whatever you share lands in the Notebook.</>
  )
}

/** How many rows of a list beside the page show before "Show all". One more than this shows as it is (a fold that
 *  hides a single row is not worth a press). */
export const SIDE_ROWS_SHOWN = 5

/** A long list beside the page shows its first rows, and the rest sit behind "Show all N" (2026-12-27: on the live
 *  site three lists of twenty-odd rows ran the side column about 1,500 px past the end of the page's own content).
 *  The rest is inside a <details>, so every row is still in the page: find-in-page opens it, and nothing in it can
 *  take focus while it is shut. It opens one way. Opened, the button is gone, so focus goes to the first thing it
 *  showed (a row's link, or the list itself where the rows have nothing to press). */
function FoldedRows({ rows, listClass, renderRow, noun = '' }) {
  const restRef = useRef(null)
  if (rows.length <= SIDE_ROWS_SHOWN + 1) return <ul className={listClass}>{rows.map(renderRow)}</ul>
  const opened = (e) => {
    if (!e.currentTarget.open) return
    const list = restRef.current
    const to = list?.querySelector('a[href], button') || list
    to?.focus({ preventScroll: true })
  }
  return (
    <>
      <ul className={listClass}>{rows.slice(0, SIDE_ROWS_SHOWN).map(renderRow)}</ul>
      <details className={styles.sideMore} onToggle={opened} data-side-more="">
        <summary className={styles.sideMoreBtn}>Show all {rows.length}{noun ? ` ${noun}` : ''}</summary>
        <ul ref={restRef} tabIndex={-1} className={`${listClass} ${styles.sideMoreList}`}>
          {rows.slice(SIDE_ROWS_SHOWN).map(renderRow)}
        </ul>
      </details>
    </>
  )
}

/** Help > Walkthroughs (wave 14, lane W14-0; plan section 4.3): every registered
 *  tour whose own capability is armed, by name, with a Start or Replay link --
 *  regardless of whether the member has seen it, dismissed it, or was never offered it.
 *  A tour whose flag is off is not listed, the same rule every gated article on this
 *  page already follows: a door that is not there gets no sentence about it.
 *
 *  Replaying the base tour reuses `startState('notebook-basics')`, which resolves
 *  to the SAME `TOUR_START_STATE` the "Take the tour" link above uses (tourRegistry.js). */
// The anchor is components/helpAnchors.js's (one authority: the Help menu links to it too).
export { WALKTHROUGHS_ID }

function WalkthroughsSection() {
  // W14-C1 ruling: this section is wave 14's (W14-0); with the wave-14 switch off Help renders
  // as before wave 14, base tour included (its own "Take the tour" link above is unchanged).
  const on = checklistEnabled(notebookFlag)
  const live = on ? replayableTours().filter((t) => tourLive(t, notebookFlag)) : []
  // W14-keys: the Walkthroughs heading is a keyboard landing -- "Skip to Walkthroughs" moves
  // focus here, and so does arriving at /support#walkthroughs (the command palette's
  // "Help: Walkthroughs"). The next Tab stop is the first Start/Replay. Focused by script only, so a
  // mouse member sees nothing new (docs/notebook/wave14-keys.md).
  const location = useLocation()
  const headingRef = useRef(null)
  // S14 (audit 2026-11-05, detail #68): a tour the member has not taken says Start; one they have says Replay
  // (tourProgress.js, the existing tour-seen state).
  const { prefs } = usePreferences()
  const shown = live.length > 0
  useEffect(() => {
    if (shown && location.hash === `#${WALKTHROUGHS_ID}`) headingRef.current?.focus()
  }, [shown, location.hash, location.key])
  if (!shown) return null
  const skipToWalkthroughs = (e) => {
    e.preventDefault()
    headingRef.current?.focus()
  }
  return (
    <div className={styles.sideBlock}>
      <SkipLinkPortal>
        <a href={`#${WALKTHROUGHS_ID}`} className={styles.skipLink} onClick={skipToWalkthroughs}>
          Skip to Walkthroughs
        </a>
      </SkipLinkPortal>
      <div ref={headingRef} id={WALKTHROUGHS_ID} tabIndex={-1} role="heading" aria-level={2} className={styles.sideTitle}>
        Walkthroughs
      </div>
      <FoldedRows rows={live} listClass={styles.walkthroughList} noun="tours" renderRow={(t) => {
        const verb = tourProgress(t.id, prefs) === TOUR_PROGRESS.new ? 'Start' : 'Replay'
        return (
          <li key={t.id} className={styles.walkthroughRow}>
            <span>{t.title}</span>
            <Link to={startPath(t)} state={startState(t)} className={styles.walkthroughReplay}
              aria-label={`${verb} the ${t.title} tour`} data-walkthrough-verb={verb}>
              {verb}
            </Link>
          </li>
        )
      }} />
    </div>
  )
}

/** Help > "What your Notebook can do" (go-live wave 1, A6): one line per capability ARMED for this member
 *  (capabilityList.js, each line on its own flag), nothing to press. It rides the same wave-14 switch as the
 *  walkthroughs beside it. (Past the first few lines the rest sit behind "Show all N", which only shows more of the
 *  same lines: FoldedRows above.) */
export function NotebookCapabilitiesSection() {
  const lines = checklistEnabled(notebookFlag) ? armedCapabilities() : []
  if (!lines.length) return null
  return (
    <section className={styles.sideBlock} aria-labelledby="support-notebook-can-do">
      <h2 id="support-notebook-can-do" className={styles.sideTitle}>{PREVIEW_COPY.heading}</h2>
      <FoldedRows rows={lines} listClass={styles.capabilityList} renderRow={(c) => (
        <li key={c.id} className={styles.capabilityRow}>
          <strong>{c.label}.</strong> {capabilityLine(c)}
        </li>
      )} />
    </section>
  )
}

// Ours, and not read from the Notebook's copy (tourOfferCopy.js still says "What's new", and that folder is not ours to edit).
const TOURS_HEADING = 'New tours for you'

/** "New tours for you" (wave 14, lane W14-C2; default D4; headed "What's new" until Release 6 of Help & Feedback gave
 *  that name to the weekly list of changes in the Help menu). Every registered tour whose capability is ON for this
 *  member and which the member has not TAKEN, each with Start. "Became available" is DEFINED as "flag on and never
 *  taken" (tourEligibility.js, the same rules the offer uses): flags arrive as booleans with no arming time. A tour
 *  leaves this list the moment the member starts it; Walkthroughs keeps listing it forever. Nothing here reads or
 *  writes the "get started" checklist's key. */
function WhatsNewSection() {
  const { prefs, loading } = usePreferences()
  if (loading) return null
  const items = whatsNewTours({ tours: replayableTours(), flagOn: notebookOn, toursPrefRaw: prefs?.[TOURS_PREF] })
  if (!items.length) return null
  return (
    <section className={styles.sideBlock} aria-labelledby="support-whats-new">
      <h2 id="support-whats-new" className={styles.sideTitle}>{TOURS_HEADING}</h2>
      <p className={styles.sideLead}>{WHATS_NEW_COPY.lead}</p>
      <FoldedRows rows={items} listClass={styles.walkthroughList} noun="tours" renderRow={(t) => (
        <li key={t.id} className={styles.walkthroughRow}>
          <span>{t.title}</span>
          <Link to={startPath(t)} state={startState(t)} className={styles.walkthroughReplay}
            aria-label={`${WHATS_NEW_COPY.start} the ${t.title} tour`}>
            {WHATS_NEW_COPY.start}
          </Link>
        </li>
      )} />
    </section>
  )
}

export const FAQS = [
  {
    id: 'chart-blank',
    topic: 'charts',
    group: 'trouble',
    q: 'A chart is blank, stuck, or showing wrong prices. What should I do?',
    keywords: 'chart blank stuck frozen wrong price bar candle stale broken empty',
    a: <>Try a hard refresh first (Ctrl+Shift+R / Cmd+Shift+R; in the phone app, close it and open it again). That fixes
      most chart problems.
      Still broken? Report it with the ticker. A picture of the screen helps us reproduce it.</>,
  },
  {
    id: 'not-loading',
    topic: 'account',
    group: 'trouble',
    q: 'A whole page (Journal / Charts / Options Flow) won\'t load',
    keywords: 'page load loading blank white screen broken crash error 404 500',
    a: <>First try a hard refresh (Ctrl+Shift+R; in the phone app, close it and open it again). If a single
      page is broken but others work, its state is stuck: reload it. If
      everything is down, check the service status at the top of the Support page: if
      we're investigating, you'll see it there.</>,
  },
  {
    id: 'wire-missing',
    topic: 'wire',
    group: 'trouble',
    q: 'The Morning Wire is late or missing this morning',
    keywords: 'morning wire brief late missing empty rundown premarket',
    a: <>The wire runs at 7:35 AM ET and takes ~7 minutes to publish. If it
      still isn't there by ~7:45 AM ET, ping us — the engine occasionally hits
      a data source that's slow, and we manually replay when needed.</>,
  },
  {
    id: 'compass-voice',
    topic: 'compass',
    group: 'trouble',
    q: 'Compass voice or read-aloud stopped working',
    keywords: 'compass voice speak talk read aloud audio mic microphone jarvis wake word',
    a: <>Check <Link to="/settings?section=compass">Settings → Compass</Link> —
      "Compass voice and read-aloud" has to be on. On Chrome, mic permission has to be granted for the site (padlock
      icon → Site settings → Microphone → Allow).</>,
  },
  {
    id: 'billing-manage',
    topic: 'billing',
    group: 'account',
    // a billing-portal answer is a purchase surface: never inside the phone app (lib/billingMode.js)
    when: canSellOnWeb,
    q: 'How do I manage my plan, billing, or cancel?',
    keywords: 'upgrade pro subscription plan cancel invoice payment card stripe billing renew',
    a: <>Everything lives in <Link to="/settings?section=billing">Settings → Plan &amp; billing</Link>.
      "Manage billing" opens the secure billing portal to update your card, view
      invoices, or cancel anytime.</>,
  },
  {
    id: 'account-profile',
    topic: 'account',
    group: 'account',
    q: 'How do I change my password or profile details?',
    keywords: 'password change reset profile name avatar photo email account',
    a: <>Head to <Link to="/settings?section=account">Settings → Account &amp; security</Link> to edit
      your name, upload an avatar, or change your password.</>,
  },
  {
    id: 'verify-email',
    topic: 'account',
    group: 'account',
    q: "I didn't get my verification email",
    keywords: 'verify verification email confirm not received spam resend link',
    a: <>Check your spam or promotions folder for a message from UCT Intelligence. Still nothing? Open
      the <Link to="/verify-pending">verification page</Link> and choose Resend; each new link replaces the last one.</>,
  },
  {
    id: 'ticket-replies',
    topic: 'account',
    group: 'account',
    q: 'How will I know when you reply to my report?',
    keywords: 'reply response answer ticket hear back email notification support wait',
    a: <>We email you when we reply, with a link straight to the conversation. Your reports are also listed
      under Help, in Your reports, and on the Support page. One with a reply you haven&apos;t read says New reply.</>,
  },
  {
    id: 'delete-account',
    topic: 'account',
    group: 'account',
    q: 'How do I delete my account?',
    keywords: 'delete close remove account cancel erase data leave goodbye',
    a: <>Go to <Link to="/settings?section=account">Settings → Account &amp; security</Link> and open
      Delete account. It asks for your password, then sends us the request as a message to support, so you can follow
      it in Your reports. Deleting also cancels any subscription.</>,
  },
  {
    id: 'data-export',
    topic: 'account',
    group: 'account',
    q: 'Can I export my data?',
    keywords: 'export download data json watchlist trade journal settings',
    a: <>Yes — <Link to="/settings?section=privacy">Settings → Privacy &amp; data</Link> lets
      you download your watchlists, journal, trades, and settings as JSON anytime.</>,
  },
  {
    id: 'connect-broker',
    topic: 'journal',
    group: 'account',
    q: 'How do I connect my brokerage to the Journal?',
    keywords: 'broker brokerage snaptrade robinhood schwab connect import trade sync journal',
    a: <>Go to <Link to="/settings?section=connections">Settings → Connections</Link> and
      click Connect. Your trades, open positions, and balances auto-import
      (read-only) — 30+ US brokers supported.</>,
  },
  {
    id: 'chart-customize',
    topic: 'charts',
    group: 'tools',
    q: 'How do I customize how charts look?',
    keywords: 'chart candle color indicator sma ema volume theme preset gear',
    a: <>Use <Link to="/settings?section=charts">Settings → Charts</Link> for presets,
      candle colors, indicators, and volume — or click the gear icon on any
      chart's toolbar for the same controls in place.</>,
  },
  {
    id: 'alerts-setup',
    topic: 'alerts',
    group: 'tools',
    q: 'How do price alerts and notification sounds work?',
    keywords: 'alert notification sound tone browser email discord price target ticker',
    a: <>Right-click any ticker anywhere in the app (on a phone or tablet, press and hold it) to set a price alert. Delivery
      and alert tones are in <Link to="/settings?section=notifications">Settings → Notifications</Link>.</>,
  },
  // ── The Notebook (wave 8, lane 8C, C1) ────────────────────────────────────
  //
  // `topic: 'notebook'`: `inferSourceTopic` returns it for any /journal/notebook
  // path, so a member who came from the Notebook sees these first. Every
  // `<Link to>` here must resolve to a route in App.jsx or a Settings section
  // (Support.notebook.test.jsx derives both by parsing, never by a typed list).
  // ⛔ No article for the personal API or email-in: their gates are server-only,
  // so this page cannot tell whether they exist for the reader.
  // ⛔ Shortcuts: the one chord named is the quick switcher's; everything else is
  // "press ?", which lists every shortcut and cannot go stale.
  {
    id: 'notebook-getting-started',
    topic: 'notebook',
    q: 'How do I get started with the Notebook?',
    keywords: 'notebook start begin first note new note thesis research write notes getting started tour',
    a: <>Open the <Link to="/journal/notebook">Notebook</Link>: it opens on your notes. Choose{' '}
      <strong>+ New</strong> for a blank note, or the arrow beside it to start from a template such as
      a thesis. What you write saves as you type. Folders and tags are on the left, and{' '}
      <strong>Daily brief</strong>, under All notes, shows today&apos;s plan, the setups near your entry
      and the notes that need a review. A checklist line you don&apos;t tick today, or a task due today,
      shows there tomorrow, and what you write today comes back there next year.<TourLink /></>,
  },
  {
    id: 'notebook-templates-daily-note',
    topic: 'notebook',
    q: 'How do templates and the daily note work?',
    keywords: 'template templates daily note today journal save as template your templates thesis',
    a: <>On the notes list, open the arrow beside <strong>+ New</strong> to start a note from a
      template: a trade plan, a thesis, a weekly review and more.{' '}
      <strong>Today&apos;s note</strong>, in the folders panel, opens today&apos;s daily note, and creates it
      the first time you open it each day. The same note stands on that day&apos;s page in the Calendar. To
      make a template of your own, open a note and choose{' '}
      <strong>Save as template</strong> from its menu; it then appears under
      <strong> Your templates</strong>.</>,
  },
  {
    id: 'notebook-linking-notes',
    topic: 'notebook',
    q: 'How do I link notes together?',
    keywords: 'link links linking backlinks unlinked mentions graph wiki brackets mention at date connect related',
    a: <>Type <code>[[</code> in a note and pick another note to link to it. Each note lists the
      notes that link to it under <strong>Backlinks</strong>, and <strong>Unlinked mentions</strong>{' '}
      shows notes that name it without linking to it yet. Type <code>@</code> and a day —
      <code> @today</code>, <code>@tomorrow</code>, <code>@monday</code> — to put a date in a note.
      The <strong>Graph view</strong> draws every link between your notes, and its list view gives
      the same connections as text.</>,
  },
  {
    id: 'notebook-organizing',
    topic: 'notebook',
    q: 'How do I organize notes with folders, tags and archive?',
    keywords: 'folder folders nested tags tag archive lock locked bulk select move delete organize trash restore',
    a: <>Put notes in folders, and folders inside folders. Give notes tags; a tag written with a
      slash, like <code>setups/breakouts</code>, sits under its parent tag. <strong>Archive</strong> a
      note (from its menu) to keep it out of your lists without deleting it, and
      <strong> Lock</strong> it to switch editing off until you unlock it. Select several notes to
      move, tag, archive or delete them together. Deleted notes go to Trash, where you can restore
      them. Trash and Archived are under <strong>Other notes</strong> in the folders panel.</>,
  },
  {
    id: 'notebook-search-quick-switcher',
    topic: 'notebook',
    q: 'How do I search my notes and jump between them?',
    keywords: 'search find quick switcher command palette jump open note cmd ctrl k keyboard',
    a: <>The search box in the Notebook's sidebar finds any word in any note. To jump to a note
      from anywhere in the app, open the quick switcher — <kbd>⌘ K</kbd> on a Mac,
      <kbd> Ctrl K</kbd> elsewhere — and start typing its title.</>,
  },
  {
    id: 'notebook-ask',
    topic: 'notebook',
    q: 'What can Ask your notebook answer?',
    keywords: 'ask ai question answer citations sources notebook assistant refuse cannot find',
    a: <>Ask answers questions from your own notes. Every answer shows numbered citations; open one
      to go to the passage it came from. When nothing in your notes answers the question, Ask says
      it couldn't find it rather than guessing.</>,
  },
  {
    id: 'notebook-capture-web-phone',
    topic: 'notebook',
    q: 'How do I save pages from the web or my phone into the Notebook?',
    keywords: 'capture clip clipper web browser save page article selection share sheet phone android',
    a: <>On a computer, connect browser capture in <Link to="/settings?section=connections">Settings →
      Connections</Link>, then save a page or a selection straight into your Notebook.<PhoneCaptureSentence /></>,
  },
  {
    id: 'notebook-documents-scanned-text',
    topic: 'notebook',
    q: 'Can I keep PDFs and scanned documents in a note?',
    keywords: 'pdf document documents word docx scan scanned ocr text attach attachment viewer search quote excerpt',
    a: <>Yes. Attach a PDF or a Word document to a note and open it in the viewer. The Notebook
      reads the text of scanned pages too, so you can search it and quote a passage into a note;
      the quote links back to its page.</>,
  },
  {
    id: 'notebook-import',
    topic: 'notebook',
    q: 'How do I import notes from Notion, Obsidian or Evernote?',
    keywords: 'import notion obsidian evernote markdown files word docx html zip vault bring migrate move',
    a: <>On the notes list, open the arrow beside <strong>+ New</strong>, choose{' '}
      <strong>Import notes</strong> and add an export from Notion, Obsidian or Evernote, or Markdown,
      text, web page or Word files. Folders, tags, images and the
      links between the imported notes come with them. You see what will be added before anything
      is saved, and importing the same files again does not make duplicates. A Notebook export —
      Markdown, web page or JSON — imports back too.</>,
  },
  {
    id: 'notebook-export-formats',
    topic: 'notebook',
    q: 'How do I export my notes, and what does each format keep?',
    keywords: 'export download backup markdown html web page json word docx pdf print zip formats leave',
    a: <>On the notes list, open <strong>Options for the Notebook</strong> (the three dots) and choose{' '}
      <strong>Export</strong> to download every note as one zip, in the format you pick:
      <ul>
        <li><strong>Markdown</strong> — plain-text files with your folders, tags and attachments.
          Opens in Obsidian and any Markdown app, and imports back into UCT.</li>
        <li><strong>Web page (HTML)</strong> — each note as a page that opens in any browser,
          offline.</li>
        <li><strong>JSON</strong> — every note exactly as stored. The format to bring your notes
          back into UCT with nothing lost.</li>
        <li><strong>Word (.docx)</strong> — headings, lists, tables and images as Word's own;
          anything Word has no match for becomes plain text.</li>
      </ul>
      For one note, open <strong>Options for this note</strong> (the three dots), then <strong>Export</strong>. For a
      PDF, choose <strong>Print</strong> there, then Save as PDF.</>,
  },
  {
    id: 'notebook-offline-conflicted-copies',
    topic: 'notebook',
    q: 'Does the Notebook work offline, and what is a conflicted copy?',
    keywords: 'offline no connection internet sync saving conflict conflicted copy two devices tabs lost changes',
    a: <>Yes. What you type is kept in your browser first and sent as soon as there is a
      connection, so losing Wi-Fi mid-sentence loses nothing. If the same note was changed somewhere
      else while you were writing — on another device or in another tab — neither version is
      overwritten: yours is kept as a separate note marked <strong>(conflicted copy)</strong>, so you
      can compare the two and keep what you want.</>,
  },
  {
    id: 'notebook-keyboard-screen-readers',
    topic: 'notebook',
    q: 'Can I use the Notebook with a keyboard or a screen reader?',
    keywords: 'keyboard shortcuts screen reader voiceover nvda jaws talkback accessibility accessible keys hotkeys cheat sheet',
    a: <>Yes. Press <kbd>?</kbd> in the Journal to see every keyboard shortcut. Every control has a
      name a screen reader reads out, dialogs keep focus inside until you close them, and Escape
      closes them. The graph view's list view gives the same connections as text.</>,
  },
  {
    id: 'notebook-sample-notebook',
    topic: 'notebook',
    when: onboardingOn,
    q: 'What is the sample notebook, and how do I remove it?',
    keywords: 'sample notebook example demo notes remove delete tour welcome practice',
    a: <>When your Notebook is empty, the notes list offers <strong>Add a sample notebook</strong>:
      five example notes in a folder called "Sample notebook" (a welcome note, a research note, a
      thesis, a daily note and a checklist) to look around and practise on. It is only offered
      while you have no notes. To remove it, open <strong>Options for the Notebook</strong> (the three
      dots) on the notes list and choose <strong>Remove the sample notebook</strong>; the sample notes
      move to Trash (under <strong>Other notes</strong> in the folders panel), where you can still restore them. Deleting the folder alone keeps its notes: they
      move to Unfiled.<TourLink /></>,
  },
  {
    id: 'notebook-sharing-publishing',
    topic: 'notebook',
    when: () => sharingLinksOn() || publishingOn(),
    q: 'How do I share a note or publish it to the web?',
    keywords: 'share sharing link publish web page public read only revoke unpublish folder',
    a: <>Use the share button in a note's toolbar.<ShareLinkSentence /><PublishSentence /> Either
      one stops working the moment you revoke or unpublish it. Moving the note to Trash takes its link
      or page down, and restoring the note brings it back. Every link and page you have made is
      listed in <Link to="/settings?section=connections">Settings → Connections</Link>.</>,
  },
  // ── The joystick ──────────────────────────────────────────────────────────
  //
  // ⚠️ APPENDED AT THE END ON PURPOSE. `topic: 'joystick'` is a value
  // `inferSourceTopic` never returns, so these three are never promoted by the
  // contextual sort and stay at the bottom of Quick answers. That is correct
  // while the hub is still rolling out: most members do not have it, and a
  // preview feature must not outrank billing on a billing question. Keyword
  // search still finds them, which is how someone who DOES have it arrives.
  //
  // ⛔ THE COPY MUST STAY TRUE THROUGH A STAGED ROLLOUT — it never says every
  // member has it, and "Not seeing it at all?" below is the half that keeps
  // that promise. Derive any change to the gesture list from `hub/useJoystick.js`
  // and any change to an action name from `hub/registry.js`, never from a plan
  // document: several are superseded, and one still describes the preview as
  // navigation-only, which it has not been since Increment 5.
  {
    id: 'joystick-what',
    topic: 'joystick',
    q: 'What is the joystick control on my phone screen, and how do I use it?',
    keywords: 'joystick hub pad knob corner circle glass drag gesture shortcut fan flick scrub tap hold double mobile phone tablet',
    a: <>On phones and tablets there's a small glass pad in the bottom-right corner
      (bottom-left if you set it left-handed). It knows which section you're on and
      puts that section's most-used actions one gesture away — chart a ticker, flag
      it, move a stop, start a note — without leaving the page. The label beside it
      says where you are and what a tap does right now.
      <ul>
        <li><strong>Tap</strong> — go to the next thing: the next wire segment, the next
          scan result, the next open position, the next day on the calendar.</li>
        <li><strong>Double-tap</strong> — the same step backwards.</li>
        <li><strong>Drag</strong> — a fan of shortcuts opens around the pad. Keep dragging
          toward the one you want and let go to run it. The outer ring is Actions, the
          inner ring is Tools. Let go without pointing at anything and the fan stays open;
          tap the pad or anywhere outside to close it.</li>
        <li><strong>Flick</strong> — a quick flick toward an outer shortcut runs it straight
          away. A few of the riskier ones — closing a position, for one — deliberately won't
          fire on a flick; they open the fan instead so you choose on purpose.</li>
        <li><strong>Hold</strong> — press and hold about half a second, then let go, to jump
          back to the dashboard. Hold and then <em>drag</em> instead and you scrub: step
          through a list or nudge a value, and let go to commit it.</li>
      </ul>
      What's in the fan depends on the section. The Journal offers Move stop, Breakeven and
      Close on an open position; the Screener offers Chart it, Flag, Alert and Plan trade;
      the Notebook offers New note, Voice note and templates; every section has Voice and
      Home. Nothing in the fan writes to a broker.
      <br /><br />
      If dragging isn't comfortable, you don't have to — see "Is there a way to use the
      joystick without dragging?" for the one-tap route to all of it.</>,
  },
  {
    id: 'joystick-onoff',
    topic: 'joystick',
    q: 'How do I turn the joystick off, or get it back?',
    keywords: 'joystick hide turn off disable remove get rid gone missing restore show back tab edge sliver settings enable handedness left-handed haptics',
    a: <>Three doors, and they do different things.
      <ul>
        <li><strong>Hide it for now</strong> — tap the Actions button beside the pad and
          choose <em>Hide joystick</em>. It goes away until you reload the page, and
          nothing is saved.</li>
        <li><strong>Turn it off for good</strong> — <Link to="/settings?section=charts">Settings
          → Charts → Joystick</Link>, and untick "Joystick shortcuts". It stays off on every
          device until you tick it again. The same card sets which hand you use, haptics, and
          how far and how long the pad has to be pressed.</li>
        <li><strong>Get it back</strong> — either way, a thin glass sliver stays on the edge
          of the screen where the pad was. Tap it and the joystick returns for this session.
          To bring it back for good, tick the box in Settings again.</li>
      </ul>
      Not seeing it at all? It's phones and tablets only — never a desktop browser — and
      it's still rolling out in stages, so it may not be switched on for your account yet.</>,
  },
  {
    id: 'joystick-actions-button',
    topic: 'joystick',
    q: 'Is there a way to use the joystick without dragging?',
    keywords: 'joystick actions button tap one tap drag voiceover talkback screen reader accessibility accessible sheet list cannot drag tremor motor',
    a: <>Yes — and it isn't a lesser version. Beside the pad is a button labelled
      <strong> Actions</strong>. One tap opens a sheet listing every shortcut the section
      you're on has, each one an ordinary button you press once. No drag, no flick, no hold.
      It's a real button with a real name, so VoiceOver and TalkBack read it out and work it
      the way they work anything else. Anything that needs something you haven't picked yet
      is listed too — dimmed, with the reason ("Pick a stock first"), never hidden. Where the
      section has a scrub, the sheet carries it as a slider you can drag or arrow through, and
      the sheet is also where Feedback and Hide joystick live. If dragging is awkward for any
      reason, use this — it reaches everything the gestures reach.</>,
  },
]

/** The articles this reader may see now: a gated one (`when`) only while its gate is on. */
export function visibleFaqs(faqs = FAQS) {
  return faqs.filter(f => typeof f.when !== 'function' || f.when() === true)
}

// Quick answers sit under short headings. A general article names its heading (`group`); the Notebook's and the
// joystick's group by topic. Headings appear in the order their first article does, so the contextual sort below
// (which moves the matching articles up) also moves their heading up.
const GROUP_LABEL = {
  trouble: 'When something isn’t working',
  account: 'Your account',
  tools: 'Charts and alerts',
  notebook: 'Notebook',
  joystick: 'Joystick',
}
const groupOf = (f) => f.group || f.topic
export function groupFaqs(list) {
  const order = []
  const byGroup = new Map()
  for (const f of list) {
    const g = groupOf(f)
    if (!byGroup.has(g)) { byGroup.set(g, []); order.push(g) }
    byGroup.get(g).push(f)
  }
  return order.map(g => ({ id: g, label: GROUP_LABEL[g] || g, items: byGroup.get(g) }))
}

// ── Contextual ordering ───────────────────────────────────────────────────
//
// The user landed on /support from somewhere. If it was /journal, prioritize
// journal-topic articles; if /charts, charts articles; and so on. The user's
// prior route beats document.referrer (which only fires on hard reloads and
// leaks nothing about intra-SPA navigation).
export function inferSourceTopic(location) {
  const from = location?.state?.from || document.referrer || ''
  const path = typeof from === 'string' ? from : from.pathname || ''
  const s = path.toLowerCase()
  // The Notebook lives under /journal, so it is asked BEFORE the journal test.
  if (/\/journal\/notebook/.test(s)) return 'notebook'
  if (/journal|broker/.test(s)) return 'journal'
  if (/chart|breadth|screener|watchlist|theme/.test(s)) return 'charts'
  if (/settings|billing|account|subscribe|profile/.test(s)) {
    if (/billing|subscribe/.test(s)) return 'billing'
    return 'account'
  }
  if (/wire|leader|uct-20/.test(s)) return 'wire'
  if (/voice|compass/.test(s)) return 'compass'
  if (/alert|notif/.test(s)) return 'alerts'
  return null
}

function orderFaqsByContext(faqs, sourceTopic) {
  if (!sourceTopic) return faqs
  // Stable partition: matching topics first, everything else in original order.
  return [...faqs].sort((a, b) => {
    const aM = a.topic === sourceTopic ? 0 : 1
    const bM = b.topic === sourceTopic ? 0 : 1
    return aM - bM
  })
}

// ── Article search ────────────────────────────────────────────────────────
//
// One matcher for the help search and for the suggestions under a new ticket's subject. Case-insensitive token AND:
// every term the reader typed must appear in the question OR the keywords string.
function searchFaqs(query, faqs, limit = 3) {
  const q = query.trim().toLowerCase()
  if (q.length < 3) return []
  const terms = q.split(/\s+/).filter(t => t.length >= 2)
  if (terms.length === 0) return []
  return faqs
    .filter(f => {
      const hay = (f.q + ' ' + f.keywords).toLowerCase()
      return terms.every(t => hay.includes(t))
    })
    .slice(0, limit)
}

// ── What the form sends besides the member's words ────────────────────────
//
// Release 2: nothing is written into the message any more (the old fenced block carried the member's email and the
// full address of the page). The form sends the SAME structured context the report panel does
// (components/help/reportContext.js: the page, the screen's size, the build, the short trail), beside the message, and
// only while "Include page details" is on. Messages sent before this keep their block (extractDiagnostics above).

/** The form's token (16 to 64 of [A-Za-z0-9_-]): a send retried after a lost answer is one conversation, not two. */
function newFormToken() {
  try {
    const id = window.crypto?.randomUUID?.()
    if (id) return id
  } catch { /* an old engine: the fallback below */ }
  let out = ''
  while (out.length < 32) out += Math.random().toString(36).slice(2)
  return out.slice(0, 32)
}

// ── Service status ────────────────────────────────────────────────────────
//
// GET /api/support/status (30 s cache on the server). A quiet pill: what is working, and, opened, each part of the
// service on its own line, so a member can see "is X down?" before writing to ask. The poll runs only while the app
// is visible (CLAUDE.md rule 6) and once more when it comes back.
//
// The pill draws whatever list the server sends: no part is named here and none is counted on, and its one line is
// made from that list (pages/support/statusSummary.js), so it never says more than the list can.
const DOT = { good: 'dotGood', warn: 'dotWarn', bad: 'dotBad' }
function StatusPill() {
  const [status, setStatus] = useState(null)
  const [open, setOpen] = useState(false)
  const wrapRef = useRef(null)
  useEffect(() => {
    let cancelled = false
    const load = () => {
      if (!isAppVisible()) return
      fetch('/api/support/status')
        .then(r => (r.ok ? r.json() : null))
        .then(d => { if (!cancelled && d) setStatus(d) })
        .catch(() => { /* keep the last answer; no answer at all renders nothing */ })
    }
    load()
    const t = setInterval(load, 60000)
    document.addEventListener('visibilitychange', load)
    return () => { cancelled = true; clearInterval(t); document.removeEventListener('visibilitychange', load) }
  }, [])
  useEffect(() => {
    if (!open) return undefined
    const onDown = (e) => { if (!wrapRef.current?.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', onDown, true)
    return () => { document.removeEventListener('mousedown', onDown, true) }
  }, [open])
  const summary = statusSummary(status)
  if (!summary) return null
  const parts = listedParts(status)
  const bad = summary.tone !== 'good'
  const pillClass = `${styles.statusPill} ${bad ? styles.statusPillBad : ''}`
  // Nothing listed (the server only says something is wrong): there is nothing to open, so it is a line, not a button.
  if (parts.length === 0) {
    return (
      <div className={styles.statusWrap}>
        <p className={`${pillClass} ${styles.statusPillPlain}`} data-support-status="">
          <span className={`${styles.dot} ${styles[DOT[summary.tone]]}`} aria-hidden="true" />
          <span>{summary.line}</span>
        </p>
      </div>
    )
  }
  // Escape closes it from the pill (where focus is), handled here rather than on document (keyListenerCensus).
  const onKeyDown = (e) => {
    if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); wrapRef.current?.querySelector('button')?.focus() }
  }
  return (
    <div className={styles.statusWrap} ref={wrapRef} onKeyDown={onKeyDown}>
      <button
        type="button"
        className={pillClass}
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        aria-controls="support-status-detail"
        aria-label={`Service status: ${summary.line}`}
        data-support-status=""
      >
        <span className={`${styles.dot} ${styles[DOT[summary.tone]]}`} aria-hidden="true" />
        <span>{summary.line}</span>
        <UIcon name={open ? 'chevronUp' : 'chevronDown'} size={12} gold={false} />
      </button>
      {open && (
        <ul id="support-status-detail" className={styles.statusPop} aria-label="Service status by part">
          {parts.map((part, i) => (
            // the position is part of the key: two parts with one name must not collapse into one row
            <li key={`${i}:${part.name}`} className={styles.statusRow}>
              <span className={`${styles.dot} ${styles[DOT[statusTone(part.status)]]}`} aria-hidden="true" />
              <span className={styles.statusRowName}>{part.name}</span>
              {/* the state in words, never by the dot's colour alone */}
              <span className={styles.statusRowDetail}>
                {part.detail
                  ? <><span className={styles.srOnly}>{partWorks(part) ? 'Working. ' : 'Not working as it should. '}</span>{part.detail}</>
                  : (partWorks(part) ? 'Working' : 'Not working as it should')}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// ── Was this helpful? ─────────────────────────────────────────────────────
//
// One click votes; a second click on the same button withdraws. The tallies load once for the page (batch endpoint)
// and live in the parent, so one vote never refetches everything.
function VoteRow({ faqId, votes, onVote }) {
  const v = votes[faqId] || { up: 0, down: 0, own: null }
  const onClick = (kind) => onVote(faqId, v.own === kind ? null : kind)
  return (
    <div className={styles.voteRow}>
      <span className={styles.voteLabel}>Was this helpful?</span>
      <button
        type="button"
        className={`${styles.voteBtn} ${v.own === 'up' ? styles.voteBtnOn : ''}`}
        onClick={() => onClick('up')}
        aria-label="Yes, this was helpful"
        aria-pressed={v.own === 'up'}
      >
        <UIcon name="thumbsUp" size={13} gold={false} />
        <span className={styles.voteCount}>{v.up}</span>
      </button>
      <button
        type="button"
        className={`${styles.voteBtn} ${v.own === 'down' ? styles.voteBtnOn : ''}`}
        onClick={() => onClick('down')}
        aria-label="No, this wasn't helpful"
        aria-pressed={v.own === 'down'}
      >
        <UIcon name="thumbsDown" size={13} gold={false} />
        <span className={styles.voteCount}>{v.down}</span>
      </button>
    </div>
  )
}

/** S14 (audit 2026-11-05): the answer a Help address asks for -- `#answer-<faq id>` -- or null. */
export function answerFromHash(hash, faqs) {
  const h = String(hash || '')
  if (!h.startsWith(`#${ANSWER_PREFIX}`)) return null
  const id = decodeURIComponent(h.slice(1 + ANSWER_PREFIX.length))
  return faqs.some((f) => f.id === id) ? id : null
}

/** Quick answers, with the Help menu's two landings (S14, audit 2026-11-05):
 *   * `#quick-answers` focuses the heading; `#help-search` focuses the search box, which filters the answers with the
 *     same matcher the new-ticket suggestions use (`searchFaqs`);
 *   * `#answer-<id>` -- every in-feature "?" (HelpAnswerLink.jsx) -- opens THAT answer and focuses its question.
 *  Every answer carries its own id, so a link to one is a link to its place on the page. */
function QuickAnswers({ faqs, votes, onVote }) {
  const location = useLocation()
  const [openId, setOpenId] = useState(() => answerFromHash(location.hash, faqs))
  const [query, setQuery] = useState('')
  const headingRef = useRef(null)
  const searchRef = useRef(null)
  const questionRefs = useRef(new Map())
  useEffect(() => {
    const asked = answerFromHash(location.hash, faqs)
    if (asked) {
      setOpenId(asked)
      setQuery('')
      requestAnimationFrame(() => {
        const q = questionRefs.current.get(asked)
        q?.focus()
        q?.scrollIntoView?.({ block: 'start' })
      })
    } else if (location.hash === `#${HELP_SEARCH_ID}`) searchRef.current?.focus()
    else if (location.hash === `#${QUICK_ANSWERS_ID}`) headingRef.current?.focus()
  }, [location.hash, location.key]) // eslint-disable-line react-hooks/exhaustive-deps
  const searching = query.trim().length >= 3
  const shown = searching ? searchFaqs(query, faqs, Infinity) : faqs
  const groups = searching ? [{ id: 'results', label: null, items: shown }] : groupFaqs(shown)
  const item = (f) => (
    <div key={f.id} id={`${ANSWER_PREFIX}${f.id}`} className={`${styles.faqItem} ${openId === f.id ? styles.faqItemOpen : ''}`}>
      <button
        type="button"
        ref={(el) => { if (el) questionRefs.current.set(f.id, el); else questionRefs.current.delete(f.id) }}
        className={styles.faqQ}
        onClick={() => setOpenId(openId === f.id ? null : f.id)}
        aria-expanded={openId === f.id}
      >
        <UIcon name={openId === f.id ? 'chevronDown' : 'chevronRight'} size={12} gold={false} />
        {f.q}
      </button>
      {openId === f.id && (
        <div className={styles.faqA}>
          {f.a}
          <VoteRow faqId={f.id} votes={votes} onVote={onVote} />
        </div>
      )}
    </div>
  )
  return (
    <section className={styles.card} aria-labelledby={QUICK_ANSWERS_ID}>
      <div className={styles.cardHead}>
        <div ref={headingRef} id={QUICK_ANSWERS_ID} tabIndex={-1} role="heading" aria-level={2} className={styles.cardTitle}>
          Quick answers
        </div>
        <span className={styles.cardAside}>{faqs.length} answers</span>
      </div>
      <div className={styles.searchWrap}>
        <UIcon name="search" size={15} gold={false} className={styles.searchIcon} />
        <input
          ref={searchRef}
          id={HELP_SEARCH_ID}
          className={styles.searchInput}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search help, e.g. export notes or cancel"
          aria-label="Search help"
          autoComplete="off"
        />
        {query && (
          <button type="button" className={styles.searchClear} onClick={() => { setQuery(''); searchRef.current?.focus() }} aria-label="Clear search">
            <UIcon name="x" size={13} gold={false} />
          </button>
        )}
      </div>
      <p role="status" className={styles.searchStatus}>
        {/* Review Important 3: the sentence that says "write to us" is the door to the form. */}
        {searching && shown.length === 0
          ? <>No answer matches that. Try other words, or <Link to={NEW_TICKET_HREF}>write to us</Link>.</>
          : searching ? `${shown.length} ${shown.length === 1 ? 'answer' : 'answers'}` : ''}
      </p>
      {groups.map(g => (
        <div key={g.id} className={styles.faqGroup}>
          {g.label && <h3 className={styles.faqGroupLabel}>{g.label}</h3>}
          {g.items.map(item)}
        </div>
      ))}
    </section>
  )
}

// Suggestions under a new ticket's subject: the top three answers for what is being typed, so a member can
// self-serve before sending. Quiet on purpose: it catches the moment of typing without interrupting it.
function ArticleSuggestions({ query, faqs, onDismiss }) {
  const matches = searchFaqs(query, faqs)
  const [openId, setOpenId] = useState(null)
  if (matches.length === 0) return null
  return (
    <div className={styles.suggest}>
      <div className={styles.suggestHead}>
        <span>{MIGHT_ANSWER_TITLE}</span>
        <button type="button" className={styles.iconBtn} onClick={onDismiss} aria-label="Hide suggestions">
          <UIcon name="x" size={13} gold={false} />
        </button>
      </div>
      {matches.map(f => (
        <div key={f.id} className={styles.suggestItem}>
          <button type="button" className={styles.faqQ} onClick={() => setOpenId(openId === f.id ? null : f.id)} aria-expanded={openId === f.id}>
            <UIcon name={openId === f.id ? 'chevronDown' : 'chevronRight'} size={12} gold={false} />
            {f.q}
          </button>
          {openId === f.id && <div className={styles.faqA}>{f.a}</div>}
        </div>
      ))}
    </div>
  )
}

function Note({ tone = 'neutral', children, onDismiss }) {
  if (!children) return null
  return (
    <div className={`${styles.note} ${styles[`note_${tone}`] || ''}`} role={tone === 'bad' ? 'alert' : 'status'}>
      <span className={styles.noteText}>{children}</span>
      {onDismiss && (
        <button type="button" className={styles.iconBtn} onClick={onDismiss} aria-label="Dismiss">
          <UIcon name="x" size={13} gold={false} />
        </button>
      )}
    </div>
  )
}

/** Where to reach a person: the reply time, the email address, and the form. `noPlan` leaves out The Floor's line
 *  (a member without a plan has no Floor to report from). */
function ContactCard({ onNew, promise = STANDING_PROMISE, noPlan = false }) {
  return (
    <section className={styles.sideCard} aria-labelledby="support-contact">
      <h2 id="support-contact" className={styles.sideTitle}>Talk to us</h2>
      <div className={styles.contactRow}>
        <UIcon name="clock" size={14} gold={false} />
        <span>{promise}, and email you when we do.</span>
      </div>
      <div className={styles.contactRow}>
        <UIcon name="chat" size={14} gold={false} />
        <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
      </div>
      {/* iOS PR-5 (App Store Guideline 1.2): the published contact for community content. */}
      {!noPlan && (
        <div className={styles.contactRow}>
          <UIcon name="flag" size={14} gold={false} />
          <span>Something wrong on The Floor? Use Report on the post, or email us. A moderator reviews every report within 24 hours.</span>
        </div>
      )}
      <button type="button" className={`${styles.btnPrimary} ${styles.btnWide}`} onClick={onNew}>{WRITE_TO_US}</button>
    </section>
  )
}

/** One report: its number first, where it stands as a quiet chip, then what it was about and when it last moved. */
function ReportRow({ t, onOpen }) {
  const { urgent, subject } = splitUrgent(t.subject)
  const fresh = hasNewReply(t)
  const note = reportNote(t)
  return (
    <li>
      <button type="button" className={styles.ticketRow} onClick={() => onOpen(t)}>
        <span className={styles.ticketTop}>
          <span className={styles.reportNo}>{reportLabel(t.kind, t.public_no)}</span>
          <StatusWord word={t.status_word} />
          {fresh && <span className={styles.freshTag}>New reply</span>}
          {urgent && <span className={styles.urgentTag}>Urgent</span>}
        </span>
        <span className={styles.ticketSubject}>{subject || 'Untitled'}</span>
        {note && <span className={styles.reportNote}>{note}</span>}
        <SupportTime className={styles.ticketMeta} value={t.updated_at} />
      </button>
    </li>
  )
}

/** The member's conversations. The card has no button of its own: the page's one way to write in is the form
 *  ("Write to us", in the header and on the contact card). `promiseLine` is the reply time, said as everywhere else;
 *  `noPlan` leaves out the line about reporting from a page (a member without a plan has no other page to be on). */
function ReportsCard({ tickets, loading, error, onRetry, onOpen, promiseLine = replyPromiseLine(null), noPlan = false }) {
  const [filter, setFilter] = useState('all')
  const [q, setQ] = useState('')
  const counts = useMemo(() => {
    const closed = tickets.filter(isClosed).length
    return { all: tickets.length, open: tickets.length - closed, closed }
  }, [tickets])
  const filtered = tickets
    .filter(t => filter === 'all' || (filter === 'closed') === isClosed(t))
    .filter(t => {
      const s = q.trim().toLowerCase()
      if (!s) return true
      // the number ("1042", "report 1042"), the subject, the last words said (an old message's fenced block left out)
      const said = (t.last_message || '').replace(/```diagnostics[\s\S]*?```/g, '')
      return `${reportLabel(t.kind, t.public_no)} ${t.subject} ${said} ${t.status_word || ''}`.toLowerCase().includes(s)
    })
  // A conversation with a reply the member has not read leads; the rest keep the order they came in (newest first).
  const ordered = [...filtered.filter(hasNewReply), ...filtered.filter(t => !hasNewReply(t))]
  const many = tickets.length > 3
  const freshCount = tickets.filter(hasNewReply).length
  return (
    <section className={styles.card} aria-labelledby="support-reports">
      <div className={styles.cardHead}>
        <h2 id="support-reports" className={styles.cardTitle}>Your reports</h2>
        {freshCount > 0 && <span className={styles.freshTag}>{freshCount} new {freshCount === 1 ? 'reply' : 'replies'}</span>}
        {many && (
          <span className={styles.cardTools}>
            <ChoiceMenu
              value={filter}
              onChange={setFilter}
              ariaLabel="Show reports"
              btnClassName={styles.choiceBtn}
              options={STATUS_FILTERS.map(f => ({ value: f.value, label: `${f.label} (${counts[f.value]})` }))}
            />
          </span>
        )}
      </div>
      <div className={styles.reportsIntro}>
        <p className={styles.cardLede}>{promiseLine}</p>
        {!noPlan && <p className={styles.reportsHint} data-report-from-page="">{REPORT_FROM_PAGE}</p>}
      </div>
      {many && (
        <div className={`${styles.searchWrap} ${styles.searchSmall}`}>
          <UIcon name="search" size={14} gold={false} className={styles.searchIcon} />
          <input className={styles.searchInput} type="search" value={q} onChange={e => setQ(e.target.value)}
            placeholder="Search your reports" aria-label="Search your reports" autoComplete="off" />
        </div>
      )}
      {loading ? (
        <ul className={styles.ticketList} aria-busy="true" aria-label="Loading your reports">
          {[0, 1].map(i => <li key={i} className={styles.skeleton} />)}
        </ul>
      ) : error ? (
        <div className={styles.emptyLine} role="alert">
          We couldn’t load your reports.
          <button type="button" className={styles.btnQuiet} onClick={onRetry}>Try again</button>
        </div>
      ) : tickets.length === 0 ? (
        <p className={styles.emptyLine}>Nothing reported yet.</p>
      ) : filtered.length === 0 ? (
        <p className={styles.emptyLine}>No reports match.</p>
      ) : (
        <ul className={styles.ticketList}>
          {ordered.map(t => <ReportRow key={t.id} t={t} onOpen={onOpen} />)}
        </ul>
      )}
    </section>
  )
}

// ── Closing the loop ───────────────────────────────────────────────────────
// (closedLine, the fixed question and the rating's choices: lib/supportThread.js, read by the panel too)


/** "How did we do?" on a closed conversation. A rating can be changed; a "Not good" reaches the team at once. */
export function RatingCard({ ticketId, rating, onRated }) {
  const [choice, setChoice] = useState(null)
  const [comment, setComment] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(false)
  useEffect(() => { setEditing(false) }, [rating])
  if (rating && !editing) {
    const label = RATING_OPTIONS.find(o => o.value === rating)?.label || ''
    return (
      <div className={styles.rateDone}>
        <span>You rated this conversation <strong>{label.toLowerCase()}</strong>. Thank you.</span>
        <button type="button" className={styles.btnQuiet} onClick={() => { setEditing(true); setChoice(rating) }}>Change</button>
      </div>
    )
  }
  async function send() {
    if (!choice || sending) return
    setSending(true)
    setError('')
    try {
      const r = await fetch(`/api/auth/tickets/${ticketId}/rating`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rating: choice, comment: comment.trim() }),
      })
      if (!r.ok) throw new Error(String(r.status))
      setComment('')
      await onRated?.()
    } catch {
      setError('Your rating didn’t send. Try again.')
    } finally {
      setSending(false)
    }
  }
  return (
    <section className={styles.rateCard} aria-labelledby="support-rate">
      <h3 id="support-rate" className={styles.rateTitle}>How did we do?</h3>
      <div className={styles.rateRow} role="group" aria-label="Rate this conversation">
        {RATING_OPTIONS.map(o => (
          <button key={o.value} type="button" aria-pressed={choice === o.value}
            className={`${styles.rateBtn} ${choice === o.value ? styles.rateBtnOn : ''}`} onClick={() => setChoice(o.value)}>
            {o.label}
          </button>
        ))}
      </div>
      {choice && (
        <>
          <label className={styles.srOnly} htmlFor="support-rate-comment">Anything to add</label>
          <textarea id="support-rate-comment" className={styles.textarea} value={comment} onChange={e => setComment(e.target.value)}
            placeholder={choice === 1 ? 'What should we have done better?' : 'Anything to add? (optional)'} maxLength={2000} />
          <div className={styles.formActions}>
            {editing && <button type="button" className={styles.btnQuiet} onClick={() => setEditing(false)}>Cancel</button>}
            {/* aria-disabled, never `disabled`: a disabled button drops keyboard focus to the page. send() refuses a second press. */}
            <button type="button" className={styles.btnPrimary} onClick={send} aria-disabled={sending ? 'true' : undefined}>
              {sending ? 'Sending…' : 'Send rating'}
            </button>
          </div>
        </>
      )}
      <Note tone="bad">{error}</Note>
    </section>
  )
}

/** A kept topic is used only while it is still one of the form's topics. */
const topicOr = (value, fallback = 'question') => (CATEGORIES.some(c => c.value === value) ? value : fallback)

// ── A reply that arrives while its conversation is open ─────────────────────
// The page follows the conversation down only for a member who is already at its end. One reading further up keeps
// their place, and gets a small "New reply" button instead.
const NEAR_END_PX = 80

/** What scrolls `el` (the app scrolls <main>, never the window); null when nothing between it and the window does. */
function scrollerOf(el) {
  for (let node = el?.parentElement; node; node = node.parentElement) {
    const flow = window.getComputedStyle(node).overflowY
    if ((flow === 'auto' || flow === 'scroll') && node.scrollHeight > node.clientHeight) return node
  }
  return null
}

/** True when the end of the conversation is on screen, or within NEAR_END_PX below it. */
function nearEnd(end) {
  if (!end || typeof end.getBoundingClientRect !== 'function') return true
  const scroller = scrollerOf(end)
  const bottom = scroller ? scroller.getBoundingClientRect().bottom : (window.innerHeight || document.documentElement.clientHeight || 0)
  return end.getBoundingClientRect().top <= bottom + NEAR_END_PX
}

/** The member asked their device for less motion: a scroll lands, it does not glide. */
function calmMotion() {
  try { return window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true } catch { return false }
}

/** Pictures go up one at a time through the shared uploader, so the ones that did not arrive are known by file
 *  (uploadAll answers with a count). Resolves to the files that failed. */
async function uploadEach(ticketId, messageId, files) {
  const failed = []
  for (const p of files) {
    if (await uploadAll(ticketId, messageId, [p])) failed.push(p)
  }
  return failed
}

/** Pictures whose message was sent but which did not upload. They are kept: "Try again" attaches them to the
 *  message they belong to (never a second message), and each can be taken away. */
function StuckPictures({ files, busy, triedAgain, onRetry, onRemove, boxRef }) {
  if (files.length === 0) return null
  return (
    <div ref={boxRef} className={styles.stuck} tabIndex={-1} role="group" aria-label="Pictures that didn’t upload" data-stuck-pictures="">
      <p className={styles.stuckLine} role="alert">
        {picturesNotUploaded(files.length)}{triedAgain ? ' It didn’t work this time either.' : ''}
      </p>
      <ul className={styles.attachThumbs}>
        {files.map(p => (
          <li key={p.id} className={styles.attachThumb}>
            <img src={p.previewUrl} alt="" />
            <span className={styles.attachName}>{p.file.name}</span>
            <button type="button" className={styles.attachRemove} onClick={() => onRemove(p.id)} aria-label={`Remove ${p.file.name}`}>
              <UIcon name="x" size={12} gold={false} />
            </button>
          </li>
        ))}
      </ul>
      <div className={styles.stuckActions}>
        {/* aria-disabled, never `disabled`: the button keeps the focus it holds while it works */}
        <button type="button" className={styles.btn} onClick={onRetry} aria-disabled={busy ? 'true' : undefined}>
          {busy ? 'Trying…' : 'Try again'}
        </button>
      </div>
    </div>
  )
}

/** A send that came back 401: the session ran out. The way back in is a full page load, as everywhere a session has
 *  ended (pages/study/challenges/ChallengeError.jsx); the login page returns the member to `next`, this address,
 *  where the words they wrote are waiting (supportDrafts.js). */
function SignedOutLine({ next }) {
  return <>{SIGNED_OUT_SEND} <a href={`/login?next=${encodeURIComponent(next)}`}>Sign in</a></>
}

function PageHeader({ children }) {
  const { isPaid } = useAuth()
  // Said up front when something is known to be wrong (the owner's notice, or a part of the service that is not
  // working): a member about to write in reads that we know. The same line the Help menu and the report panel show.
  const known = knownIssueLine(useSupportStatus(true))
  return (
    <>
      <div className={styles.header}>
        <div className={styles.headText}>
          <h1 className={styles.heading}>Support</h1>
          <p className={styles.headLede}>{isPaid === false ? 'A direct line to the team.' : 'Answers, walkthroughs and a direct line to the team.'}</p>
        </div>
        <div className={styles.headerRight}>
          <StatusPill />
          {children}
        </div>
      </div>
      {known ? <p role="status" className={styles.known} data-support-known="">{known}</p> : null}
    </>
  )
}

export default function Support() {
  // View + open ticket live in the URL (?view=new, ?t=<id>) so browser back/forward and refresh keep your place.
  const [searchParams, setSearchParams] = useSearchParams()
  const tParam = searchParams.get('t')
  // Ticket IDs are UUIDs — accept any non-empty alphanumeric-ish string.
  const activeTicketId = tParam && /^[A-Za-z0-9-]{1,64}$/.test(tParam) ? tParam : null
  const view = activeTicketId ? 'thread' : searchParams.get('view') === 'new' ? 'new' : 'list'
  // The conversation that is open NOW, for work that finishes later (a send, a refresh). It is asked before anything
  // is drawn or kept, so one conversation's answer never lands under another's address or in another's reply box.
  const activeNow = useRef(activeTicketId)
  useLayoutEffect(() => { activeNow.current = activeTicketId })
  // The page holds the first-run stage (components/firstRun/firstRunStage.js) while it is open, so a one-time tip
  // waits for the next page. On the live site "Meet Compass" sat on top of "Send to support" and "Send reply"
  // at the foot of this page (2026-12-27).
  useEffect(() => claimFirstRunStage(), [])

  const [tickets, setTickets] = useState([])
  const [loading, setLoading] = useState(true)
  const [listError, setListError] = useState(false)
  const [thread, setThread] = useState(null)
  const [threadState, setThreadState] = useState('idle') // idle | loading | missing | error
  const [notice, setNotice] = useState(null) // { tone, text } shown above a thread after a send

  // Whose half-written words these are (pages/support/supportDrafts.js): kept for one member, on this device.
  const { isPaid, user } = useAuth()
  const memberId = user?.id ?? null

  // New ticket form. What this member was writing when they last left it comes back: All reports, Back, a refresh
  // and a closed tab keep the topic, the subject and the words (never a picture).
  const [keptForm] = useState(() => formDraft(memberId))
  const [category, setCategory] = useState(() => topicOr(keptForm?.category))
  // ⭐ `?prefill=` seeds a NEW ticket's subject, and exists for one reason: the joystick-hub
  // preview's Actions sheet sends feedback here, and those tickets need the `[joystick preview]`
  // tag to be triageable without asking the reporter to type it. Read-only, additive, and
  // ignored by every other entry point — a link without the param behaves exactly as before.
  const prefill = searchParams.get('prefill') || ''
  const [subject, setSubject] = useState(keptForm?.subject || prefill)
  useEffect(() => { if (prefill) setSubject(s => s || prefill) }, [prefill])
  const [message, setMessage] = useState(keptForm?.message || '')
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState('')
  const [urgent, setUrgent] = useState(false)
  const [includeDiag, setIncludeDiag] = useState(true)
  const [suggestionsDismissed, setSuggestionsDismissed] = useState(false)
  const [pendingFiles, setPendingFiles] = useState([])
  // The token stands for one exact text, so it is kept WITH the words it went out with ({ subject, message, token }).
  // A retry of the same words sends the same token (the server answers with the conversation it already stored);
  // different words get a new one. Before this a message written after a lost answer went out under the old token,
  // and the member was shown the OLD conversation as "Sent".
  // The id is also kept on this device with the words (supportDrafts.js: formSendId), so the same words sent again
  // after a refresh, or from a form opened again, still go out under it: a message whose answer was lost is not
  // stored twice. Once a send has landed, the kept words and the id go, so the same words written again are a new
  // message.
  const formToken = useRef(null)

  // Reply. Each conversation keeps its own half-written reply (supportDrafts.js) through All reports, Back, a
  // refresh and a closed tab.
  const [reply, setReply] = useState(() => (activeTicketId ? replyDraft(memberId, activeTicketId) : ''))
  const [replyOf, setReplyOf] = useState(activeTicketId)
  if (replyOf !== activeTicketId) {
    // Another conversation, or none: its own words, never the last one's. Set while drawing, so the box is never
    // shown, or saved, holding another conversation's reply.
    setReplyOf(activeTicketId)
    setReply(activeTicketId ? replyDraft(memberId, activeTicketId) : '')
  }
  // The member is known only after this page first drew: boxes nobody has typed in take what was kept for them.
  // While drawing too, so the two effects below can never save an empty box over kept words.
  const [draftsOf, setDraftsOf] = useState(memberId)
  if (draftsOf !== memberId) {
    setDraftsOf(memberId)
    const kept = formDraft(memberId)
    if (kept && !message.trim() && (!subject.trim() || subject === prefill)) {
      setCategory(topicOr(kept.category, category))
      setSubject(kept.subject || prefill)
      setMessage(kept.message)
    }
    if (activeTicketId && !reply.trim()) setReply(replyDraft(memberId, activeTicketId))
  }
  useEffect(() => {
    // a subject that only repeats the link's own ?prefill= is not something the member wrote
    const untouched = !message.trim() && (!subject.trim() || subject === prefill)
    keepFormDraft(memberId, untouched ? { category, subject: '', message: '' } : { category, subject, message })
  }, [memberId, category, subject, message, prefill])
  useEffect(() => {
    if (activeTicketId) keepReplyDraft(memberId, activeTicketId, reply)
  }, [memberId, activeTicketId, reply])
  // A reply on its way: { of, files }. Its words stay kept until it is known they were stored (supportDrafts.js:
  // markReplySending), so a refresh in the middle of a send loses nothing, and the conversation itself says whether
  // they arrived, so they are never left in the box to be sent twice.
  const replyOut = useRef(null)
  const [replying, setReplying] = useState(false)
  const [replyError, setReplyError] = useState('')
  const [replyFiles, setReplyFiles] = useState([])
  // Pictures picked for one conversation never ride into another one's reply (words are kept per conversation;
  // pictures are not kept at all). Going to the list and back to the same conversation leaves them where they were.
  const replyFilesOf = useRef(activeTicketId)
  useEffect(() => {
    if (!activeTicketId || replyFilesOf.current === activeTicketId) return
    const had = replyFilesOf.current
    replyFilesOf.current = activeTicketId
    if (had && replyFiles.length) {
      // (pictures going up with a reply right now are that send's to let go of: one that fails is still shown)
      const goingUp = replyOut.current?.files || []
      releaseAll(replyFiles.filter(p => !goingUp.includes(p)))
      setReplyFiles([])
    }
  }, [activeTicketId, replyFiles])
  // Pictures that did not upload after their message was sent. Kept, each with the message it belongs to, so "Try
  // again" attaches it to THAT message and never sends a second one: [{ id, file, previewUrl, of, messageId }].
  const [stuck, setStuck] = useState([])
  const [retrying, setRetrying] = useState(false)
  const [triedAgain, setTriedAgain] = useState(false)
  const stuckNow = useRef(stuck)
  useEffect(() => { stuckNow.current = stuck }, [stuck])
  useEffect(() => () => releaseAll(stuckNow.current), [])   // leaving the page lets their previews go
  const stuckBoxRef = useRef(null)
  const messagesRef = useRef(null)   // the list of messages: it takes focus when a control near it goes away
  // A reply from us that arrived while its conversation was open
  const [spoken, setSpoken] = useState('')        // said once, politely, to a screen reader
  const [jump, setJump] = useState(null)          // { id }: the first new message, for a member reading further up
  const shown = useRef({ of: null, count: 0 })    // what the conversation held when it was last drawn
  const wasNearEnd = useRef(true)                 // measured just before a refresh is drawn
  const [attachmentsByMsg, setAttachmentsByMsg] = useState({})
  const [threadClip, setThreadClip] = useState(null)   // { of, clip }: the recording of the report `of`, as the server has it
  const messagesEndRef = useRef(null)
  const closedRef = useRef(null)     // the line over a closed conversation: it takes focus when "Yes, it's fixed" leaves
  const threadRef = useRef(null)
  useEffect(() => { threadRef.current = thread }, [thread])
  const finePointer = useMemo(hasFinePointer, [])

  // ── Contextual FAQ + votes ──
  const location = useLocation()
  // A signed-in member WITHOUT a paid plan can open this page (AuthGuard, 2026-12-23) to read our replies and write to
  // us. They get the line to the team and nothing else: the answers, tours, feature lists and Floor line describe paid
  // pages, and their links would land on the upgrade screen. Only a definite "not paid" trims the page.
  const noPlan = isPaid === false
  const sourceTopic = useMemo(() => inferSourceTopic(location), [location])
  // Gated articles are filtered at render: the flags latch from the auth payload, which can arrive after this page
  // first renders.
  const faqs = visibleFaqs(FAQS)
  const faqKey = faqs.map(f => f.id).join('|')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const orderedFaqs = useMemo(() => orderFaqsByContext(faqs, sourceTopic), [faqKey, sourceTopic])

  const [votes, setVotes] = useState({})
  useEffect(() => {
    fetch('/api/auth/faq-votes')
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (!d?.votes) return
        const map = {}
        for (const v of d.votes) map[v.faq_id] = { up: v.up, down: v.down, own: v.own }
        setVotes(map)
      })
      .catch(() => { /* tallies are a nicety: the answers still read */ })
  }, [])

  const handleVote = useCallback((faqId, kind) => {
    // Optimistic: the click shows before the network settles. A refused vote puts the row back as it was.
    let before
    setVotes(prev => {
      before = prev[faqId]
      const cur = prev[faqId] || { up: 0, down: 0, own: null }
      const next = { ...cur }
      if (cur.own === 'up') next.up = Math.max(0, cur.up - 1)
      if (cur.own === 'down') next.down = Math.max(0, cur.down - 1)
      if (kind === 'up') { next.up += 1; next.own = 'up' } else if (kind === 'down') { next.down += 1; next.own = 'down' } else { next.own = null }
      return { ...prev, [faqId]: next }
    })
    const req = kind === null
      ? fetch(`/api/auth/faq-vote/${faqId}`, { method: 'DELETE' })
      : fetch(`/api/auth/faq-vote/${faqId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ helpful: kind === 'up' }),
      })
    Promise.resolve(req)
      .then(r => { if (r && r.ok === false) throw new Error('refused') })
      .catch(() => setVotes(prev => ({ ...prev, [faqId]: before || { up: 0, down: 0, own: null } })))
  }, [])

  // The reply time a member is promised is the measured one (replyPromise falls back to the standing promise).
  const [responseTime, setResponseTime] = useState(null)
  useEffect(() => {
    fetch('/api/auth/support/response-time')
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (d) setResponseTime(d) })
      .catch(() => { /* the standing promise stands */ })
  }, [])
  const promise = replyPromise(responseTime)
  // this address, for the way back in after a send found the session had run out (SignedOutLine)
  const here = `${location.pathname}${location.search}`

  // ── Tickets ──
  const fetchTickets = useCallback(() => {
    setLoading(true)
    setListError(false)
    fetch('/api/auth/tickets')
      .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json() })
      .then(d => setTickets(Array.isArray(d) ? d : []))
      .catch(() => setListError(true))
      .finally(() => setLoading(false))
  }, [])
  useEffect(() => { fetchTickets() }, [fetchTickets])

  // ── One conversation ──
  // The thread and its pictures load together so a message and its images arrive in the same paint. `quiet`
  // refreshes in place (after a reply, or when the poll sees something new) without the loading state.
  const fetchThread = useCallback((ticketId, { quiet = false } = {}) => {
    if (!quiet) setThreadState('loading')
    return Promise.all([
      fetch(`/api/auth/tickets/${ticketId}`).then(r => {
        if (r.status === 404) return 'missing'
        if (!r.ok) throw new Error(String(r.status))
        return r.json()
      }),
      fetch(`/api/auth/tickets/${ticketId}/attachments`).then(r => (r.ok ? r.json() : { attachments: [] })).catch(() => ({ attachments: [] })),
      fetchRecording(ticketId),
    ])
      .then(([t, atts, clip]) => {
        // An answer for a conversation that is no longer the open one (a send that landed after the member moved on).
        if (String(ticketId) !== String(activeNow.current)) return
        if (t === 'missing') { setThread(null); setThreadState('missing'); return }
        // where the member is reading, before this refresh moves anything (see the effect on `thread` below)
        wasNearEnd.current = nearEnd(messagesEndRef.current)
        setThread(t)
        setThreadState('idle')
        if (t?.ticket) markSeen(t.ticket.id, t.ticket.updated_at)
        swrMutate(SUPPORT_UNREAD_KEY)   // opening it read our reply: the nav badge catches up now, not at its next poll
        const map = {}
        for (const a of atts?.attachments || []) (map[a.message_id] ||= []).push(a)
        setAttachmentsByMsg(map)
        // one that did not answer this time keeps the one already shown
        if (clip) setThreadClip({ of: String(ticketId), clip })
      })
      .catch(() => { if (!quiet && String(ticketId) === String(activeNow.current)) setThreadState('error') })
  }, [])

  // The member deletes a picture they sent. It is gone from the server (the file and its row), and the conversation
  // is read again. Their press, after the sheet asked; never offered for a picture of ours. A 404 means it was
  // already gone (a second press, or another tab), and reading again shows that.
  const deletePicture = useCallback(async (item) => {
    const of = activeNow.current
    try {
      const r = await fetch(`/api/auth/attachments/${encodeURIComponent(item.id)}`, { method: 'DELETE' })
      if (!r.ok && r.status !== 404) return false
    } catch { return false }
    if (of) await fetchThread(of, { quiet: true })
    return true
  }, [fetchThread])

  // Load (or clear) the thread whenever ?t= changes — clicks, back/forward, and opening a ticket link directly.
  useEffect(() => {
    if (activeTicketId) fetchThread(activeTicketId)
    else { setThread(null); setReplyError(''); setThreadState('idle') }
  }, [activeTicketId, fetchThread])

  // A reply that was on its way when the page went away (a refresh, a closed tab, a lost answer): the conversation
  // says whether it arrived. It did: its words leave the box and the kept draft. It did not, and a minute has gone:
  // the mark goes and the words stay, to be sent by the member. In between, the next read asks again.
  useEffect(() => {
    if (!thread || !activeTicketId || replyOut.current?.of === activeTicketId) return
    if (thread.ticket?.id != null && String(thread.ticket.id) !== String(activeTicketId)) return
    const out = replySending(memberId, activeTicketId)
    if (!out) return
    const list = thread.messages || []
    const from = out.after == null ? -1 : list.findIndex(m => String(m.id) === out.after)
    const same = (a, b) => String(a || '').replace(/\r\n/g, '\n').trim() === String(b || '').replace(/\r\n/g, '\n').trim()
    const arrived = list.slice(from + 1).some(m => m.sender_role === 'user' && same(m.message, out.words))
    if (arrived) {
      clearReplySending(memberId, activeTicketId)
      keepReplyDraft(memberId, activeTicketId, restAfterSend(replyDraft(memberId, activeTicketId), out.words))
      setReply(now => restAfterSend(now, out.words))
      setReplyError('')
    } else if (Date.now() - out.at > SENDING_SETTLES_MS) {
      clearReplySending(memberId, activeTicketId)
    }
  }, [thread, memberId, activeTicketId])

  // A recording goes up after the report's words, and takes a while: a conversation opened meanwhile shows it the
  // moment it has arrived (the panel's own conversation does the same: components/help/Conversations.jsx).
  useEffect(() => {
    if (!activeTicketId) return undefined
    let gone = false
    const stop = onRecordingArrived((reportId) => {
      if (String(reportId) !== String(activeTicketId)) return
      fetchRecording(activeTicketId).then((clip) => { if (!gone && clip) setThreadClip({ of: String(activeTicketId), clip }) })
    })
    return () => { gone = true; stop() }
  }, [activeTicketId])

  // What a change in the conversation does to where the member is reading:
  //   it just opened                          start at its latest message
  //   the member's own message was added      follow it down
  //   a reply from us was added               say so, politely, to a screen reader; follow it down only for a member
  //                                           who was at the end; one reading further up gets the "New reply" button
  useEffect(() => {
    const list = thread?.messages || []
    const of = thread?.ticket ? String(thread.ticket.id) : null
    const before = shown.current
    shown.current = { of, count: list.length }
    if (!of) { setJump(null); return }
    const toEnd = () => messagesEndRef.current?.scrollIntoView?.({ behavior: calmMotion() ? 'auto' : 'smooth', block: 'nearest' })
    if (before.of !== of) { setJump(null); toEnd(); return }
    if (list.length <= before.count) return
    const ours = list.slice(before.count).find(m => m.sender_role === 'admin')
    if (!ours) { toEnd(); return }
    setSpoken(NEW_REPLY_SPOKEN)
    if (wasNearEnd.current) toEnd()
    else setJump(now => now || { id: ours.id })   // stays on the first one not yet read
  }, [thread])
  // The spoken line is taken away again, so the next reply is a change a screen reader announces.
  useEffect(() => {
    if (!spoken) return undefined
    const t = setTimeout(() => setSpoken(''), 4000)
    return () => clearTimeout(t)
  }, [spoken])
  // The button goes once the member has scrolled to the end themselves.
  useEffect(() => {
    if (!jump) return undefined
    const scroller = scrollerOf(messagesEndRef.current) || window
    const onScroll = () => {
      if (!nearEnd(messagesEndRef.current)) return
      // the button goes: if it held focus the messages take it, never the page's body
      if (document.activeElement?.closest?.('[data-new-reply-jump]')) messagesRef.current?.focus({ preventScroll: true })
      setJump(null)
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => scroller.removeEventListener('scroll', onScroll)
  }, [jump])
  function jumpToNew() {
    const first = Array.from(messagesRef.current?.children || []).find(li => li.getAttribute('data-message-id') === String(jump?.id))
    ;(first || messagesEndRef.current)?.scrollIntoView?.({ behavior: calmMotion() ? 'auto' : 'smooth', block: 'start' })
    setJump(null)
    // the button is gone: focus goes to the messages, never to the page's body
    messagesRef.current?.focus({ preventScroll: true })
  }

  // While a conversation is open, look for a new message or a status change every 5 s, only while the app is
  // visible (CLAUDE.md rule 6). Anything new reloads the thread with its pictures.
  useEffect(() => {
    if (view !== 'thread' || !activeTicketId) return undefined
    let stopped = false
    const tick = () => {
      if (!isAppVisible()) return
      fetch(`/api/auth/tickets/${activeTicketId}`)
        .then(r => (r.ok ? r.json() : null))
        .then(d => {
          if (stopped || !d) return
          const prev = threadRef.current
          // (attachment_count: a picture we attach to a reply arrives a moment after the reply, with no new message)
          const changed = !prev || d.messages?.length !== prev.messages?.length || d.ticket?.status !== prev.ticket?.status
            || d.ticket?.status_word !== prev.ticket?.status_word || d.ticket?.admin_seen_at !== prev.ticket?.admin_seen_at
            || d.ticket?.fix_confirmed !== prev.ticket?.fix_confirmed
            || (d.ticket?.attachment_count ?? null) !== (prev.ticket?.attachment_count ?? null)
          if (changed) fetchThread(activeTicketId, { quiet: true })
        })
        .catch(() => { /* the next tick tries again */ })
    }
    const iv = setInterval(tick, 5000)
    return () => { stopped = true; clearInterval(iv) }
  }, [view, activeTicketId, fetchThread])

  const openThread = useCallback((t) => { setNotice(null); setSearchParams({ t: String(t.id) }) }, [setSearchParams])
  const startNew = useCallback(() => { formToken.current = null; setNotice(null); setSearchParams({ view: 'new' }) }, [setSearchParams])
  function goBack() {
    setNotice(null)
    setSearchParams({})
    fetchTickets()
  }

  // `?report=problem` (or idea, question): the link Discord's /report hands a member (Release 6 spec B4). The report
  // panel opens as that kind over this page, once, and the parameter leaves the address by a REPLACE: a refresh or
  // Back does not open it a second time. Any other value does nothing and is left where it is. Outside the app shell
  // there is no panel to open, and the form is the way in.
  const reportParam = searchParams.get('report')
  const reportLinkDone = useRef(null)
  useEffect(() => {
    if (!REPORT_KINDS.includes(reportParam)) { reportLinkDone.current = null; return }
    if (reportLinkDone.current === reportParam) return       // the address has not caught up with the replace yet
    reportLinkDone.current = reportParam
    const hosted = feedbackMenuMounted()
    if (hosted) openReport({ kind: reportParam })
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      next.delete('report')
      if (!hosted) next.set('view', 'new')
      return next
    }, { replace: true })
  }, [reportParam, setSearchParams])

  // ── Send a new message ──
  // The subject carries an [URGENT] prefix when marked, so the team's filters catch it. The message goes exactly as
  // typed; what helps us reproduce it rides beside it as `context`, unless the member switched that off. A sent
  // message opens its own thread with a confirmation.
  async function handleSubmit(e) {
    e.preventDefault()
    if (submitting) return
    if (!subject.trim() || !message.trim()) {
      // Send is never `disabled` (that would drop keyboard focus), so an early press lands on what is still missing
      document.getElementById(!subject.trim() ? 'support-subject' : 'support-message')?.focus()
      return
    }
    setSubmitting(true)
    setFormError('')
    try {
      const finalSubject = (urgent ? '[URGENT] ' : '') + subject.trim()
      const words = message.trim()
      // (after a refresh in the middle of a send, the id is the one kept with the words: supportDrafts.js)
      const kept = formSendId(memberId)
      const held = formToken.current || (kept ? { subject: kept.subject, message: kept.message, token: kept.sendId } : null)
      formToken.current = held && held.subject === finalSubject && held.message === words
        ? held : { subject: finalSubject, message: words, token: newFormToken() }
      keepFormSendId(memberId, { subject: finalSubject, message: words, sendId: formToken.current.token })
      let context = null
      if (includeDiag) { try { context = collectReportContext() } catch { context = null } }   // it never stops a send
      const res = await fetch('/api/auth/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject: finalSubject, message: words, category, token: formToken.current.token, ...(context ? { context } : null),
        }),
      })
      if (!res.ok) {
        // The session ran out: say that, not "it didn't send". The words stay in the boxes, and are kept on this
        // device, so they are still here after signing in again.
        if (isSignedOut(res.status)) { setFormError(SIGNED_OUT_SEND); return }
        // A limit the server set (too long, too many in an hour) is said as what it is, not as a connection problem.
        const why = await refusalLine(res)
        if (!why) throw new Error(String(res.status))
        setFormError(`${why} What you wrote is still here.`)
        return
      }
      const body = await res.json().catch(() => ({}))
      formToken.current = null
      // The message is stored. The words kept on this device for the form go now, before any picture uploads: a
      // reload or a closed tab during an upload never brings them back to be sent a second time.
      keepFormDraft(memberId, { category, subject: '', message: '' })
      // The message is sent. A picture that does not upload now is kept beside its conversation, with Try again.
      const failed = body.id && body.message_id && pendingFiles.length ? await uploadEach(body.id, body.message_id, pendingFiles) : []
      releaseAll(pendingFiles.filter(p => !failed.includes(p)))
      if (failed.length) {
        setTriedAgain(false)
        setStuck(now => [...now, ...failed.map(p => ({ ...p, of: String(body.id), messageId: body.message_id }))])
      }
      setPendingFiles([])
      setSubject('')
      setMessage('')
      setCategory('question')
      setUrgent(false)
      setSuggestionsDismissed(false)
      setNotice({ tone: 'good', text: `Sent. ${promise}, and we’ll email you when we do.` })
      fetchTickets()
      if (body.id) setSearchParams({ t: String(body.id) })
      else setSearchParams({})
    } catch {
      setFormError(SEND_FAILED)
    } finally {
      setSubmitting(false)
    }
  }

  // ── Reply (and reopen) ──
  // Posting any member message to a closed conversation reopens it on the server.
  async function sendMessage(text, files) {
    const of = activeTicketId
    const res = await fetch(`/api/auth/tickets/${of}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: text }),
    })
    if (!res.ok) {
      const refused = new Error(String(res.status))
      refused.status = res.status
      refused.why = await refusalLine(res)
      throw refused
    }
    const body = await res.json().catch(() => ({}))
    if (!body.id || !files.length) return []
    // the pictures that did not go up, each with the message it belongs to
    const failed = await uploadEach(of, body.id, files)
    return failed.map(p => ({ ...p, of: String(of), messageId: body.id }))
  }

  async function handleReply() {
    if (!activeTicketId || replying) return
    if (!reply.trim() && replyFiles.length === 0) return
    setReplying(true)
    setReplyError('')
    setNotice(null)
    const of = activeTicketId
    const words = reply
    const sentFiles = replyFiles
    replyOut.current = { of, files: sentFiles }
    const shown = threadRef.current?.messages || []
    markReplySending(memberId, of, words, shown.length ? shown[shown.length - 1].id : null)
    try {
      const failed = await sendMessage(words.trim() || PICTURE_ONLY_WORDS, sentFiles)
      replyOut.current = null
      // Stored. What is kept for this conversation is now only what was typed after the press, wherever the member
      // is by now (the list, another conversation): they never come back to a sent reply waiting to be sent again.
      clearReplySending(memberId, of)
      keepReplyDraft(memberId, of, restAfterSend(replyDraft(memberId, of), words))
      releaseAll(sentFiles.filter(p => !failed.some(f => f.id === p.id)))
      // the box stays open while it sends: what was typed, and a picture added, meanwhile is the next reply
      setReplyFiles((now) => now.filter((p) => !sentFiles.includes(p)))
      // (only while the box is still this conversation's: another one's words are its own)
      if (activeNow.current === of) setReply((now) => restAfterSend(now, words))
      // the reply is sent: a picture that did not upload is kept under the conversation, with Try again
      if (failed.length) { setTriedAgain(false); setStuck(now => [...now, ...failed]) }
      await fetchThread(of, { quiet: true })
    } catch (e) {
      replyOut.current = null
      // A refusal is certain: nothing was stored, and the words are still kept, whole. No answer at all is not
      // certain (the reply may have been stored and the answer lost): that mark stays, and the next read of the
      // conversation settles it.
      if (e?.status) clearReplySending(memberId, of)
      // The member has left this conversation: no line about it is drawn over the one that is open now.
      if (activeNow.current !== of) return
      setReplyError(isSignedOut(e?.status) ? SIGNED_OUT_SEND
        : e?.why ? `${e.why} Your reply is still in the box.` : 'Your reply didn’t send. Try again; it is still in the box.')
    } finally {
      setReplying(false)
    }
  }

  // "Try again" on pictures that did not upload: each goes to the message it was sent with. Nothing new is sent.
  async function retryStuck() {
    if (retrying || !activeTicketId) return
    const mine = stuck.filter(p => p.of === String(activeTicketId))
    if (mine.length === 0) return
    setRetrying(true)
    try {
      const still = []
      for (const p of mine) still.push(...await uploadEach(p.of, p.messageId, [p]))
      const done = mine.filter(p => !still.includes(p))
      releaseAll(done)
      setStuck(now => now.filter(p => !done.includes(p)))
      setTriedAgain(still.length > 0)
      if (done.length) await fetchThread(activeTicketId, { quiet: true })
      if (still.length === 0) {
        setNotice({ tone: 'good', text: 'Added to your message.' })
        // the block and its button are gone: focus goes to the messages, never to the page's body
        requestAnimationFrame(() => messagesRef.current?.focus({ preventScroll: true }))
      }
    } finally {
      setRetrying(false)
    }
  }

  function removeStuck(id) {
    const gone = stuck.find(p => p.id === id)
    if (!gone) return
    releaseAll([gone])
    setStuck(now => now.filter(p => p.id !== id))
    // its Remove button is gone: focus stays with the block while it has pictures, then goes to the messages
    requestAnimationFrame(() => (stuckBoxRef.current || messagesRef.current)?.focus({ preventScroll: true }))
  }

  async function handleSolved() {
    if (!activeTicketId || replying) return
    setReplying(true)
    setReplyError('')
    try {
      const r = await fetch(`/api/auth/tickets/${activeTicketId}/resolve`, { method: 'POST' })
      if (!r.ok) throw new Error(String(r.status))
      await fetchThread(activeTicketId, { quiet: true })
    } catch {
      setReplyError('We couldn’t mark it solved. Try again.')
    } finally {
      setReplying(false)
    }
  }

  // "Is it fixed for you?" on a report we closed as fixed. Yes is kept by the server, so it is asked once; "Still
  // wrong" is a reply, and a reply reopens it (lib/supportThread.js).
  async function handleFixed() {
    if (!activeTicketId || replying) return
    setReplying(true)
    setReplyError('')
    try {
      if (!(await confirmFixed(activeTicketId))) throw new Error('fix')
      await fetchThread(activeTicketId, { quiet: true })
      setNotice({ tone: 'good', text: FIX_YES_HEARD })
      // the two buttons are gone: focus goes to the line that took their place, never to the page's body
      requestAnimationFrame(() => closedRef.current?.focus({ preventScroll: true }))
    } catch {
      setReplyError(FIX_YES_FAILED)
    } finally {
      setReplying(false)
    }
  }

  async function handleStillWrong() {
    if (!activeTicketId || replying) return
    setReplying(true)
    setReplyError('')
    try {
      await sendMessage(STILL_WRONG_MESSAGE, [])
      await fetchThread(activeTicketId, { quiet: true })
      setNotice({ tone: 'good', text: STILL_WRONG_NEXT })
      document.getElementById('support-reply')?.focus()
    } catch {
      setReplyError('We couldn’t reopen it. Try again.')
    } finally {
      setReplying(false)
    }
  }

  async function handleReopen() {
    if (!activeTicketId || replying) return
    setReplying(true)
    setReplyError('')
    try {
      await sendMessage(reply.trim() || 'Reopening this.', [])
      setReply('')
      await fetchThread(activeTicketId, { quiet: true })
    } catch {
      setReplyError('We couldn’t reopen it. Try again.')
    } finally {
      setReplying(false)
    }
  }

  // ── The list: answers, your reports, and how to reach us ──
  if (view === 'list') {
    const ticketsCard = (
      <ReportsCard tickets={tickets} loading={loading} error={listError} onRetry={fetchTickets} onOpen={openThread}
        promiseLine={replyPromiseLine(responseTime)} noPlan={noPlan} />
    )
    const haveTickets = !loading && !listError && tickets.length > 0
    return (
      <div className={`uct-sig ${styles.page}`}>
        <PageHeader>
          <button type="button" className={styles.btnPrimary} onClick={startNew}>{WRITE_TO_US}</button>
        </PageHeader>
        <div className={styles.layout}>
          <div className={styles.main}>
            {haveTickets && ticketsCard}
            {!noPlan && <QuickAnswers faqs={orderedFaqs} votes={votes} onVote={handleVote} />}
            {!haveTickets && ticketsCard}
          </div>
          <aside className={styles.aside} aria-label="More ways to get help">
            <ContactCard onNew={startNew} promise={promise} noPlan={noPlan} />
            {!noPlan && (
              <div className={styles.sideCard} data-empty-hides="">
                <WhatsNewSection />
                <WalkthroughsSection />
                <NotebookCapabilitiesSection />
              </div>
            )}
            {/* TERM-039: what is here today and what is on early for this account. */}
            {!noPlan && <div className={styles.featureWrap}><FeatureStatusStrip /></div>}
          </aside>
        </div>
      </div>
    )
  }

  // ── Write to us ──
  if (view === 'new') {
    return (
      <div className={`uct-sig ${styles.page}`}>
        <PageHeader />
        <div className={styles.narrow}>
          <button type="button" className={styles.backLink} onClick={goBack}>
            <UIcon name="chevronLeft" size={14} gold={false} /> All reports
          </button>
          <section className={styles.card} aria-labelledby="support-new">
            <div className={styles.cardHead}>
              <h2 id="support-new" className={styles.cardTitle}>{WRITE_TO_US}</h2>
            </div>
            <p className={styles.cardLede}>{replyPromiseLine(responseTime)} Pictures and a line on what you expected help us fix things faster.</p>
            <form onSubmit={handleSubmit} className={styles.form} data-picture-root="">
              <div className={styles.field}>
                <span className={styles.fieldLabel} id="support-topic-label">Topic</span>
                <ChoiceMenu value={category} onChange={setCategory} ariaLabel="Topic" options={CATEGORIES} btnClassName={styles.choiceBtn} />
              </div>
              <div className={styles.field}>
                <label className={styles.fieldLabel} htmlFor="support-subject">Subject</label>
                <input
                  id="support-subject"
                  className={styles.input}
                  type="text"
                  value={subject}
                  onChange={e => setSubject(e.target.value)}
                  placeholder="In a few words, what’s happening?"
                  maxLength={SUPPORT_SUBJECT_MAX}
                  autoComplete="off"
                />
                {!noPlan && !suggestionsDismissed && (
                  <ArticleSuggestions query={subject} faqs={faqs} onDismiss={() => setSuggestionsDismissed(true)} />
                )}
              </div>
              <div className={styles.field}>
                <label className={styles.fieldLabel} htmlFor="support-message">Message</label>
                <textarea
                  id="support-message"
                  className={styles.textarea}
                  value={message}
                  onChange={e => setMessage(e.target.value)}
                  placeholder="What did you do, what did you expect, and what happened instead?"
                  maxLength={SUPPORT_MESSAGE_MAX}
                />
              </div>
              <div className={styles.field}>
                <span className={styles.fieldLabel}>Pictures <span className={styles.optional}>optional</span></span>
                <AttachmentPicker files={pendingFiles} setFiles={setPendingFiles} label="Choose pictures for this message" />
              </div>
              <div className={styles.checks}>
                <CheckRow checked={urgent} onChange={setUrgent} label="Mark as urgent"
                  hint="For account access, billing, or something broken during the trading day." />
                <CheckRow checked={includeDiag} onChange={setIncludeDiag} label="Include page details"
                  hint="Adds your browser, screen size, app version, recent pages and failed requests." />
              </div>
              <Note tone="bad">{formError === SIGNED_OUT_SEND ? <SignedOutLine next={here} /> : formError}</Note>
              <div className={styles.formActions}>
                <button type="button" className={styles.btnQuiet} onClick={goBack}>Cancel</button>
                {/* aria-disabled, never `disabled`: a disabled button drops keyboard focus to the page. handleSubmit
                    refuses a press while it sends, and one with a box still empty lands on that box. */}
                <button className={styles.btnPrimary} type="submit"
                  aria-disabled={submitting || !subject.trim() || !message.trim() ? 'true' : undefined}>
                  {submitting ? 'Sending…' : 'Send to support'}
                </button>
              </div>
            </form>
          </section>
        </div>
      </div>
    )
  }

  // ── One conversation ──
  const head = thread ? splitUrgent(thread.ticket.subject) : null
  // "Seen by support" sits under the member's latest message once the team has opened the thread after it.
  const msgs = thread?.messages || []
  // the report's recording sits under its first message (never one kept from another conversation)
  const clip = thread && threadClip?.of === String(thread.ticket.id) ? threadClip.clip : null
  const clipUnder = recordingHolder(msgs, clip)
  const lastMine = [...msgs].reverse().find(m => m.sender_role !== 'admin')
  const seenBySupport = Boolean(lastMine && thread?.ticket?.admin_seen_at
    && String(thread.ticket.admin_seen_at) >= String(lastMine.created_at))
  const awaitingMember = thread && !isClosed(thread.ticket) && msgs.length > 0
    && msgs[msgs.length - 1].sender_role === 'admin'
  const fromForm = thread && (!thread.ticket.kind || thread.ticket.kind === 'message')
  const stuckHere = stuck.filter(p => p.of === String(activeTicketId))
  return (
    <div className={`uct-sig ${styles.page}`}>
      <PageHeader />
      <div className={styles.narrow}>
        <button type="button" className={styles.backLink} onClick={goBack}>
          <UIcon name="chevronLeft" size={14} gold={false} /> All reports
        </button>
        <Note tone={notice?.tone} onDismiss={() => setNotice(null)}>{notice?.text}</Note>
        {/* always here while a conversation is open, so the words put into it are announced: a reply arrived */}
        <p className={styles.srOnly} role="status" aria-live="polite" data-new-reply-spoken="">{spoken}</p>
        {threadState === 'loading' ? (
          <div className={styles.card} aria-busy="true"><p className={styles.emptyLine}>Loading the conversation…</p></div>
        ) : threadState === 'missing' ? (
          <div className={styles.card}><p className={styles.emptyLine}>We couldn’t find that. It may belong to another account.</p></div>
        ) : threadState === 'error' || !thread ? (
          <div className={styles.card}>
            <div className={styles.emptyLine}>
              We couldn’t load this conversation.
              <button type="button" className={styles.btnQuiet} onClick={() => fetchThread(activeTicketId)}>Try again</button>
            </div>
          </div>
        ) : (
          <section className={styles.card} aria-labelledby="support-thread" data-picture-root="">
            <div className={styles.threadHead}>
              {/* the number and where it stands lead, as they do on its row in the list */}
              <p className={styles.threadKicker}>
                <span className={styles.reportNo}>{reportLabel(thread.ticket.kind, thread.ticket.public_no)}</span>
                <StatusWord word={thread.ticket.status_word} />
                {head.urgent && <span className={styles.urgentTag}>Urgent</span>}
              </p>
              <h2 id="support-thread" className={styles.threadSubject}>{head.subject || 'Untitled'}</h2>
              <div className={styles.threadMeta}>
                {/* a message from the form keeps its topic; a report, an idea and a question are named by their kind */}
                {fromForm && <span>{categoryLabel(thread.ticket.category)}</span>}
                {fromForm && stampDate(thread.ticket.created_at) && <span aria-hidden="true">·</span>}
                <SupportTime prefix="Opened " value={thread.ticket.created_at} />
              </div>
            </div>
            {asksIfFixed(thread.ticket) ? (
              <div className={styles.resolved} data-fix-ask="">
                <span>{FIX_ASK}</span>
                <span className={styles.solvedActions}>
                  {/* aria-disabled, never disabled: a disabled button drops the focus it holds to the page's body */}
                  <button type="button" className={styles.btnPrimary} onClick={handleFixed} aria-disabled={replying ? 'true' : undefined}>{FIX_YES}</button>
                  <button type="button" className={styles.btn} onClick={handleStillWrong} aria-disabled={replying ? 'true' : undefined}>{FIX_NO}</button>
                </span>
              </div>
            ) : isClosed(thread.ticket) && (
              <div ref={closedRef} className={styles.resolved} tabIndex={-1}>
                <span>{closedLine(thread.ticket)}</span>
                <button type="button" className={styles.btn} onClick={handleReopen} aria-disabled={replying ? 'true' : undefined}>Reopen</button>
              </div>
            )}
            <ol ref={messagesRef} className={styles.messages} aria-label="Messages" tabIndex={-1}>
              {msgs.map(m => (
                <MessageBubble key={m.id} m={m} attachments={attachmentsByMsg[m.id]} recording={m.id === clipUnder ? clip : null}
                  receipt={seenBySupport && m === lastMine ? 'Seen by support' : null} onDeletePicture={deletePicture} />
              ))}
            </ol>
            <div ref={messagesEndRef} data-messages-end="" />
            {jump && (
              <div className={styles.jumpWrap}>
                <button type="button" className={styles.jumpBtn} onClick={jumpToNew} data-new-reply-jump="">{NEW_REPLY_JUMP}</button>
              </div>
            )}
            {awaitingMember && (
              <div className={styles.solvedAsk}>
                <span>Did this answer it?</span>
                <span className={styles.solvedActions}>
                  <button type="button" className={styles.btnPrimary} onClick={handleSolved} aria-disabled={replying ? 'true' : undefined}>Yes, it’s solved</button>
                  <button type="button" className={styles.btnQuiet}
                    onClick={() => document.getElementById('support-reply')?.focus()}>I still need help</button>
                </span>
              </div>
            )}
            {/* one question at a time: "How did we do?" waits until "Is it fixed for you?" has its answer */}
            {/* (a rating already given is a line, not a question: it stays where it was) */}
            {isClosed(thread.ticket) && (!asksIfFixed(thread.ticket) || thread.ticket.rating) && (
              <RatingCard ticketId={thread.ticket.id} rating={thread.ticket.rating}
                onRated={() => fetchThread(activeTicketId, { quiet: true })} />
            )}
            <StuckPictures files={stuckHere} busy={retrying} triedAgain={triedAgain} onRetry={retryStuck} onRemove={removeStuck} boxRef={stuckBoxRef} />
            <div className={styles.composer}>
              <label className={styles.srOnly} htmlFor="support-reply">Your reply</label>
              <textarea
                id="support-reply"
                className={styles.textarea}
                value={reply}
                onChange={e => setReply(e.target.value)}
                placeholder="Write a reply"
                maxLength={SUPPORT_MESSAGE_MAX}
                onKeyDown={e => {
                  // an input method is still composing: the Enter is its own (Safari says so only with keyCode 229)
                  if (finePointer && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing && e.keyCode !== 229) {
                    e.preventDefault()
                    handleReply()
                  }
                }}
              />
              <AttachmentPicker files={replyFiles} setFiles={setReplyFiles} label="Choose pictures for this reply" />
              <Note tone="bad">{replyError === SIGNED_OUT_SEND ? <SignedOutLine next={here} /> : replyError}</Note>
              <div className={styles.formActions}>
                {finePointer && <span className={styles.keysHint}><kbd>Enter</kbd> sends · <kbd>Shift</kbd> <kbd>Enter</kbd> new line</span>}
                <button type="button" className={styles.btnPrimary} onClick={handleReply}
                  aria-disabled={replying || (!reply.trim() && replyFiles.length === 0) ? 'true' : undefined}>
                  {replying ? 'Sending…' : 'Send reply'}
                </button>
              </div>
            </div>
          </section>
        )}
      </div>
    </div>
  )
}
