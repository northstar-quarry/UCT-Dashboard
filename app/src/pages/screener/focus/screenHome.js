// Where an open screen is kept, and how two copies of a screen are told apart.
import useScreenSpec, { SAVED_SCREEN_PARAM } from '../shell/useScreenSpec'
import { SPEC_PARAM } from '../shell/specUrl'
import { SHARED_SCREEN_PARAM } from '../screenShareLink'

export const POOL_KEYS = ['universe', 'list']

// The comparable part of a screen: its criteria, never its pool, sort or columns.
export function normalSpec(sp) {
  const f = (sp?.filters || []).filter(x => x && !POOL_KEYS.includes(x.key))
    .map(({ key, op, min, max, value, values }) => ({ key, op, min, max, value, values }))
    .sort((a, b) => String(a.key).localeCompare(String(b.key)))
  return JSON.stringify({ f, logic: sp?.logic || null, rank: sp?.rank || null })
}
// The named screen (starter or saved) the working spec came from, kept per tab so it
// survives List→Table→List and comes back on back/forward. Keyed by the normalised spec:
// a spec that no longer matches gets no name.
const NAMED_KEY = 'uct.screener.named'
const NAMED_MAX = 25
export function readNamed() {
  try { const v = JSON.parse(sessionStorage.getItem(NAMED_KEY) || '{}'); return v && typeof v === 'object' ? v : {} } catch { return {} }
}
export function rememberNamed(item) {
  if (!item?.spec) return
  try {
    const sig = normalSpec(item.spec)
    // One entry per screen id: a screen whose spec was saved over is not named at its old spec.
    const rest = Object.entries(readNamed()).filter(([k, v]) => k !== sig && String(v?.id) !== String(item.id))
    const next = Object.fromEntries([...rest.slice(-(NAMED_MAX - 1)), [sig, { id: item.id, name: item.name, kind: item.kind, spec: item.spec }]])
    sessionStorage.setItem(NAMED_KEY, JSON.stringify(next))
  } catch { /* private mode or full: the name is just not kept */ }
}

// Where a screen lives. The page keeps its one screen in the address bar; a Results widget brings a
// home of its own (workspace/widgetHome.js). One object for the life of the caller.
//   useSpec    the working screen's state (shell/useScreenSpec.js)
//   isBare     nothing is kept here yet, so the screen lands on one of the member's own
//   screen     the named screen the kept filters came from
//   nth        which of the member's pinned screens a bare one lands on (a board can hold several)
//   keep       a widget only: called with { spec, screen } once the member has set a screen here
//   ask, together   how the scan is asked for (hooks/useScreenerScan.js)
export const PAGE_HOME = Object.freeze({
  useSpec: useScreenSpec,
  isBare: () => {
    const q = new URLSearchParams(window.location.search)
    return ![SPEC_PARAM, SHARED_SCREEN_PARAM, SAVED_SCREEN_PARAM].some(k => q.has(k))
  },
  screen: baseSpec => readNamed()[normalSpec(baseSpec)] || null,
  nth: 0,
})
