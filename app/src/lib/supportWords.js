// Words the Help panel, the Support page and the phone menu all say, in one place, so the same thing is never said
// two ways. A member reads "picture" everywhere (never "screenshot" in one place and "picture" in the next), one
// sentence about when to expect an answer, and one line when a send fails because they are signed out.

/** The standing promise, used until there are enough answered conversations to quote a real figure. */
export const STANDING_PROMISE = 'We reply within one business day'

/** What a member is told to expect, from the measured typical first reply (last 30 days). With fewer than five
 *  answered conversations the figure is not worth quoting, and the standing promise stands. No full stop: callers
 *  finish the sentence ("…, and email you when we do."). */
export function replyPromise(rt) {
  const m = rt?.median_minutes
  if (!rt || rt.sample < 5 || m == null) return STANDING_PROMISE
  if (m < 60) return 'We usually reply in under an hour'
  if (m < 24 * 60) { const h = Math.round(m / 60); return `We usually reply in about ${h} hour${h === 1 ? '' : 's'}` }
  const d = Math.round(m / 1440)
  return `We usually reply in about ${d} day${d === 1 ? '' : 's'}`
}

/** The promise as a sentence of its own: "We usually reply in about 3 hours." */
export const replyPromiseLine = (rt) => `${replyPromise(rt)}.`

/** Under Send and on the receipt: "We read every one. We usually reply in about 3 hours." */
export const promiseUnderSend = (rt) => `We read every one. ${replyPromise(rt)}.`

// ── pictures (one word for them) ───────────────────────────────────────────────────────────────────────────────
export const ADD_PICTURES = 'Add pictures'
export const ADD_PICTURES_NAME = 'Add pictures: choose, drop or paste images'
export const tooManyPictures = (max) => `Up to ${max} pictures.`
/** "One picture didn’t upload." / "2 pictures didn’t upload." (callers add what to do next) */
export const picturesNotUploaded = (n) => `${n === 1 ? 'One picture' : `${n} pictures`} didn’t upload.`
/** What is stored as the words of a message that is only pictures. */
export const PICTURE_ONLY_WORDS = '(picture attached)'

// ── the same line in both places ───────────────────────────────────────────────────────────────────────────────
export const MIGHT_ANSWER_TITLE = 'This might answer it'
export const WHAT_WE_SENT = 'What we sent'
export const NEW_REPORT = 'New report'
export const NEW_REPLY_SPOKEN = 'New reply from support'
export const NEW_REPLY_JUMP = 'New reply'

/** A send that failed because the session ended. The words stay in the box. */
export const SIGNED_OUT_SEND = 'You are signed out. Sign in again, then press Send. Your words are kept.'
export const isSignedOut = (status) => status === 401

/** A picture of a kind the server does not store, dropped or pasted where one can be attached. */
export const PICTURE_KIND_REFUSED = 'That kind of picture can’t be attached. Use a PNG, JPEG, WebP or GIF.'
