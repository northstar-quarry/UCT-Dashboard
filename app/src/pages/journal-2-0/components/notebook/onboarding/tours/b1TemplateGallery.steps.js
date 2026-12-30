// Tour `template-gallery` (wave 14, W14-B1). Data only: see ./index.js for the contract.
// Screen: the Notebook's notes list. The Template library's door is a row of the New note window.
//
// W14-Q2 (measured in a real browser, both widths): a tour cannot open a closed window, so step 1 asks the member to
// open it (`waitFor` the door), and the later steps point at the door, inside the open window, where the library they
// describe is one click away. A member who chooses Next instead of opening it sees step 1 only.
//
// On a phone "+ New" (and the arrow beside it, the `templates` anchor) is not drawn: the "…" of the Notebook
// (`styles-button`) carries the row "More ways to start a note" (`new-from-template-phone`), which opens the same
// window. The two phone steps stand in for step 1; the later steps are the same at every width.
const step = (id, anchor, file) => Object.freeze({ id, anchor, file })
const TAB = 'tabs/NotebookTab.jsx'
const PICKER = 'components/notebook/TemplatePicker.jsx'

export const STEPS = Object.freeze([
  Object.freeze({ id: 'templates', anchor: 'templates', file: TAB, waitFor: 'template-gallery-door', tier: 'wide' }),
  Object.freeze({ id: 'phone-open', anchor: 'styles-button', file: TAB, waitFor: 'new-from-template-phone', tier: 'phone' }),
  Object.freeze({ id: 'phone-templates', anchor: 'new-from-template-phone', file: TAB, waitFor: 'template-gallery-door', tier: 'phone' }),
  step('door', 'template-gallery-door', PICKER),
  step('use', 'template-gallery-door', PICKER),
  step('share', 'template-gallery-door', PICKER),
])

export const COPY = Object.freeze({
  templates: {
    title: 'Start from a template',
    body: 'Open the arrow next to + New: UCT templates for plans and reviews, and your own.',
  },
  'phone-open': {
    title: 'Start from a template',
    body: 'Open Options for the Notebook (the three dots). More ways to start a note has UCT templates for plans and reviews, and your own.',
  },
  'phone-templates': {
    title: 'Start from a template',
    body: 'Choose More ways to start a note: UCT templates for plans and reviews, and your own.',
  },
  door: {
    title: 'The Template library',
    body: 'Browse the Template library shows templates other members shared. UCT reviews each one before it is listed, and UCT picks come first.',
  },
  use: {
    title: 'Use one, or keep a copy',
    body: 'In the library, Use makes a note from a template. Add to my templates, in its three dots, keeps a copy you can change.',
  },
  share: {
    title: 'Share one of yours',
    body: 'In Your templates, Share sends one of yours to the library. It is listed after review, and you can unpublish it at any time.',
  },
})
