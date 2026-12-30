// Tour `review-drafts` (W14-B2, plan 4.2 row 11): "Reviews that write themselves".
// The drafts are ONE row of the New note window, "Draft a review", which opens to the three reviews under it:
//   * wide (641px and up): the arrow beside "+ New" (`templates`) opens the window;
//   * phone (640px and below): "+ New" is not drawn there, so the "…" of the Notebook (`styles-button`) carries the row
//     "More ways to start a note" (`new-from-template-phone`), which opens the same window;
//   * then, at every width: "Draft a review", today's recap, and the week's and month's reviews in one step (the
//     registry's six-step budget).
const TAB = 'tabs/NotebookTab.jsx'
const PICKER = 'components/notebook/TemplatePicker.jsx'
const step = (id, anchor, file, more = {}) => Object.freeze({ id, anchor, file, ...more })

export const STEPS = Object.freeze([
  step('open', 'templates', TAB, { waitFor: 'review-drafts-open', tier: 'wide' }),
  step('phone-open', 'styles-button', TAB, { waitFor: 'new-from-template-phone', tier: 'phone' }),
  step('phone-more', 'new-from-template-phone', TAB, { waitFor: 'review-drafts-open', tier: 'phone' }),
  step('open-reviews', 'review-drafts-open', PICKER, { waitFor: 'review-drafts-daily' }),
  step('daily', 'review-drafts-daily', PICKER),
  step('later', 'review-drafts-weekly', PICKER),
])

const WHAT = 'One click drafts a review note from your journal: trades, P&L, how well you kept your plans, and charts of the best and worst trade. You edit it from there.'
export const COPY = Object.freeze({
  open: Object.freeze({
    title: 'Reviews that write themselves',
    body: `Open the arrow next to + New. ${WHAT}`,
  }),
  'phone-open': Object.freeze({
    title: 'Reviews that write themselves',
    body: `Open Options for the Notebook (the three dots). ${WHAT}`,
  }),
  'phone-more': Object.freeze({
    title: 'Reviews that write themselves',
    body: 'Choose More ways to start a note. Draft a review is in the window it opens.',
  }),
  'open-reviews': Object.freeze({
    title: 'Open Draft a review',
    body: "Choose Draft a review: today's recap, this week's review and this month's review are under it.",
  }),
  daily: Object.freeze({
    title: "Today's recap",
    body: "Adds today's trades and results to today's note, so your end-of-day review starts with the facts already written down.",
  }),
  later: Object.freeze({
    title: "This week's and this month's review",
    body: 'Each makes a new note, with your discipline record, setup changes and links to the plans and reviews you wrote. Any leaks found are listed with their sample size, what they cost and the trades they rest on.',
  }),
})
