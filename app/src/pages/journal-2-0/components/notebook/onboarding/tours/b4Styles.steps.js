// Tours `journal-styles` and `style-library` (Notebook P5, Task 7). Data only: see ./index.js.
//
// A tour cannot open a closed dialog (F3), so each tour's first step asks the member to make the
// click that opens it (`waitFor` names the anchor that appears once it is open). A member who
// chooses Next instead sees step 1 only. Every anchor is a `data-tour` attribute, never an
// accessible name (P5-R-T3-5: two firm cards titled "Weekend prep" share an "Adopt ..." name).
//
// Journal styles: Screen is the notes list (start `?view=all`, P5-R-C10). Step 1 is the "…" of the Notebook, on screen
// at every width (V8), whose menu holds Manage templates. Steps 2 to 4 are inside the window it opens.
//
// Template library: Screen is the notes list. The arrow beside "+ New" opens the New note window (on a phone the "…"
// does, through "More ways to start a note"); its last row is the library's door (wait for the library's Filter);
// then Filter, and a card's Use button (library/ItemCard.jsx, P5-R-C11).
const step = (id, anchor, file) => Object.freeze({ id, anchor, file })
const TAB = 'tabs/NotebookTab.jsx'
const MANAGER = 'components/notebook/styles/StylesManager.jsx'
const PICKER = 'components/notebook/TemplatePicker.jsx'
const GALLERY = 'components/notebook/TemplateGallery.jsx'
const CARD = 'components/notebook/library/ItemCard.jsx'

export const JOURNAL_STYLES_STEPS = Object.freeze([
  Object.freeze({ id: 'open', anchor: 'styles-button', file: TAB, waitFor: 'styles-manager' }),
  step('manager', 'styles-manager', MANAGER),
  step('kinds', 'styles-kinds', MANAGER),
  step('new', 'styles-new', MANAGER),
])

export const JOURNAL_STYLES_COPY = Object.freeze({
  open: {
    title: 'Templates',
    body: 'Open Options for the Notebook (the three dots) and choose Manage templates: your templates, and how each note type starts.',
  },
  manager: {
    title: 'How a note starts',
    body: 'A template is a starting outline, its blocks and the properties it fills. Changing a template never changes a note you already made unless you choose to update it.',
  },
  kinds: {
    title: 'Templates by note type',
    body: 'Each note type, such as a trade plan or a review, lists its templates here. The options of a template make it the default for its type, or copy a built-in one so you can change it.',
  },
  new: {
    title: 'Make a new template',
    body: 'New template starts a template from scratch. Pick its note type, then write its outline and add its blocks.',
  },
})

export const STYLE_LIBRARY_STEPS = Object.freeze([
  Object.freeze({ id: 'templates', anchor: 'templates', file: TAB, waitFor: 'template-gallery-door', tier: 'wide' }),
  Object.freeze({ id: 'phone-open', anchor: 'styles-button', file: TAB, waitFor: 'new-from-template-phone', tier: 'phone' }),
  Object.freeze({ id: 'phone-templates', anchor: 'new-from-template-phone', file: TAB, waitFor: 'template-gallery-door', tier: 'phone' }),
  Object.freeze({ id: 'door', anchor: 'template-gallery-door', file: PICKER, waitFor: 'library-types' }),
  step('types', 'library-types', GALLERY),
  step('adopt', 'library-adopt', CARD),
])

export const STYLE_LIBRARY_COPY = Object.freeze({
  templates: {
    title: 'Templates other traders share',
    body: 'The Template library is in the New note window. Open the arrow next to + New.',
  },
  'phone-open': {
    title: 'Templates other traders share',
    body: 'The Template library is in the New note window. Open Options for the Notebook (the three dots) to find More ways to start a note.',
  },
  'phone-templates': {
    title: 'Templates other traders share',
    body: 'The Template library is in the New note window. Choose More ways to start a note.',
  },
  door: {
    title: 'Open the Template library',
    body: 'Browse the Template library, at the end of this window, shows what other members shared. Choose it.',
  },
  types: {
    title: 'Find the right one',
    body: 'Filter narrows the library: what kind of thing it is, what it is for, and how you trade. What you shared yourself is in there too.',
  },
  adopt: {
    title: 'Use a template',
    body: 'Use makes a note from it at once; its options (the three dots) let you customize it first or add it to your templates. If its author improves it later, Manage templates offers you the update.',
  },
})
