// What a capture is answered with when nothing was saved or copied. `sendCaptureToJournal` (sendToJournal.js) answers with one line to show, to
// about 25 places. These are the lines that mean it did not work: a place that has to know asks `captureWorked` (CaptureMenu.jsx stays open then,
// with what was typed). captureLines.test.js sends to every destination there is and checks that a failure of each one is known here.
export const CAPTURE_FAILED = 'Capture failed — try again'
export const COPY_BLOCKED = 'Could not copy — clipboard blocked'
// As offline/noteHasUnsentWork.js says it. Not taken from there: captureTargets.js is on every page of the site, and the store of the notes is not.
const STILL_SYNCING = 'This note is still syncing — try again in a moment.'

export const captureWorked = (line) => ![CAPTURE_FAILED, COPY_BLOCKED, STILL_SYNCING].includes(line)
