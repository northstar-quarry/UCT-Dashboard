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
  problem: Object.freeze({ title: 'Report a problem', ask: 'What went wrong?', placeholder: 'What went wrong? A few words is enough.', noun: 'Report', short: 'Problem' }),
  idea: Object.freeze({ title: 'Share an idea', ask: 'What would make this better?', placeholder: 'What would make this better?', noun: 'Idea', short: 'Idea' }),
  question: Object.freeze({ title: 'Ask a question', ask: 'What do you want to know?', placeholder: 'What do you want to know?', noun: 'Question', short: 'Question' }),
  message: Object.freeze({ title: '', ask: '', placeholder: '', noun: 'Message', short: '' }),
})
/** The switch at the top of the form (`short` above is each choice): what a screen reader calls the group. */
export const KIND_SWITCH_NAME = 'What you are sending'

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

// What a member is told about when to expect an answer (under Send, and under the receipt's heading) is not kept
// here: it is lib/supportWords.js promiseUnderSend, the sentence the Support page says too, from the measured figure
// (replyTime.js).

export const SEND_LABEL = 'Send'
export const SENDING_LABEL = 'Sending…'
export const SEE_REPORTS_LABEL = 'See your reports'
export const DONE_LABEL = 'Done'
export const CLOSE_LABEL = 'Close'
export const BACK_LABEL = 'Back'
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

/** The text box stops at the server's limit (lib/supportLimits.js). A quiet counter says so for the last stretch,
 *  so typing never just stops with no reason given. */
export const COUNT_FROM = 200
/** In the corner of the box: "120 left". */
export const charsLeft = (n) => `${Math.max(0, n)} left`
/** Said to a screen reader once, as the counter appears. */
export const charsLeftSpoken = (n) => `${Math.max(0, n)} character${Math.max(0, n) === 1 ? '' : 's'} left`
/** Said to a screen reader once, when the box is full. */
export const LIMIT_SPOKEN = 'No room left. Send this, then add the rest in a reply.'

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
  recording: 'Recording',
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
/** The button's tooltip, and what a screen reader says after its name: a picture can also be pasted or dropped. */
export const ADD_PICTURE_TITLE = 'Choose a picture, or paste or drop one here'
export const ADD_THIS_PAGE = 'Picture of this page'
export const ADD_CHOOSE = 'Choose a picture'
export const ADD_HINT = 'Or paste or drop one. You see it before it is sent.'
/** Over the text box while a file is dragged over the panel. */
export const DROP_HERE = 'Drop the picture here'
export const PICTURE_CANCEL = 'Cancel'
/** Quiet lines in the row: said politely (role="status"), never as an alert. The first is for screen readers only. */
export const PICTURE_ADDED = 'A picture of this page was added. You can view it or remove it.'
/** The same, for one the member pasted or dropped (focus stays in the text box, so nothing else would say it). */
export const PICTURE_YOURS_ADDED = 'Your picture was added. You can view it or remove it.'
export const PICTURE_RETAKEN = 'Picture taken again. Your marks were cleared.'
/** Only when the clock stopped it (the 2 s copy rule, or the 4 s and 8 s stops). */
export const PICTURE_SLOW = 'The picture took too long. Try again or choose one.'
/** Its code did not arrive, the capture threw, or it was interrupted: nothing to do with time. */
export const PICTURE_NOT_TAKEN = 'The picture couldn’t be taken. Try again or choose one.'
export const PICTURE_UNAVAILABLE = 'A picture of this page isn’t available in this browser. You can choose one instead.'
export const CHOSEN_BAD = 'That file isn’t a picture we can use. Choose a PNG, JPEG or WebP.'
/** A chosen, pasted or dropped file is being redrawn and that is taking a moment (a large phone photo: seconds). */
export const CHOSEN_READING = 'Getting your picture ready…'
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

// ── a short recording of this tab (2026-12-26) ──────────────────────────────────────────────────────────────────
/** "0:07", "0:30": how long a recording is, or has run. */
export function clipLength(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
// The row in the panel (recording/RecordingRow.jsx).
export const RECORD_ADD = 'Record this tab'
export const RECORD_ABOUT = 'Up to 30 seconds of this tab, with no sound. It shows what you see, and you watch it before anything is sent.'
/** Under "Hide my amounts": what the switch does to a recording, on and off. */
export const RECORD_HIDE_NOTE = 'Your amounts are covered while it records.'
export const RECORD_SHOW_NOTE = 'Your amounts will be readable in the recording.'
export const RECORD_START = 'Start recording'
export const RECORD_CANCEL = 'Cancel'
/** On Start, while the browser asks its own question. */
export const RECORD_ASKING = 'Waiting for your browser…'
export const RECORD_LABEL = 'Your recording'
export const RECORD_WATCH = 'Watch'
export const RECORD_WATCH_NAME = 'Watch the recording'
export const RECORD_REMOVE = 'Remove'
export const RECORD_REMOVE_NAME = 'Remove the recording'
export const RECORD_AMOUNTS_HIDDEN = 'Amounts hidden'
export const RECORD_AMOUNTS_SHOWING = 'Amounts showing'
/** Quiet lines in the row: said politely (role="status"), never as an alert. The first is for screen readers only. */
export const RECORD_ADDED = 'Your recording was added. You can watch it or remove it.'
export const RECORD_DECLINED = 'Nothing was recorded.'
export const RECORD_TAB_ONLY = 'Only this tab can be recorded. Choose this tab when your browser asks.'
export const RECORD_UNAVAILABLE = 'Recording isn’t available in this browser.'
export const RECORD_FAILED = 'The recording couldn’t be made. Try again.'
export const RECORD_TOO_SHORT = 'That was too short to keep. Try again.'
export const RECORD_TOO_BIG = 'That recording came out too large to send. Try a shorter one.'
// Watching it back before it is sent.
export const RECORD_WATCH_TITLE = 'Your recording'
export const RECORD_WATCH_HINT = 'This is what goes with your report.'
export const RECORD_DONE = 'Done'
/** A browser that cannot play this kind of file (said in the player, instead of a dead player). */
export const RECORD_CANT_PLAY = 'This browser can’t play the recording. Chrome or Edge on a computer can.'
// Once it has gone with a report: in the member's own conversation (recording/ClipChip.jsx).
export const RECORD_SENT_LABEL = 'Your recording'
export const RECORD_SENT_HINT = 'This went with your report.'
// The bar that is on screen while the tab records (recording/RecordingBar.jsx).
export const BAR_NAME = 'Recording this tab'
export const BAR_RECORDING = 'Recording'
export const BAR_SAVING = 'Saving your recording…'
export const BAR_STOP = 'Stop'
export const BAR_CANCEL = 'Cancel'
export const barStarts = (left) => `Recording starts in ${Math.max(1, Math.round(Number(left) || 0))}`
/** The fold's Recording row: "This tab, 0:18, amounts hidden". */
export const recordingValue = (seconds, hidden = true) => `This tab, ${clipLength(seconds)}, amounts ${hidden ? 'hidden' : 'showing'}`
/** The fold's last line while a recording is attached, alone and beside a picture. */
export const NEVER_SENT_WITH_RECORDING = 'The recording shows this tab as you saw it, so watch it first. Apart from the recording, nothing from your notes, amounts, watchlist names or passwords is sent.'
export const NEVER_SENT_WITH_BOTH = 'The picture and the recording show the app as you saw it, so look at both first. Apart from them, nothing from your notes, amounts, watchlist names or passwords is sent.'
// The receipt.
export const RECORDING_SENDING = 'Adding your recording…'
export const RECORDING_SENT = 'Your recording went with it.'
export const RECORDING_FAILED = 'Your report was sent. The recording didn’t upload.'
export const RECORDING_RETRY = 'Try the recording again'
/** The server's switch is off (403): said beside RECORDING_FAILED, with no second try on offer. */
export const RECORDINGS_OFF = 'Recordings are turned off for now.'

// Offline (B7).
export const OFFLINE_LINE = 'You’re offline. We’ll send it when you’re back online.'
export const WAITING_LABEL = 'Waiting to send'
export const EDIT_LABEL = 'Edit'

// ── the error screen's door (B7e) ───────────────────────────────────────────────────────────────────
export const REPORT_THIS_LABEL = 'Report this'
/** When the panel's own code cannot load: a plain link to the Support page's form. */
export const REPORT_FALLBACK_LABEL = 'Report this on the Support page'
export const REPORT_FALLBACK_HREF = '/support?view=new'
/** Where "See your reports" goes when there is no panel to show them in (the error screen). */
export const REPORTS_HREF = '/support'

// ── the member's conversations, in the panel (2026-12-26) ───────────────────────────────────────────────────────
export const REPORTS_TITLE = 'Your reports'
export const BACK_TO_REPORTS = 'Back to your reports'

export const CONV_EMPTY = 'Nothing here yet. What you report, suggest or ask shows up here, with our reply.'
export const CONV_LOADING = 'Loading your reports'
export const CONV_LOAD_FAILED = 'We couldn’t load your reports.'
export const CONV_RETRY = 'Try again'
export const CONV_OPEN_PAGE = 'Open the Support page'
/** The list shows the newest of them: this brings the next ones. */
export const CONV_MORE = 'Show more'
/** The link to the Support page, once the list is longer than the panel shows at first. */
export const CONV_SEE_ALL = 'See all on the Support page'
/** How many conversations the list shows at first, and how many more each press of "Show more" brings. */
export const CONV_PAGE = 20
export const CONV_NEW_REPLY = 'New reply'
export const THREAD_LOADING = 'Loading the conversation'
export const THREAD_MISSING = 'We couldn’t find that. It may belong to another account.'
export const THREAD_FAILED = 'We couldn’t load this conversation.'
export const THREAD_MESSAGES = 'Messages'
export const REPLY_LABEL = 'Your reply'
export const REPLY_PLACEHOLDER = 'Write a reply'
export const REPLY_SEND = 'Send reply'
export const REPLY_SENDING = 'Sending…'
export const REPLY_FAILED = 'Your reply didn’t send. Try again; it is still in the box.'
export const REPLY_KEPT = 'Your reply is still in the box.'
export const REPLY_KEYS = 'Enter sends'
/** Over the reply box while files are dragged over the conversation. */
export const DROP_PICTURES_HERE = 'Drop the pictures here'
/** A picture in a message: "Picture chart.png". */
export const pictureName = (filename) => (filename ? `Picture ${filename}` : 'Picture')
/** Pictures that did not upload stay with the reply box: these put them under the reply that was already sent. */
export const PICTURES_RETRY = 'Try again'
export const PICTURES_RETRYING = 'Trying again…'
export const PICTURES_REMOVE = 'Remove'
/** The group they stand in, named for a screen reader. */
export const PICTURES_STUCK_NAME = 'Pictures that didn’t upload'
/** Said to a screen reader once they have gone up (the buttons that were pressed are gone). */
export const picturesRetried = (n) => (n === 1 ? 'Your picture was added to your reply.' : 'Your pictures were added to your reply.')
/** After the line that says how many did not upload, when the reply went but the pictures could not follow it. */
export const picturesStillHere = (n) => (n === 1 ? 'It is still here for your next reply.' : 'They are still here for your next reply.')
export const SEEN_BY_SUPPORT = 'Seen by support'
export const SOLVED_ASK = 'Did this answer it?'
export const SOLVED_YES = 'Yes, it’s solved'
export const SOLVED_NO = 'I still need help'
export const SOLVED_FAILED = 'We couldn’t mark it solved. Try again.'
export const REOPEN_LABEL = 'Reopen'
export const REOPEN_MESSAGE = 'Reopening this.'
export const REOPEN_FAILED = 'We couldn’t reopen it. Try again.'
export const RATE_ASK = 'How did we do?'
export const RATE_GROUP = 'Rate this conversation'
export const RATE_CHANGE = 'Change'
export const RATE_FAILED = 'Your rating didn’t send. Try again.'
export const ratedLine = (label) => `You rated this ${String(label || '').toLowerCase()}. Thank you.`

// ── answers that might already help, under the words as they are typed ──────────────────────────────────────────
// (their title is lib/supportWords.js MIGHT_ANSWER_TITLE: the Support page says the same words)
export const ANSWERS_HIDE = 'Hide these answers'
export const ANSWERED_LABEL = 'That answered it'
/** Said politely to a screen reader when answers appear: "1 answer that might help", "2 answers that might help". */
export const answersCount = (n) => (n > 0 ? `${n} ${n === 1 ? 'answer' : 'answers'} that might help` : '')
