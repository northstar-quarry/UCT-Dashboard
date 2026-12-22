// app/src/components/chart/builder/studio/studioWords.js
//
// THE STUDIO'S OWN LABELS, IN A TRADER'S WORDS (member-experience audit 2026-12-21, items 15 and 20). One place, so a
// label and the tests that read it cannot drift, and so "going back" has one name wherever it is offered.
//
// GOING BACK (item 15). The studio offered it under seven labels: Undo, History, Earlier steps, Versions, Go back to
// this, Go back, Use this. It now has two lists and one verb:
//   Undo              one step back, this session (unchanged);
//   Earlier steps     what you changed in this conversation;   Versions   what you saved before;
//   Go back to this   on every row of either list, and on each turn in the conversation (`turnSteps.GO_BACK_TO_THIS`,
//                     the words of the 2026-12-06 ruling, which the others now follow).
// And one rule, said where the lists are: going back changes the draft; nothing is saved until the member saves.
//
// BUILDER WORDS (item 20). "stand-in", "Read as / Defaults / Limits", "reads:", "fired", "pane", "Open in editor" and
// "Revert" are the builder's vocabulary. What replaces each is below.

import { GO_BACK_TO_THIS } from '../authoring/turnSteps'

/** The verb on every row that goes back (a step of this conversation, a saved version). */
export const GO_BACK = GO_BACK_TO_THIS
/** The two lists. */
export const STEPS_NAME = 'Earlier steps'
export const VERSIONS_NAME = 'Versions'
/** The rule of going back in the studio, said once above the lists. */
export const GO_BACK_RULE = 'Going back changes your draft only. Nothing is saved until you save.'
/** The button that opens the lists: named for what is in them, with how many. */
export function historyLabel({ savedVersions = 0, steps = 0, count = true } = {}) {
  if (savedVersions > 1) return count ? `${VERSIONS_NAME} (${savedVersions})` : VERSIONS_NAME
  return count ? `${STEPS_NAME} (${steps})` : STEPS_NAME
}

/** Where the indicator is drawn. */
export const placeWords = (onPrice) => (onPrice ? 'On the price chart' : 'In its own panel below the chart')

/** The three rows under the rule: how the ask was taken, the numbers nobody named, what it cannot see. */
export const READING_TITLES = Object.freeze({ readAs: 'How I read it', defaults: 'Numbers I picked', limits: 'Keep in mind' })

/** A script answer shown on the chart before anything is added. */
export const PREVIEW_CHIP = 'a preview: add it from the conversation'
export const PREVIEW_NAME = 'Preview'

/** The head of a choice popover: what the chip's words were taken to mean. */
export const takenToMean = (topic) => (topic ? `${topic} is taken to mean:` : 'It is taken to mean:')

/** The door to the formula editor, and the Code tab's "throw away what I typed". */
export const EDIT_FORMULA = 'Edit the formula'
export const DISCARD_EDITS = 'Discard my edits'
