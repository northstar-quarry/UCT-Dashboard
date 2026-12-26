// app/src/components/chart/builder/studio/turnStages.js
//
// (2026-12-25, speed census) WHAT THE DOOR SAYS IT IS DOING, IN A MEMBER'S WORDS. A turn asked for as a stream
// (`converseClient.converseTurn` with `onEvent`, `POST /api/user-definitions/converse/stream`) hears the stage the server
// is in from the server itself (`api/services/door_turn_events.py`, its closed `STAGES`). Each stage has one short, plain,
// true sentence here; a stage this build does not know is not shown (the wait says what it said before).
// No React, no clock: the words only.

/** The server's stage -> the sentence the wait announces. Keys are `door_turn_events.STAGES`, one for one. */
export const STAGE_WORDS = Object.freeze({
  writing: 'Writing your indicator',
  testing: 'Testing it on your chart',
  fixing: 'Fixing a problem the test found',
  checking: 'Checking the explanation',
  explaining: 'Writing the explanation',
})

/** Said under the stage once the program the turn will answer with is drawn on the chart ahead of its words. */
export const DRAWN_EARLY_NOTE = 'It is drawn on your chart now. Nothing is added or saved until you choose.'

/** The sentence for a stage the server named, or '' for none or one this build does not know. */
export function stageWords(stage) {
  return typeof stage === 'string' && Object.prototype.hasOwnProperty.call(STAGE_WORDS, stage) ? STAGE_WORDS[stage] : ''
}
