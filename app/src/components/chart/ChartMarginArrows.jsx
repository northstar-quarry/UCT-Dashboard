// The margin arrows as a chart mounts them (owner 12-02): ChartMarginHandles plus the color picker a right-click (or a
// touch long-press) on an arrow opens. Every write goes through the host's one `onCommit(field, value)` door, the same
// one a drag and a double-click use: `handleColor` for a pick, the arrow's own margin field for "Reset this margin".
// Railed: ChartMarginArrows.test.jsx.
import { useCallback, useState } from 'react'
import ChartMarginHandles from './ChartMarginHandles'
import ChartMarginColorMenu from './ChartMarginColorMenu'

const FIELD_OF = { top: 'topMargin', bottom: 'bottomMargin', gap: 'rightMargin' }

export default function ChartMarginArrows(props) {
  const { handleColor, onCommit, onVerticalStart } = props
  const [menu, setMenu] = useState(null)   // { which, x, y, doc } while the picker is open
  const close = useCallback(() => setMenu(null), [])
  return (
    <>
      <ChartMarginHandles {...props} onHandleMenu={(which, x, y, doc) => setMenu({ which, x, y, doc })} />
      {menu && (
        <ChartMarginColorMenu x={menu.x} y={menu.y} doc={menu.doc || document} current={handleColor ?? null}
          onPick={(hex) => onCommit?.('handleColor', hex)}
          onResetMargin={() => {
            // a vertical margin is the handle's to author: release a live axis pin first, exactly as a double-click does
            if (menu.which !== 'gap') onVerticalStart?.()
            onCommit?.(FIELD_OF[menu.which], null)
          }}
          onClose={close} />
      )}
    </>
  )
}
