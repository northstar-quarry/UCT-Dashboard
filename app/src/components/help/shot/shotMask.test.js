// What a picture of the page must not show (Release 3 spec C5, and the Release 3 fix): shot/shotMask.js, on a COPY of
// the page.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CHART_HIDDEN, CHART_HIDDEN_TRADES } from '../reportCopy'
import {
  ALWAYS_MASKED, AMOUNTS_MARK, BOOK_MARK, CANVAS_MARK, CHART_BLOCK_MARK, CHART_PLOT, HIDDEN_AMOUNT, NEUTRAL, NUMBER_BLANK_PATHS, PRIVATE_MARK,
  PRIVATE_PANEL_CODES, isColoured, maskCopy,
} from './shotMask'

const PAGE = `
  <nav><span id="acct">trader@local.dev</span></nav>
  <main>
    <p id="pnl" data-private>$12,345.67 <b id="pnl-in">up</b></p>
    <div id="pchart" data-private-chart><i id="pchart-in"></i></div>
    <span id="tone" data-private-tone style="background: rgb(0, 128, 0)">+2.4%</span>
    <section id="myh" data-code="MYH">
      <h3 id="myh-title">My history</h3>
      <p id="myh-row">NVDA 120 shares at 131.25, P&amp;L 1,204.50</p>
      <input id="myh-in" value="5000">
      <select id="myh-sel"><option selected>25%</option><option>50%</option></select>
      <canvas id="myh-canvas"></canvas>
      <img id="myh-img" data-shot-canvas="">
      <style id="myh-style">.a{width:100px}</style>
    </section>
    <section id="news" data-code="NEWS"><p id="news-row" style="color: rgb(22, 163, 74)">NVDA up 4.2% on 1,200,000 shares</p><canvas id="news-canvas"></canvas><svg id="news-svg"></svg><div id="news-bar" style="width: 63%"></div></section>
    <div id="pos" data-report-private><label>Account size</label><input id="pos-in" value="250000"><span id="pos-risk">Risk $1,250 (0.5%)</span></div>
    <div id="qr" data-report-mask><b id="qr-in">code</b></div>
    <code id="secret" data-report-mask>JBSWY3DPEHPK3PXP</code>
    <div id="token" data-testid="personal-api-new-token">uct_pat_abc123</div>
    <p id="mail-line">Write to help@local.dev or Help.Desk+1@Local.Dev for more.</p>
    <p id="broker">Fidelity account ****1234 synced. Schwab ···· 5678. Also xxxx9012.</p>
    <input id="mail-in" value="m@local.dev">
    <textarea id="mail-ta">reach me at m@local.dev</textarea>
    <input id="pw" type="password" value="hunter2">
    <input id="plain-in" value="NVDA">
    <p id="plain">Bought 100 NVDA at 131.25</p>
  </main>
`

let original
let copy
const $ = (id) => copy.querySelector('#' + id)
const text = (id) => $(id).textContent
const style = (id, prop) => $(id).style.getPropertyValue(prop)
const isImportant = (id, prop) => $(id).style.getPropertyPriority(prop) === 'important'
const B = (n) => '•'.repeat(n)
const M = HIDDEN_AMOUNT
/** A colour as the test's DOM may hand it back: the hex it was set with, or its rgb() form. */
const rgbOf = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`
const is = (value, hex) => value === hex || value === rgbOf(hex)
/** Everything about the live page a mask could change: its markup and what its fields hold. */
const fingerprint = (root) => JSON.stringify([root.innerHTML, [...root.querySelectorAll('input, textarea, select')].map((f) => f.value)])
/** A page of its own, masked: returns the root. */
const masked = (html, options = { hideAmounts: true }) => {
  const root = document.createElement('div')
  root.innerHTML = html
  maskCopy(root, options)
  return root
}
/**
 * A private panel as the capture hands it over: the page's own elements carry no inline style here (their colours
 * come from classes), the copy carries each one's computed style inline (`styles`: id to css), and origOf pairs
 * each copy with its original, except the ids in `lost`.
 */
function captured(html, styles = {}, lost = []) {
  const page = document.createElement('div')
  page.innerHTML = `<section data-code="MYH">${html}</section>`
  const twin = page.cloneNode(true)
  const pairs = new WeakMap()
  const from = [page, ...page.querySelectorAll('*')]
  const to = [twin, ...twin.querySelectorAll('*')]
  to.forEach((el, i) => { if (!lost.includes(el.id)) pairs.set(el, from[i]) })
  for (const [id, css] of Object.entries(styles)) twin.querySelector('#' + id).setAttribute('style', css)
  const before = page.innerHTML
  maskCopy(twin, { hideAmounts: true, origOf: (el) => pairs.get(el) || null })
  expect(page.innerHTML).toBe(before)                 // the originals are read, never written
  return { page, twin, q: (id) => twin.querySelector('#' + id) }
}
/** One private panel holding html, masked: returns the panel. */
const inBook = (html, options) => masked(`<section data-code="MYH">${html}</section>`, options).firstElementChild

beforeEach(() => {
  original = document.createElement('div')
  original.innerHTML = PAGE
  document.body.appendChild(original)
  // the copy the capture library makes: a clone whose fields carry their value as an attribute
  copy = original.cloneNode(true)
})
afterEach(() => { original.remove() })

describe('with "Hide my amounts" on', () => {
  it('rule 1: a private value keeps its box and becomes a block; what is inside it is hidden', () => {
    const done = maskCopy(copy, { hideAmounts: true })
    for (const id of ['pnl', 'pchart']) {
      expect(style(id, 'color')).toBe('transparent')
      expect(isImportant(id, 'color')).toBe(true)
      expect(style(id, 'background')).toMatch(/6a6a6a|106, 106, 106/)
      expect(style(id, 'visibility')).toBe('visible')
      expect(isImportant(id, 'visibility')).toBe(true)
    }
    expect(style('pnl-in', 'visibility')).toBe('hidden')
    expect(style('pchart-in', 'visibility')).toBe('hidden')
    expect(done.amounts).toBeGreaterThan(0)
  })

  it('rule 1: the block is as wide for one amount as for another (its number is the fixed mark underneath)', () => {
    maskCopy(copy, { hideAmounts: true })
    expect(text('pnl')).toBe(`${M} up`)
    const small = masked('<b data-private>$5</b>').firstElementChild.textContent
    const large = masked('<b data-private>-$12,345,678.90</b>').firstElementChild.textContent
    expect(small).toBe(M)
    expect(large).toBe(M)
  })

  it('rule 2: a private tone loses its colour (green or red is the private part)', () => {
    maskCopy(copy, { hideAmounts: true })
    expect(style('tone', 'background')).toMatch(/2a2b2f|42, 43, 47/)
    expect(style('tone', 'background')).not.toMatch(/0, 128, 0/)
    expect(style('tone', 'background-image')).toBe('none')
    expect(isImportant('tone', 'background')).toBe(true)
  })

  it('rule 3: in a private Terminal panel every number is the fixed mark; labels and symbols stay', () => {
    maskCopy(copy, { hideAmounts: true })
    expect(text('myh-row')).toBe(`NVDA ${M} shares at ${M}, P&L ${M}`)
    expect(text('myh-title')).toBe('My history')
    // fields lose their value; a select shows no chosen option; a chart drawn on a canvas is hidden
    expect($('myh-in').hasAttribute('value')).toBe(false)
    expect($('myh-in').value).toBe('')
    expect($('myh-sel').querySelector('option[selected]')).toBeNull()
    expect(style('myh-canvas', 'visibility')).toBe('hidden')
    expect(style('myh-img', 'visibility')).toBe('hidden')
    // a style sheet inside the panel is not text to blank
    expect(text('myh-style')).toBe('.a{width:100px}')
  })

  it('rule 3: a panel that is not the member\'s book is left alone: its numbers, its colours, its charts, its bars', () => {
    maskCopy(copy, { hideAmounts: true })
    expect(text('news-row')).toBe('NVDA up 4.2% on 1,200,000 shares')
    expect(style('news-row', 'color')).toBe('rgb(22, 163, 74)')
    expect(style('news-canvas', 'visibility')).toBe('')
    expect(style('news-svg', 'visibility')).toBe('')
    expect(style('news-bar', 'visibility')).toBe('')
    expect($('news').hasAttribute(BOOK_MARK)).toBe(false)
    expect(text('plain')).toBe('Bought 100 NVDA at 131.25')
  })

  it('rule 3: a container marked data-report-private (the position calculator)', () => {
    maskCopy(copy, { hideAmounts: true })
    expect($('pos-in').hasAttribute('value')).toBe(false)
    expect(text('pos-risk')).toBe(`Risk ${M} ${M}`)
  })

  it('rule 3: on /portfolio-heat every number in <main> goes, and nothing outside it', () => {
    maskCopy(copy, { hideAmounts: true, pathname: '/portfolio-heat' })
    expect(text('plain')).toBe(`Bought ${M} NVDA at ${M}`)
    expect(text('news-row')).toBe(`NVDA up ${M} on ${M} shares`)
    expect($('plain-in').hasAttribute('value')).toBe(false)
    expect(NUMBER_BLANK_PATHS).toEqual(['/portfolio-heat'])
  })

  it('every private panel code is covered, by its own code', () => {
    expect(PRIVATE_PANEL_CODES).toEqual(['SIZE', 'CHK', 'PLAN', 'PERF', 'MYH', 'RISK', 'DROP', 'ALRT', 'RSCH', 'ASK'])
    for (const code of PRIVATE_PANEL_CODES) {
      const page = masked(`<section data-code="${code}"><p>Equity 104,220.18</p></section><section data-code="x${code}"><p>Volume 9,000</p></section>`)
      expect(page.querySelectorAll('p')[0].textContent).toBe(`Equity ${M}`)
      expect(page.querySelectorAll('p')[1].textContent).toBe('Volume 9,000')
    }
  })

  it('⛔ the "What if the market drops" panel (DROP) prints the member\'s dollars: it is a private panel', () => {
    const panel = masked('<section data-code="DROP"><p role="status">A 10% drop would cost your open positions about $4,820 (3.1% of the account).</p></section>').firstElementChild
    expect(panel.textContent).toBe(`A ${M} drop would cost your open positions about ${M} (${M} of the account).`)
    expect(panel.textContent).not.toMatch(/\d|\$|%/)
  })
})

describe('⛔ a box around an amount is as wide as the mark, never as wide as the amount (seen on the real screen)', () => {
  // The capture writes each element's measured width into the copy. Left there, the grey block of "$100,000.00" stayed
  // wider than the block of "$0.00", and the Terminal's "-5%" chip narrower than its "-10%" chip.
  const width = (el) => [el.style.getPropertyValue('width'), el.style.getPropertyPriority('width')]

  it('a chip or a cell that holds only an amount lets go of the width the capture measured for it', () => {
    const { q } = captured('<button id="c1">-5%</button><button id="c2">-10%</button><span id="worth">$110,860</span>',
      { c1: 'width: 35px', c2: 'width: 41px', worth: 'width: 64.2px' })
    for (const id of ['c1', 'c2', 'worth']) expect(width(q(id))).toEqual(['auto', 'important'])
    expect(q('c1').textContent).toBe(q('c2').textContent)
  })

  it('so does a small box some way around it: a badge with its word', () => {
    const { q } = captured('<span id="badge"><span id="row"><b id="n">+$1,250.00</b> today</span></span>',
      { badge: 'width: 118px', row: 'width: 110px', n: 'width: 70px' })
    for (const id of ['n', 'row', 'badge']) expect(width(q(id))).toEqual(['auto', 'important'])
  })

  it('a sentence, a card or a column keeps the width the page gave it', () => {
    const { q } = captured('<div id="col"><p id="s">If the market fell 10%, your stocks would lose about <b id="n">$14,857</b> of what they are worth now.</p></div>',
      { col: 'width: 560px', s: 'width: 540px', n: 'width: 52px' })
    expect(width(q('n'))).toEqual(['auto', 'important'])
    expect(width(q('s'))).toEqual(['540px', ''])
    expect(width(q('col'))).toEqual(['560px', ''])
  })

  it('no further up than four boxes, and never the panel itself', () => {
    const { q } = captured('<i id="a5"><i id="a4"><i id="a3"><i id="a2"><i id="a1">$5</i></i></i></i></i>',
      { a1: 'width: 9px', a2: 'width: 9px', a3: 'width: 9px', a4: 'width: 9px', a5: 'width: 9px' })
    for (const id of ['a1', 'a2', 'a3', 'a4']) expect(width(q(id))).toEqual(['auto', 'important'])
    expect(width(q('a5'))).toEqual(['9px', ''])
    const small = masked('<section data-code="MYH" style="width: 420px"><b>$5</b></section>').firstElementChild
    expect(small.textContent).toBe(M)
    expect(width(small)).toEqual(['420px', ''])
  })

  it('an element with no amount in it keeps its width', () => {
    const { q } = captured('<span id="sym">NVDA</span><span id="n">$5</span>', { sym: 'width: 48px', n: 'width: 20px' })
    expect(width(q('sym'))).toEqual(['48px', ''])
    expect(width(q('n'))).toEqual(['auto', 'important'])
  })

  it('rule 1: the grey block of a private value is as wide for $0.00 as for $100,000.00', () => {
    const page = document.createElement('div')
    page.innerHTML = '<span id="big" data-private="">$100,000.00</span><span id="zero" data-private="">$0.00</span>'
      + '<span id="nest" data-private=""><b id="in">$2,000.00</b> <small>default</small></span>'
      + '<div id="long" data-private="">Your account was worth $100,000.00 at the start of the year, before any trade.</div>'
      + '<div id="pc" data-private-chart=""><canvas></canvas></div>'
    const twin = page.cloneNode(true)
    const q = (id) => twin.querySelector('#' + id)
    const widths = { big: '78.3px', zero: '30.1px', nest: '120px', in: '62px', long: '600px', pc: '300px' }
    for (const [id, w] of Object.entries(widths)) q(id).setAttribute('style', 'width: ' + w)
    maskCopy(twin, { hideAmounts: true })
    for (const id of ['big', 'zero', 'nest', 'in']) expect(width(q(id))).toEqual(['auto', 'important'])
    expect(q('big').textContent).toBe(q('zero').textContent)
    expect(width(q('long'))).toEqual(['600px', ''])            // a block around a sentence keeps its box
    expect(width(q('pc'))).toEqual(['300px', ''])              // a private chart keeps its box
  })

  it('a private value in a grid cell hugs its text too, on the side the text was on (the column keeps its measured width)', () => {
    const page = document.createElement('div')
    page.innerHTML = '<div style="display: grid; grid-template-columns: 12px 1136px 77.8438px 60px">'
      + '<span id="left" data-private="" style="width: 77.8438px">$100,000.00</span>'
      + '<span id="right" data-private="" style="width: 77.8438px; text-align: right">$100,000.00</span>'
      + '<span id="mid" data-private="" style="width: 77.8438px; text-align: center">$100,000.00</span></div>'
      + '<section data-code="MYH"><button id="chip" style="width: 35px; text-align: center">-5%</button><span id="sym" style="width: 48px">NVDA</span></section>'
    maskCopy(page, { hideAmounts: true })
    const side = (id) => [page.querySelector('#' + id).style.getPropertyValue('justify-self'), page.querySelector('#' + id).style.getPropertyPriority('justify-self')]
    expect(side('left')).toEqual(['start', 'important'])
    expect(side('right')).toEqual(['end', 'important'])
    expect(side('mid')).toEqual(['center', 'important'])
    expect(side('chip')).toEqual(['center', 'important'])
    expect(side('sym')).toEqual(['', ''])
  })

  it('with the switch off nothing lets go of its width', () => {
    const page = document.createElement('div')
    page.innerHTML = '<span id="big" data-private="" style="width: 78.3px">$100,000.00</span><section data-code="MYH"><button id="c1" style="width: 35px">-5%</button></section>'
    maskCopy(page, { hideAmounts: false })
    expect(width(page.querySelector('#big'))).toEqual(['78.3px', ''])
    expect(width(page.querySelector('#c1'))).toEqual(['35px', ''])
  })
})

describe('⛔ rule 3a: a hidden amount is ONE fixed mark, the same for every value', () => {
  it('the mark is three bullets, and carries no digit', () => {
    expect(M).toBe(B(3))
  })

  it.each([
    ['5', M],
    ['12,345,678.90', M],
    ['0.01', M],
    ['+$1,250.00', M],
    ['-$480', M],
    ['$-480', M],
    ['−12.5%', M],
    ['+250%', M],
    ['(1,234.50)', M],
    ['($480)', M],
    ['$1.2M', M],
    ['4.8K', M],
    ['€3,5', M],
    ['- $480', M],
    ['3.4K shares', `${M} shares`],
    ['Entry · 1,200 sh', `Entry · ${M} sh`],
    ['Stop · -$480', `Stop · ${M}`],
    ['Target · +$960 · 1:2.00R', `Target · ${M} · ${M}:${M}R`],
    ['Risk $1,250 (0.5%)', `Risk ${M} ${M}`],
    ['P&L: -1,204.50.', `P&L: ${M}.`],
    ['Up 2.4%, then down.', `Up ${M}, then down.`],
    ['10-20', `${M}-${M}`],
    ['NVDA-120', `NVDA-${M}`],
    ['2026-12-24 09:30', `${M}-${M}-${M} ${M}:${M}`],
    ['EMA21', `EMA${M}`],
    ['▲ 2.4%', ` ${M}`],
    ['No numbers here', 'No numbers here'],
  ])('%s reads as %s', (before, after) => {
    const p = inBook(`<p></p>`).firstElementChild
    p.textContent = before
    maskCopy(p.parentNode.parentNode, { hideAmounts: true })
    expect(p.textContent).toBe(after)
  })

  it('a gain and a loss, a small figure and a large one, are the same text', () => {
    const cells = [...inBook('<table><tr><td>+12.40</td><td>-12,345,678.90</td><td>(7)</td><td>$0</td><td>99.9%</td><td>▼ 3</td></tr></table>').querySelectorAll('td')]
    expect(cells.map((c) => c.textContent.trim())).toEqual([M, M, M, M, M, M])
    expect(cells.map((c) => c.textContent).join('|')).not.toMatch(/[-+−()$%\d▲▼]/)
  })

  it('the mark is drawn in the one neutral ink, whatever the value\'s own colour was', () => {
    const book = inBook('<div id="g" style="color: rgb(22, 163, 74)">+120</div><div id="r" style="color: rgb(220, 38, 38)">-80</div><div id="n">15</div>')
    const inks = ['g', 'r', 'n'].map((id) => book.querySelector('#' + id).style.getPropertyValue('color'))
    for (const ink of inks) expect(is(ink, NEUTRAL.ink)).toBe(true)
    expect(new Set(inks).size).toBe(1)
    expect(book.querySelector('#n').style.getPropertyPriority('color')).toBe('important')
    expect(is(book.querySelector('#g').style.getPropertyValue('-webkit-text-fill-color') || NEUTRAL.ink, NEUTRAL.ink)).toBe(true)
  })

  it('a sign in an element of its own goes with its number, in line or apart', () => {
    const line = inBook('<p id="a"><span>+</span><span>2.4%</span></p><p id="b"><i>−</i> <b>$480</b></p>')
    expect(line.querySelector('#a').textContent).toBe(M)
    expect(line.querySelector('#b').textContent.trim()).toBe(M)
    const apart = inBook('<div id="s">−</div><div id="v">480</div><div id="arrow">▲</div><div id="dash">-</div>')
    expect(apart.querySelector('#s').textContent).toBe('')
    expect(apart.querySelector('#v').textContent).toBe(M)
    expect(apart.querySelector('#arrow').textContent).toBe('')
    expect(apart.querySelector('#dash').textContent).toBe('')
  })

  it('a value that starts its own text with a hyphen is a loss, even right after a label', () => {
    const p = inBook('<p><span>Total</span><span>-120</span></p>').firstElementChild
    expect(p.textContent).toBe(`Total${M}`)
    // React writes {label}{value} as text nodes side by side
    const q = document.createElement('p')
    q.append(document.createTextNode('Day '), document.createTextNode('-'), document.createTextNode('1,204.50'))
    const book = document.createElement('section')
    book.setAttribute('data-code', 'PERF')
    book.append(q)
    maskCopy(book, { hideAmounts: true })
    expect(q.textContent).toBe(`Day ${M}`)
  })

  it('a number split across elements (1,<b>204</b>.50) is one mark, not three', () => {
    const p = inBook('<p>P&amp;L 1,<b>204</b>.50 today</p>').firstElementChild
    expect(p.textContent).toBe(`P&L ${M} today`)
  })
})

describe('⛔ rule 3b: inside a private surface colour says nothing', () => {
  const ROW = '<table><tr><td id="g">+120</td><td id="r">-80</td><td id="label">Label</td><td id="named">Win</td><td id="odd">Odd</td></tr></table>'
  const tone = (rgb, tint) => `color: ${rgb}; background-color: ${tint}; border-left-color: ${rgb}; border-left-style: solid; border-left-width: 3px`
  const STYLES = {
    g: tone('rgb(22, 163, 74)', 'rgba(22, 163, 74, 0.12)'),
    r: tone('rgb(220, 38, 38)', 'rgba(220, 38, 38, 0.12)'),
    label: tone('rgb(230, 228, 220)', 'rgb(20, 21, 19)'),
    named: 'color: green',
    odd: 'color: oklch(0.7 0.2 150)',
  }

  it('green and red become the same grey: text, fill and border', () => {
    const { twin, q } = captured(ROW, STYLES)
    const g = q('g').style
    const r = q('r').style
    for (const [prop, hex] of [['color', NEUTRAL.ink], ['background-color', NEUTRAL.fill], ['border-left-color', NEUTRAL.line]]) {
      expect([prop, is(g.getPropertyValue(prop), hex)]).toEqual([prop, true])
      expect(g.getPropertyValue(prop)).toBe(r.getPropertyValue(prop))
      expect(g.getPropertyPriority(prop)).toBe('important')
    }
    expect(twin.innerHTML).not.toMatch(/22, 163, 74|220, 38, 38/)
  })

  it('what was already a grey is left as it was', () => {
    const label = captured(ROW, STYLES).q('label').style
    expect(label.getPropertyValue('color')).toBe('rgb(230, 228, 220)')
    expect(label.getPropertyValue('background-color')).toBe('rgb(20, 21, 19)')
    expect(label.getPropertyValue('border-left-color')).toBe('rgb(230, 228, 220)')
    expect(label.getPropertyPriority('color')).toBe('')
  })

  it('a colour it cannot read (a name, oklch) is treated as a colour, never let through', () => {
    const { q } = captured(ROW, STYLES)
    expect(is(q('named').style.getPropertyValue('color'), NEUTRAL.ink)).toBe(true)
    expect(is(q('odd').style.getPropertyValue('color'), NEUTRAL.ink)).toBe(true)
  })

  it('a gradient and a coloured glow go; a grey shadow stays', () => {
    const { q } = captured('<div id="heat">63%</div><div id="glow">x</div><div id="soft">y</div>', {
      heat: 'background-image: linear-gradient(90deg, rgb(22, 163, 74) 63%, transparent 63%)',
      glow: 'box-shadow: rgb(22, 163, 74) 0px 0px 8px 0px',
      soft: 'box-shadow: rgba(0, 0, 0, 0.4) 0px 2px 6px 0px',
    })
    expect(q('heat').style.getPropertyValue('background-image')).toBe('none')
    expect(q('glow').style.getPropertyValue('box-shadow')).toBe('none')
    expect(q('soft').style.getPropertyValue('box-shadow')).toMatch(/rgba\(0, 0, 0, 0\.4\)/)
  })

  it('a plain clone (no originals handed over) is flattened the same way', () => {
    const book = inBook('<div id="g" style="color: rgb(22, 163, 74)">+120</div><div id="r" style="color: rgb(220, 38, 38)">-80</div>')
    expect(is(book.querySelector('#g').style.getPropertyValue('color'), NEUTRAL.ink)).toBe(true)
    expect(book.querySelector('#g').style.getPropertyValue('color')).toBe(book.querySelector('#r').style.getPropertyValue('color'))
  })

  it.each([
    ['rgb(22, 163, 74)', true], ['rgba(220, 38, 38, 0.12)', true], ['#dc2626', true], ['#0f0', true], ['green', true],
    ['oklch(0.7 0.2 150)', true], ['var(--gain)', true], ['rgb(201 168 76)', true],
    ['rgb(230, 228, 220)', false], ['rgba(0, 0, 0, 0.4)', false], ['#1b1c1f', false], ['#fff', false], ['white', false],
    ['transparent', false], ['rgba(22, 163, 74, 0)', false], ['currentcolor', false], ['', false], ['inherit', false],
  ])('isColoured(%s) is %s', (value, coloured) => {
    expect(isColoured(value)).toBe(coloured)
  })
})

describe('⛔ rule 3c: inside a private surface nothing is drawn from a value', () => {
  const DRAWN = '<svg id="spark"></svg><canvas id="cv"></canvas><img id="shot" data-shot-canvas=""><progress id="prog" value="63" max="100"></progress>'
    + '<meter id="met" value="0.63"></meter><div id="aria" role="progressbar" aria-valuenow="63"></div><input id="range" type="range" value="63">'
    + '<div class="track"><div id="bar" style="width: 63%"></div></div>'
    + '<div class="track"><div id="bar2" style="width: 4%"></div></div>'
    + '<div id="filled" style="width: 63%; background-color: rgb(22, 163, 74)">63%</div>'
    + '<div id="row" style="--pct: 63%"><span id="fill"></span><b id="name">Win rate</b></div>'
    + '<div id="spacer"></div><img id="logo" style="width: 16px"><input id="field" style="width: 80px" value="1"><button id="btn" style="width: 24px"></button>'

  it('charts, sparklines, progress bars, meters and sliders are hidden', () => {
    const book = inBook(DRAWN)
    for (const id of ['spark', 'cv', 'shot', 'prog', 'met', 'aria', 'range']) {
      expect([id, book.querySelector('#' + id).style.getPropertyValue('visibility')]).toEqual([id, 'hidden'])
      expect(book.querySelector('#' + id).style.getPropertyPriority('visibility')).toBe('important')
    }
  })

  it('a bar sized by an inline style is hidden, a wide one and a narrow one alike', () => {
    const book = inBook(DRAWN)
    expect(book.querySelector('#bar').style.getPropertyValue('visibility')).toBe('hidden')
    expect(book.querySelector('#bar2').style.getPropertyValue('visibility')).toBe('hidden')
  })

  it('a bar that holds its own label keeps the label (as the mark) and loses its fill', () => {
    const filled = inBook(DRAWN).querySelector('#filled')
    expect(filled.textContent).toBe(M)
    expect(filled.style.getPropertyValue('visibility')).toBe('')
    expect(filled.style.getPropertyValue('background-color')).toBe('transparent')
    expect(filled.style.getPropertyValue('background-image')).toBe('none')
  })

  it('a bar sized by a custom property on the element above it is hidden too; the label beside it stays', () => {
    const book = inBook(DRAWN)
    expect(book.querySelector('#fill').style.getPropertyValue('visibility')).toBe('hidden')
    expect(book.querySelector('#name').style.getPropertyValue('visibility')).toBe('')
    expect(book.querySelector('#name').textContent).toBe('Win rate')
  })

  it('what is not drawn from a value stays: an empty element with no inline style, a logo, a field, a button', () => {
    const book = inBook(DRAWN)
    for (const id of ['spacer', 'logo', 'field', 'btn']) {
      expect([id, book.querySelector('#' + id).style.getPropertyValue('visibility')]).toEqual([id, ''])
    }
  })

  it('in a real capture the page\'s inline style is read from the ORIGINAL (the copy\'s own is the library\'s)', () => {
    // the library writes every element's computed size inline: the copy alone cannot tell a bar from a spacer
    const computed = 'width: 120px; height: 8px'
    const { q } = captured('<div id="bar" style="width: 63%"></div><div id="plain"></div><div id="lost"></div>', { bar: computed, plain: computed, lost: computed }, ['lost'])
    expect(q('bar').style.getPropertyValue('visibility')).toBe('hidden')
    expect(q('plain').style.getPropertyValue('visibility')).toBe('')
    // ⛔ an element with no original to ask is treated as drawn from a value
    expect(q('lost').style.getPropertyValue('visibility')).toBe('hidden')
  })
})

describe('rule 3e: every private surface is marked for the picture\'s style sheet (::before and ::after show nothing there)', () => {
  it('the panel, the marked container and, on /portfolio-heat, <main>', () => {
    maskCopy(copy, { hideAmounts: true, pathname: '/portfolio-heat' })
    expect($('myh').hasAttribute(BOOK_MARK)).toBe(true)
    expect($('pos').hasAttribute(BOOK_MARK)).toBe(true)
    expect(copy.querySelector('main').hasAttribute(BOOK_MARK)).toBe(true)
    expect(BOOK_MARK).toBe('data-shot-book')
  })

  it('with the switch off nothing is marked', () => {
    maskCopy(copy, { hideAmounts: false })
    expect(copy.querySelector('[' + BOOK_MARK + ']')).toBeNull()
  })
})

describe('⛔ rule 3f: the chart behind an open position tool', () => {
  const CHARTS = `
    <div id="chartA">
      <div id="legendA">NVDA 131.25</div>
      <div id="plotA" data-guide="chart.plot" style="width: 640px; height: 360px"><table><tr><td><canvas id="cA1"></canvas><img id="cA2" data-shot-canvas=""></td></tr></table></div>
      <canvas id="overlayA"></canvas>
      <div id="tool" data-report-private><label>Account size</label><input value="250000"><span id="tool-risk">Risk $1,250</span></div>
    </div>
    <div id="chartB"><div id="plotB" data-guide="chart.plot"><canvas id="cB"></canvas></div></div>
  `
  let page
  let twin
  beforeEach(() => {
    page = document.createElement('div')
    page.innerHTML = CHARTS
    twin = page.cloneNode(true)
  })
  const q = (id) => twin.querySelector('#' + id)

  it('its plot is emptied in the copy and says, in the picture, that the chart is hidden', () => {
    const done = maskCopy(twin, { hideAmounts: true })
    const plot = q('plotA')
    expect(plot.querySelector('canvas')).toBeNull()                       // the pixels that held "Stop · -$480" are gone
    expect(plot.querySelector('[' + CANVAS_MARK + ']')).toBeNull()
    expect(plot.children).toHaveLength(1)
    const block = plot.firstElementChild
    expect(block.hasAttribute(CHART_BLOCK_MARK)).toBe(true)
    expect(block.textContent).toBe('Chart hidden: your position tool is open')
    expect(block.textContent).toBe(CHART_HIDDEN)
    expect(is(block.style.getPropertyValue('color'), NEUTRAL.ink)).toBe(true)
    expect(block.style.getPropertyValue('height')).toBe('100%')
    // the words start at the block's left edge: the position tool's own panel lies over the right of its chart
    expect(block.style.getPropertyValue('justify-content')).toBe('flex-start')
    expect(block.style.getPropertyValue('text-align')).toBe('left')
    expect(plot.style.getPropertyValue('height')).toBe('360px')           // the plot keeps its room
    expect(q('overlayA').style.getPropertyValue('visibility')).toBe('hidden')
    expect(q('tool-risk').textContent).toBe(`Risk ${M}`)
    expect(done.amounts).toBeGreaterThan(0)
  })

  it('only that chart: one with no position tool open is kept', () => {
    maskCopy(twin, { hideAmounts: true })
    expect(q('plotB').querySelector('#cB')).toBeTruthy()
    expect(q('plotB').querySelector('[' + CHART_BLOCK_MARK + ']')).toBeNull()
    expect(q('cB').style.getPropertyValue('visibility')).toBe('')
    expect(q('legendA').textContent).toBe('NVDA 131.25')                  // public prices beside the chart stay
  })

  it('the switch off: the chart is kept as it was', () => {
    maskCopy(twin, { hideAmounts: false })
    expect(q('plotA').querySelector('#cA1')).toBeTruthy()
    expect(q('plotA').querySelector('#cA2')).toBeTruthy()
    expect(twin.querySelector('[' + CHART_BLOCK_MARK + ']')).toBeNull()
    expect(q('overlayA').style.getPropertyValue('visibility')).toBe('')
  })

  it('the app\'s privacy mode hides it whatever the switch says', () => {
    maskCopy(twin, { hideAmounts: false, privacyOn: true })
    expect(q('plotA').firstElementChild.textContent).toBe(CHART_HIDDEN)
  })

  it('a page with a chart and no position tool keeps every chart', () => {
    q('tool').remove()
    maskCopy(twin, { hideAmounts: true })
    expect(twin.querySelector('[' + CHART_BLOCK_MARK + ']')).toBeNull()
    expect(q('cA1')).toBeTruthy()
  })

  it('a position tool with no chart around it changes no chart (and is still masked itself)', () => {
    const lone = masked('<div data-report-private><span>Risk $1,250</span></div><div data-guide="other"><canvas></canvas></div>')
    expect(lone.querySelector('[' + CHART_BLOCK_MARK + ']')).toBeNull()
    expect(lone.querySelector('span').textContent).toBe(`Risk ${M}`)
  })

  it('the live page is not touched, and the words carry no em dash', () => {
    const before = page.innerHTML
    maskCopy(twin, { hideAmounts: true })
    expect(page.innerHTML).toBe(before)
    expect(CHART_HIDDEN).not.toMatch(/—|\.\.\./)
    expect(CHART_PLOT).toBe('[data-guide="chart.plot"]')
  })
})

describe('⛔ rule 3g: a chart that draws the member\'s own trades on its canvas (Release 4)', () => {
  // chartJ: a StockChart whose canvas carries the Journal's markers ("L 100 @ $12.34"): its own container says so.
  // chartK: a chart with no trades on it. chartT: one with a position tool open and no trades.
  const CHARTS = `
    <div id="chartJ" data-report-amounts="" data-live-badge="live">
      <div id="legendJ">NVDA 131.25</div>
      <div id="plotJ" data-guide="chart.plot" style="width: 640px; height: 360px"><table><tr><td><canvas id="cJ1"></canvas><img id="cJ2" data-shot-canvas=""></td></tr></table></div>
      <canvas id="overlayJ"></canvas>
    </div>
    <div id="chartK" data-live-badge="live"><div id="legendK">AAPL 272.88</div><div id="plotK" data-guide="chart.plot"><canvas id="cK"></canvas></div><canvas id="overlayK"></canvas></div>
    <div id="chartT">
      <div id="plotT" data-guide="chart.plot"><canvas id="cT"></canvas></div>
      <div id="toolT" data-report-private><span id="toolT-risk">Risk $1,250</span></div>
    </div>
  `
  let page
  let twin
  beforeEach(() => {
    page = document.createElement('div')
    page.innerHTML = CHARTS
    twin = page.cloneNode(true)
  })
  const q = (id) => twin.querySelector('#' + id)

  it('its plot is emptied in the copy and says, in the picture, that the chart shows the member\'s trades', () => {
    const done = maskCopy(twin, { hideAmounts: true })
    const plot = q('plotJ')
    expect(plot.querySelector('canvas')).toBeNull()                       // the pixels that held "L 100 @ $12.34" are gone
    expect(plot.querySelector('[' + CANVAS_MARK + ']')).toBeNull()
    expect(plot.children).toHaveLength(1)
    const block = plot.firstElementChild
    expect(block.hasAttribute(CHART_BLOCK_MARK)).toBe(true)
    expect(block.textContent).toBe('Chart hidden: it shows your trades')
    expect(block.textContent).toBe(CHART_HIDDEN_TRADES)
    // the same block as the position tool's: the neutral ink, the plot's whole room, the words from the left edge
    expect(is(block.style.getPropertyValue('color'), NEUTRAL.ink)).toBe(true)
    expect(is(block.style.getPropertyValue('background-color'), NEUTRAL.block)).toBe(true)
    expect(block.style.getPropertyValue('height')).toBe('100%')
    expect(block.style.getPropertyValue('justify-content')).toBe('flex-start')
    expect(block.style.getPropertyValue('text-align')).toBe('left')
    expect(plot.style.getPropertyValue('height')).toBe('360px')           // the plot keeps its room
    expect(q('overlayJ').style.getPropertyValue('visibility')).toBe('hidden')   // a drawing layer beside the plot
    expect(done.amounts).toBeGreaterThan(0)
  })

  it('only that chart: one with no trades on it is kept, and the public price beside the hidden one stays', () => {
    maskCopy(twin, { hideAmounts: true })
    expect(q('plotK').querySelector('#cK')).toBeTruthy()
    expect(q('plotK').querySelector('[' + CHART_BLOCK_MARK + ']')).toBeNull()
    expect(q('cK').style.getPropertyValue('visibility')).toBe('')
    expect(q('overlayK').style.getPropertyValue('visibility')).toBe('')
    expect(q('legendJ').textContent).toBe('NVDA 131.25')
    expect(q('legendK').textContent).toBe('AAPL 272.88')
  })

  it('the switch off: the chart is kept as it was', () => {
    const done = maskCopy(twin, { hideAmounts: false })
    expect(q('plotJ').querySelector('#cJ1')).toBeTruthy()
    expect(q('plotJ').querySelector('#cJ2')).toBeTruthy()
    expect(twin.querySelector('[' + CHART_BLOCK_MARK + ']')).toBeNull()
    expect(q('overlayJ').style.getPropertyValue('visibility')).toBe('')
    expect(done.amounts).toBe(0)
  })

  it('the app\'s privacy mode hides it whatever the switch says', () => {
    maskCopy(twin, { hideAmounts: false, privacyOn: true })
    expect(q('plotJ').firstElementChild.textContent).toBe(CHART_HIDDEN_TRADES)
    expect(q('plotJ').querySelector('canvas')).toBeNull()
  })

  it('a chart that has lost the mark (its trades are no longer drawn) is kept', () => {
    q('chartJ').removeAttribute('data-report-amounts')
    maskCopy(twin, { hideAmounts: true })
    expect(q('plotJ').querySelector('#cJ1')).toBeTruthy()
    expect(q('plotJ').querySelector('[' + CHART_BLOCK_MARK + ']')).toBeNull()
    expect(q('overlayJ').style.getPropertyValue('visibility')).toBe('')
  })

  it('each chart says its own reason: trades on one, a position tool open on another', () => {
    maskCopy(twin, { hideAmounts: true })
    expect(q('plotJ').firstElementChild.textContent).toBe(CHART_HIDDEN_TRADES)
    expect(q('plotT').firstElementChild.textContent).toBe(CHART_HIDDEN)
    expect(twin.querySelectorAll('[' + CHART_BLOCK_MARK + ']')).toHaveLength(2)
    expect(q('toolT-risk').textContent).toBe(`Risk ${M}`)
  })

  it('a chart that is both (trades drawn, and its position tool open) is replaced once, by one block', () => {
    const both = document.createElement('div')
    both.innerHTML = `
      <section id="cell">
        <div id="chart" data-report-amounts=""><div id="plot" data-guide="chart.plot"><canvas></canvas></div><canvas id="layer"></canvas></div>
        <div data-report-private><span>Risk $1,250</span></div>
      </section>`
    maskCopy(both, { hideAmounts: true })
    const plot = both.querySelector('#plot')
    expect(plot.children).toHaveLength(1)
    expect(both.querySelectorAll('[' + CHART_BLOCK_MARK + ']')).toHaveLength(1)
    expect([CHART_HIDDEN, CHART_HIDDEN_TRADES]).toContain(plot.firstElementChild.textContent)
    expect(plot.firstElementChild.textContent).toBe(CHART_HIDDEN)         // the first rule's sentence stays
    expect(both.querySelector('#layer').style.getPropertyValue('visibility')).toBe('hidden')
  })

  it('every plot under the marked container goes, and a marked container whose chart has not drawn yet changes nothing else', () => {
    const two = masked('<div data-report-amounts=""><div id="p1" data-guide="chart.plot"><canvas></canvas></div><div id="p2" data-guide="chart.plot"><canvas></canvas></div></div><p id="other">NVDA 131.25</p>')
    expect([...two.querySelectorAll('[' + CHART_BLOCK_MARK + ']')].map((b) => b.parentElement.id)).toEqual(['p1', 'p2'])
    expect(two.querySelector('canvas')).toBeNull()
    const none = masked('<div id="c" data-report-amounts=""><span id="load">Loading NVDA</span></div><p id="other">NVDA 131.25</p>')
    expect(none.querySelector('[' + CHART_BLOCK_MARK + ']')).toBeNull()
    expect(none.querySelector('#load').textContent).toBe('Loading NVDA')
    expect(none.querySelector('#other').textContent).toBe('NVDA 131.25')
  })

  it('the copy handed over IS the marked chart: it is still found', () => {
    const chart = document.createElement('div')
    chart.setAttribute('data-report-amounts', '')
    chart.innerHTML = '<div id="p" data-guide="chart.plot"><canvas></canvas></div>'
    maskCopy(chart, { hideAmounts: true })
    expect(chart.querySelector('#p').firstElementChild.textContent).toBe(CHART_HIDDEN_TRADES)
  })

  it('the live page is not touched; the mark and the words are the ones the chart and the copy file hold', () => {
    const before = page.innerHTML
    maskCopy(twin, { hideAmounts: true })
    expect(page.innerHTML).toBe(before)
    expect(AMOUNTS_MARK).toBe('data-report-amounts')
    expect(CHART_HIDDEN_TRADES).not.toMatch(/—|\.\.\./)
    expect(CHART_HIDDEN_TRADES).not.toBe(CHART_HIDDEN)
  })
})

describe('always, whatever the switch says', () => {
  for (const hideAmounts of [true, false]) {
    describe(hideAmounts ? 'switch on' : 'switch off', () => {
      it('rule 4: what is marked data-report-mask, and the newly made API token, are blanked', () => {
        const done = maskCopy(copy, { hideAmounts })
        for (const id of ['qr', 'secret', 'token']) {
          expect(style(id, 'color')).toBe('transparent')
          expect(style(id, 'background')).toMatch(/6a6a6a|106, 106, 106/)
        }
        expect(style('qr-in', 'visibility')).toBe('hidden')
        expect(done.always).toBeGreaterThan(0)
        expect(ALWAYS_MASKED).toBe('[data-report-mask], [data-testid="personal-api-new-token"]')
      })

      it('rule 5: email addresses become bullets, in text and in fields', () => {
        maskCopy(copy, { hideAmounts })
        expect(text('acct')).toBe(B(12))
        expect(text('mail-line')).toBe(`Write to ${B(12)} or ${B(12)} for more.`)
        expect($('mail-in').getAttribute('value')).toBe(B(11))
        expect($('mail-in').value).toBe(B(11))
        expect($('mail-ta').value).toBe(`reach me at ${B(11)}`)
        expect(copy.innerHTML).not.toMatch(/@local\.dev/i)
      })

      it.each([
        ['in line: a name in bold, the rest plain', '<p><b>jo</b>@local.dev</p>'],
        ['in line: three elements', '<p><span>jo</span><span>@</span><i>local.dev</i></p>'],
        ['in line: the domain split at its dot', '<p>jo@local<span>.dev</span></p>'],
        ['apart: the name and "@" in one block, the domain in the next', '<div><div>jo@</div><div>local.dev</div></div>'],
        ['apart: the name in one block, "@" and the domain in the next', '<div><div>jo</div><div>@local.dev</div></div>'],
        ['apart: three blocks', '<div><div>jo</div><div>@</div><div>local.dev</div></div>'],
      ])('⛔ rule 5: an address split across elements, %s', (_name, html) => {
        const root = masked(html, { hideAmounts })
        expect(root.textContent).toBe(B(12))
        expect(root.textContent).not.toMatch(/jo|@|local|dev/)
      })

      it('⛔ rule 5: an address React wrote as text nodes side by side ({name}@{domain})', () => {
        const p = document.createElement('p')
        p.append(document.createTextNode('Signed in as '), document.createTextNode('jo'), document.createTextNode('@'), document.createTextNode('local.dev'))
        const root = document.createElement('div')
        root.append(p)
        maskCopy(root, { hideAmounts })
        expect(p.textContent).toBe(`Signed in as ${B(12)}`)
      })

      it('rule 5: a label in the block before an address is not taken for part of it', () => {
        const root = masked('<table><tr><td id="k">Email</td><td id="v">jo@local.dev</td></tr></table>', { hideAmounts })
        expect(root.querySelector('#k').textContent).toBe('Email')
        expect(root.querySelector('#v').textContent).toBe(B(12))
      })

      it('rule 6: broker account numbers, as the brokers send them masked', () => {
        maskCopy(copy, { hideAmounts })
        expect(text('broker')).toBe(`Fidelity account ${B(8)} synced. Schwab ${B(8)}. Also ${B(8)}.`)
        expect(copy.textContent).not.toMatch(/1234|5678|9012/)
      })

      it.each([
        ['Acct ending 4821', `Acct ending ${B(4)}`],
        ['Account ending in 4821', `Account ending in ${B(4)}`],
        ['Fidelity brokerage ending 4821 synced', `Fidelity brokerage ending ${B(4)} synced`],
        ['Visa card ends with 4242.', `Visa card ends with ${B(4)}.`],
        ['ACCT ENDING: 4821', `ACCT ENDING: ${B(4)}`],
        ['Account #12345678', `Account #${B(8)}`],
        ['Acct: 1234-5678', `Acct: ${B(8)}`],
        ['Account number 12345678', `Account number ${B(8)}`],
        ['Account no. 44821', `Account no. ${B(5)}`],
      ])('⛔ rule 6: "%s" loses its digits', (before, after) => {
        const p = masked('<p></p>', { hideAmounts: false }).firstElementChild
        p.textContent = before
        maskCopy(p.parentNode, { hideAmounts })
        expect(p.textContent).toBe(after)
        expect(p.textContent).not.toMatch(/\d/)
      })

      it('rule 6: the account word and its digits in two elements', () => {
        const root = masked('<dl><dt>Account</dt><dd>ending 4821</dd></dl><p><b>Acct</b> <span>ending</span> <span>4821</span></p>', { hideAmounts })
        expect(root.querySelector('dd').textContent).toBe(`ending ${B(4)}`)
        expect(root.querySelector('p').textContent).toBe(`Acct ending ${B(4)}`)
      })

      it('rule 6: in a field too', () => {
        const root = masked('<input id="f" value="Acct ending 4821">', { hideAmounts })
        expect(root.querySelector('#f').getAttribute('value')).toBe(`Acct ending ${B(4)}`)
      })

      it.each([
        'Week ending 2026',
        'Volume 4821',
        'Account size 250000',
        'Account value: $104,220.18',
        'Accounts 1234',
        'Scorecard ending 4821',
      ])('rule 6 leaves "%s" alone outside the member\'s book (no account number in it)', (line) => {
        const p = masked('<p></p>', { hideAmounts: false }).firstElementChild
        p.textContent = line
        maskCopy(p.parentNode, { hideAmounts })
        expect(p.textContent).toBe(line)
      })

      it('rule 7: a password field holds nothing', () => {
        maskCopy(copy, { hideAmounts })
        expect($('pw').hasAttribute('value')).toBe(false)
        expect($('pw').value).toBe('')
      })

      it('a field with nothing to hide keeps its value', () => {
        maskCopy(copy, { hideAmounts })
        expect($('plain-in').getAttribute('value')).toBe('NVDA')
      })
    })
  }
})

describe('the switch off', () => {
  it('rules 1 to 3 do nothing', () => {
    const done = maskCopy(copy, { hideAmounts: false, privacyOn: false })
    expect(done.amounts).toBe(0)
    expect($('pnl').getAttribute('style')).toBeNull()
    expect(text('pnl')).toBe('$12,345.67 up')
    expect($('pchart').getAttribute('style')).toBeNull()
    expect(style('tone', 'background')).toMatch(/0, 128, 0/)
    expect(text('myh-row')).toBe('NVDA 120 shares at 131.25, P&L 1,204.50')
    expect($('myh-in').getAttribute('value')).toBe('5000')
    expect($('myh-sel').querySelector('option[selected]')).not.toBeNull()
    expect(style('myh-canvas', 'visibility')).toBe('')
    expect($('pos-in').getAttribute('value')).toBe('250000')
    expect(text('pos-risk')).toBe('Risk $1,250 (0.5%)')
  })

  it('⛔ the app\'s privacy mode forces rules 1 to 3 all the same', () => {
    const done = maskCopy(copy, { hideAmounts: false, privacyOn: true })
    expect(done.amounts).toBeGreaterThan(0)
    expect(style('pnl', 'color')).toBe('transparent')
    expect(style('tone', 'background')).toMatch(/2a2b2f|42, 43, 47/)
    expect(text('myh-row')).toBe(`NVDA ${M} shares at ${M}, P&L ${M}`)
    expect($('pos-in').hasAttribute('value')).toBe(false)
  })
})

describe('⛔ the live page is never touched', () => {
  it.each([
    ['switch on', { hideAmounts: true }],
    ['switch off', { hideAmounts: false }],
    ['privacy mode', { hideAmounts: false, privacyOn: true }],
    ['the whole-page rule', { hideAmounts: true, pathname: '/portfolio-heat' }],
    ['with the originals handed over', { hideAmounts: true, origOf: (el) => (el.id ? document.getElementById(el.id) : null) }],
  ])('%s: the original nodes are as they were', (_name, options) => {
    const before = fingerprint(original)
    const done = maskCopy(copy, options)
    expect(done.always).toBeGreaterThan(0)          // the mask did run
    expect(fingerprint(original)).toBe(before)
    expect(fingerprint(copy)).not.toBe(before)
  })
})

describe('edges', () => {
  it('the copy\'s own root can carry a mark', () => {
    const root = document.createElement('div')
    root.setAttribute(PRIVATE_MARK, '')
    root.innerHTML = '<p>Size 250,000</p><img data-shot-canvas="">'
    maskCopy(root, { hideAmounts: true })
    expect(root.querySelector('p').textContent).toBe(`Size ${M}`)
    expect(root.querySelector(`[${CANVAS_MARK}]`).style.getPropertyValue('visibility')).toBe('hidden')
    expect(CANVAS_MARK).toBe('data-shot-canvas')
    expect(PRIVATE_MARK).toBe('data-report-private')
  })
  it('nothing to mask, or no copy at all: zeros, no throw', () => {
    expect(maskCopy(null)).toEqual({ amounts: 0, always: 0 })
    const empty = document.createElement('div')
    empty.innerHTML = '<p>Nothing here</p>'
    expect(maskCopy(empty, { hideAmounts: true })).toEqual({ amounts: 0, always: 0 })
    expect(empty.innerHTML).toBe('<p>Nothing here</p>')
  })
  it('a long page of text is read once and written back in order (many matches in one node, and across nodes)', () => {
    const p = inBook('<p>1 <b>2</b> 3 <i>4</i> 5, a@local.dev b@local.dev</p>').firstElementChild
    expect(p.textContent).toBe(`${M} ${M} ${M} ${M} ${M}, ${B(11)} ${B(11)}`)
  })
})
