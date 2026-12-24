// What a picture of the page must not show (Release 3 spec C5): shot/shotMask.js, on a COPY of the page.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ALWAYS_MASKED, CANVAS_MARK, NUMBER_BLANK_PATHS, PRIVATE_MARK, PRIVATE_PANEL_CODES, maskCopy } from './shotMask'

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
    <section id="news" data-code="NEWS"><p id="news-row">NVDA up 4.2% on 1,200,000 shares</p><canvas id="news-canvas"></canvas></section>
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
/** Everything about the live page a mask could change: its markup and what its fields hold. */
const fingerprint = (root) => JSON.stringify([root.innerHTML, [...root.querySelectorAll('input, textarea, select')].map((f) => f.value)])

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

  it('rule 2: a private tone loses its colour (green or red is the private part)', () => {
    maskCopy(copy, { hideAmounts: true })
    expect(style('tone', 'background')).toMatch(/2a2b2f|42, 43, 47/)
    expect(style('tone', 'background')).not.toMatch(/0, 128, 0/)
    expect(style('tone', 'background-image')).toBe('none')
    expect(isImportant('tone', 'background')).toBe(true)
  })

  it('rule 3: in a private Terminal panel the numbers are bullets; labels and symbols stay', () => {
    maskCopy(copy, { hideAmounts: true })
    expect(text('myh-row')).toBe(`NVDA ${B(3)} shares at ${B(4)} P&L ${B(4)}`)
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

  it('rule 3: a panel that is not the member\'s book is left alone', () => {
    maskCopy(copy, { hideAmounts: true })
    expect(text('news-row')).toBe('NVDA up 4.2% on 1,200,000 shares')
    expect(style('news-canvas', 'visibility')).toBe('')
    expect(text('plain')).toBe('Bought 100 NVDA at 131.25')
  })

  it('rule 3: a container marked data-report-private (the position calculator)', () => {
    maskCopy(copy, { hideAmounts: true })
    expect($('pos-in').hasAttribute('value')).toBe(false)
    expect(text('pos-risk')).toBe(`Risk $${B(4)} (${B(3)}%)`)
  })

  it('rule 3: on /portfolio-heat every number in <main> goes, and nothing outside it', () => {
    maskCopy(copy, { hideAmounts: true, pathname: '/portfolio-heat' })
    expect(text('plain')).toBe(`Bought ${B(3)} NVDA at ${B(4)}`)
    expect(text('news-row')).toBe(`NVDA up ${B(3)}% on ${B(4)} shares`)
    expect($('plain-in').hasAttribute('value')).toBe(false)
    expect(NUMBER_BLANK_PATHS).toEqual(['/portfolio-heat'])
  })

  it('every private panel code is covered, by its own code', () => {
    expect(PRIVATE_PANEL_CODES).toEqual(['SIZE', 'CHK', 'PLAN', 'PERF', 'MYH', 'RISK'])
    for (const code of PRIVATE_PANEL_CODES) {
      const page = document.createElement('div')
      page.innerHTML = `<section data-code="${code}"><p>Equity 104,220.18</p></section><section data-code="x${code}"><p>Volume 9,000</p></section>`
      maskCopy(page, { hideAmounts: true })
      expect(page.querySelectorAll('p')[0].textContent).toBe(`Equity ${B(4)}`)
      expect(page.querySelectorAll('p')[1].textContent).toBe('Volume 9,000')
    }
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

      it('rule 6: broker account numbers, as the brokers send them masked', () => {
        maskCopy(copy, { hideAmounts })
        expect(text('broker')).toBe(`Fidelity account ${B(8)} synced. Schwab ${B(8)}. Also ${B(8)}.`)
        expect(copy.textContent).not.toMatch(/1234|5678|9012/)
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
    expect(text('myh-row')).toBe(`NVDA ${B(3)} shares at ${B(4)} P&L ${B(4)}`)
    expect($('pos-in').hasAttribute('value')).toBe(false)
  })
})

describe('⛔ the live page is never touched', () => {
  it.each([
    ['switch on', { hideAmounts: true }],
    ['switch off', { hideAmounts: false }],
    ['privacy mode', { hideAmounts: false, privacyOn: true }],
    ['the whole-page rule', { hideAmounts: true, pathname: '/portfolio-heat' }],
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
    expect(root.querySelector('p').textContent).toBe(`Size ${B(4)}`)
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
})
