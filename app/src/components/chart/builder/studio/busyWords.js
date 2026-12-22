// app/src/components/chart/builder/studio/busyWords.js
//
// WHAT A MEMBER READS WHEN THE DOOR ANSWERS "ONE REQUEST AT A TIME" (`rate:busy`). No imports: `plainWords.js` reads it.
//
// The door takes one request per member at a time. Stop (and closing the dock) gives a request up in the BROWSER only:
// the door goes on with it until it ends by itself, at most a whole turn later. A request sent in that time is not
// taken. It was told as "You're sending requests faster than the UCT Agent can take them", which blames the member
// for the door's own unfinished work, and in the dock its closing words were cut to "Wait a minute, then".

/** The door is on another request of this member's, and nothing here says which. */
export const BUSY_WORDS = 'The UCT Agent is still working on your last request, so this one was not taken and nothing on your chart changed. Give it a moment, then send it again.'

/** How soon the given-up request ends by itself, in round words. The bound is the door's ceiling on one turn. */
export function endsWithin(leftS) {
  if (!(leftS > 30)) return 'within half a minute'
  return leftS > 60 ? 'within a minute and a half' : 'within a minute'
}

/**
 * The sentence for a `rate:busy` answer.
 * @param {number|null} stoppedLeftS  seconds until a request this member gave up here must have ended on the door, when
 *                                    there is one and that time has not passed (`stoppedTurn.stillFinishingLeftS`)
 */
export function busyWords(stoppedLeftS = null) {
  if (typeof stoppedLeftS !== 'number' || !Number.isFinite(stoppedLeftS) || stoppedLeftS <= 0) return BUSY_WORDS
  return `Your last request was stopped here, but it is still finishing on our side, so this one was not taken and nothing on your chart changed. It ends by itself ${endsWithin(stoppedLeftS)}. Then send this again.`
}
