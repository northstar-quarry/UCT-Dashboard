// Beside one of the owner's replies in the conversation drawer: what happened to its email (2026-12-26).
//
// The reply box used to promise "They get an email" whether or not one went. The server now says, on each of his
// replies, what happened: `email` is 'sent', 'failed', 'pending' (the send is still on its way: the mail service is
// slow to answer, and nothing is known yet), 'quiet' (none was sent, because the member had been emailed a few
// minutes before) or nothing (an older server, a reply to a member with no address, one from before this).
// Nothing is drawn for nothing.
//
// "Send the email again" posts to that reply's own route and says how it went. It is his press: nothing here
// sends by itself. While a send is still on its way there is no button: a second send then is how a member gets
// the same email twice. A reply that has said "on its way" for minutes is another matter: the send it waited for is
// gone (the server restarted under it), nobody can tell whether the email went, and the button is back. The server
// still refuses the press if a send of it is in fact going.
import { useEffect, useRef, useState } from 'react'
import { parseServerTime } from '../../lib/serverTime'

export const EMAILED = 'Emailed'
export const EMAIL_FAILED = 'The email didn’t go.'
export const EMAIL_QUIET = 'No email was sent for this one.'
export const EMAIL_PENDING = 'The email is still on its way. This line says when it has gone.'
/** A reply still "on its way" this long after it was written: the send it waited for no longer exists. */
export const PENDING_IS_LOST_MS = 3 * 60 * 1000
export const EMAIL_UNKNOWN = 'We can’t tell whether the email went.'
export const EMAIL_AGAIN = 'Send the email again'
export const EMAIL_SENDING = 'Sending…'
/** After a press that did not work: other words, so the press is seen to have done something. */
export const EMAIL_STILL_FAILED = 'The email still didn’t go. Try again in a minute.'
/** After a press the server did not try (too many presses in a minute). */
export const EMAIL_WAIT = 'Too many tries just now. Wait a minute, then try again.'

const KNOWN = new Set(['sent', 'failed', 'pending', 'quiet'])
/** How long "still on its way" stands after a press when the conversation says nothing new about it. */
export const PENDING_STANDS_MS = 30000
const STILL_SENDING = 'email_still_sending'

/** `onChanged` runs after every press that got an answer, so the drawer reads the conversation again. */
export default function ReplyEmailLine({ ticketId, message, className, buttonClassName, badClassName, onChanged }) {
  // how his own press went ('' | 'sending' | 'sent' | 'pending' | 'failed' | 'wait'), and what the conversation said
  // about this reply's email when he pressed
  const [press, setPress] = useState({ how: '', said: undefined })
  const busyRef = useRef(false)
  const doneRef = useRef(null)
  const said = message?.email
  // "Still on its way" stands until the conversation says something new about this email, and no longer than half a
  // minute: after that the line is the conversation's own again.
  if (press.how === 'pending' && said !== press.said) setPress({ how: '', said })
  useEffect(() => {
    if (press.how !== 'pending') return undefined
    const t = setTimeout(() => setPress((now) => (now.how === 'pending' ? { how: '', said: now.said } : now)), PENDING_STANDS_MS)
    return () => clearTimeout(t)
  }, [press.how])
  const pressed = press.how
  const setPressed = (how) => setPress({ how, said })
  // The button a press removed held focus: it goes to the line that took its place, so it stays inside the drawer
  // (where Escape and Tab are handled) and never falls to the page behind.
  const buttonGone = pressed === 'sent' || pressed === 'pending'
  useEffect(() => { if (buttonGone) doneRef.current?.focus({ preventScroll: true }) }, [buttonGone])

  // A press that worked stands until the conversation is read again and says so itself. One whose send is still on
  // its way stands until the server knows how it ended.
  const written = parseServerTime(message?.created_at)
  const lost = said === 'pending' && written instanceof Date && !Number.isNaN(written.getTime())
    && Date.now() - written.getTime() > PENDING_IS_LOST_MS
  const status = pressed === 'sent' ? 'sent' : pressed === 'pending' ? 'pending'
    : lost ? 'unknown' : KNOWN.has(said) ? said : ''
  if (!status) return null

  async function sendAgain() {
    if (busyRef.current) return
    busyRef.current = true
    setPressed('sending')
    let went = 'failed'
    try {
      const r = await fetch(`/api/auth/admin/tickets/${ticketId}/messages/${message.id}/email`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      })
      const answer = await r.json().catch(() => ({}))
      if (r.ok) went = answer?.email === 'sent' ? 'sent' : answer?.email === 'pending' ? 'pending' : 'failed'
      else if (r.status === 409 && answer?.detail === STILL_SENDING) went = 'pending'
      else if (r.status === 429) went = 'wait'
    } catch { went = 'failed' }
    busyRef.current = false
    setPressed(went)
    onChanged?.()
  }

  if (status === 'sent') {
    return (
      <span ref={doneRef} tabIndex={-1} className={className} role={pressed === 'sent' ? 'status' : undefined}
        data-reply-email="sent">{EMAILED}</span>
    )
  }
  if (status === 'pending') {
    return <span ref={doneRef} tabIndex={-1} className={className} role="status" data-reply-email="pending">{EMAIL_PENDING}</span>
  }
  const stillFailed = pressed === 'failed'
  const words = pressed === 'wait' ? EMAIL_WAIT : stillFailed ? EMAIL_STILL_FAILED
    : status === 'failed' ? EMAIL_FAILED : status === 'unknown' ? EMAIL_UNKNOWN : EMAIL_QUIET
  return (
    <span className={className} data-reply-email={status}>
      <span role="status" className={status === 'failed' || stillFailed ? badClassName : undefined}>{words}</span>
      <button type="button" className={buttonClassName} aria-disabled={pressed === 'sending' ? 'true' : undefined} onClick={sendAgain}>
        {pressed === 'sending' ? EMAIL_SENDING : EMAIL_AGAIN}
      </button>
    </span>
  )
}
