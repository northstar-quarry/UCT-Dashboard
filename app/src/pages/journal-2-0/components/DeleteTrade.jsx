/**
 * "Delete this trade?", for one closed trade: on a share trade's own page (trade/TradeMoreMenu.jsx) and in the window of an option trade
 * (TradeDrawer.jsx). Until 2026-12-30 no page could delete a single closed trade: one typed in wrongly, or typed in and imported as well,
 * stayed in every number unless all trades were deleted.
 *
 *   trade      a share trade, or a row of optionClosedToRow (lib/optionCalcs.js)
 *   onGone()   it is deleted: leave its page, or close its window. The Journal is read again after that, so that the page of a trade that
 *              is gone does not ask for it once more
 *   onClose()
 */
import { useSWRConfig } from 'swr'
import { showAppToast } from '../../../lib/appToast'
import { invalidateJournal } from '../lib/invalidateJournal'
import { sendJson } from '../lib/sendJson'
import ConfirmModal from './ConfirmModal'

export default function DeleteTrade({ trade, onGone, onClose }) {
  const { mutate } = useSWRConfig()
  const remove = async () => {
    try {
      await sendJson(`/api/j2/${trade.isOption ? 'options' : 'trades'}/${encodeURIComponent(trade.id)}`, 'DELETE')
    } catch (e) {
      console.error('[journal] a trade was not deleted', e)
      showAppToast('The trade could not be deleted. Nothing was removed.')
      return
    }
    onGone()
    invalidateJournal(mutate)
    showAppToast('Trade deleted.', 'info')
  }
  return (
    <ConfirmModal title={`Delete this ${trade.symbol} trade?`} confirmLabel="Delete trade" onConfirm={remove} onClose={onClose}
      body={trade.isOption
        ? 'This takes the trade, with its notes, out of your journal and out of every number. It can’t be undone.'
        : `This takes the trade, with its notes and screenshots, out of your journal and out of every number. Any ${trade.symbol} you still hold stays as it is. It can’t be undone.`} />
  )
}
