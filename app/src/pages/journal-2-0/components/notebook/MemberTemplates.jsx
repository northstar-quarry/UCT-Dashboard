/**
 * The member's plain templates ("Save as template" copies, `/api/j2/note-templates`): ONE implementation of their
 * rows and handlers, drawn in two places (follow-up C, one room for templates).
 *
 *   * default `MemberTemplates`: "Your templates" in the New note window. It PICKS: a press on a template makes a note
 *     from it and Preview beside it opens the window's own preview. With `onManage(place)` (NotebookTab, while the
 *     template manager's door can open) it also draws a "Manage" link (opens the manager at its plain templates,
 *     `place` 'plain'). Without `onManage` (the door cannot open, e.g. its switch has not latched yet) the rows keep
 *     their own Rename, Share and Delete, in their "…", and the daily control (fix round 1, 2c), so a plain template is
 *     never without a manager.
 *   * `PlainTemplatesManage`: the manager's plain templates. It MANAGES: the "Daily notes start from" control
 *     (the preference `notebook_daily_template`, plain templates only), and per template a press shows it, and its "…"
 *     holds Use (the picker's own action, `onUse`), Rename, Share (the Template library, while it is on) and Delete
 *     (asks once; there is no trash for a plain template, and the question says so).
 *
 * Wave 6 (lane E, item 3) rules kept: Rename and Delete sit BESIDE the template's row, never inside its button
 * (a button in a button is one control to a screen reader); every failure is a sentence on screen, never a silent
 * no-op. Wave 10 lane DR-C (D-4): `query` (the picker's search text, lower-cased and trimmed by the caller) filters
 * the rows by name; Preview reads the full body once via `getMemberTemplate`, and "Use" from inside the preview hands
 * `onPick` that SAME record, so the caller's own read is skipped. Wave 12 lane 12A: Share opens GalleryPublishForm (a
 * COPY goes to the Template library for review), only while notebook_template_gallery_enabled is latched on.
 */
import { Suspense, useEffect, useRef, useState } from 'react'
import {
  deleteMemberTemplate, getMemberTemplate, renameMemberTemplate, useMemberTemplates,
} from '../../lib/memberTemplates'
import { DAILY_TEMPLATE_PREF } from '../../lib/dailyNote'
import usePreferences from '../../../../hooks/usePreferences'
import { beginPrefsOp } from '../../../../lib/prefsSession'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import { templateGalleryEnabled } from '../../lib/templateGallery'
import lazyChunk from '../../lib/lazyChunk'
import LoadFailed from '../LoadFailed'
import TemplatePreview from './TemplatePreview'
import PickerRow, { RowSide } from './TemplatePickerRow'
import MoreMenu from './library/MoreMenu'
import { libraryError } from './styles/styleErrors'
import Window from './library/Window'
import p from './library/parts.module.css'

// Dark behind notebook_template_gallery_enabled and shown only after "Share" is pressed, so it
// loads then and not with the Notebook's first open.
const GalleryPublishForm = lazyChunk(() => import('./GalleryPublishForm'))

/** The words the manager's group and the picker's link share. */
export const PLAIN_COPY = Object.freeze({
  title: 'Plain templates',
  empty: "None of your own yet. Make one here, or open a note's options and choose Save as template.",
  none: 'A blank page',                    // final fix M3: the control's own words for no template, one name everywhere
  dailyDelete: 'Daily notes start from this template. After deleting it they start from a blank page.',
})

/** The ONE write of the daily preference in this file (the control, and a delete of the template it names): the
 *  additions-only rail counts this file's opaque `setPref` sites. */
const writeDaily = (setPref, id) => setPref(DAILY_TEMPLATE_PREF, id)

/** Preview one plain template through `onPreview` (the picker's window, or the manager's own): a loading frame first,
 *  then the body with each `{{block:...}}` line named (W11-R76; the slot words load on demand). */
async function previewPlain(t, onPreview, onPick) {
  const base = { label: t.name, subtitle: t.title && t.title !== t.name ? t.title : null }
  onPreview({ ...base, body: null, loading: true, onUse: () => {} })
  try {
    const full = await getMemberTemplate(t.id)
    const { outlineWithBlockNames } = await import('../../lib/templateSlots')
    onPreview({ ...base, body: outlineWithBlockNames(full.bodyJson, null), onUse: () => { onPreview(null); onPick?.(full) } })
  } catch (e) {
    onPreview({ ...base, body: null, loadError: libraryError(e, "Couldn't load this template."), onUse: () => {} })
  }
}

/** A group's live line: it lives with the group, so it survives the rows going away (the last delete, 2b). */
function PlainMessage({ message }) {
  if (!message) return null
  return (
    <div className={`${message.tone === 'error' ? p.error : p.note} ${p.inset}`}
      role={message.tone === 'error' ? 'alert' : 'status'} data-plain-message="">
      {message.text}
    </div>
  )
}

/** The rows. `picks`: a press makes a note (the New note window); otherwise it shows the template (the manager).
 *  `manage` adds the "…": Use, Rename, Share, Delete. `say(message)` is the group's live line; `onDeleted(template)`
 *  runs after a delete went through. */
function PlainRows({ templates, manage = false, picks = true, icon = null, onPick, onPreview, busy = false, say, onDeleted }) {
  const [renaming, setRenaming] = useState(null) // { id, draft }
  const [confirmDelete, setConfirmDelete] = useState(null) // id
  const [working, setWorking] = useState(false)
  const [sharing, setSharing] = useState(null) // the template being shared to the library
  const galleryOn = templateGalleryEnabled()
  const { prefs, setPref } = usePreferences()
  const dailyId = prefs?.[DAILY_TEMPLATE_PREF] || ''
  // Final fix M2: Rename's Save or Cancel takes its form (and the focused field or button) away; focus goes back to
  // that row's "…" once it is drawn again, never to <body>. The delete question's "Keep it" does the same.
  const listRef = useRef(null)
  const backTo = useRef(null)
  useEffect(() => {
    const id = backTo.current
    if (!id) return
    const row = [...(listRef.current?.querySelectorAll('[data-plain-template]') || [])].find((x) => x.dataset.plainTemplate === id)
    const b = row?.querySelector('[data-options]')
    if (b) { backTo.current = null; b.focus() }
  })

  const submitRename = async (e) => {
    e.preventDefault()
    if (!renaming || working) return
    setWorking(true)
    say(null)
    try {
      const t = await renameMemberTemplate(renaming.id, renaming.draft)
      backTo.current = renaming.id
      setRenaming(null)
      say({ tone: 'ok', text: `Renamed to “${t.name}”.` })
    } catch (err) {
      say({ tone: 'error', text: libraryError(err, "Couldn't rename that template. It kept its old name.") })
    } finally {
      setWorking(false)
    }
  }

  const doDelete = async (t) => {
    if (working) return
    // The member this delete is for, taken BEFORE the round trip: the daily-preference write below runs after the
    // await, and carrying the op makes a member switch during the delete drop it rather than clear the NEXT
    // member's daily template (usePreferences.asyncBoundaries).
    const op = beginPrefsOp()
    setWorking(true)
    say(null)
    try {
      await deleteMemberTemplate(t.id)
      setConfirmDelete(null)
      // Fix round 1 (2a): the daily preference named this template: clear it, so the control and the picker's line
      // agree with what the next daily note does (it starts blank).
      if (dailyId && dailyId === t.id) setPref(DAILY_TEMPLATE_PREF, '', op)
      say({ tone: 'ok', text: `Deleted “${t.name}”. Notes made from it are unchanged.` })
      onDeleted?.(t)
    } catch {
      say({ tone: 'error', text: `Couldn't delete “${t.name}”. It is still here.` })
    } finally {
      setWorking(false)
    }
  }

  const rename = (t) => { setConfirmDelete(null); setRenaming({ id: t.id, draft: t.name }) }
  const row = (t) => {
    if (renaming?.id === t.id) {
      return (
        <form className={p.renameRow} onSubmit={submitRename}>
          <input
            className={p.input}
            value={renaming.draft}
            onChange={(e) => setRenaming({ id: t.id, draft: e.target.value })}
            aria-label={`New name for ${t.name}`}
            maxLength={80}
            autoFocus
          />
          <button type="submit" className={`${p.btn} ${p.main}`} disabled={working}>Save</button>
          <button type="button" className={p.btn} onClick={() => { backTo.current = t.id; setRenaming(null) }}>Cancel</button>
        </form>
      )
    }
    const show = () => previewPlain(t, onPreview, onPick)
    const other = t.title && t.title !== t.name ? t.title : null
    return (
      <PickerRow icon={icon} name={t.name} disabled={busy || working}
        hint={picks ? other : [dailyId === t.id && 'Daily notes start from it', other].filter(Boolean).join(' · ') || null}
        {...(picks ? { onClick: () => onPick(t) } : { onClick: show, label: `Show ${t.name}`, 'data-template-card': undefined })}
        side={(
          <>
            {picks && <RowSide onClick={show} aria-label={`Preview ${t.name}`}>Preview</RowSide>}
            {manage && (
              <MoreMenu name={t.name} disabled={busy || working} items={[
                !picks && onPick && { key: 'use', label: 'Use', run: () => onPick(t) },
                { key: 'rename', label: 'Rename', run: () => rename(t) },
                galleryOn && { key: 'share', label: 'Share to the Template library', run: () => setSharing(t) },
                { key: 'delete', label: 'Delete', className: p.bad, run: () => { setRenaming(null); setConfirmDelete(t.id) } },
              ]} />
            )}
          </>
        )} />
    )
  }

  return (
    <div ref={listRef}>
      {templates.map((t) => (
        <div key={t.id} data-plain-template={t.id}>
          {row(t)}
          {confirmDelete === t.id && (
            <div className={`${p.actions} ${p.inset}`} role="group" aria-label={`Delete ${t.name}?`}>
              <span className={p.note}>
                {`Delete “${t.name}”? This can't be undone.${dailyId === t.id ? ` ${PLAIN_COPY.dailyDelete}` : ''}`}
              </span>
              <button type="button" className={`${p.btn} ${p.danger}`} onClick={() => doDelete(t)} disabled={working}>
                Delete
              </button>
              <button type="button" className={p.btn} autoFocus onClick={() => { backTo.current = t.id; setConfirmDelete(null) }}>
                Keep it
              </button>
            </div>
          )}
        </div>
      ))}
      {sharing && (
        <Window open onClose={() => setSharing(null)} title={`Share “${sharing.name}”`} maxWidth={480}>
          <Suspense fallback={<p className={p.note} role="status">Loading the share form…</p>}>
            <GalleryPublishForm template={sharing} onDone={(text) => { setSharing(null); say({ tone: 'ok', text }) }} />
          </Suspense>
        </Window>
      )}
    </div>
  )
}

/** "Daily notes start from": which plain template makes each new daily note (a preference; wave 6 item 4). A template
 *  deleted since needs no guard: the control shows its first option ("A blank page") for a value it does not have, and
 *  Today itself says the template is gone (the server's `templateMissing`). Plain templates only: the server reads the
 *  id from `j2_note_templates` (note_daily.py) and falls back silently for anything else. `boxRef`: the line. */
export function DailyTemplateSelect({ templates, boxRef = null }) {
  const { prefs, setPref } = usePreferences()
  return (
    <div className={p.setting} ref={boxRef} data-daily-template="">
      <span className={p.settingName}>Daily notes start from</span>
      <ChoiceMenu value={prefs?.[DAILY_TEMPLATE_PREF] || ''} ariaLabel="Daily notes start from"
        onChange={(id) => writeDaily(setPref, id)}
        options={[{ value: '', label: PLAIN_COPY.none }, ...templates.map((t) => ({ value: t.id, label: t.name }))]} />
    </div>
  )
}

/** The template manager's plain templates: the last rows of its one list ("Your templates"), then the daily control.
 *  `onUse(template)` makes a note from one (absent: no Use). `headRef`: that list's heading, where focus goes when a
 *  delete takes a row away. `empty`: what to say with none (the manager says nothing here while it lists others).
 *  `focusAsk` `{target: 'plain' | 'daily' | null, n}`: a door asked to land here; once the list has settled, focus moves
 *  to the daily control ('daily', when there is one), else to the first plain template, else to the heading, scrolled
 *  into view, once per `n` (`onLanded()` then, so the manager stops asking). The group reads its own list, so it never
 *  waits on another one (fix round 1, 2c). */
export function PlainTemplatesManage({ onUse = null, busy = false, focusAsk = null, onLanded = null, headRef = null, empty = PLAIN_COPY.empty }) {
  const { templates, error, isLoading, refresh } = useMemberTemplates()
  const [preview, setPreview] = useState(null)
  const [message, setMessage] = useState(null)
  const boxRef = useRef(null)
  const dailyRef = useRef(null)
  const landed = useRef(null)
  const target = focusAsk?.target === 'plain' || focusAsk?.target === 'daily' ? focusAsk.target : null
  useEffect(() => {
    if (!target || isLoading || landed.current === focusAsk.n) return
    landed.current = focusAsk.n
    const el = (target === 'daily' && dailyRef.current?.querySelector('button'))
      || boxRef.current?.querySelector('[data-plain-template] button') || headRef?.current
    el?.scrollIntoView?.({ block: 'center' })
    el?.focus()
    onLanded?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, isLoading, focusAsk?.n])
  // Fix round 1 (2b), final fix M2: a delete takes its row, and the confirm that held focus, away.
  const afterDelete = () => { headRef?.current?.focus() }
  return (
    <div ref={boxRef} role="group" aria-label={PLAIN_COPY.title} data-plain-templates="">
      <PlainMessage message={message} />
      {error ? (
        <LoadFailed what="your plain templates" error={error} onRetry={refresh} />
      ) : isLoading ? (
        <p className={`${p.note} ${p.inset}`} role="status">Loading your plain templates…</p>
      ) : templates.length === 0 ? (
        empty && <p className={`${p.note} ${p.inset}`} data-testid="plain-templates-empty">{empty}</p>
      ) : (
        <>
          <PlainRows templates={templates} manage picks={false} icon="document" onPick={onUse} onPreview={setPreview} busy={busy}
            say={setMessage} onDeleted={afterDelete} />
          <DailyTemplateSelect templates={templates} boxRef={dailyRef} />
        </>
      )}
      <TemplatePreview
        open={Boolean(preview)}
        onClose={() => setPreview(null)}
        title={preview?.label}
        subtitle={preview?.subtitle}
        body={preview?.body}
        onUse={preview?.onUse}
        showUse={Boolean(onUse)}
        busy={busy}
        loading={Boolean(preview?.loading)}
        loadError={preview?.loadError || null}
      />
    </div>
  )
}

// `onMatches(n)`: how many of the member's templates this shows for the picker's search (null while the list is
// loading), derived from the list, never from the rows drawn.
export default function MemberTemplates({ onPick, busy = false, query = '', onPreview = () => {}, onMatches, onManage = null }) {
  const { templates, error, isLoading, refresh } = useMemberTemplates()
  const [message, setMessage] = useState(null)
  const headRef = useRef(null)
  const q = query.trim().toLowerCase()
  const visible = q ? templates.filter((t) => t.name.toLowerCase().includes(q)) : templates
  const matchCount = isLoading ? null : visible.length
  useEffect(() => { onMatches?.(matchCount) }, [matchCount, onMatches])
  useEffect(() => () => { onMatches?.(0) }, [onMatches])
  const canManage = typeof onManage === 'function'
  // A search the member's own templates have no answer to leaves the group out: the window says when nothing matches.
  if (q && !error && !visible.length) return null

  return (
    <section className={p.group} aria-labelledby="member-templates-label">
      <div className={p.groupHead}>
        <h3 id="member-templates-label" className={p.label} ref={headRef} tabIndex={-1}>Your templates</h3>
        {canManage && templates.length > 0 && !q && (
          <button type="button" className={`${p.btn} ${p.ghost}`} onClick={() => onManage('plain')}
            aria-label="Manage your plain templates">
            Manage
          </button>
        )}
      </div>
      <PlainMessage message={message} />
      {error ? (
        <LoadFailed what="your templates" error={error} onRetry={refresh} />
      ) : isLoading ? (
        <p className={`${p.note} ${p.inset}`} role="status">Loading your templates…</p>
      ) : templates.length === 0 ? (
        <p className={`${p.note} ${p.inset}`}>Save any note as a template from its options, and it appears here.</p>
      ) : (
        <>
          <PlainRows templates={visible} manage={!canManage} onPick={onPick} onPreview={onPreview} busy={busy}
            say={setMessage} onDeleted={() => { if (templates.length <= 1) headRef.current?.focus() }} />
          {!canManage && !q && <DailyTemplateSelect templates={templates} />}
        </>
      )}
    </section>
  )
}
