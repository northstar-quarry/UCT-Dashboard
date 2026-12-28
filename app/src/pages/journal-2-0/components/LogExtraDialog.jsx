// The two less common ways in, opened from "Log trade" (LogTradeButton.jsx, and JournalLogFab.jsx on a phone): an option
// strategy, and a broker's CSV file. They were buttons of their own on the open book and on the trade log, beside a bar that
// already had the button for logging things.
import { useSWRConfig } from 'swr'
import { invalidateJournal } from '../lib/invalidateJournal'
import AddOptionStrategyModal from './options/AddOptionStrategyModal'
import ImportCsvModal from './ImportCsvModal'

async function postStrategy(body) {
  const res = await fetch('/api/j2/options', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify(body),
  })
  if (res.ok) return
  const said = await res.json().then(d => (typeof d?.detail === 'string' ? d.detail : ''), () => '')
  throw new Error(said || `${res.status}`)
}

/** `say(message)`: tells the member it was saved. */
export default function LogExtraDialog({ kind, settings, accountId, accountName, say, onClose }) {
  const { mutate } = useSWRConfig()
  if (kind === 'import') {
    return (
      <ImportCsvModal onClose={onClose}
        onConfirmed={(imported, skipped) => {
          invalidateJournal(mutate)
          say(`Imported ${imported} trade${imported === 1 ? '' : 's'}${skipped > 0 ? ` (${skipped} skipped)` : ''}`)
        }} />
    )
  }
  return (
    <AddOptionStrategyModal defaultFeePerContract={settings?.defaultFeePerContract || 0} setups={settings?.setups || []} accountName={accountName} onClose={onClose}
      onSave={async (payload) => {
        await postStrategy({ ...payload, accountId })
        await invalidateJournal(mutate)
        onClose()
        say(`Logged ${payload.underlying} strategy`)
      }} />
  )
}
