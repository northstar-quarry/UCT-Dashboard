/**
 * The owner's "What's new" editor, the last card of the Support inbox (Release 6 spec B8): the week's plain lines
 * under New, Improved and Fixed, what members will see of them, and the publish step.
 *
 * A week is a draft until he publishes it. Lines can be added, edited, moved to another group, marked as coming from
 * a member's report, and deleted; a line a coding session drafted carries a tag and its private note, which members
 * never see. "What members will see" draws the week with the SAME component the Help menu's list uses
 * (components/help/WhatsNewWeek.jsx), so the preview is what members get.
 *
 * Nothing here publishes or posts by itself. "Publish this week" asks first, in place, and the Discord box is never
 * ticked when the editor opens, when the week changes or after a publish (ruling R6-1): a post to the #TSDR room
 * happens only when he ticks the box and then presses Publish on the question that names it, or presses "Try the
 * Discord post again" after a post that failed or that Discord did not answer.
 *
 * A publish sends only what he read: the question counts the list on screen, and the call carries the stamp the
 * server gave with that list. When the week changed since (a session drafted a line), the server answers 409 and
 * publishes nothing; the editor shows its sentence, closes the question and reads the week again.
 *
 * A line in a published week is deleted only after a question in place ("Delete this line? Members stop seeing it
 * at once."); in a draft week it is deleted at once.
 *
 * It mounts with no props and reads its own data (GET /api/auth/admin/whats-new), so the inbox only places it.
 * Buttons are aria-disabled (never natively disabled) while a call is out, so focus stays where it is. A refusal
 * shows the server's own sentence. When the address ends in #whats-new-editor (the Friday digest's link) the card
 * scrolls itself into view.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import useSWR from 'swr'
import UIcon from '../ui/UIcon'
import Checkbox from '../ui/Checkbox'
import Input from '../ui/Input'
import Select from '../ui/Select'
import Textarea from '../ui/Textarea'
import WhatsNewWeek from '../help/WhatsNewWeek'
import { FAILED_LINE, RETRY_LABEL, groupsFromEntries, weekHeading } from '../help/whatsNewCopy'
import {
  ADD, ADD_COUNT_FROM, ADD_PLACEHOLDER, CALL_FAILED, CANCEL, CREDIT_LABEL, DELETE_ASK, DELETE_NAME, DELETE_YES, DISCORD_NOT_SET, DISCORD_TICK, EDIT,
  EDIT_BOX_NAME, GROUPS, GROUP_LABEL, HIDE, INTRO, IS_PUBLISHED, LINE_MAX, NO_LINES, PREVIEW_TITLE, PUBLISH, PUBLISH_YES,
  RETRY_DISCORD, SAID, SAVE, SESSION_TAG, TITLE, UNPUBLISH, UNPUBLISH_ASK, WEEK_LABEL, addName, counter, editorWeeks, lineCount,
  linesOf, movedLine, openingWeek, postedLine, publishAsk, publishedLine, weekOption, withEntry,
} from './whatsNewEditorCopy'
import s from './WhatsNewEditor.module.css'
import { failureDetail } from '../../lib/responseBody'

export const WHATS_NEW_ADMIN_URL = '/api/auth/admin/whats-new'
export const CARD_ID = 'whats-new-editor'
// The refusals that carry a sentence for the owner (spec D4): a line the rules refuse, a week that is full, a line or
// a week that is gone, "Nothing to publish", "Already posted in Discord", "The smoke account cannot publish", and
// "This week changed since you last read it. Read it again, then publish." (409 on a publish).
const SAYS_WHY = [400, 403, 404, 409]
const GROUP_OPTIONS = GROUPS.map((g) => ({ value: g.key, label: g.label }))
// What the server says about a Discord post that is not there for sure: Discord refused it, or gave no answer.
const NOT_POSTED = ['failed', 'unknown']

async function read(url) {
  const r = await fetch(url, { credentials: 'same-origin' })
  if (!r.ok) throw new Error(String(r.status))
  return r.json()
}

/** One call. A refusal throws with its `status`, and with its `sentence` when it carries one. */
async function call(url, method, body) {
  const r = await fetch(url, {
    method,
    credentials: 'same-origin',
    ...(body === undefined ? null : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  if (r.ok) return r.json().catch(() => ({}))
  const refused = new Error(String(r.status))
  refused.status = r.status
  if (SAYS_WHY.includes(r.status)) {
    const said = await failureDetail(r)
    if (said && said.trim()) refused.sentence = said.trim()
  }
  throw refused
}

const isCredited = (entry) => entry.credit === true || entry.credit === 1

/** One line: its text, where it came from, and its controls; or, while it is being edited, the box. `confirming`
 *  shows the question a delete in a published week asks first, in place under the line. */
function Line({
  entry, editing, draft, busy, confirming, onDraft, onEdit, onSave, onCancel, onCredit, onMove, onDelete, onConfirmDelete, onCancelDelete,
}) {
  const id = useId()
  const textId = `${id}-text`
  const grpId = `${id}-grp`
  const askId = `${id}-ask`
  const off = busy ? 'true' : undefined
  if (editing) {
    const onKey = (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onSave() }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel() }
    }
    return (
      <li className={s.line} data-wn-entry={entry.id} data-wn-editing="">
        <Textarea className={s.box} rows={2} maxLength={LINE_MAX} value={draft} aria-label={EDIT_BOX_NAME} data-wn-part="box"
          onChange={(e) => onDraft(e.target.value)} onKeyDown={onKey} />
        <div className={s.under}>
          <span className={s.count} data-wn-count="">{counter(draft.length)}</span>
          <div className={s.buttons}>
            <button type="button" className={s.btnPrimary} aria-disabled={busy || !draft.trim() ? 'true' : undefined} onClick={onSave}>{SAVE}</button>
            <button type="button" className={s.quiet} aria-disabled={off} onClick={onCancel}>{CANCEL}</button>
          </div>
        </div>
      </li>
    )
  }
  const note = typeof entry.ref === 'string' ? entry.ref.trim() : ''
  const fromSession = entry.source === 'session'
  return (
    <li className={s.line} data-wn-entry={entry.id}>
      <div className={s.lineMain}>
        <p id={textId} className={s.lineText}>{entry.line}</p>
        {(fromSession || note) && (
          <p className={s.tags}>
            {fromSession && <span className={s.tag} data-wn-session="">{SESSION_TAG}</span>}
            {note && <span className={s.note} data-wn-note="">{note}</span>}
          </p>
        )}
      </div>
      <div className={s.controls}>
        <label className={s.check}>
          <Checkbox className={s.checkBox} checked={isCredited(entry)} aria-describedby={textId} data-wn-part="credit"
            onChange={(e) => onCredit(e.target.checked)} />
          <span>{CREDIT_LABEL}</span>
        </label>
        <span className={s.pick}>
          <label htmlFor={grpId} className={s.pickLabel}>{GROUP_LABEL}</label>
          <Select id={grpId} className={s.select} value={entry.grp} options={GROUP_OPTIONS} aria-describedby={textId} data-wn-part="grp"
            onChange={(e) => onMove(e.target.value)} />
        </span>
        <button type="button" className={s.btn} aria-describedby={textId} aria-disabled={off} data-wn-part="edit" onClick={onEdit}>{EDIT}</button>
        <button type="button" className={s.iconBtn} aria-label={DELETE_NAME} aria-describedby={textId} aria-disabled={off}
          data-wn-part="delete" onClick={onDelete}><UIcon name="trash" size={14} gold={false} /></button>
      </div>
      {confirming && (
        <div className={s.ask} role="group" aria-labelledby={askId}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancelDelete() } }}>
          <p id={askId} className={s.question} tabIndex={-1} data-wn-part="delete-ask" data-wn-delete-ask="">{DELETE_ASK}</p>
          <div className={s.buttons}>
            <button type="button" className={s.btnBad} aria-describedby={textId} aria-disabled={off} onClick={onConfirmDelete}>{DELETE_YES}</button>
            <button type="button" className={s.quiet} aria-disabled={off} onClick={onCancelDelete}>{CANCEL}</button>
          </div>
        </div>
      )}
    </li>
  )
}

/** The digest's link: scroll the card in when the address ends in its id. */
function scrollIfAsked(card) {
  if (typeof window === 'undefined' || window.location.hash !== `#${CARD_ID}`) return
  card?.scrollIntoView?.({ block: 'start' })
}

export default function WhatsNewEditor() {
  const { data, error, isValidating, mutate } = useSWR(WHATS_NEW_ADMIN_URL, read, {
    refreshInterval: 0, revalidateOnReconnect: false, shouldRetryOnError: false,
  })
  const loaded = data !== undefined
  const failed = !loaded && Boolean(error) && !isValidating
  const weeks = useMemo(() => editorWeeks(data), [data])
  const [picked, setPicked] = useState('')              // '' is the week the editor opened on
  // Settled once, from the first answer (whatsNewEditorCopy.js openingWeek): a publish must not move the list he is on.
  const [opening, setOpening] = useState('')
  const openKey = opening || openingWeek(weeks)?.week || ''
  if (!opening && openKey) setOpening(openKey)
  const week = weeks.find((w) => w.week === (picked || openKey)) || weeks[0] || null
  const weekKey = week?.week || ''
  const published = week?.status === 'published'
  const count = lineCount(week)
  const discordReady = data?.discord_ready === true
  const posted = postedLine(week?.discord_at)
  const preview = groupsFromEntries(week?.entries)

  const [tick, setTick] = useState(false)               // "Also post it in Discord": never on by itself (ruling R6-1)
  const [asking, setAsking] = useState('')              // '' | 'publish' | 'unpublish': the question shown in place
  const [editing, setEditing] = useState('')            // the id of the line whose box is open
  const [draft, setDraft] = useState('')
  const [adds, setAdds] = useState({ new: '', improved: '', fixed: '' })
  const [deleting, setDeleting] = useState('')          // the id of the line, in a published week, whose delete is being asked
  const [discordFailed, setDiscordFailed] = useState('')   // the week whose Discord post was tried and not taken, or not answered
  const [busy, setBusy] = useState(false)               // a call is out
  const [said, setSaid] = useState({ where: '', text: '', bad: false })
  const busyRef = useRef(false)
  const dataRef = useRef(data)
  useEffect(() => { dataRef.current = data }, [data])
  const cardRef = useRef(null)
  const aliveRef = useRef(true)
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false } }, [])
  const id = useId()
  const titleId = `${id}-title`
  const weekId = `${id}-week`
  const askId = `${id}-ask`
  const notSetId = `${id}-not-set`
  const previewId = `${id}-preview`

  // Where focus goes once the page has caught up with a tap: a function that finds the control, run after the render
  // that shows it (a button that was pressed has often changed or gone by then).
  const focusNext = useRef(null)
  useEffect(() => {
    const find = focusNext.current
    if (!find || busy) return
    focusNext.current = null
    find()?.focus?.({ preventScroll: true })
  })
  const inCard = (selector) => cardRef.current?.querySelector(selector) || null
  const inLine = (entryId, part) => {
    const li = Array.from(cardRef.current?.querySelectorAll('[data-wn-entry]') || []).find((el) => el.dataset.wnEntry === entryId)
    return li?.querySelector(`[data-wn-part="${part}"]`) || null
  }

  // The digest's link ends in #whats-new-editor. The card is not in the page when the address is first read, so the
  // browser cannot jump to it: it scrolls itself in, when it mounts and again when its lines are first on screen.
  useEffect(() => {
    const go = () => scrollIfAsked(cardRef.current)
    go()
    window.addEventListener('hashchange', go)
    return () => window.removeEventListener('hashchange', go)
  }, [])
  const firstLines = useRef(false)
  useEffect(() => {
    if (!loaded || firstLines.current) return
    firstLines.current = true
    scrollIfAsked(cardRef.current)
  }, [loaded])

  /** One tap that talks to the server. `say` is what the status line says after it worked (a string, or a function of
   *  the answer); `then` runs with the answer before the reload; `next` gives the list as it now stands, shown at once;
   *  `onRefused` runs with the refusal (its `status`) after its sentence is shown, before the reload. */
  async function run(where, doCall, { say = '', then, next, focus, onRefused } = {}) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setSaid({ where, text: '', bad: false })
    let answer
    let worked = false
    try { answer = await doCall(); worked = true } catch (refused) {
      if (aliveRef.current) {
        setSaid({ where, text: refused?.sentence || CALL_FAILED, bad: true })
        onRefused?.(refused)
      }
    }
    if (aliveRef.current) {
      if (worked) {
        setSaid({ where, text: typeof say === 'function' ? say(answer) : say, bad: false })
        then?.(answer)
        if (focus) focusNext.current = focus
      }
      // Read again either way: after a refusal the page may be behind the server (a line somebody else removed).
      // With `next` the change shows at once. The read is waited for either way: when the card is no longer busy,
      // the list on screen and its stamp are one read of the server, so a publish never hands back a stamp that
      // is behind the list he is looking at.
      try {
        if (worked && next) await mutate(next(answer), { revalidate: false })
        await mutate()
      } catch { /* the lines on screen stay */ }
    }
    busyRef.current = false
    if (aliveRef.current) setBusy(false)
  }
  const entriesUrl = `${WHATS_NEW_ADMIN_URL}/entries`
  const entryUrl = (entryId) => `${entriesUrl}/${encodeURIComponent(entryId)}`
  const weekUrl = (action) => `${WHATS_NEW_ADMIN_URL}/weeks/${encodeURIComponent(weekKey)}/${action}`
  const shown = (answer) => withEntry(dataRef.current, answer)

  // ── the lines ──
  function add(key) {
    const line = adds[key].trim()
    if (!line || !weekKey) return
    run('lines', () => call(entriesUrl, 'POST', { week: weekKey, grp: key, line, credit: false }), {
      say: SAID.added, then: () => setAdds((a) => ({ ...a, [key]: '' })),
    })
  }
  const openEdit = (entry) => {
    if (busyRef.current) return
    setSaid({ where: 'lines', text: '', bad: false })
    setDeleting('')
    setEditing(entry.id)
    setDraft(entry.line)
    focusNext.current = () => {
      const box = inLine(entry.id, 'box')
      box?.setSelectionRange?.(box.value.length, box.value.length)
      return box
    }
  }
  const closeEdit = (entryId) => {
    if (busyRef.current) return
    setEditing('')
    focusNext.current = () => inLine(entryId, 'edit')
  }
  function save(entry) {
    const line = draft.trim()
    if (!line) return
    if (line === entry.line) { closeEdit(entry.id); return }
    run('lines', () => call(entryUrl(entry.id), 'PATCH', { line }), {
      say: SAID.saved, next: shown, then: () => setEditing(''), focus: () => inLine(entry.id, 'edit'),
    })
  }
  const credit = (entry, on) => run('lines', () => call(entryUrl(entry.id), 'PATCH', { credit: on }), { next: shown })
  function move(entry, key) {
    if (key === entry.grp) return
    run('lines', () => call(entryUrl(entry.id), 'PATCH', { grp: key }), {
      say: movedLine(key), next: shown, focus: () => inLine(entry.id, 'grp'),
    })
  }
  const remove = (entry) => run('lines', () => call(entryUrl(entry.id), 'DELETE'), {
    say: SAID.deleted, then: () => setDeleting(''), focus: () => inCard(`[data-wn-add="${entry.grp}"]`),
  })
  // In a published week a delete shows to members at once, so it asks first, in place (a draft week deletes at once).
  const askDelete = (entry) => {
    if (busyRef.current) return
    setSaid({ where: 'lines', text: '', bad: false })
    setDeleting(entry.id)
    // Focus goes to the question, not to the button that says yes: a held Enter must not answer it.
    focusNext.current = () => inLine(entry.id, 'delete-ask')
  }
  const cancelDelete = (entry) => {
    if (busyRef.current) return
    setDeleting('')
    focusNext.current = () => inLine(entry.id, 'delete')
  }

  // ── the week, and publishing it ──
  const chooseWeek = (key) => {
    setPicked(key)
    setTick(false)
    setAsking('')
    setEditing('')
    setDeleting('')
    setSaid({ where: '', text: '', bad: false })
  }
  const ask = (what) => {
    if (busyRef.current) return
    setSaid({ where: 'publish', text: '', bad: false })
    setDeleting('')                                     // one question at a time
    setAsking(what)
    // Focus goes to the question, not to the button that says yes: a held Enter must not answer it.
    focusNext.current = () => inCard('[data-wn-ask]')
  }
  const cancelAsk = () => {
    if (busyRef.current) return
    const back = asking === 'unpublish' ? '[data-wn-unpublish]' : '[data-wn-publish-button]'
    setAsking('')
    focusNext.current = () => inCard(back)
  }
  // The Discord post rides along only when the box is ticked, the server can post, and the week is not there yet.
  const withDiscord = tick && discordReady && !week?.discord_at
  // The stamp is the one the server gave with the list on screen, so the server publishes only what he read: the
  // question above the button counted that same list.
  const publish = () => run('publish', () => call(weekUrl('publish'), 'POST', { discord: withDiscord, stamp: week?.stamp || '' }), {
    say: (answer) => publishedLine(answer?.discord),
    // "failed" and "unknown" both leave the week without its post, so both keep the way to try again.
    then: (answer) => { setAsking(''); setTick(false); setDiscordFailed(NOT_POSTED.includes(answer?.discord) ? weekKey : '') },
    focus: () => inCard('[data-wn-publish]'),
    // 409: the week changed since he read it, and nothing went out. The question was about the old list, so it
    // closes; the week is read again (run does that) and he starts over from what is really there.
    onRefused: (refused) => {
      if (refused?.status !== 409) return
      setAsking('')
      focusNext.current = () => inCard('[data-wn-publish]')
    },
  })
  const retryDiscord = () => run('publish', () => call(weekUrl('discord'), 'POST'), {
    say: (answer) => (answer?.discord === 'not_set_up' ? DISCORD_NOT_SET
      : publishedLine(answer?.discord === 'posted' || answer?.discord === 'unknown' ? answer.discord : 'failed')),
    then: (answer) => { if (answer?.discord === 'posted') setDiscordFailed('') },
    focus: () => inCard('[data-wn-publish]'),
  })
  const unpublish = () => run('publish', () => call(weekUrl('unpublish'), 'POST'), {
    say: SAID.hidden,
    then: () => { setAsking(''); setTick(false); setDiscordFailed('') },
    focus: () => inCard('[data-wn-publish]'),
  })

  const off = busy ? 'true' : undefined
  const saidAt = (where) => (said.where === where ? said : { text: '', bad: false })
  const linesSaid = saidAt('lines')
  const publishSaid = saidAt('publish')
  const question = asking === 'publish' ? publishAsk(count, withDiscord) : asking === 'unpublish' ? UNPUBLISH_ASK : ''

  return (
    <section id={CARD_ID} ref={cardRef} className={s.card} aria-labelledby={titleId} aria-busy={busy || undefined}
      data-whats-new-editor={week ? week.status : ''}>
      <div className={s.cardHead}>
        <h2 id={titleId} className={s.cardTitle}>{TITLE}</h2>
        {week && (
          <span className={s.weekPick}>
            <label htmlFor={weekId} className={s.pickLabel}>{WEEK_LABEL}</label>
            <Select id={weekId} className={s.select} value={weekKey} data-wn-week=""
              options={weeks.map((w) => ({ value: w.week, label: weekOption(w) }))} onChange={(e) => chooseWeek(e.target.value)} />
          </span>
        )}
      </div>
      <p className={s.lede}>{INTRO}</p>

      {failed ? (
        <div className={s.failed} role="alert">
          <span>{FAILED_LINE}</span>
          <button type="button" className={s.btn} onClick={() => mutate()}>{RETRY_LABEL}</button>
        </div>
      ) : !week ? (
        <div className={s.wait} aria-busy={!loaded ? 'true' : undefined}>
          {!loaded && <span aria-hidden="true" data-wn-wait=""><span className={s.bar} /><span className={s.bar} /><span className={s.bar} /></span>}
        </div>
      ) : (
        <>
          {count === 0 && <p className={s.empty}>{NO_LINES}</p>}
          <div className={s.groups}>
            {GROUPS.map((g) => {
              const lines = linesOf(week, g.key)
              const text = adds[g.key]
              const headId = `${id}-g-${g.key}`
              return (
                <section key={g.key} className={s.group} aria-labelledby={headId} data-wn-group={g.key}>
                  <h3 id={headId} className={s.groupTitle}>{g.label}</h3>
                  {lines.length > 0 && (
                    <ul className={s.lines}>
                      {lines.map((entry) => (
                        <Line key={entry.id} entry={entry} editing={editing === entry.id} draft={draft} busy={busy}
                          onDraft={setDraft} onEdit={() => openEdit(entry)} onSave={() => save(entry)} onCancel={() => closeEdit(entry.id)}
                          confirming={published && deleting === entry.id}
                          onCredit={(on) => credit(entry, on)} onMove={(key) => move(entry, key)}
                          onDelete={() => (published ? askDelete(entry) : remove(entry))}
                          onConfirmDelete={() => remove(entry)} onCancelDelete={() => cancelDelete(entry)} />
                      ))}
                    </ul>
                  )}
                  <form className={s.add} onSubmit={(e) => { e.preventDefault(); add(g.key) }}>
                    <Input className={s.addBox} value={text} maxLength={LINE_MAX} placeholder={ADD_PLACEHOLDER} aria-label={addName(g.key)}
                      autoComplete="off" data-wn-add={g.key} onChange={(e) => setAdds((a) => ({ ...a, [g.key]: e.target.value }))} />
                    {text.length >= ADD_COUNT_FROM && <span className={s.count}>{counter(text.length)}</span>}
                    <button type="submit" className={s.btn} aria-disabled={busy || !text.trim() ? 'true' : undefined}>{ADD}</button>
                  </form>
                </section>
              )
            })}
          </div>
          {/* Always in the page, so a screen reader hears each result as it lands. */}
          <p role="status" className={`${s.said} ${linesSaid.bad ? s.saidBad : ''}`} data-wn-said="lines">{linesSaid.text}</p>

          {preview.length > 0 && (
            <section className={s.previewBlock} aria-labelledby={previewId}>
              <h3 id={previewId} className={s.subTitle}>{PREVIEW_TITLE}</h3>
              <div className={s.preview} data-wn-preview="">
                <WhatsNewWeek label={weekHeading(week.week, week.label)} groups={preview} level={4} />
              </div>
            </section>
          )}

          {(published || count > 0) && (
            <div className={s.publish} tabIndex={-1} data-wn-publish={week.status}>
              {published && <p className={s.state}>{IS_PUBLISHED}</p>}
              {posted ? (
                <p className={s.small} data-wn-posted="">{posted}</p>
              ) : !published && (
                <>
                  <label className={s.check}>
                    <Checkbox className={s.checkBox} checked={tick && discordReady} disabled={!discordReady}
                      aria-describedby={discordReady ? undefined : notSetId} data-wn-discord=""
                      onChange={(e) => setTick(e.target.checked)} />
                    <span>{DISCORD_TICK}</span>
                  </label>
                  {!discordReady && <p id={notSetId} className={s.small}>{DISCORD_NOT_SET}</p>}
                </>
              )}
              {asking ? (
                <div className={s.ask} role="group" aria-labelledby={askId}>
                  <p id={askId} className={s.question} tabIndex={-1} data-wn-ask={asking}>{question}</p>
                  <div className={s.buttons}>
                    <button type="button" className={s.btnPrimary} aria-describedby={askId} aria-disabled={off}
                      onClick={asking === 'publish' ? publish : unpublish}>{asking === 'publish' ? PUBLISH_YES : HIDE}</button>
                    <button type="button" className={s.quiet} aria-disabled={off} onClick={cancelAsk}>{CANCEL}</button>
                  </div>
                </div>
              ) : (
                <div className={s.buttons}>
                  {published ? (
                    <>
                      {discordFailed === weekKey && !week.discord_at && (
                        <button type="button" className={s.btn} aria-disabled={off} onClick={retryDiscord}>{RETRY_DISCORD}</button>
                      )}
                      <button type="button" className={s.btn} aria-disabled={off} data-wn-unpublish="" onClick={() => ask('unpublish')}>{UNPUBLISH}</button>
                    </>
                  ) : (
                    <button type="button" className={s.btnPrimary} aria-disabled={off} data-wn-publish-button="" onClick={() => ask('publish')}>{PUBLISH}</button>
                  )}
                </div>
              )}
              <p role="status" className={`${s.said} ${publishSaid.bad ? s.saidBad : ''}`} data-wn-said="publish">{publishSaid.text}</p>
            </div>
          )}
        </>
      )}
    </section>
  )
}
