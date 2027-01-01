import { render, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { writer } from '../../charts/widgets/portfolio/portfolioText'
import * as NV from '../../charts/widgets/portfolio/PortfolioViews'
import * as MV from './midViews.jsx'
import * as OV from './oldViews.jsx'
import { N, M, O } from './world.js'
export { NV, MV, OV }
const no = () => {}
export const V = { n: [NV, N], m: [MV, M], o: [OV, O] }
/** One tab drawn. `b`: what books() gives; `k`: n, m or o. */
export function draw(b, k, tab, more = {}) {
  cleanup()
  const [views, model] = V[k], C = views[tab]
  const view = { ...model.viewOf({}), ...more.view }
  const props = { book: b[k], view, today: b.today, session: b.session, f: writer(), set: no, open: no, menu: no, add: no, edit: no, setBalance: no, setMonth: no, setDay: no, find: '', setFind: no, month: null, day: null, linked: null, ...more }
  props.view = view
  return render(<MemoryRouter><C {...props} /></MemoryRouter>).container
}
const words = (el) => el.textContent.replace(/\s+/g, ' ').trim()
export function overview(b, k, more) {
  const el = draw(b, k, 'Overview', more)
  const tile = (label) => { const t = [...el.querySelectorAll('button, div')].find((x) => x.querySelector(':scope > small')?.textContent.startsWith(label) && x.querySelector(':scope > b')); return t ? t.querySelector('b').textContent : null }
  const path = el.querySelectorAll('svg[aria-label="Account value over time"] path')[1]
  return {
    value: el.querySelector('strong').textContent, hero: words(el.querySelector('em')),
    day: tile('Today'), week: tile('This week'), month: tile('This month'), year: tile('This year'), yearLabel: [...el.querySelectorAll('small')].find((x) => x.textContent.startsWith('This year'))?.textContent,
    open: tile('Open P&L'), closed: [...el.querySelectorAll('small')].filter((x) => x.textContent.startsWith('Closed')).map((x) => `${x.textContent}: ${x.parentElement.querySelector('b').textContent}`)[0],
    cash: tile('Cash'), points: path ? path.getAttribute('d').split('L').length : 0, color: path?.getAttribute('stroke') || null,
  }
}
export function calendar(b, k, more) {
  const el = draw(b, k, 'Calendar', more)
  const cells = {}, weeks = []
  for (const x of el.querySelectorAll('button, div')) {
    const sm = x.querySelector(':scope > small'), bo = x.querySelector(':scope > b')
    if (!sm || !bo) continue
    if (/^\d+$/.test(sm.textContent)) cells[sm.textContent] = bo.textContent
    if (sm.textContent === 'Week' && bo.textContent) weeks.push(bo.textContent)
  }
  const head = [...el.querySelectorAll('b')].find((x) => /^[A-Z][a-z]+ \d{4}$/.test(x.textContent))?.textContent
  const name = head?.split(' ')[0]
  const month = [...el.querySelectorAll('small')].find((x) => x.textContent === name)?.parentElement.querySelector('b').textContent
  const green = [...el.querySelectorAll('small')].find((x) => x.textContent === 'Green days')?.parentElement.querySelector('b').textContent
  const red = [...el.querySelectorAll('small')].find((x) => x.textContent === 'Red days')?.parentElement.querySelector('b').textContent
  const lines = [...el.querySelectorAll('button')].map(words).filter((t) => /(Sold|Covered) /.test(t))
  const rest = [...el.querySelectorAll('div')].map(words).filter((t) => /^Everything else that day/.test(t))[0] || null
  const none = /No trades closed that day/.test(el.textContent)
  return { head, cells, weeks, month, green, red, lines, rest, none, text: words(el) }
}
export const text = (el) => words(el)
