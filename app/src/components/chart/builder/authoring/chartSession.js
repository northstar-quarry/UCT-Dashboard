// app/src/components/chart/builder/authoring/chartSession.js
//
// (2026-12-24) THE CHART'S SESSION VIEW, AS A TURN TELLS THE DOOR. The door's self-check reads the bars this view draws
// (api/services/door_chart_view.py): 'extended' | 'regular', or null when the surface holds no chart settings (the door
// then takes the chart default). ONE helper for every surface that sends a turn: the studio
// (`useIndicatorConversation`), the builder sheet's own box (`ConverseBox`) and the Agent's draft turns
// (`agent/capabilities/indicatorAuthoring.authoringCtx`). The rule itself is the chart's own
// (`viewSession.resolveShowExtended`: extended hours unless the chart turned them off); nothing here restates it.
import { resolveShowExtended } from '../../../../utils/viewSession'

/** The session view of the chart whose settings a surface holds: 'extended' | 'regular'; null with no settings. */
export function sessionOfSettings(settings) {
  if (!settings || typeof settings !== 'object') return null
  return resolveShowExtended(settings) ? 'extended' : 'regular'
}
