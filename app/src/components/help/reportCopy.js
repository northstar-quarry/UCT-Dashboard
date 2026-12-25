// Every word of the report panel (Release 2 spec B1 to B5), in one module. The Help menu, "Your reports" and the
// inbox read the same nouns and titles from here, so a kind is never called two things.
// Sentence case, plain words, typographic apostrophes (as Release 1 uses).

/** The three kinds a member can send from the panel, in the Help menu's order. */
export const REPORT_KINDS = Object.freeze(['problem', 'idea', 'question'])

/** Per kind: the panel's title, the question its text box asks (the box's own name: the dialog already has the
 *  title), the placeholder (that question first) and the noun a sent one is called by.
 *  `message` is what the Support page's form sends, and what every conversation older than the panel is. */
export const KIND_COPY = Object.freeze({
  problem: Object.freeze({ title: 'Report a problem', ask: 'What went wrong?', placeholder: 'What went wrong? A few words is enough.', noun: 'Report' }),
  idea: Object.freeze({ title: 'Share an idea', ask: 'What would make this better?', placeholder: 'What would make this better?', noun: 'Idea' }),
  question: Object.freeze({ title: 'Ask a question', ask: 'What do you want to know?', placeholder: 'What do you want to know?', noun: 'Question' }),
  message: Object.freeze({ title: '', ask: '', placeholder: '', noun: 'Message' }),
})

/** The copy for `kind`; an unknown or missing kind reads as a message (an old row). */
export const kindCopy = (kind) => KIND_COPY[kind] || KIND_COPY.message
/** A kind the panel can open as; anything else is a problem. */
export const panelKind = (kind) => (REPORT_KINDS.includes(kind) ? kind : 'problem')

/** "Report 1042", "Idea 1043", "Message 1007". Without a number, the noun alone. */
export function reportLabel(kind, no) {
  const { noun } = kindCopy(kind)
  const n = Number(no)
  return Number.isFinite(n) && n > 0 ? `${noun} ${n}` : noun
}

/** The receipt's heading: "Sent. Report 1042." */
export function receiptHeading(kind, no) {
  return `Sent. ${reportLabel(panelKind(kind), no)}.`
}

/** Under Send and under the receipt's heading. */
export const REPLY_PROMISE = 'We read every one and reply within one business day.'

export const SEND_LABEL = 'Send'
export const SENDING_LABEL = 'Sending…'
export const SEE_REPORTS_LABEL = 'See your reports'
export const DONE_LABEL = 'Done'
export const CLOSE_LABEL = 'Close'
/** The quiet card on the receipt: the word beside the member's own first words. */
export const SENT_WORD = 'Sent'
/** How much of the member's words the receipt shows back. */
export const RECEIPT_WORDS_MAX = 200
/** The member's words as the receipt shows them: the first 200 characters, and a mark when there were more. */
export function receiptWords(text) {
  const all = String(text ?? '').trim()
  const chars = Array.from(all)
  return chars.length > RECEIPT_WORDS_MAX ? `${chars.slice(0, RECEIPT_WORDS_MAX).join('').trimEnd()}…` : all
}

/** A send needs this many characters that are not spaces. Counted as the server counts them, by code point: an emoji
 *  is one character here and there (`.length` would call it two). */
export const MIN_CHARS = 3
export const enoughToSend = (text) => Array.from(String(text ?? '').replace(/\s/g, '')).length >= MIN_CHARS
/** Send pressed with less than that. */
export const TOO_SHORT = 'Write a few words first.'

/** Network, 5xx, anything the server gave no reason for. */
export const SEND_FAILED = 'It didn’t send. Your words are still here. Try again.'

/** Beside Send, wider than 1024 only. */
export const sendHint = (mac) => (mac ? 'Cmd Enter sends' : 'Ctrl Enter sends')
/** The Help menu's hint beside "Report a problem", wide only. */
export const shortcutHint = (mac) => (mac ? 'Cmd Shift U' : 'Ctrl Shift U')
export const isMacLike = (nav = typeof navigator !== 'undefined' ? navigator : null) =>
  /Mac|iPhone|iPad|iPod/i.test(String(nav?.userAgentData?.platform || nav?.platform || ''))

// ── the "What we send" fold (B5) ────────────────────────────────────────────────────────────────────
export const FOLD_TITLE = 'What we send'
export const NEVER_SENT_LEAD = 'Never sent:'
export const NEVER_SENT_REST = 'notes, amounts, watchlist names, passwords.'
export const NEVER_SENT = `${NEVER_SENT_LEAD} ${NEVER_SENT_REST}`

export const FOLD_LABELS = Object.freeze({
  page: 'Page',
  symbol: 'Symbol',
  timeframe: 'Timeframe',
  indicators: 'Indicators',
  board: 'Board',
  screen: 'Screen',
  build: 'App version',
  browser: 'Browser',
  account: 'Account',
  trail: 'Recent pages',
  failed: 'Failed requests',
  crash: 'Error screen',
})
/** The server reads these two from the request itself (api/services/report_context.py server_context). */
export const BROWSER_VALUE = 'Name and version'
export const ACCOUNT_VALUE = 'Your plan, and whether you use the web or the app'
/** After the page names: each recent page goes with the time it was opened. */
export const WITH_TIMES = 'with times'
export const NO_ERRORS = 'None'
/** "2, with their addresses": how many requests failed, and that each one's address goes too. */
export const failedWords = (n) => (n > 0 ? `${n}, with ${n === 1 ? 'its address' : 'their addresses'}` : NO_ERRORS)
/** Under it: the server adds its own count (the last 24 hours: report_context.py server_context). */
export const ERRORS_NOTE = 'and how many errors we logged for you in the last 24 hours'
export const CRASH_VALUE = 'Yes'

// ── the error screen's door (B7e) ───────────────────────────────────────────────────────────────────
export const REPORT_THIS_LABEL = 'Report this'
/** When the panel's own code cannot load: a plain link to the Support page's form. */
export const REPORT_FALLBACK_LABEL = 'Report this on the Support page'
export const REPORT_FALLBACK_HREF = '/support?view=new'
/** Where "See your reports" goes. */
export const REPORTS_HREF = '/support'
