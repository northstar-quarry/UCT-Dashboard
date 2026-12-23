import { useMemo } from 'react'
import { WorkspaceContext } from '../../../charts/WorkspaceContext'
import { frozenWorkspaceValue } from './frozenWorkspace'
import { embedAutoCaption } from '../../lib/widgetEmbedCore'
import useBoardWidgetLook from './useBoardWidgetLook'
import styles from './FrozenBoardWidget.module.css'

/** The note version of one /charts widget: the real component, `frozen` on the captured params (its payload is built by
 *  charts/widgets/captures/<kind>Capture.js), under the inert workspace host, in the look of the member's own widget of
 *  that kind on the board (none = the widget's default for the site theme). */
export default function boardEmbed(Widget, type) {
  return function BoardWidgetEmbed({ attrs, height = 320 }) {
    const params = attrs?.params
    const look = useBoardWidgetLook(type)
    const value = useMemo(() => frozenWorkspaceValue({ symbol: params?.symbol || null }), [params?.symbol])
    const opts = useMemo(() => (look ? { settings: look } : {}), [look])
    const frozen = useMemo(() => params || {}, [params])
    return (
      <div className={styles.still} style={{ height }} role="figure" aria-label={embedAutoCaption(attrs)}>
        <WorkspaceContext.Provider value={value}>
          <Widget color="A" opts={opts} onOptsChange={null} frozen={frozen} />
        </WorkspaceContext.Provider>
      </div>
    )
  }
}
