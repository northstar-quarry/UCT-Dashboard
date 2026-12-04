// CAPABILITY REGRESSION · a member's saved CHART TEMPLATE, said by its NAME, reaches chart.applyTemplate (AUDIT-2 NO-GO on
// #3861 at 3c7e7878d5: chart.applyTemplate joined chart-template save / delete in chartSetup, and "switch this chart to my
// Swing", "load Swing on this chart", "apply Swing", "put my Swing setup on this chart" lost it — chartSetup is selected by
// "template" / "look like", never by a template's name). The member's own names route, as their layouts, lists, screens and
// indicator templates already do (routing.js NAME_GROUPS, routingNames): a saved template's NAME brings the group its apply
// lives in. No new words. Both routers, the real routed request (testing/route.js: the call useAgent makes).
import { describe, it, expect } from 'vitest'
import { registerCatalog } from './testing/registry'
import { routedNames } from './testing/route'
import { selectGroups, groupOfAction, routingNames } from '../../routing'
import { MANIFEST_CONTRACT } from '../../capabilities'
import { panelHost } from './testing/harness'
import { pinClock } from './testing/clock'

pinClock()
await registerCatalog()

const APPLY = 'chart.applyTemplate'
// the board ONE, with the member's saved templates in prefs exactly as the product stores them (JSON strings)
const withTemplates = (chart = [], indicator = []) => {
  const h = panelHost('ONE')
  const prefs = { chart_templates: JSON.stringify(chart.map(name => ({ name, settings: {} }))), indicator_templates: JSON.stringify(indicator.map(name => ({ name, studies: [] }))) }
  return { ...h, prefs: { ...(h.prefs || {}), read: () => ({ ...(h.prefs?.read?.() || {}), ...prefs }) } }
}
const AUDIT_ROWS = ['switch this chart to my Swing', 'load Swing on this chart', 'apply Swing', 'put my Swing setup on this chart']

describe('a saved chart template, named, reaches chart.applyTemplate', () => {
  it('routingNames reads the chart templates\' names (with the indicator templates\')', () => {
    const names = routingNames(withTemplates(['Swing', 'Earnings Day'], ['Momentum Pack']))
    expect(names.templates).toEqual(expect.arrayContaining(['Swing', 'Earnings Day', 'Momentum Pack']))
  })
  for (const text of [...AUDIT_ROWS, 'make it look like my Earnings Day', 'earnings day on the left chart please']) {
    const tpl = /earnings day/i.test(text) ? 'Earnings Day' : 'Swing'
    it(`v1 selection: "${text}" (template "${tpl}" saved) selects ${APPLY}'s group`, () => {
      const names = routingNames(withTemplates([tpl]))
      expect(selectGroups(text, { names }).selected).toContain(groupOfAction(APPLY))
    })
    for (const v2 of [false, true]) {
      it(`${v2 ? 'v2' : 'v1'} routed request: "${text}" carries ${APPLY}, within budget`, () => {
        const { names, overBudget } = routedNames(text, { host: withTemplates([tpl]), v2 })
        expect(names).toContain(APPLY)
        expect(overBudget).not.toContain(groupOfAction(APPLY))
        expect(names.length).toBeLessThanOrEqual(MANIFEST_CONTRACT.routingThreshold)
      })
    }
  }
  // INTENDED (no template of that name): a word that names no saved template is no evidence of a template. "apply Swing" with
  // nothing saved is NOT recognised as a template request — chart.applyTemplate would only refuse it ("You have no saved chart
  // templates yet"), and the routed request names chartSetup ("apply, save or delete chart templates") for need_groups. What
  // it must NOT do is take a template group from a word that only happens to be a layout / list / indicator-template name.
  it('no saved chart template called Swing: "apply Swing" is not routed as a template request (no name evidence)', () => {
    const names = routingNames(withTemplates([]))
    expect(names.templates).toEqual([])
    expect(selectGroups('apply Swing', { names }).selected).not.toContain(groupOfAction(APPLY))
  })
  it('a chart template NAME is matched as a name (whole words), never as a fragment of another word', () => {
    const names = routingNames(withTemplates(['Swing']))
    expect(selectGroups('show me the swingers list', { names }).selected).not.toContain(groupOfAction(APPLY))
  })
  it('unreadable template prefs never throw and never route (fail closed: no names)', () => {
    const h = panelHost('ONE')
    const bad = { ...h, prefs: { read: () => ({ chart_templates: '{not json', indicator_templates: 'also not json' }) } }
    expect(routingNames(bad).templates).toEqual([])
    const throws = { ...h, prefs: { read: () => { throw new Error('prefs down') } } }
    expect(routingNames(throws).templates).toEqual([])
  })
  it('a saved template entry with no name gives no name (never an undefined / null name)', () => {
    const h = panelHost('ONE')
    const odd = { ...h, prefs: { read: () => ({ chart_templates: JSON.stringify([{ name: 'Swing' }, { settings: {} }, null]) }) } }
    expect(routingNames(odd).templates).toEqual(['Swing'])
  })
  it('one unreadable pref does not hide the other\'s names', () => {
    const h = panelHost('ONE')
    const half = { ...h, prefs: { read: () => ({ chart_templates: '{not json', indicator_templates: JSON.stringify([{ name: 'Momentum Pack' }]) }) } }
    expect(routingNames(half).templates).toEqual(['Momentum Pack'])
  })
})
