import { useMemo } from 'react'
import { WorkspaceContext } from '../../../charts/WorkspaceContext'
import BreadthWidget from '../../../charts/widgets/BreadthWidget'
import { frozenWorkspaceValue } from './frozenWorkspace'
import EmbedCard from './EmbedCard'
import { pageStamp } from './captureStamp'

/**
 * The breadth journal renderer: the REAL BreadthWidget under the frozen
 * workspace host, rendering the CAPTURED heat-map verbatim (owner-approved
 * payload freeze). ⭐ A mid-session capture holds the LIVE intraday row the
 * 4:15 collector DISCARDS — this embed is the only surface anywhere that can
 * show it back. readOnly strips the ⚙/＋/✕, tile drill, and the footer's
 * app-wide refresh.
 */
export default function BreadthEmbed({ attrs, height = 320 }) {
  const params = attrs?.params || {}
  const value = useMemo(() => frozenWorkspaceValue(), [])
  const frozen = useMemo(() => ({
    row: params.row || null,
    series: params.series || {},
    // The day it stands for in words, when it was kept without a time.
    updated: pageStamp(params.updated || params.row?.date),
  }), [params.row, params.series, params.updated])
  const opts = useMemo(
    () => ({ hiddenMetrics: Array.isArray(params.hiddenMetrics) ? params.hiddenMetrics : [] }),
    [params.hiddenMetrics],
  )
  return (
    <EmbedCard attrs={attrs} height={height} title="Breadth" stamp={frozen.updated && `as of ${frozen.updated}`} keepBar>
      <WorkspaceContext.Provider value={value}>
        <BreadthWidget
          opts={opts}
          onOptsChange={null}
          frozen={frozen}
          readOnly
          journalDoor={false}
        />
      </WorkspaceContext.Provider>
    </EmbedCard>
  )
}
