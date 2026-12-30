import { useMemo } from 'react'
import { WorkspaceContext } from '../../../charts/WorkspaceContext'
import { fmtStamp } from '../../../charts/widgets/captures/boardOpts'
import { frozenWorkspaceValue } from './frozenWorkspace'
import useBoardWidgetLook from './useBoardWidgetLook'
import EmbedCard from './EmbedCard'

/** The note version of one /charts widget: the real component, `frozen` on the captured params (its payload is built by
 *  charts/widgets/captures/<kind>Capture.js), under the inert workspace host, in the look of the member's own widget of
 *  that kind on the board (none = the widget's default for the site theme). `head(params)`: the card's [title, aside]. */
export default function boardEmbed(Widget, type, head) {
  return function BoardWidgetEmbed({ attrs, height = 320 }) {
    const params = attrs?.params
    const look = useBoardWidgetLook(type)
    const value = useMemo(() => frozenWorkspaceValue({ symbol: params?.symbol || null }), [params?.symbol])
    const opts = useMemo(() => (look ? { settings: look } : {}), [look])
    const frozen = useMemo(() => params || {}, [params])
    const [title, aside] = head(frozen)
    const kept = fmtStamp(frozen.asof).replace(/ ET$/, '')
    return (
      <EmbedCard attrs={attrs} height={height} title={title} aside={aside} at={attrs?.capturedAt} stamp={kept && `as of ${kept}`} still>
        <WorkspaceContext.Provider value={value}>
          <Widget color="A" opts={opts} onOptsChange={null} frozen={frozen} />
        </WorkspaceContext.Provider>
      </EmbedCard>
    )
  }
}
