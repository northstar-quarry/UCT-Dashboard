// app/src/components/MemberSync.jsx
//
// Null-rendering leaf at the app root (lazy, beside DeskUsageReporter): while a member is signed in, this page asks
// what changed on their other devices and re-reads only that (lib/memberSync.js, Lane X2). A change of member starts
// over with that member's counter; signed out, nothing runs.
// It also carries the member's display preferences host (components/a11y/DisplayPrefsHost.jsx, Lane A): riding this
// lazy leaf costs the entry nothing, where a lazy host of its own put the Notebook first open over its byte budget.
// And, for the same reason, the return-to-the-app refresh (components/ResumeRevalidate.jsx, lane SP): a lazy mount of its
// own in Layout cost the Notebook first open 608 B against 364 B of room.
import { useEffect } from 'react'
import { useSWRConfig } from 'swr'
import { useAuth } from '../context/AuthContext'
import { startMemberSync } from '../lib/memberSync'
import DisplayPrefsHost from './a11y/DisplayPrefsHost'
import ResumeRevalidate from './ResumeRevalidate'

export default function MemberSync() {
  const { user, loading } = useAuth()
  const { cache } = useSWRConfig()
  const id = !loading && user ? user.id : null
  useEffect(() => (id == null ? undefined : startMemberSync({ cache })), [id, cache])
  // Lane SP: the likely next tabs warm while the phone is idle (lib/idleWarm.js). Its code is fetched here, after this leaf
  // mounts, not with it: it only ever runs once the phone is idle, so it stays off the always-mounted bytes
  // (docs/test-data/phone-perf-budgets.json) and off the Notebook's first open.
  useEffect(() => {
    if (id == null) return undefined
    let live = true
    let stop = null
    import('../lib/idleWarm').then((m) => { if (live) stop = m.startIdleTabWarm() }, () => {})
    return () => { live = false; if (stop) stop() }
  }, [id])
  if (id == null) return <DisplayPrefsHost />
  return <><ResumeRevalidate /><DisplayPrefsHost /></>
}
