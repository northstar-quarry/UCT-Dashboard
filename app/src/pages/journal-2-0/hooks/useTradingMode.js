// What the chosen account trades, or with All accounts chosen each of them (lib/tradingMode.js). The same answer until it changes, so
// that a list worked out from it does too.
import { useMemo } from 'react'
import useJ2SelectedAccount from './useJ2SelectedAccount'
import { tradingMode } from '../lib/tradingMode'

export default function useTradingMode(settings) {
  const { accounts, isAllAccounts } = useJ2SelectedAccount()
  const key = isAllAccounts && accounts?.length ? JSON.stringify(accounts.map((a) => [a.id, a.tradingMode ?? 'both'])) : null
  const own = settings?.tradingMode ?? 'both'
  return useMemo(
    () => tradingMode({ tradingMode: own }, key && JSON.parse(key).map(([id, mode]) => ({ id, tradingMode: mode }))),
    [key, own],
  )
}
