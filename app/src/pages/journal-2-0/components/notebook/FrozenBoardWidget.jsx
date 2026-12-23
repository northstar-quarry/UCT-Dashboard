import { useMemo } from 'react'
import { WorkspaceContext } from '../../../charts/WorkspaceContext'
import { frozenWorkspaceValue } from './frozenWorkspace'
import { embedAutoCaption } from '../../lib/widgetEmbedCore'
import styles from './FrozenBoardWidget.module.css'

/** One /charts widget inside a note: its own component, `frozen` on the captured params, under the inert workspace host.
 *  `look` is the member's own widget of that kind on the board (null = the widget's default for the site theme). */
export default function FrozenBoardWidget(props) {
  const { Widget, attrs, height = 320, look } = props
  const params = attrs?.params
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
