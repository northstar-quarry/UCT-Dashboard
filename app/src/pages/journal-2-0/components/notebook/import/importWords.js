// What an import did, in words (ImportReport.jsx draws them): which kind of run it was, and why a group of notes was not saved.

/** runImport outcomes of a note that is in the notebook after the run (the headline's count,
 *  and the folder rows' arrived/needs attention split). Plan B Task 11 adds `recovered`. */
export const ARRIVED_OUTCOMES = new Set(['created', 'updated', 'recovered'])

export const REPORT_TITLES = Object.freeze({
  done: 'Import complete',
  partly: 'Imported, with some left out',
  failed: 'Nothing was imported',
  unsure: 'Import not finished',
  nothing: 'Nothing new to import',
  stopped: 'Import stopped',
})

const statusIn = (reason) => Number(/HTTP (\d{3})/.exec(String(reason || ''))?.[1]) || 0
/** Was this group certainly not saved? A group is saved whole or not at all, so the server's own refusal says that. Where its
 *  answer never came (the connection, a reply nobody could read, a gateway that answered for it) the group may be in. */
export const refused = ({ reason }) => { const status = statusIn(reason); return status > 0 && ![502, 504].includes(status) && !(status >= 520 && status < 530) }

/** Which of those a run was. `arrived`: how many of its notes are in the notebook because of it. */
export function reportKind(result, arrived) {
  if (result.stopped) return 'stopped'
  const lost = Object.values(result.outcomes || {}).some((o) => o === 'failed' || o === 'batch_failed')
    || result.failures?.length > 0 || result.failedBatches?.length > 0
  if (arrived > 0) return lost ? 'partly' : 'done'
  if (!lost) return 'nothing'
  return (result.failedBatches || []).every(refused) ? 'failed' : 'unsure'
}

/** Why a group of notes was not saved, in plain words. */
export function whyNotSaved(reason) {
  const text = String(reason || '')
  const status = statusIn(text)
  if (status ? !refused({ reason }) : /reply could not be read/.test(text)) return 'They were sent, but the answer was lost, so some may be in your Notebook already.'
  if (status === 401 || status === 403) return 'You are signed out. Sign in, then try again.'
  if (status === 413) return 'They are too large to send in one go. Import fewer files at a time.'
  if (status === 429) return 'Too many requests at once. Wait a minute, then try again.'
  if (status >= 500) return 'The server could not save them just now.'
  if (status) return /HTTP \d{3}: ([A-Z].*)/.exec(text)?.[1] || 'The server did not accept them.'
  return 'The connection was lost while sending them.'
}

/** Are charts being put in, or taken out again? */
export const chartsBusy = (apply) => apply?.status === 'applying' || apply?.status === 'undoing'
