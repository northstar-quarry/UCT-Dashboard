// The member's own two limits on a new trade, for both log forms: the risk they allow on one, and the lock they set for a bad
// day. Each stops the save until its Override is pressed. Drawn by components/EntryGuards.jsx (the risk) and
// components/DisciplineLockBanner.jsx (the lock).
import { useEffect, useState } from 'react'
import { riskLimit } from '../lib/riskLimit'
import useJ2DisciplineState from './useJ2DisciplineState'

/** `blocked`: the save waits for an Override. `aPlus`: the member rated this setup A+. The rest is for the two notices. */
export default function useEntryGuards({ settings, accountId, setup, shares, entryPrice, stopPrice, side }) {
  const { state: lock } = useJ2DisciplineState(accountId)
  const [riskAllowed, setRiskAllowed] = useState(false)
  const [lockAllowed, setLockAllowed] = useState(false)
  // An Override is for the trade it was pressed on, so it cannot be pressed first and the risk raised after; and for the lock
  // that was on.
  useEffect(() => { setRiskAllowed(false) }, [shares, entryPrice, stopPrice, side])
  useEffect(() => { if (!lock?.locked) setLockAllowed(false) }, [lock?.locked, lock?.computedAt])
  const { limit, risk } = riskLimit({ settings, setup, shares, entryPrice, stopPrice, side })
  return {
    blocked: (limit.over && !riskAllowed) || (!!lock?.locked && !lockAllowed),
    aPlus: limit.aPlus,
    settings, limit, risk, riskAllowed, lock, lockAllowed,
    allowRisk: () => setRiskAllowed(true),
    allowLock: () => setLockAllowed(true),
  }
}
