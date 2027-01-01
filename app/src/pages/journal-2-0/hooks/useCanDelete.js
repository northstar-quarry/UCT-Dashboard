/** May this closed trade be deleted (components/DeleteTrade.jsx)? Not one that would come back with the next sync: from a broker, while its
 *  account is still connected to it. An option that was only seen in the broker's list of holdings has no record that brings it back. */
import useJ2Accounts from './useJ2Accounts'

export default function useCanDelete(trade) {
  const { accounts } = useJ2Accounts()
  if (trade?.id == null) return false
  if (trade.source !== 'broker' || (trade.isOption && trade.entryEstimated)) return true
  return accounts.find((a) => a.id === trade.accountId)?.balanceSource === 'manual'
}
