// The Share window (wave 8 lane 8B; audit 2026-11-05, S19 "Share in two clicks"). A LAZY chunk: the editor carries only
// the Share button (NoteShareControls.jsx), and this file is fetched the first time the window opens.
//
// ⛔ TWO TABS (M5): "Private link" first and by default, "Publish to the web" second. A private link and a public
// page are different things, so they are never two stacked lists of buttons again.
//   * Private link: what a link does, the expiry (7 days by default, 30 days, Never), "Hide my P&L and position
//     size" (ON by default: the server then shows every account figure as the private line, whatever the widget's
//     own share switch says -- api/services/journal_two/note_shares.py `hide_pnl`), a preview of exactly what a
//     reader will see (the server's own share reducer over this note, GET .../share/preview), and at the foot Cancel
//     and "Create link and copy". Two clicks: Share, then Create link and copy.
//   * ⛔ NO "Show live charts" SWITCH. M5 draws one; the server cannot honour it -- a price chart on a public page is
//     a Massive-sourced item, and the owner's vendor ruling (public_note_payload.VENDOR_VERDICT, L3) keeps it the
//     neutral line on every share link. A switch that does nothing is never shown; a line of words says so.
//   * Publish to the web: the first press only ASKS (S1's PublishConfirm, below).
// At the foot stands what this tab is for (make the link, copy it, publish), and at its left the way to undo it.
//
// ⛔ THE PUBLISH CALL LIVES IN lib/notePublishLink.js (wave 9, lane 9D, ruling D-9D2): this door and the sidebar's
// folder door (PublishFolderSheet) publish through the ONE `publishTarget`, find an existing page with the ONE
// `findLivePublication`, and say what becomes public in the SAME sentences. Nothing here restates them.
import { Component, Suspense, useCallback, useEffect, useId, useRef, useState } from 'react'
import { useSWRConfig } from 'swr'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import UIcon from '../../../../components/ui/UIcon'
import { PanelTabs } from '../../board/panelKit'
import { NOTEBOOK_EVENTS, trackNotebookEvent } from '../../lib/notebookTelemetry'
import { lazyLeaf } from '../../lib/lazyChunk'
import { noteShareEndpoint, noteSharePreviewEndpoint, sharedNoteUrl } from '../../lib/noteShareLink'
import {
  FOLDER_PUBLISH_SCOPE_SENTENCE, PUBLISH_CONFIRM_NOTE_TITLE, PUBLISH_ENDPOINT, PUBLISH_FAILED_SENTENCE,
  PUBLISH_PUBLIC_SENTENCE, copyText, findLivePublication, pageCopiedSentence, publishConfirmFolderTitle,
  publishConfirmNoteSentence, publishTarget, publishedSentence, publishedUrl, publishUndoneMs, requestJson,
} from '../../lib/notePublishLink'
import LoadFailed from '../LoadFailed'
import { CancelButton, DangerButton, FormWindow, MainButton, PlainButton } from '../formParts'
import f from '../formParts.module.css'
import SendToPhone from '../../../../components/SendToPhone'
import styles from './NoteShareControls.module.css'

// The preview renders with the public pages' own renderer, fetched only when the member asks for a preview.
// lazyLeaf, never lazyChunk: it sits inside its own boundary (PreviewCatch), so a stale chunk costs the preview, never a reload.
const ReadOnlyNote = lazyLeaf(() => import('../../public/ReadOnlyNote'))

export const SHARE_COPY = Object.freeze({
  privateTab: 'Private link',
  publishTab: 'Publish to the web',
  lede: "Anyone with the link can read this note. They don't need an account.",
  charts: 'Charts and most market cards are left out of a shared page.',
  expiresIn: 'Expires in',
  // Tier 3a fix round 1 (review I2): the switch names exactly what it hides -- P&L widgets (every account figure a
  // widget carries) and images (a broker screenshot is the obvious leak). Text the member typed is never rewritten.
  hidePnl: 'Hide P&L widgets and images',
  typed: 'Text you typed is shared as written.',
  preview: 'See what they will see',
  previewHide: 'Hide the preview',
  previewLabel: 'Preview of the shared page',
  previewLoading: 'Loading the preview…',
  previewFailed: "Couldn't load the preview. Try again.",
  cancel: 'Cancel',
  create: 'Create link and copy',
  hidden: 'P&L widgets and images are hidden on this link.',
  // Review minor 11: a link that shows them says so, plainly.
  shown: 'P&L widgets you switched to share, and your images, are shown on this link.',
  // Ruling I1: a request to show over a link that already hides is answered with the link as it is.
  kept: 'This link already hides P&L. Make a new link to change it.',
})

/** The expiry choices this sheet offers (M5), in order; the first is the default. The server accepts these and 90. */
export const SHARE_EXPIRY_OPTIONS = Object.freeze([
  { value: '7', days: 7, label: '7 days' },
  { value: '30', days: 30, label: '30 days' },
  { value: 'never', days: null, label: 'Never' },
])

// ⛔ Wave 10 F7 (Part A, voice): a server's `detail` is shown only for a REFUSAL (4xx), which
// the server writes for members ("needs a paid plan"). A fault (5xx) or a dropped connection
// carries whatever the server raised, so those read the fixed sentence instead.
function memberDetail(e, fallback) {
  const status = Number(e?.status)
  return (status >= 400 && status < 500 && e?.detail) ? e.detail : fallback
}

function whenText(expiresAt) {
  if (!expiresAt) return 'It never expires.'
  const d = new Date(expiresAt)
  if (Number.isNaN(d.getTime())) return 'It never expires.'
  return `It stops working on ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}.`
}

/** The page's address, to select and copy by hand. */
function Address({ value, label }) {
  return <input className={f.input} readOnly value={value} aria-label={label} onFocus={(e) => e.target.select()} />
}

/** A preview that fails to render says one line; it never takes the sheet down. */
class PreviewCatch extends Component {
  constructor(props) { super(props); this.state = { failed: false } }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? <p className={f.facts}>{SHARE_COPY.previewFailed}</p> : this.props.children }
}

export default function SharePanel({ title, noteId, noteTitle, shareOn, publishOn, onMessage, onClose }) {
  const { mutate } = useSWRConfig()
  // The day's page in the Calendar says whether others can read its note: it asks again once this window is closed.
  useEffect(() => () => { mutate((key) => typeof key === 'string' && key.startsWith('/api/j2/notes/daily?date=')) }, [mutate])
  const [loading, setLoading] = useState(true)
  const [share, setShare] = useState(null)
  const [pubs, setPubs] = useState([])
  const [ctx, setCtx] = useState(null)
  const [tab, setTab] = useState(shareOn ? 'link' : 'publish')
  const [expiry, setExpiry] = useState(SHARE_EXPIRY_OPTIONS[0].value)
  const [hidePnl, setHidePnl] = useState(true)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [preview, setPreview] = useState({ status: 'idle', note: null })
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState({ text: '', bad: false })
  // ⛔ Audit 2026-11-05, spec S1 (bug: one press published). "Publish this note" and "Publish
  // folder" each open a confirm step -- a window of its own, which owns Escape (the topmost one answers, and only it),
  // the Tab trap and focus return -- and nothing is sent until its Publish
  // button. `confirm` is 'note' | 'folder' | null; `confirmStatus` is the step's own line (busy, refusal).
  const [confirm, setConfirm] = useState(null)
  const [confirmStatus, setConfirmStatus] = useState('')
  // Wave 10 F7 (Part A, 5d): the two reads that fill this panel. A failed one used to be
  // swallowed, and the panel then offered "Create link" as if no link existed.
  const [shareLoadError, setShareLoadError] = useState(null)
  const [publishLoadError, setPublishLoadError] = useState(null)
  const [reload, setReload] = useState(0)
  // M-3: ids from useId, never fixed strings -- split view mounts two editors, so two of these
  // popovers can exist at once, and a fixed id would be a duplicate the moment both open.
  const previewId = `${useId()}-preview`
  // ⛔ Final review M-1: every action below swaps the control that was pressed for another
  // (Create link -> the address and Copy link; Revoke -> Create link; Publish -> Copy page link;
  // Unpublish -> Publish). The pressed button leaves the DOM, and focus with it. So the action names where focus goes
  // NEXT, and once the busy state has cleared that control takes it.
  const focusRefs = {
    create: useRef(null),
    copyLink: useRef(null),
    publishNote: useRef(null),
    copyPage: useRef(null),
    publishFolder: useRef(null),
    copyFolder: useRef(null),
  }
  const focusNextRef = useRef(null)
  useEffect(() => {
    if (busy || !focusNextRef.current) return
    const target = focusRefs[focusNextRef.current]?.current
    focusNextRef.current = null
    target?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, share, pubs])

  const say = useCallback((text, bad = false) => {
    setStatus({ text, bad })
    onMessage?.(text)
  }, [onMessage])

  useEffect(() => {
    let alive = true
    const jobs = []
    setShareLoadError(null)
    setPublishLoadError(null)
    if (shareOn) {
      jobs.push(requestJson(noteShareEndpoint(noteId))
        .then((b) => { if (alive) setShare(b.share || null) })
        .catch((e) => { if (alive) setShareLoadError(e || new Error('share')) }))
    }
    if (publishOn) {
      jobs.push(requestJson(`${PUBLISH_ENDPOINT}?note_id=${encodeURIComponent(noteId)}`)
        .then((b) => {
          if (!alive) return
          setPubs(Array.isArray(b.publications) ? b.publications : [])
          setCtx(b.note || null)
        })
        .catch((e) => { if (alive) setPublishLoadError(e || new Error('publish')) }))
    }
    Promise.all(jobs).then(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [noteId, shareOn, publishOn, reload])

  // The preview follows the switch: it is the server's answer for exactly the link "Create link and copy" would make.
  useEffect(() => {
    if (!previewOpen) return undefined
    let alive = true
    setPreview({ status: 'loading', note: null })
    requestJson(noteSharePreviewEndpoint(noteId, hidePnl))
      .then((b) => { if (alive) setPreview({ status: b?.note ? 'ok' : 'failed', note: b?.note || null }) })
      .catch(() => { if (alive) setPreview({ status: 'failed', note: null }) })
    return () => { alive = false }
  }, [previewOpen, hidePnl, noteId])

  const notePub = findLivePublication(pubs, 'note', noteId)
  const folderPub = ctx?.folderId ? findLivePublication(pubs, 'folder', ctx.folderId) : null

  const run = async (fn) => {
    if (busy) return
    setBusy(true)
    try { await fn() } finally { setBusy(false) }
  }

  const createLink = () => run(async () => {
    try {
      const choice = SHARE_EXPIRY_OPTIONS.find((c) => c.value === expiry) || SHARE_EXPIRY_OPTIONS[0]
      const b = await requestJson(noteShareEndpoint(noteId), {
        method: 'POST', body: JSON.stringify({ expiresInDays: choice.days, hidePnl }),
      })
      setShare(b.share)
      setPreviewOpen(false)
      // Ruling I1: the sentence states the link's REAL setting, read from the answer -- never the switch's. An existing
      // link that showed is tightened by the server when Hide was asked; one that hides stays hidden.
      trackNotebookEvent(NOTEBOOK_EVENTS.SHARE_USED, { action: 'create' })
      focusNextRef.current = 'copyLink'
      const copied = await copyText(sharedNoteUrl(b.share.token))
      const hides = b.share.hidePnl === true
      const head = b.share.reused === true
        ? (copied ? 'Share link copied.' : 'Copy the address above.')
        : (copied ? 'Share link created and copied.' : 'Share link created. Copy the address above.')
      const kept = hides && !hidePnl ? ` ${SHARE_COPY.kept}` : ''
      say(`${head} ${hides ? SHARE_COPY.hidden : SHARE_COPY.shown}${kept}`)
    } catch (e) {
      say(memberDetail(e, 'Could not create the link. Try again.'), true)
    }
  })

  const copyLink = () => run(async () => {
    const copied = await copyText(sharedNoteUrl(share.token))
    if (copied) trackNotebookEvent(NOTEBOOK_EVENTS.SHARE_USED, { action: 'copy' })
    say(copied ? 'Share link copied.' : 'Copy the address above.')
  })

  const revokeLink = () => run(async () => {
    try {
      await requestJson(noteShareEndpoint(noteId), { method: 'DELETE' })
      setShare(null)
      trackNotebookEvent(NOTEBOOK_EVENTS.SHARE_USED, { action: 'revoke' })
      focusNextRef.current = 'create'
      say('Link revoked. It no longer works.')
    } catch (e) {
      say(memberDetail(e, 'Could not revoke the link. Try again.'), true)
    }
  })

  // S1: the first press only ASKS. The confirm step's Publish is what publishes.
  const askPublish = (kind) => {
    if (busy) return
    setConfirmStatus('')
    setConfirm(kind)
  }
  const cancelPublish = () => {
    if (busy) return
    setConfirm(null)
    setConfirmStatus('')
  }

  const publish = (kind) => run(async () => {
    try {
      const pub = await publishTarget(kind, kind === 'note' ? noteId : ctx.folderId)
      setPubs((prev) => [pub, ...prev.filter((p) => p.slug !== pub.slug)])
      trackNotebookEvent(NOTEBOOK_EVENTS.PUBLISH_USED, { action: 'publish', kind, door: 'editor' })
      focusNextRef.current = kind === 'note' ? 'copyPage' : 'copyFolder'
      setConfirm(null)
      setConfirmStatus('')
      const copied = await copyText(publishedUrl(pub.slug))
      say(publishedSentence(kind === 'note' ? null : ctx.folderName, copied))
    } catch (e) {
      // A refusal keeps the step open with its sentence, so the member can retry or cancel.
      const msg = memberDetail(e, PUBLISH_FAILED_SENTENCE)
      setConfirmStatus(msg)
      say(msg, true)
    }
  })

  const copyPage = (pub) => run(async () => {
    const copied = await copyText(publishedUrl(pub.slug))
    if (copied) trackNotebookEvent(NOTEBOOK_EVENTS.PUBLISH_USED, { action: 'copy', kind: pub.kind, door: 'editor' })
    say(pageCopiedSentence(copied))
  })

  const unpublish = (pub) => run(async () => {
    try {
      await requestJson(`${PUBLISH_ENDPOINT}/${encodeURIComponent(pub.slug)}`, { method: 'DELETE' })
      setPubs((prev) => prev.filter((p) => p.slug !== pub.slug))
      trackNotebookEvent(NOTEBOOK_EVENTS.PUBLISH_USED, { action: 'unpublish', kind: pub.kind, door: 'editor' })
      // S20: a publish undone within 10 minutes is a trust incident.
      const undoneMs = publishUndoneMs(pub)
      if (undoneMs != null) trackNotebookEvent(NOTEBOOK_EVENTS.TRUST_INCIDENT, { kind: 'publish_undone', ms: undoneMs })
      focusNextRef.current = pub.kind === 'folder' ? 'publishFolder' : 'publishNote'
      say('Unpublished. The page no longer works.')
    } catch (e) {
      say(memberDetail(e, 'Could not unpublish. Try again.'), true)
    }
  })

  const tabs = [shareOn && ['link', SHARE_COPY.privateTab], publishOn && ['publish', SHARE_COPY.publishTab]].filter(Boolean)
  // One of two tabs, or the whole window where the member has only one of the two.
  const part = (name) => (tabs.length > 1 ? { role: 'tabpanel', 'aria-label': name } : { role: 'region', 'aria-label': name })
  const archived = ctx?.publishable === false && ctx?.exists // `=== false`: a server that predates the field sends nothing
  const toTab = (next) => { setTab(next); setStatus({ text: '', bad: false }) }

  let foot = <CancelButton onClick={() => onClose?.()} />
  let aside = null
  if (!loading && tab === 'link' && !share) {
    foot = (
      <>
        <CancelButton onClick={() => onClose?.()} disabled={busy} />
        <MainButton ref={focusRefs.create} onClick={createLink} disabled={busy}>{SHARE_COPY.create}</MainButton>
      </>
    )
  } else if (!loading && tab === 'link') {
    aside = <DangerButton onClick={revokeLink} disabled={busy} title="It stops working immediately.">Revoke link</DangerButton>
    foot = <MainButton ref={focusRefs.copyLink} onClick={copyLink} disabled={busy}>Copy link</MainButton>
  } else if (!loading && notePub) {
    aside = <DangerButton onClick={() => unpublish(notePub)} disabled={busy}>Unpublish</DangerButton>
    foot = <MainButton ref={focusRefs.copyPage} onClick={() => copyPage(notePub)} disabled={busy}>Copy page link</MainButton>
  } else if (!loading && !archived) {
    foot = (
      <>
        <CancelButton onClick={() => onClose?.()} disabled={busy} />
        <MainButton ref={focusRefs.publishNote} onClick={() => askPublish('note')} disabled={busy}>Publish this note</MainButton>
      </>
    )
  }

  return (
    <FormWindow title={title} onClose={() => onClose?.()} width={460} aside={aside} foot={foot}>
      {loading && <p className={f.facts} role="status">Loading…</p>}
      {!loading && (
        <>
          {(shareLoadError || publishLoadError) && (
            <LoadFailed compact failures={[
              { what: "this note's share link", error: shareLoadError, retry: () => setReload((n) => n + 1) },
              { what: "this note's published pages", error: publishLoadError, retry: () => setReload((n) => n + 1) },
            ]} />
          )}
          {tabs.length > 1 && <div className={styles.tabs}><PanelTabs label="How to share" tabs={tabs} value={tab} onChange={toTab} /></div>}

          {shareOn && tab === 'link' && !share && (
            <section className={styles.part} {...part(SHARE_COPY.privateTab)}>
              <p className={styles.lede}>{SHARE_COPY.lede} {SHARE_COPY.charts}</p>
              <div className={styles.line}>
                <span className={f.name}>{SHARE_COPY.expiresIn}</span>
                <ChoiceMenu ariaLabel={SHARE_COPY.expiresIn} value={expiry} options={SHARE_EXPIRY_OPTIONS} onChange={setExpiry} disabled={busy} btnClassName={styles.choice} />
              </div>
              <label className={f.tick}>
                <input type="checkbox" checked={hidePnl} onChange={() => setHidePnl((v) => !v)} disabled={busy} />
                <span className={f.tickWords}>{SHARE_COPY.hidePnl}<small>{SHARE_COPY.typed}</small></span>
              </label>
              <button type="button" className={styles.quiet} aria-expanded={previewOpen} aria-controls={previewId} onClick={() => setPreviewOpen((v) => !v)}>
                <UIcon name={previewOpen ? 'eyeOff' : 'eye'} size={16} gold={false} />
                {previewOpen ? SHARE_COPY.previewHide : SHARE_COPY.preview}
              </button>
              <div id={previewId} hidden={!previewOpen}>
                {previewOpen && (
                  <div className={styles.preview} role="region" aria-label={SHARE_COPY.previewLabel}>
                    {preview.status === 'loading' && <p className={f.facts} role="status">{SHARE_COPY.previewLoading}</p>}
                    {preview.status === 'failed' && <p className={f.facts}>{SHARE_COPY.previewFailed}</p>}
                    {preview.status === 'ok' && (
                      <PreviewCatch>
                        <Suspense fallback={<p className={f.facts}>{SHARE_COPY.previewLoading}</p>}>
                          <ReadOnlyNote note={preview.note} />
                        </Suspense>
                      </PreviewCatch>
                    )}
                  </div>
                )}
              </div>
            </section>
          )}

          {shareOn && tab === 'link' && share && (
            <section className={styles.part} {...part(SHARE_COPY.privateTab)}>
              <Address value={sharedNoteUrl(share.token)} label="Share link address" />
              <p className={styles.lede}>{whenText(share.expiresAt)} {share.hidePnl === true ? SHARE_COPY.hidden : SHARE_COPY.shown}</p>
            </section>
          )}

          {publishOn && tab === 'publish' && (
            <section className={styles.part} {...part(SHARE_COPY.publishTab)}>
              {notePub && <Address value={publishedUrl(notePub.slug)} label="Published page address" />}
              <p className={styles.lede}>{PUBLISH_PUBLIC_SENTENCE}</p>
              {/* Wave-8 backend M-3: the server refuses to publish an ARCHIVED note, and says so in `publishable`. */}
              {!notePub && archived && <p className={f.facts}>This note is archived. Take it out of the archive to publish it.</p>}
              {ctx?.folderId && (
                <div className={styles.folder}>
                  <h3 className={styles.folderName}>The folder "{ctx.folderName}"</h3>
                  {folderPub && <Address value={publishedUrl(folderPub.slug)} label={`Published folder address, ${ctx.folderName}`} />}
                  <p className={styles.lede}>{FOLDER_PUBLISH_SCOPE_SENTENCE}</p>
                  <div className={styles.line}>
                    {folderPub ? (
                      <>
                        <button type="button" ref={focusRefs.copyFolder} className={styles.soft} onClick={() => copyPage(folderPub)} disabled={busy}>Copy folder link</button>
                        <PlainButton onClick={() => unpublish(folderPub)} disabled={busy}>Unpublish folder</PlainButton>
                      </>
                    ) : (
                      <button type="button" ref={focusRefs.publishFolder} className={styles.soft} onClick={() => askPublish('folder')} disabled={busy}>Publish the folder</button>
                    )}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Send to my phone (Lane P, X8): this note on the member's OWN phone. Not a share: nobody else can open it.
              Below both tabs, so the window's first focus and tab order are unchanged; nothing on a phone. */}
          {noteId && <SendToPhone path={`/journal/notebook?note=${encodeURIComponent(noteId)}`} title={noteTitle} testId="note-send-to-phone" className={styles.quiet} />}
        </>
      )}
      <p className={styles.status} role="status" aria-live="polite" data-bad={status.bad ? '' : undefined}>{status.text}</p>
      {publishOn && confirm && (
        <PublishConfirm
          kind={confirm}
          noteTitle={noteTitle}
          folderName={ctx?.folderName}
          folderNoteCount={ctx?.folderNoteCount}
          busy={busy}
          problem={confirmStatus}
          onCancel={cancelPublish}
          onPublish={() => publish(confirm)}
        />
      )}
    </FormWindow>
  )
}

// S1's confirm step. Focus opens on Cancel, the safe default. Escape closes this window only -- the Share window underneath
// stays open, because the Sheet answers Escape on the topmost panel alone.
function PublishConfirm({ kind, noteTitle, folderName, folderNoteCount, busy, problem, onCancel, onPublish }) {
  const bodyId = `${useId()}-body`
  return (
    <FormWindow
      title={kind === 'folder' ? publishConfirmFolderTitle(folderName || 'this folder', folderNoteCount) : PUBLISH_CONFIRM_NOTE_TITLE}
      onClose={onCancel} width={420} problem={problem}
      foot={<>
        <CancelButton autoFocus onClick={onCancel} disabled={busy} />
        <MainButton onClick={onPublish} disabled={busy} aria-describedby={bodyId}>{busy ? 'Publishing…' : 'Publish'}</MainButton>
      </>}
    >
      <div id={bodyId} className={f.words} data-publish-confirm={kind}>
        <p>{kind === 'folder' ? PUBLISH_PUBLIC_SENTENCE : publishConfirmNoteSentence(noteTitle)}</p>
        {kind === 'folder' && <p>{FOLDER_PUBLISH_SCOPE_SENTENCE}</p>}
      </div>
    </FormWindow>
  )
}
