() => {
  const lum = (c) => { const f = (v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4 }; return .2126 * f(c[0]) + .7152 * f(c[1]) + .0722 * f(c[2]) }
  const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true }); cv.canvas.width = cv.canvas.height = 1
  const rgba = (s) => { cv.clearRect(0, 0, 1, 1); cv.fillStyle = s; cv.fillRect(0, 0, 1, 1); const d = cv.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255] }
  const over = (a, b) => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3])).concat(1)
  const ground = (el) => { const st = []; for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.backgroundImage.includes('gradient') && !cs.backgroundSize.startsWith('2px')) { const ends = [...cs.backgroundImage.matchAll(/rgba?\([^()]*\)|#[0-9a-f]{3,8}/gi)].map(m => rgba(m[0])).filter(x => x[3] > .98); if (!ends.length) return null; return ends.map(g => { let q = g; for (const c of [...st].reverse()) q = over(c, q); return q }) } const c = rgba(cs.backgroundColor); if (c[3]) st.push(c); if (c[3] > .98) break } let g = [255, 255, 255, 1]; for (const c of st.reverse()) g = over(c, g); return [g] }
  const hidden = (el) => { for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) return true } return false }
  const top = (el) => { const r = el.getBoundingClientRect(); const x = r.left + Math.min(r.width / 2, 20), y = r.top + r.height / 2; if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false; const t = document.elementFromPoint(x, y); return !!t && (el.contains(t) || t.contains(el)) }
  const low = [], cut = [], out = []
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('[data-testid="journal-chart"] canvas, svg, nav, [aria-hidden="true"]')) continue
    const own = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim()); const ph = el.matches('input,textarea') && el.placeholder && !el.value
    if (!own.length && !ph) continue
    const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2 || hidden(el) || !top(el)) continue
    const words = (ph ? el.placeholder : own.map((n) => n.textContent.trim()).join(' ')).slice(0, 34)
    const cs = getComputedStyle(el, ph ? '::placeholder' : null); let op = 1; for (let e = el; e; e = e.parentElement) op *= +getComputedStyle(e).opacity
    const g = ground(el)
    if (g && !el.closest('[aria-disabled="true"], :disabled')) {
      const ink = rgba(cs.color); ink[3] *= op; const k = Math.min(...g.map(q => { const c = over(ink, q); const [a, d] = [lum(c), lum(q)].sort((x, y) => y - x); return (a + .05) / (d + .05) })); const px = parseFloat(cs.fontSize)
      if (k < (px >= 24 || (px >= 18.6 && +cs.fontWeight >= 700) ? 3 : 4.5)) low.push(`${words} ${k.toFixed(2)}`)
    }
    if (!ph && el.scrollWidth > el.clientWidth + 1 && cs.overflowX !== 'visible' && cs.textOverflow === 'ellipsis') cut.push(words)
    if (r.right > innerWidth + 1 && !el.closest('[class*=scroll], [class*=Scroll], table, [data-scroll-x]')) out.push(words)
  }
  for (const ln of document.body.innerText.split('\n')) if (/stopped working[.,]|\bundefined\b|\bNaN\b|\[object /.test(ln)) low.unshift('BROKEN ' + ln.trim().slice(0, 80))
  return { low: [...new Set(low)].slice(0, 12), cut: [...new Set(cut)].slice(0, 12), out: [...new Set(out)].slice(0, 8), wide: document.documentElement.scrollWidth > innerWidth + 1 ? document.documentElement.scrollWidth : 0 }
}
