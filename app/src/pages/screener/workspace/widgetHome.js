// Where a Results widget's screen is kept: in the widget's own options (`opts.spec`, and `opts.screen`
// for the name it came from). The page's version of this is focus/screenHome.js PAGE_HOME.
//
// A widget with nothing kept opens on one of the member's pinned screens (`opts.nth`: which one, so
// two new lists on a board are two different lists). `visit` is a screen a link asked for (arrival.js):
// `{ spec, screen }`, or `{ state }` read from the address bar. It is shown in the widget and kept only
// if the member then changes something in it.
import { stateOfSpec, useSpecState } from '../shell/useScreenSpec'
import { normalSpec, readNamed } from '../focus/screenHome'

const nothing = () => {}
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
export const keptIn = opts => (isObj(opts?.spec) ? { spec: opts.spec, screen: isObj(opts.screen) ? opts.screen : null } : null)

function useKeptSpec(start, { viewColumnsFor }) {
  return { ...useSpecState(start, { viewColumnsFor }), flush: nothing } // no address bar, so nothing waits to be written
}

export function createWidgetHome({ opts, keep, ask, visit = null }) {
  const open = visit || keptIn(opts)
  const start = visit?.state || (open ? stateOfSpec(open.spec) : null)
  return Object.freeze({
    useSpec: args => useKeptSpec(start, args),
    isBare: () => !open,
    screen: baseSpec => (visit?.state ? readNamed()[normalSpec(baseSpec)] || null : open?.screen || null),
    nth: Number.isInteger(opts?.nth) && opts.nth > 0 ? opts.nth : 0,
    keep, ask, together: true,
  })
}
