// Where an added widget will land, shown before it lands: the Charts board's own preview, used by its
// rule. A widget that fits in empty space is placed at once; one that needs others to give up room is
// shown first, with the widgets that would shrink, and can be moved about before it is placed.
import GhostPreview from '../../charts/placement/GhostPreview'
import { nudgePlan } from '../../charts/placement/place'
import usePreferences from '../../../hooks/usePreferences'
import { COLS, ROWS } from './boardModel'
import { TYPES, typeName } from './widgetTypes'

const DIRS = ['up', 'down', 'left', 'right']

export default function AddGhost({ widgets, pending, setPending, onPlace, body, gap, rowHeight }) {
  const { prefs } = usePreferences()
  const moved = dir => nudgePlan(widgets, pending, dir, COLS, ROWS, TYPES)
  return (
    <GhostPreview bodyRef={{ current: body }} widgets={widgets} plan={pending} rowHeight={rowHeight} gap={gap} cols={COLS} light={prefs?.theme === 'light'}
      label={pending.extra?.opts?.screen?.name || typeName(pending.type)} onConfirm={onPlace} onCancel={() => setPending(null)}
      onNudge={dir => { const next = moved(dir); if (next) setPending({ ...pending, ...next }) }}
      arrows={Object.fromEntries(DIRS.map(dir => [dir, !!moved(dir)]))} />
  )
}
