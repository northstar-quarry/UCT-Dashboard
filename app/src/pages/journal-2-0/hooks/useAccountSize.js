// What a share of "the account" is worked out from: the chosen account's size, or with All accounts chosen all of them together.
// The open book, its strip and a position's page all ask here, so one position never has two shares.
import { useMemo } from 'react'
import useJ2SelectedAccount from './useJ2SelectedAccount'
import { sizeOfAccounts } from '../../../lib/accountSize'

/** `{ size, isDefault }`; `isDefault`: the member set no size, and what rests on it says so (components/account/DefaultSizeMarker.jsx). */
export default function useAccountSize(settings) {
  const { accounts, isAllAccounts } = useJ2SelectedAccount()
  return useMemo(() => sizeOfAccounts(settings, isAllAccounts ? accounts : null), [settings, accounts, isAllAccounts])
}
