// Tour `image-docx-import` (wave 14, W14-B1). Data only: see ./index.js for the contract.
// Screen: an open, editable note. Tiers: the tool line is on every tier; Scan is the touch tier's camera door (hidden
// above 1024 px), so a desktop skips it; the folders panel's search is beside the note on desktop and tablet only.
//
// Two PHONE-ONLY steps (their anchors have a box at <= 640 px only, so a tablet or desktop skips them): on a phone the
// tool line slides sideways and its second half (`note-format`: link, image, camera, dictation) stands off to the
// right, so step `slide` brings it into view and says so; then `back` asks the member to go Back to notes, where the
// search is, and moves on when it appears (`waitFor`).
const step = (id, anchor, file) => Object.freeze({ id, anchor, file })
const EDITOR = 'components/notebook/NoteEditorPage.jsx'

export const STEPS = Object.freeze([
  step('add', 'note-toolbar', EDITOR),
  step('slide', 'note-format', EDITOR),
  step('scan', 'note-scan', EDITOR),
  Object.freeze({ id: 'back', anchor: 'note-phone-back', file: 'tabs/NotebookTab.jsx', waitFor: 'search' }),
  step('find', 'search', 'components/notebook/FolderSidebar.jsx'),
])

export const COPY = Object.freeze({
  add: {
    title: 'Add an image or a Word file',
    body: 'Insert image is in this row, and Attach a file is under Aa. A picture of a page, a Word file or a spreadsheet is read for its text.',
  },
  slide: {
    title: 'The tools slide',
    body: 'On a phone, slide this row to the left for Insert image, Scan and Aa.',
  },
  scan: {
    title: 'Scan a page',
    body: 'On a phone or tablet, Scan takes a photo with your camera and adds it the same way, so a printed page becomes text you can search.',
  },
  back: {
    title: 'Search is in your notes list',
    body: 'On a phone, search sits beside your notes, not in a note. Tap Back to notes to go there.',
  },
  find: {
    title: 'Search finds what is inside',
    body: 'Once the text is read, search lists the matching document pages under your notes. Select one to open the file at that page.',
  },
})
