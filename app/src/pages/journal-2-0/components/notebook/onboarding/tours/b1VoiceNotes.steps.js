// Tour `voice-notes` (spec P0.10). Data only: see ./index.js for the contract.
// It starts on the notes list. "Voice note" is a row of the New note window:
//   * wide (641px and up): the arrow beside "+ New" (the `templates` anchor) opens that window;
//   * phone (640px and below): "+ New" is not drawn there, so the "…" of the Notebook (`styles-button`) carries the row
//     "More ways to start a note" (`new-from-template-phone`), which opens the same window. (The floating "+" also has
//     Voice note, but its card would sit over that button at the foot of the screen.)
// The last two steps point at the row, at every width. Step `save` says what happens after the choice, from the
// dialog's own wording (VoiceNoteDialog.jsx).
const TAB = 'tabs/NotebookTab.jsx'
const PICKER = 'components/notebook/TemplatePicker.jsx'
export const STEPS = Object.freeze([
  Object.freeze({ id: 'open', anchor: 'templates', file: TAB, waitFor: 'new-note-voice', tier: 'wide' }),
  Object.freeze({ id: 'phone-open', anchor: 'styles-button', file: TAB, waitFor: 'new-from-template-phone', tier: 'phone' }),
  Object.freeze({ id: 'phone-more', anchor: 'new-from-template-phone', file: TAB, waitFor: 'new-note-voice', tier: 'phone' }),
  Object.freeze({ id: 'voice', anchor: 'new-note-voice', file: PICKER }),
  Object.freeze({ id: 'save', anchor: 'new-note-voice', file: PICKER }),
])
export const COPY = Object.freeze({
  open: { title: 'Start a voice note', body: 'Open the arrow next to + New. It has every other way to start a note.' },
  'phone-open': { title: 'Start a voice note', body: 'Open Options for the Notebook (the three dots). The + button at the bottom has Voice note too.' },
  'phone-more': { title: 'Start a voice note', body: 'Choose More ways to start a note. Voice note is in the window it opens.' },
  voice: { title: 'Record, upload or pick a session', body: 'Voice note records you, takes an audio file, or uses a Desk session. You get a transcript, and a short summary when one can be made, in a new note.' },
  save: { title: 'Nothing is saved until you say so', body: 'Voice note shows you the transcript first, with a summary when one can be made. It becomes a note when you choose Save, and the audio is deleted from the server once it is transcribed.' },
})
