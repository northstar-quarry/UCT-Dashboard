// What UCT Agent may read on a Screener board, and the door it opens a saved screen through: the list in use.
import { useCallback } from 'react'
import { useScreenerAgentHost } from '../../../agent/hosts/usePageAgentHosts'
import { useBus } from './screenBus'

/** `onScreen`: told when a screen was opened through it, for a page that has the list out of sight; keeps its identity. */
export default function AgentBridge({ bus, onScreen = null }) {
  const v = useBus(bus, b => b.get(b.main()))
  const choose = v?.acts.chooseScreen
  const apply = useCallback((...a) => { choose(...a); onScreen?.() }, [choose, onScreen])
  useScreenerAgentHost({
    rows: v?.rows || [], total: v?.total ?? 0, current: v?.current || null, edited: !!v?.edited, filters: Object.keys(v?.filters || {}),
    loading: v ? !!v.loading : true, saved: v?.saved || [], starters: v?.starters || [], applyScreen: choose && apply, quickChoices: true, refresh: v?.acts.refresh,
  })
  return null
}
