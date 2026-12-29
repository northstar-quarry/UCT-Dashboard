"""Open Journal screens in a real browser, put each through many themes, and report what cannot be read or ignores the theme.

    python tools/journal_theme_sweep.py --base http://127.0.0.1:8132 --state state.json --surfaces surfaces.json \
        --out sweep --looks main --sizes 1440x900

WHY. Five visual passes checked the Journal at many screen sizes and never in another theme, so on every light theme the
bar was white on white, the cards stayed black and the figures were black on black, and nobody's test said so. A unit test
can prove a token's contrast; only a browser can say what is really behind a word.

WHAT IT READS, per screen, theme and size:
  unreadable  text whose contrast against the pixels actually behind it is under 4.5 (3.0 when large, and for icons)
  stuck       a colour that is the same in a dark and in a light theme (a fixed colour in the code), on text, a fill or a line
  cut         a word cut off with no ellipsis and nothing to scroll
  covered     a word with another element drawn over it
  wide        a page that scrolls sideways
  broken      a piece that says it stopped working, a raw "undefined" or "NaN", a script error (a card that broke is a quiet line in
              good colours: every other check here called it clean, 2026-12-29)
  through     a list that shows round its own pinned row once it is scrolled: in a strip above the headings (a scroller's padding is
              not covered by what is pinned in it), or through headings without a ground
The background is the most common colour among the pixels of the word's own box in the screenshot, so a gradient, a canvas,
an overlay or a transparent stack is measured as it is drawn, never as the stylesheet says.

THEMES are switched inside the open page the way Layout does it (data-theme, data-app-theme and the theme's own inline
tokens, from `--themes`, a JSON written from styles/appThemes.js), so sixty themes cost sixty screenshots, not sixty loads.
A board theme, a colour set or a widget's own colours come from preferences, so those looks load the page again.

LOCAL ONLY: it refuses a base that is not this computer. It never saves anything: every write to the preferences is
answered here and never reaches the server.  `--self-check` proves each check can fail.
"""
from __future__ import annotations

import argparse
import asyncio
import io
import json
import pathlib
import re
import sys
import time
from collections import Counter, defaultdict

LOCAL = re.compile(r"^http://(127\.0\.0\.1|localhost|\[::1\]):\d+$")
# components/Guard.jsx's sentence ("Market breadth stopped working."), not a Help question that ends in the same words
BROKEN = re.compile(r"stopped working[.,]|\bundefined\b|\bNaN\b|\[object ")
MAIN_LOOKS = ["oled", "dark", "light", "uct:navy", "uct:cream", "uct:forest", "uct:ember", "uct:sunlight"]
# `|chart=white`: the member's own chart is a light one (Chart settings), whatever the app wears. Its title row, its loading block and
# every panel over it then stand on white in a dark app: that is where words went missing on 2026-12-29.
WHITE_CHART = {"background": "#ffffff", "bgMode": "solid", "textColor": "#1f2328", "grid": {"color": "rgba(0,0,0,0.08)", "visible": True},
               "header": {"colors": {"title": "#000000", "legend": "#000000", "dayChangeUp": "#17a917", "dayChangeDown": "#db000b"}}, "settingsVersion": 2}

# ── what the page is asked ──────────────────────────────────────────────────────────────────────────────────────────
COLLECT = r"""
() => {
  const out = { texts: [], paint: [], wide: 0 }
  const vw = innerWidth, vh = innerHeight
  const parse = (() => { const c = document.createElement('canvas'); c.width = c.height = 1; const g = c.getContext('2d', { willReadFrequently: true }); const memo = new Map()
    return v => { if (memo.has(v)) return memo.get(v); let m = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(v), r
      if (m) r = [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]]
      else { g.clearRect(0, 0, 1, 1); g.fillStyle = '#000'; g.fillStyle = v; g.fillRect(0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data; r = [d[0], d[1], d[2], d[3] / 255] }
      memo.set(v, r); return r } })()
  const nice = e => { const cl = (e.getAttribute && e.getAttribute('class') || '').split(/\s+/).map(c => { const m = /^_([A-Za-z0-9]+)_[a-z0-9]+_\d+$/.exec(c); return m ? m[1] : c }).filter(c => c && c.length < 26)[0]; const id = e.dataset && (e.dataset.testid || e.dataset.part); return e.tagName.toLowerCase() + (id ? `[${id}]` : cl ? '.' + cl : '') }
  const path = e => { const p = []; for (let n = e, i = 0; n && n !== document.body && i < 5; n = n.parentElement, i++) p.unshift(nice(n)); return p.join(' > ') }
  const S = new Map(); const cs = e => { let s = S.get(e); if (!s) S.set(e, s = getComputedStyle(e)); return s }
  const shown = e => e.checkVisibility ? e.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }) : true
  // the part of a box its scrollers and clipped parents let through; and whether a fade lies over it
  const seen = (e, r) => { let x0 = r.left, y0 = r.top, x1 = r.right, y1 = r.bottom, fade = false
    for (let n = e; n && n !== document.documentElement; n = n.parentElement) { const s = cs(n)
      if (s.overflowX !== 'visible' || s.overflowY !== 'visible') { const b = n.getBoundingClientRect(); x0 = Math.max(x0, b.left); x1 = Math.min(x1, b.right); y0 = Math.max(y0, b.top); y1 = Math.min(y1, b.bottom)
        const m = s.maskImage || s.webkitMaskImage; if (m && m !== 'none' && (r.bottom > b.bottom - 34 || r.right > b.right - 34 || r.left < b.left + 34)) fade = true }
      else { const m = s.maskImage || s.webkitMaskImage; if (m && m !== 'none') { const b = n.getBoundingClientRect(); if (r.bottom > b.bottom - 34 || r.right > b.right - 60 || r.left < b.left + 34) fade = true } }
      if (s.position === 'fixed') break }
    return { x0: Math.max(0, x0), y0: Math.max(0, y0), x1: Math.min(vw, x1), y1: Math.min(vh, y1), fade } }
  const opac = e => { let o = 1; for (let n = e; n; n = n.parentElement) o *= +cs(n).opacity; return o }
  const off = e => !!e.closest(':disabled,[aria-disabled="true"],[inert]')
  // the app's own left menu and the floating Compass cluster are not the Journal's: their colours are another page's work
  const chrome = [...document.querySelectorAll('nav')].filter(n => !n.closest('main')); document.querySelectorAll('[class*="navScrim"],[class*="orbCluster"],[class*="brandLogo"]').forEach(n => chrome.push(n))
  const skip = e => !!e.closest('[data-sweep-skip],script,style,noscript,template') || chrome.some(c => c.contains(e))
  // A window, a menu, a pinned heading or the shade behind a window lies over the page on purpose: what is under it is neither
  // read nor judged. Anything else over a word is a fault ("covered").
  const LAYER = '[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[role=tooltip],[popover]'
  const layered = (n, e) => { for (let a = n; a && !a.contains(e); a = a.parentElement) { const p = cs(a).position; if (p === 'fixed' || p === 'sticky' || a.matches(LAYER)) return true } return false }
  // what is painted over a point above `e`: a see-through layer, or a sibling mark of the same drawing, covers nothing
  const coverOf = (e, x, y) => { for (let n = e; n; n = n.parentElement) if (cs(n).pointerEvents === 'none') { const top = document.elementFromPoint(x, y); return top && !top.contains(e) && layered(top, e) ? top : null }
    for (const n of document.elementsFromPoint(x, y)) { if (n === e || e.contains(n) || n.contains(e)) return null
      if (n.ownerSVGElement && n.ownerSVGElement === e.ownerSVGElement) continue
      const s = cs(n); if (+s.opacity < 0.05 || opac(n) < 0.05) continue
      if (parse(s.backgroundColor)[3] > 0.3 || s.backgroundImage !== 'none' || /^(img|video|canvas|svg|path|circle|rect)$/i.test(n.tagName) || [...n.childNodes].some(c => c.nodeType === 3 && c.data.trim())) return n }
    return null }
  const add = (e, kind, colour, r0, text) => { const r = seen(e, r0); const w = r.x1 - r.x0, h = r.y1 - r.y0; if (w < 3 || h < 5) return
    const s = cs(e); const cover = coverOf(e, (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2); if (cover && layered(cover, e)) return
    const row = { k: kind, x: r.x0, y: r.y0, w, h, c: parse(colour), o: opac(e), fs: parseFloat(s.fontSize), fw: +s.fontWeight || 400, t: (text || '').trim().slice(0, 48), p: path(e), off: off(e), fade: r.fade, cover: cover && path(cover), blur: /blur\(/.test(s.filter) }
    if (row.c[3] * row.o < 0.06) return                         // drawn invisible on purpose (an empty tick)
    out.texts.push(row); return row }
  const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); const rng = document.createRange()
  for (let n; (n = tw.nextNode());) { if (!n.data.trim()) continue; const e = n.parentElement; if (!e || skip(e) || !shown(e)) continue
    rng.selectNodeContents(n); const rs = [...rng.getClientRects()].filter(r => r.width > 1 && r.height > 1); if (!rs.length) continue
    const r = rs[0]; if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw || r.width < 2) continue
    const st = cs(e); if (st.clipPath !== 'none' && r.width < 3) continue
    const svg = e.namespaceURI === 'http://www.w3.org/2000/svg'
    const row = add(e, svg ? 'svgtext' : 'text', svg ? st.fill : (st.webkitTextFillColor || st.color), r, n.data)
    const box = e.getBoundingClientRect(); const last = rs[rs.length - 1]
    if (!svg && (st.overflowX === 'hidden' || st.overflowX === 'clip') && st.textOverflow !== 'ellipsis' && st.whiteSpace.includes('nowrap') && last.right > box.right + 2 && row && box.width > 6) row.cut = Math.round(last.right - box.right) }
  for (const e of document.querySelectorAll('input,textarea')) { if (skip(e) || !shown(e)) continue; const r = e.getBoundingClientRect(); if (r.width < 8 || r.bottom < 0 || r.top > vh || ['checkbox', 'radio', 'range', 'color', 'file', 'hidden'].includes(e.type)) continue
    const inner = { left: r.left + 8, top: r.top + 3, right: r.right - 4, bottom: r.bottom - 3 }
    if (e.value) add(e, 'value', cs(e).color, inner, e.value); else if (e.placeholder) add(e, 'placeholder', getComputedStyle(e, '::placeholder').color, inner, e.placeholder) }
  for (const e of document.querySelectorAll('button svg,a svg,[role=button] svg,[role=tab] svg,[role=menuitem] svg')) { if (skip(e) || !shown(e)) continue; const r = e.getBoundingClientRect(); if (r.width < 6 || r.width > 44 || r.bottom < 0 || r.top > vh) continue
    const ink = n => { const s = cs(n); return [s.stroke, s.fill].find(v => v && v !== 'none' && !v.startsWith('url') && parse(v)[3] > 0.2) }
    const own = [...e.querySelectorAll('path,line,polyline,polygon,circle,ellipse,rect')].find(ink); if (own) add(e, 'icon', ink(own), r, e.closest('button,a,[role]')?.getAttribute('aria-label')) }
  for (const e of document.body.querySelectorAll('*')) { if (skip(e)) continue; const s = cs(e); if (s.display === 'none' || s.visibility === 'hidden') continue; const r = e.getBoundingClientRect(); if (r.width < 4 || r.height < 1 || r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) continue
    const bg = parse(s.backgroundColor), row = { p: path(e), x: r.left, y: r.top, w: r.width, h: r.height, col: null, bg: null, bd: null, gr: null }
    if (bg[3] > 0.02) row.bg = bg
    if (s.backgroundImage.includes('gradient(')) row.gr = s.backgroundImage.slice(0, 160)
    for (const k of ['Top', 'Right', 'Bottom', 'Left']) if (parseFloat(s[`border${k}Width`]) > 0 && s[`border${k}Style`] !== 'none') { const b = parse(s[`border${k}Color`]); if (b[3] > 0.02) { row.bd = b; break } }
    if ([...e.childNodes].some(n => n.nodeType === 3 && n.data.trim())) row.col = parse(s.color)
    if (row.bg || row.bd || row.col || row.gr) out.paint.push(row) }
  const d = document.scrollingElement || document.documentElement; out.wide = Math.max(0, d.scrollWidth - innerWidth)
  return out
}
"""

# Each pinned row is scrolled to, looked at and put back: at rest nothing is wrong with it.
PINNED = r"""
async () => {
  const out = [], frame = () => new Promise(f => requestAnimationFrame(() => requestAnimationFrame(f)))   // a ground that comes with the scroll is there a frame later
  const nice = e => e.tagName.toLowerCase() + '.' + ((e.className?.baseVal ?? e.className) || '').toString().split(' ')[0].replace(/^_|_[A-Za-z0-9-]{4,7}(_\d+)?$/g, '')
  const scrolls = e => /auto|scroll|overlay/.test(getComputedStyle(e).overflowY)
  const says = e => e && ([...e.childNodes].some(n => n.nodeType === 3 && n.data.trim()) || /^(svg|path|img|canvas|input|button)$/i.test(e.tagName))
  for (const el of document.querySelectorAll('body *')) {
    const cs = getComputedStyle(el); if (cs.position !== 'sticky' || (cs.top === 'auto' && cs.bottom === 'auto')) continue
    let s = el.parentElement; while (s && !scrolls(s)) s = s.parentElement
    if (!s || s.scrollHeight < s.clientHeight + 12 || el.getBoundingClientRect().width < 20) continue
    const was = s.scrollTop, up = cs.top !== 'auto', b = s.getBoundingClientRect(), t = s === document.scrollingElement ? 0 : b.top + s.clientTop, foot = t + s.clientHeight
    // up to where it is held, and half a row on: a row then lies under it
    s.scrollTop = 0; const far = el.getBoundingClientRect().top - t; s.scrollTop = up ? Math.max(0, far) + 34 : Math.max(0, (s.scrollHeight - s.clientHeight) / 2); await frame()
    const r = el.getBoundingClientRect(), gap = up ? r.top - t : foot - r.bottom
    const at = (parseFloat(up ? cs.top : cs.bottom) || 0) + parseFloat(getComputedStyle(s)[up ? 'paddingTop' : 'paddingBottom']), held = s.scrollTop > 0 && gap < at + 1.5   // a list too short to bring it there never pins it
    if (held && r.height > 4) {
      const strip = new Set()
      if (gap > 0.6) for (let y = (up ? t : r.bottom) + 0.5; y < (up ? r.top : foot); y += 1) for (let i = 1; i < 16; i++) {
        const e = document.elementFromPoint(r.left + r.width * i / 16, y); if (e && s.contains(e) && e !== s && !el.contains(e) && !e.contains(el) && getComputedStyle(e).position !== 'sticky' && says(e)) strip.add(nice(e)) }
      if (strip.size) out.push({ row: nice(el), list: nice(s), how: `${Math.round(gap * 10) / 10}px ${up ? 'above' : 'below'} it`, what: [...strip].slice(0, 3).join(', ') })
      // its own ground, or that of a child as large as itself
      const solid = n => { const m = getComputedStyle(n).backgroundColor.match(/[\d.]+/g) || []; return getComputedStyle(n).backgroundColor.startsWith('color(') ? m.length < 5 || +m[m.length - 1] > 0.97 : m.length < 4 ? m.length > 0 : +m[3] > 0.97 }
      const full = solid(el) || /gradient|url/.test(getComputedStyle(el).backgroundImage) && el.tagName !== 'TH' || [...el.children].some(c => { const q = c.getBoundingClientRect(); return q.width > r.width - 4 && q.height > r.height - 4 && solid(c) })
      const under = []; for (let i = 1; i < 12; i++) under.push(...document.elementsFromPoint(r.left + r.width * i / 12, r.top + r.height / 2).filter(e => s.contains(e) && !el.contains(e) && !e.contains(el) && getComputedStyle(e).position !== 'sticky' && says(e)))
      if (!full && under.length && r.height < 200) out.push({ row: nice(el), list: nice(s), how: 'no ground of its own', what: [...new Set(under.map(nice))].slice(0, 3).join(', ') })
    }
    s.scrollTop = was
  }
  return [...new Map(out.map(o => [JSON.stringify(o), o])).values()]
}
"""

APPLY = r"""
(look) => { const el = document.documentElement
  // a colour that fades to its new value would be read half way: the old theme's ink on the new theme's card
  if (!document.getElementById('sweep-still')) { const st = document.createElement('style'); st.id = 'sweep-still'; st.textContent = '*,*::before,*::after{transition:none !important}'; document.head.append(st) }
  for (const k of ['--bg','--bg-surface','--bg-elevated','--bg-hover','--border','--border-accent','--text','--text-muted','--text-bright','--text-heading','--ut-gold','--ut-gold-dim','--ut-gold-glow']) el.style.removeProperty(k)
  delete el.dataset.appTheme
  el.dataset.theme = look.base
  if (look.id) el.dataset.appTheme = look.id
  for (const [k, v] of Object.entries(look.tokens || {})) el.style.setProperty(k, v)
  if (look.updown) el.dataset.updown = look.updown; else delete el.dataset.updown
}
"""

BUSY = """() => [...document.querySelectorAll('[class*="waiting"],[class*="skeleton" i],[aria-busy="true"]')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 4 && r.height > 4 && r.top < innerHeight && r.bottom > 0 && getComputedStyle(e).visibility !== 'hidden' }).length + (/Loading/.test(document.body.innerText) ? 1 : 0)"""


# ── colour arithmetic ───────────────────────────────────────────────────────────────────────────────────────────────
def lum(c) -> float:
    def f(v):
        v /= 255.0
        return v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2])


def ratio(a, b) -> float:
    x, y = sorted((lum(a), lum(b)), reverse=True)
    return (x + 0.05) / (y + 0.05)


def over(top, alpha, under):
    return tuple(top[i] * alpha + under[i] * (1 - alpha) for i in range(3))


def behind(img, t):
    """The commonest colour in the word's own box that is not the word's own ink (a big figure can fill most of its box): what is really behind it."""
    import numpy as np
    x0, y0, x1, y1 = int(t["x"]), int(t["y"]), int(t["x"] + t["w"] + 0.999), int(t["y"] + t["h"] + 0.999)
    px = img[max(0, y0):y1, max(0, x0):x1, :3].reshape(-1, 3)
    if not len(px):
        return None
    q = (px.astype(np.int32) >> 2)
    key = (q[:, 0] << 12) | (q[:, 1] << 6) | q[:, 2]
    vals, counts = np.unique(key, return_counts=True)
    top = None
    for i in counts.argsort()[::-1][:6]:
        colour = tuple(float(v) for v in px[key == vals[i]].mean(axis=0))
        top = top or colour
        if counts[i] < 0.12 * len(px):
            break
        if t["c"][3] * t["o"] < 0.95 or max(abs(colour[k] - t["c"][k]) for k in range(3)) > 10:
            return colour
    return top


def unreadable(t, img):
    if t["fade"] or t["off"] or t["o"] < 0.05 or t.get("blur") or t.get("cover"):
        return None
    bg = behind(img, t)
    if bg is None:
        return None
    ink = over(t["c"][:3], t["c"][3] * t["o"], bg)
    r = ratio(ink, bg)
    large = t["fs"] >= 24 or (t["fs"] >= 18.6 and t["fw"] >= 700)
    need = 3.0 if (large or t["k"] == "icon") else 4.5
    return (round(r, 2), need, tuple(round(v) for v in ink), tuple(round(v) for v in bg)) if r < need - 0.02 else None


def neutral(c) -> bool:
    return max(c[:3]) - min(c[:3]) <= 14


def stuck(dark, light):
    """Fills, lines and words with the very same neutral colour in a dark and in a light theme."""
    by = {}
    for r in light:
        by.setdefault((r["p"], round(r["x"]), round(r["y"]), round(r["w"])), r)
    out = []
    for d in dark:
        lt = by.get((d["p"], round(d["x"]), round(d["y"]), round(d["w"])))
        if not lt:
            continue
        for k, name, floor in (("bg", "fill", 0.03), ("bd", "line", 0.03), ("col", "text", 0.3)):
            a, b = d[k], lt[k]
            if a and b and a[3] > floor and [round(v, 2) for v in a] == [round(v, 2) for v in b] and neutral(a):
                out.append((name, d["p"], tuple(round(v, 2) for v in a)))
        if d["gr"] and d["gr"] == lt["gr"] and re.search(r"rgb", d["gr"]) and not re.search(r"rgba\(0, 0, 0, 0\)", d["gr"]):
            out.append(("gradient", d["p"], d["gr"][:70]))
    return out


# ── the browser ─────────────────────────────────────────────────────────────────────────────────────────────────────
def look_of(name, themes):
    """'uct:navy|blue-orange|board=ember|chart=white|pal=blue' -> what to put on <html>, and which preferences need a new load."""
    first, *rest = name.split("|")
    look = {"name": name, "base": first, "id": None, "tokens": {}, "updown": None, "board": None, "prefs": {}}
    if first.startswith("uct:"):
        t = themes[first[4:]]
        look.update(base="light" if t["family"] == "light" else "oled", id=t["id"], tokens=t["tokens"])
    for r in rest:
        k, _, v = r.partition("=")
        if not v:
            look["updown"] = k
        elif k == "board":
            look["board"] = v
        elif k == "chart":
            look["prefs"]["chart_settings"] = json.dumps(WHITE_CHART) if v == "white" else pathlib.Path(v).read_text(encoding="utf8")
        else:
            look["prefs"][k] = v
    look["theme"] = first
    return look


async def settle(pg, ms=350, limit=15000):
    t0, calm = time.time(), 0
    while (time.time() - t0) * 1000 < limit:
        try:
            n = await pg.evaluate(BUSY)
        except Exception:  # noqa: BLE001 -- a navigation mid-read
            n = 1
        calm = calm + 1 if n == 0 else 0
        if calm >= 3:
            break
        await pg.wait_for_timeout(200)
    await pg.wait_for_timeout(ms)


async def do_step(pg, st):
    kind, name, css, role = st.get("do", "button"), st.get("name"), st.get("css"), st.get("role")
    if kind == "press":
        await pg.keyboard.press(name)
        return
    if kind == "wait":
        await pg.wait_for_timeout(int(name or 500))
        return
    if kind == "scroll":
        await pg.locator(css).first.scroll_into_view_if_needed(timeout=5000)
        return
    loc = None
    if name and (role or kind in ("tab", "button", "menuitem")):
        loc = pg.get_by_role(role or kind, name=name, exact=st.get("exact", True))
        if st.get("within"):
            loc = pg.locator(st["within"]).get_by_role(role or kind, name=name, exact=st.get("exact", True))
        try:
            await loc.first.wait_for(state="visible", timeout=4000 if css else 9000)
        except Exception:  # noqa: BLE001
            if not css:
                raise
            loc = None
    if loc is None:
        loc = pg.locator(css)
        await loc.first.wait_for(state="visible", timeout=9000)
    loc = loc.nth(st.get("nth", 0))
    if kind == "hover":
        await loc.hover(timeout=5000)
    elif kind == "rightclick":
        await loc.click(button="right", timeout=5000)
    elif kind == "fill":
        await loc.fill(st.get("value", ""), timeout=5000)
    elif kind == "select":
        await loc.select_option(st.get("value"), timeout=5000)
    else:
        await loc.click(timeout=6000, force=bool(st.get("force")))


def broken(words: str, errors=()) -> list[str]:
    """The lines of a page that say something broke, then its script errors (a ResizeObserver's own notice is not one)."""
    said = [ln.strip()[:120] for ln in words.split("\n") if BROKEN.search(ln)]
    return list(dict.fromkeys(said + [e.split("\n")[0][:120] for e in errors if "ResizeObserver" not in e]))


def make_prefs_route(look):
    async def route(r):
        if r.request.method != "GET":
            await r.fulfill(status=200, content_type="application/json", body='{"ok":true}')
            return
        res = await r.fetch()
        try:
            j = await res.json()
        except Exception:  # noqa: BLE001
            await r.fulfill(response=res)
            return
        bag = j.get("preferences", j) if isinstance(j, dict) else j
        bag["theme"] = look["theme"]
        if look["updown"]:
            bag["updown_colors"] = look["updown"]
        if look["board"]:
            d = bag.get("charts_density")
            d = json.loads(d) if isinstance(d, str) and d else (d or {})
            d["theme"] = {"id": look["board"], "name": look["board"]}
            bag["charts_density"] = d
        for k, v in look["prefs"].items():
            bag[k] = v
        await r.fulfill(response=res, body=json.dumps(j), content_type="application/json")
    return route


async def live_prices(r):
    from urllib.parse import parse_qs, urlparse
    out = {}
    for i, x in enumerate(s for s in parse_qs(urlparse(r.request.url).query).get("tickers", [""])[0].upper().split(",") if s):
        px, pct = 50 + sum(map(ord, x)) % 220, [1.84, -0.92, 0.41, 2.73, -1.35, 0.08][i % 6]
        prev = px / (1 + pct / 100)
        out[x] = {"price": round(px, 2), "change": round(px - prev, 2), "change_pct": pct, "prev_close": round(prev, 2)}
    await r.fulfill(status=200, content_type="application/json", body=json.dumps(out))


async def sweep(args) -> dict:
    import numpy as np
    from PIL import Image
    from playwright.async_api import async_playwright

    themes = {t["id"]: t for t in json.loads(pathlib.Path(args.themes).read_text(encoding="utf-8"))["app"]}
    names = MAIN_LOOKS if args.looks == "main" else ["oled", "dark", "light"] + [f"uct:{t}" for t in themes] if args.looks == "all" else args.looks.split(",")
    looks = [look_of(n, themes) for n in names]
    # looks that differ only in what sits on <html> share one page load
    groups = defaultdict(list)
    for lk in looks:
        groups[(lk["board"], tuple(sorted(lk["prefs"].items())))].append(lk)
    surfaces = json.loads(pathlib.Path(args.surfaces).read_text(encoding="utf-8"))
    if args.only:
        want = args.only.split(",")
        surfaces = [s for s in surfaces if any(re.fullmatch(w.replace("*", ".*"), s["id"]) for w in want)]
    sizes = [tuple(map(int, s.split("x"))) for s in args.sizes.split(",")]
    out = pathlib.Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    rows, failed, stuck_rows = [], [], []
    sem = asyncio.Semaphore(args.workers)

    async with async_playwright() as p:
        browser = await p.chromium.launch()

        async def one(sf, wh, key, group):
            async with sem:
                w, h = wh[0], (sf.get("tall") or wh[1])
                touch = w <= 1024
                ctx = await browser.new_context(viewport={"width": w, "height": h}, storage_state=args.state, reduced_motion="reduce", has_touch=touch, is_mobile=touch and w < 700)
                await ctx.add_init_script("try{sessionStorage.setItem('uct_intro_seen_session','1');localStorage.setItem('uct_intro_seen_v1','1')}catch(e){}")
                await ctx.route(re.compile(r"/api/auth/preferences(\?.*)?$"), make_prefs_route(group[0]))
                await ctx.route(re.compile(r"/api/live-prices\?"), live_prices)
                pg = await ctx.new_page()
                errors: list[str] = []
                pg.on("pageerror", lambda e: errors.append(str(e)))
                try:
                    await pg.goto(args.base + sf["url"], wait_until="domcontentloaded", timeout=30000)
                    await settle(pg)
                    for st in sf.get("open", []):
                        await do_step(pg, st)
                        await settle(pg, 150, 6000)
                    await settle(pg, 250, 6000)
                    dark = None
                    for lk in group:
                        await pg.evaluate(APPLY, lk)
                        await pg.wait_for_timeout(args.pause)
                        got = await pg.evaluate(COLLECT)
                        png = await pg.screenshot()
                        img = np.asarray(Image.open(io.BytesIO(png)).convert("RGB"))
                        tag = re.sub(r"[^a-z0-9]+", "-", lk["name"].lower())
                        name = f"{sf['id']}__{tag}__{w}.png"
                        bad = []
                        for t in got["texts"]:
                            u = unreadable(t, img)
                            if u:
                                bad.append({"kind": "unreadable", "what": t["k"], "text": t["t"], "path": t["p"], "ratio": u[0], "need": u[1], "ink": u[2], "bg": u[3], "at": [round(t["x"]), round(t["y"])]})
                            if t.get("cut") and not t["fade"]:
                                bad.append({"kind": "cut", "text": t["t"], "path": t["p"], "by": t["cut"], "at": [round(t["x"]), round(t["y"])]})
                            if t["cover"] and not t["fade"]:
                                bad.append({"kind": "covered", "text": t["t"], "path": t["p"], "by": t["cover"], "at": [round(t["x"]), round(t["y"])]})
                        for line in broken(await pg.evaluate("document.body.innerText"), errors):
                            bad.append({"kind": "broken", "by": "the page", "text": line, "path": "page"})
                        if got["wide"] > 1:
                            bad.append({"kind": "wide", "by": got["wide"], "text": "", "path": "page"})
                        if args.pictures == "all" or (args.pictures == "bad" and bad):
                            (out / name).write_bytes(png)
                        for b in bad:
                            rows.append({"surface": sf["id"], "look": lk["name"], "w": w, **b})
                        if lk["base"] != "light" and lk["id"] is None and dark is None:
                            dark = got["paint"]
                        elif lk["base"] == "light" and lk["id"] is None and dark:
                            for kind, path, val in set(stuck(dark, got["paint"])):
                                stuck_rows.append({"surface": sf["id"], "w": w, "kind": kind, "path": path, "value": val})
                    for o in await pg.evaluate(PINNED):
                        rows.append({"surface": sf["id"], "look": group[0]["name"], "w": w, "kind": "through", "text": o["what"], "path": f"{o['list']} > {o['row']}", "by": o["how"]})
                except Exception as e:  # noqa: BLE001 -- one screen that will not open is reported, the rest go on
                    failed.append({"surface": sf["id"], "w": w, "why": str(e).split("\n")[0][:200]})
                    try:
                        (out / f"FAILED__{sf['id']}__{w}.png").write_bytes(await pg.screenshot())
                    except Exception:  # noqa: BLE001
                        pass
                await ctx.close()

        await asyncio.gather(*[one(sf, wh, k, g) for sf in surfaces for wh in sizes if not sf.get("widths") or wh[0] in sf["widths"] for k, g in groups.items()])
        await browser.close()
    return {"rows": rows, "stuck": stuck_rows, "failed": failed, "screens": len(surfaces), "looks": names, "sizes": args.sizes}


def report(res, top=14) -> str:
    L = []
    c = Counter(r["kind"] for r in res["rows"])
    L.append(f"{res['screens']} screens x {len(res['looks'])} looks x {res['sizes']}: unreadable {c['unreadable']}, cut {c['cut']}, covered {c['covered']}, wide {c['wide']}, broken {c['broken']}, through {c['through']}, stuck colours {len(set((s['kind'], s['path'], str(s['value'])) for s in res['stuck']))}, would not open {len(res['failed'])}")
    per = Counter((r["look"]) for r in res["rows"] if r["kind"] == "unreadable")
    L.append("unreadable by look: " + ", ".join(f"{k} {v}" for k, v in per.most_common()))
    L.append("unreadable by screen: " + ", ".join(f"{k} {v}" for k, v in Counter(r["surface"] for r in res["rows"] if r["kind"] == "unreadable").most_common(20)))
    g = defaultdict(list)
    for r in res["rows"]:
        if r["kind"] == "unreadable":
            g[r["path"].split(" > ")[-1] + " | " + " > ".join(r["path"].split(" > ")[-3:-1])].append(r)
    for k, rs in sorted(g.items(), key=lambda kv: -len(kv[1]))[:top]:
        w = min(rs, key=lambda r: r["ratio"])
        L.append(f"  {len(rs):4d}  worst {w['ratio']}:1  {k}  e.g. '{w['text']}' {w['ink']} on {w['bg']} [{w['look']}, {w['surface']}]")
    for kind in ("broken", "through", "cut", "covered", "wide"):
        seen = {}
        for r in res["rows"]:
            if r["kind"] == kind:
                seen.setdefault((r["path"], r["text"]), r)
        for (_, _), r in list(seen.items())[:top]:
            L.append(f"  {kind}: '{r['text']}' {r['path'].split(' > ')[-1]} by {r['by']} [{r['surface']}, {r['w']}]")
    s = Counter((x["kind"], x["path"].split(" > ")[-1], str(x["value"])) for x in res["stuck"])
    for (k, p, v), n in s.most_common(top):
        L.append(f"  stuck {k}: {p} {v} ({n} screens)")
    for f in res["failed"]:
        L.append(f"  WOULD NOT OPEN {f['surface']} at {f['w']}: {f['why']}")
    return "\n".join(L)


def self_check() -> int:
    """Each check on a page made to fail it and on one made to pass it."""
    import numpy as np
    ok = True

    def expect(name, got, want):
        nonlocal ok
        good = bool(got) == want
        ok &= good
        print(("ok   " if good else "WRONG"), name)
    base = {"fade": False, "off": False, "o": 1.0, "fs": 13, "fw": 400, "k": "text", "x": 0, "y": 0, "w": 20, "h": 10}
    white, black = np.full((10, 20, 3), 255, np.uint8), np.full((10, 20, 3), 12, np.uint8)
    expect("white on white is unreadable", unreadable({**base, "c": [248, 247, 243, 1]}, white), True)
    expect("black on black is unreadable", unreadable({**base, "c": [31, 35, 40, 1]}, black), True)
    expect("black on white is fine", unreadable({**base, "c": [31, 35, 40, 1]}, white), False)
    expect("a faint see-through ink is measured as drawn", unreadable({**base, "c": [31, 35, 40, 0.3]}, white), True)
    expect("a switched-off control is not counted", unreadable({**base, "c": [248, 247, 243, 1], "off": True}, white), False)
    row = {"p": "a", "x": 0, "y": 0, "w": 9, "h": 9, "col": None, "bd": None, "gr": None}
    expect("the same grey card in both themes is stuck", stuck([{**row, "bg": [26, 27, 31, 1]}], [{**row, "bg": [26, 27, 31, 1]}]), True)
    expect("a card that follows the theme is not", stuck([{**row, "bg": [26, 27, 31, 1]}], [{**row, "bg": [255, 255, 255, 1]}]), False)
    expect("a real colour (a red line) may stay", stuck([{**row, "bg": [232, 60, 60, 1]}], [{**row, "bg": [232, 60, 60, 1]}]), False)
    expect("a card that stopped working is said", broken("Goals\nMarket breadth stopped working.\nTry again"), True)
    expect("a raw undefined is said", broken("undefined actions"), True)
    expect("a script error is said", broken("Goals", ["Maximum update depth exceeded"]), True)
    expect("a Help question in the same words is not", broken("Compass voice or read-aloud stopped working"), False)
    expect("a browser's own resize notice is not", broken("Goals", ["ResizeObserver loop completed with undelivered notifications."]), False)
    expect("a word that fades to its new colour is read in the new one", asyncio.run(_reads_through_a_fade()), True)
    strip, bare, good = asyncio.run(_sees_past_a_pinned_row())
    expect("a list that shows in its scroller's padding, above the pinned headings", strip, True)
    expect("a list that shows through pinned headings without a ground", bare, True)
    expect("a pinned row that covers both is not", good, False)
    return 0 if ok else 1


async def _reads_through_a_fade() -> bool:
    """A word with a slow colour fade, switched from dark to light: what the page says its colour is right after."""
    from playwright.async_api import async_playwright
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        pg = await browser.new_page()
        await pg.set_content("<style>:root{--text:rgb(1, 2, 3)}[data-theme=light]{--text:rgb(9, 9, 9)}p{color:var(--text);transition:color 9s}</style><p>word</p>")
        await pg.wait_for_timeout(60)
        await pg.evaluate(APPLY, {"base": "light", "id": None, "tokens": {}, "updown": None})
        await pg.wait_for_timeout(60)
        now = await pg.evaluate("getComputedStyle(document.querySelector('p')).color")
        await browser.close()
    return now == "rgb(9, 9, 9)"


async def _sees_past_a_pinned_row() -> list[bool]:
    """Three short lists with a pinned heading: 6px of padding above it, no ground of its own, and one that is right."""
    from playwright.async_api import async_playwright
    rows = "".join(f"<p style='margin:0;height:20px'>row {i} says a good deal</p>" for i in range(30))
    got = []
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        pg = await browser.new_page()
        for pad, head in (("6px 0 0", "top:0;background:#fff"), ("0", "top:0"), ("6px 0 0", "top:-6px;background:#fff")):
            await pg.set_content(f"<div style='height:120px;overflow:auto;padding:{pad}'><div style='position:sticky;height:20px;{head}'>Name</div>{rows}</div>")
            got.append(bool(await pg.evaluate(PINNED)))
        await browser.close()
    return got


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--base", default="http://127.0.0.1:8132")
    ap.add_argument("--state", help="a Playwright storage state of a signed-in local test member")
    ap.add_argument("--surfaces", help="the screens, a JSON list of {id, url, open: [steps]}")
    ap.add_argument("--themes", help="the themes, a JSON written from styles/appThemes.js")
    ap.add_argument("--only", help="screen ids, comma separated; * matches anything")
    ap.add_argument("--looks", default="main", help="main, all, or names such as 'light,uct:navy|blue-orange,oled|board=ember'")
    ap.add_argument("--sizes", default="1440x900")
    ap.add_argument("--out", default="sweep")
    ap.add_argument("--pictures", choices=("all", "bad", "none"), default="bad")
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--pause", type=int, default=90, help="milliseconds for a chart to redraw after a theme change")
    ap.add_argument("--self-check", action="store_true")
    ap.add_argument("--read", metavar="SWEEP_JSON", help="print the report of a finished run again")
    args = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if args.self_check:
        return self_check()
    if args.read:
        print(report(json.loads(pathlib.Path(args.read).read_text(encoding="utf-8")), 30))
        return 0
    if not LOCAL.match(args.base):
        print("REFUSED: this only ever opens a server on this computer.")
        return 2
    t0 = time.time()
    res = asyncio.run(sweep(args))
    pathlib.Path(args.out, "sweep.json").write_text(json.dumps(res, indent=1), encoding="utf-8")
    print(report(res))
    print(f"{time.time() - t0:.0f}s")
    return 1 if res["rows"] or res["stuck"] or res["failed"] else 0


if __name__ == "__main__":
    sys.exit(main())
