/** May this closed trade be deleted (components/DeleteTrade.jsx)? Not one that would come back with the next sync: from a broker, while its
 *  account is still connected to it. */
import useJ2Accounts from './useJ2Accounts'

export default function useCanDelete(trade) {
  const { accounts } = useJ2Accounts()
  if (trade?.id == null) return false
  return trade.source !== 'broker' || accounts.find((a) => a.id === trade.accountId)?.balanceSource === 'manual'
}
