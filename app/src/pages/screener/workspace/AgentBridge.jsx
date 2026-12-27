// What UCT Agent may read on a Screener page of boards, and the doors it changes it through: the list in use, and the boards.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAgentApp } from '../../../agent/agentApp'
import { useScreenerAgentHost } from '../../../agent/hosts/usePageAgentHosts'
import useExtraGroupsEnabled from '../../charts/useExtraGroupsEnabled'
import useSavedScreens from '../hooks/useSavedScreens'
import { useBus } from './screenBus'
import useActs from './useActs'

/** `share`: useSharedBoard's answer. `onCreate(words)`: Create with those words in it, or null where it is off. `onTake(change)`:
 *  told before the boards take a change. `onScreen`: told when a screen was opened through it, for a page that has the list out
 *  of sight; keeps its identity. `options`: this page has the widgets about options. */
export default function AgentBridge({ share, workspace, api, tier = null, options = false, onCreate = null, onTake = null, onScreen = null }) {
  const { bus } = share
  const v = useBus(bus, b => b.get(b.main()))
  const choose = v?.acts.chooseScreen
  const apply = useCallback((...a) => { choose(...a); onScreen?.() }, [choose, onScreen])

  // What works on the boards is fetched once the Agent is open, so nobody else pays for it. Without it the Agent has the list.
  const app = useAgentApp(), open = app?.allowed === true && app.open === true
  const [make, setMake] = useState(null)
  useEffect(() => { if (open && !make) import('./boardAgent').then(m => setMake(() => m.default), () => {}) }, [open, make])
  const { saved, starters } = useSavedScreens({ enabled: open })
  const extraColors = useExtraGroupsEnabled()
  const { live } = useActs({ live: () => ({
    now: api.now(), tier, options, extraColors, writable: !workspace.waiting && workspace.save !== 'unread', canCreate: !!onCreate,
    screens: [...saved.map(s => ({ ...s, kind: 'saved' })), ...starters.filter(s => !s.hidden).map(s => ({ ...s, kind: 'starter' }))],
    color: v?.color, inUse: bus.main(), showing: w => bus.get(w.id)?.screenName || w.opts?.of?.name || null,
    take: change => { share.beforeTake(change); onTake?.(change); return api.takeBoards(change) },
    create: words => { onCreate(words); return true },
  }) })
  const board = useMemo(() => (make ? make(live) : null), [make, live])

  useScreenerAgentHost({
    rows: v?.rows || [], total: v?.total ?? 0, current: v?.current || null, edited: !!v?.edited, filters: Object.keys(v?.filters || {}),
    loading: v ? !!v.loading : true, saved: v?.saved, starters: v?.starters, applyScreen: choose ? apply : null, quickChoices: true, refresh: v?.acts.refresh, board,
  })
  return null
}
