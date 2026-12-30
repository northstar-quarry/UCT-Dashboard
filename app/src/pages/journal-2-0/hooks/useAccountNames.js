// Which account a row of the member's book is in. It is only a question while several accounts stand in one table.
import { useMemo } from 'react'
import useJ2SelectedAccount from './useJ2SelectedAccount'

/** The accounts' names by id while "All accounts" is chosen and there are several of them, else null. */
export default function useAccountNames() {
  const { accounts, isAllAccounts } = useJ2SelectedAccount()
  return useMemo(() => (isAllAccounts && accounts?.length > 1 ? new Map(accounts.map((a) => [a.id, a.name])) : null), [accounts, isAllAccounts])
}
