/**
 * Accounts surface — the canonical account-management home (B6). Renders the
 * Accounts tab: the account list (choose, rename, delete), how the brokers are
 * doing, goals and the accounts side by side. NOT a primary-nav item (reachable
 * via the header/overflow → `/journal/accounts`); the route resolves so links
 * keep working.
 *
 * It opens the "New account" window itself, so the route works standalone
 * (JournalLayout's AccountSelector owns the header-level one).
 */

import { useState } from 'react'
import AccountsTab from '../tabs/AccountsTab'
import NewAccountModal from '../components/accounts/NewAccountModal'
import OutOfCard from '../components/OutOfCard'

export default function AccountsSurface() {
  const [showNewAccount, setShowNewAccount] = useState(false)
  return (
    <>
      <AccountsTab onNewAccount={() => setShowNewAccount(true)} />
      <OutOfCard>
      {showNewAccount && <NewAccountModal onClose={() => setShowNewAccount(false)} />}
      </OutOfCard>
    </>
  )
}
