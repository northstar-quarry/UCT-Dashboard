import { useMemo } from 'react'
import { WorkspaceContext } from '../../../charts/WorkspaceContext'
import NewsWidget from '../../../charts/widgets/NewsWidget'
import { frozenWorkspaceValue } from './frozenWorkspace'
import EmbedCard from './EmbedCard'
import useBoardWidgetLook from './useBoardWidgetLook'

/**
 * The news journal renderer: the REAL NewsWidget under the frozen workspace
 * host, rendering the CAPTURED feed verbatim (owner-approved payload freeze —
 * headlines + moves as they read on capture day, never re-fetched). readOnly
 * strips the filter pills, the ⚙, and the PIN (which writes the SHARED
 * per-symbol drawings store — off-limits from inside a note).
 */
export default function NewsEmbed({ attrs, height = 320 }) {
  const params = attrs?.params || {}
  const look = useBoardWidgetLook('news')
  const value = useMemo(
    () => frozenWorkspaceValue({ symbol: params.symbol || null }),
    [params.symbol],
  )
  const events = useMemo(
    () => (Array.isArray(params.events) ? params.events : []),
    [params.events],
  )
  const opts = useMemo(() => ({
    filter: params.filter,
    settings: look,
  }), [params.filter, look])
  return (
    <EmbedCard attrs={attrs} height={height} title={params.symbol ? `${params.symbol} news` : 'News'} at={attrs?.capturedAt}>
      <WorkspaceContext.Provider value={value}>
        <NewsWidget
          color="A"
          opts={opts}
          onOptsChange={null}
          frozenEvents={events}
          readOnly
          journalDoor={false}
        />
      </WorkspaceContext.Provider>
    </EmbedCard>
  )
}
