// Every word of the report panel (Release 2 spec B1 to B5), in one module. The Help menu, "Your reports" and the
// inbox read the same nouns and titles from here, so a kind is never called two things.
// Sentence case, plain words, typographic apostrophes (as Release 1 uses).
// The words of a reported bar (Release 4) have their own home, lib/barWords.js: the chart's menu row reads them too,
// and this module must stay out of the chart's chunk. Only the fold's label for the row is read from there.
import { BAR_COPY } from '../../lib/barWords'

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
  bar: BAR_COPY.foldLabel,
  indicators: 'Indicators',
  board: 'Board',
  screen: 'Screen',
  build: 'App version',
  browser: 'Browser',
  account: 'Account',
  trail: 'Recent pages',
  failed: 'Failed requests',
  crash: 'Error screen',
  picture: 'Picture',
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

// ── the picture (Release 3 spec B1) ────────────────────────────────────────────────────────────────────────────
// The row in the panel.
export const PICTURE_TAKING = 'Taking a picture of this page…'
export const PICTURE_LABEL = 'Picture of this page'
export const PICTURE_CHOSEN_LABEL = 'Your picture'
export const PICTURE_VIEW = 'View'
export const PICTURE_VIEW_NAME = 'View the picture'
export const PICTURE_REMOVE = 'Remove'
export const PICTURE_REMOVE_NAME = 'Remove the picture'
export const HIDE_AMOUNTS = 'Hide my amounts'
export const HIDE_AMOUNTS_LOCKED = 'On, as in your privacy setting.'
export const ADD_PICTURE = 'Add a picture'
export const ADD_THIS_PAGE = 'Picture of this page'
export const ADD_CHOOSE = 'Choose a picture'
export const ADD_HINT = 'You see it before anything is sent.'
export const PICTURE_CANCEL = 'Cancel'
/** Quiet lines in the row: said politely (role="status"), never as an alert. The first is for screen readers only. */
export const PICTURE_ADDED = 'A picture of this page was added. You can view it or remove it.'
export const PICTURE_RETAKEN = 'Picture taken again. Your marks were cleared.'
/** Only when the clock stopped it (the 2 s copy rule, or the 4 s and 8 s stops). */
export const PICTURE_SLOW = 'The picture took too long. Try again or choose one.'
/** Its code did not arrive, the capture threw, or it was interrupted: nothing to do with time. */
export const PICTURE_NOT_TAKEN = 'The picture couldn’t be taken. Try again or choose one.'
export const PICTURE_UNAVAILABLE = 'A picture of this page isn’t available in this browser. You can choose one instead.'
export const CHOSEN_BAD = 'That file isn’t a picture we can use. Choose a PNG, JPEG or WebP.'
/** The file was a picture, and it could not be read or redrawn here (or the code that redraws it did not arrive). */
export const CHOSEN_UNOPENED = 'That file couldn’t be opened. Try another.'
/** Written INTO the picture, over a chart whose position tool is open, when amounts are hidden (shot/shotMask.js). */
export const CHART_HIDDEN = 'Chart hidden: your position tool is open'
/** The same, over a chart that draws the member's own trades with their share counts (the Journal's markers). */
export const CHART_HIDDEN_TRADES = 'Chart hidden: it shows your trades'

// The preview, where the member marks the picture.
export const PREVIEW_TITLE = 'Your picture'
export const TOOL_HIGHLIGHT = 'Highlight'
export const TOOL_HIDE = 'Hide'
export const TOOL_UNDO = 'Undo'
export const PREVIEW_DONE = 'Done'
export const PREVIEW_HINT = 'Drag on the picture to draw a box. Highlight points at something. Hide covers it in black.'
/** "Highlight box 1", "Hide box 2": a box by its tool and its place in the order they were made. */
export const boxName = (tool, n) => `${tool === 'hide' ? TOOL_HIDE : TOOL_HIGHLIGHT} box ${n}`
export const BOX_HELP = 'Arrow keys move it. Shift and arrow keys resize it. Delete removes it.'
export const boxAdded = (tool) => (tool === 'hide' ? 'Hide box added.' : 'Highlight box added.')
export const BOX_REMOVED = 'Box removed.'
export const UNDONE = 'Undone.'

// The fold's Picture row: what goes, in the member's words. The last four say why no picture goes (the report
// carries that one word, so the fold says it too: reportContext.js ROW_OF).
export const PICTURE_VALUES = Object.freeze({
  hidden: 'This page, amounts hidden',
  showing: 'This page, amounts showing',
  chosen: 'One you chose',
  none: 'None',
  removed: 'None, you removed it',
  slow: 'None, it took too long',
  unavailable: 'None, not available in this browser',
})
/** The fold's last line while a picture is attached (in place of "Never sent: ..."). */
export const NEVER_SENT_WITH_PICTURE = 'The picture shows this page as you see it, so look at it first. Apart from the picture, nothing from your notes, amounts, watchlist names or passwords is sent.'

// The receipt.
export const PICTURE_SENDING = 'Adding your picture…'
export const PICTURE_SENT = 'Your picture went with it.'
export const PICTURE_FAILED = 'Your report was sent. The picture didn’t upload.'
export const PICTURE_RETRY = 'Try the picture again'
/** The server's switch is off (403): said beside PICTURE_FAILED, with no second try on offer. */
export const PICTURES_OFF = 'Pictures are turned off for now.'

// Offline (B7).
export const OFFLINE_LINE = 'You’re offline. We’ll send it when you’re back online.'
export const WAITING_LABEL = 'Waiting to send'
export const EDIT_LABEL = 'Edit'

// ── the error screen's door (B7e) ───────────────────────────────────────────────────────────────────
export const REPORT_THIS_LABEL = 'Report this'
/** When the panel's own code cannot load: a plain link to the Support page's form. */
export const REPORT_FALLBACK_LABEL = 'Report this on the Support page'
export const REPORT_FALLBACK_HREF = '/support?view=new'
/** Where "See your reports" goes. */
export const REPORTS_HREF = '/support'
