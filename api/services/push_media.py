"""Rich phone notifications (uct-ios lane RN): the small intraday chart on an alert notification, and its words.

A price alert on the phone should read like Robinhood's or TradingView's, and show the move:

    NVDA crossed above 189.00
    Now 189.20 · +2.31% today · 10:42 AM ET
    [a small intraday sparkline of NVDA, green above yesterday's close]

This module owns the three server pieces:

  * `price_alert_text(...)`  the title and body above (`watchlist_alert_service._deliver_alert` sends them).
  * `media_url(sym, user_id)` a SIGNED, SHORT-LIVED, MEMBER-SCOPED https URL for the chart image. It rides in the
    push (iPhone: `uct.media` + `aps.mutable-content`, downloaded by the app's Notification Service Extension;
    Android: `data.image`, drawn by the app as BigPictureStyle; `android.notification.image` for a message
    Android draws itself). The app has no cookie where it downloads (the extension runs outside the WebView), so
    the signature IS the authentication.
  * `render_png(sym)` / `chart_png(sym)` the image: today's regular-session 5-minute closes, a dashed line at the
    session before's close, green or red by the side of that close the last price is on. Cached per (symbol,
    minute) in this process, built once per key (single flight).

⛔ NO MEMBER DATA IN THE IMAGE. The picture is the same for every member who gets an alert on NVDA in one minute
(the cache key has no member in it), so it cannot show the member's alert level, position or name. The URL is
per member (it names who it was minted for, `u`), the bytes are not.

THE TOKEN: `e` (expiry, unix seconds) + `u` (the member id it was minted for) + `s` = HMAC-SHA256 over
"v1|<SYM>|<e>|<u>" (base64url, 22 characters = 128 bits). The route refuses, in this order: a bad signature (403),
an expired one (403), a member that no longer exists (403). A URL for NVDA cannot be edited into one for TSLA,
pushed past its expiry, or moved to another member: each breaks the signature. Lifetime `MEDIA_TTL_SECONDS`
(10 minutes): the extension downloads within seconds of delivery, and a phone that was offline longer than that
gets the words without the picture.

THE KEY: `APP_PUSH_MEDIA_SECRET` when set, else derived from `PUSH_SECRET` with a domain label (HMAC, one way: the
derived key reveals nothing about `PUSH_SECRET`, and a link lives 10 minutes, so there is nothing to rotate). With
neither set there is no key, and every push goes out as words only.

DARK WITH PUSH: the route answers 404 while `APP_PUSH_ENABLED` is off (the app_push router's own gate). Kill switch
`APP_PUSH_MEDIA_ENABLED` = 0/false/off: no URL is minted (text-only pushes) and the route 404s. Default on.

NEVER COSTS THE ALERT: every function here returns None (or the plain words) instead of raising. The push goes out
with or without its picture.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import io
import logging
import os
import re
import threading
import time
from collections import OrderedDict
from datetime import datetime, timezone
from typing import Callable, Optional
from zoneinfo import ZoneInfo

_logger = logging.getLogger(__name__)

ENABLED_ENV = "APP_PUSH_MEDIA_ENABLED"
SECRET_ENV = "APP_PUSH_MEDIA_SECRET"
#: How long a media URL works. The phone downloads it within seconds of the push.
MEDIA_TTL_SECONDS = 10 * 60
#: A URL whose expiry is further out than this is refused even with a good signature (a key leak cannot mint
#: forever-links; the route never trusts `e` beyond what `media_url` could have produced).
MAX_TTL_SECONDS = 15 * 60
TOKEN_VERSION = "v1"
ROUTE_PREFIX = "/api/app/push/chart/"
#: The image: 2:1 (Android BigPictureStyle's shape; iOS fits it in the expanded notification). Drawn at 2x, then
#: downscaled, for smooth lines.
WIDTH, HEIGHT = 720, 360
_SS = 2
#: The most a cached image may weigh, and how many the cache holds (a minute's alerts, many symbols).
MAX_PNG_BYTES = 200_000
CACHE_ENTRIES = 256
#: The bars the chart is drawn from: 5-minute, regular session (78 buckets a day; 200 covers a short history gap).
INTRADAY_TF = "5"
INTRADAY_BARS = 200
MIN_POINTS = 3

_ET = ZoneInfo("America/New_York")
#: A symbol as the chart route takes it (letters, digits, `.`, `-`, `^`, `:`; the bars authority decides the rest).
_SYM_RE = re.compile(r"^[A-Z0-9^][A-Z0-9.\-^:]{0,19}$")
_UID_RE = re.compile(r"^[A-Za-z0-9_\-]{1,64}$")
_SIG_RE = re.compile(r"^[A-Za-z0-9_\-]{22}$")
_DOMAIN = b"uct-app-push-media-v1"

# the palette of the site's dark cards (api/alpha_gold_eod.py)
_BG = (12, 14, 17)
_TXT = (223, 227, 231)
_DIM = (132, 139, 148)
_GRID = (36, 40, 46)
_BULL = (74, 200, 120)
_BEAR = (232, 96, 96)
_ASSETS = os.path.join(os.path.dirname(__file__), "desk_assets")


def is_enabled() -> bool:
    """The kill switch, read per call. Unset = ON (it only decorates pushes that are already dark behind
    `APP_PUSH_ENABLED`)."""
    return os.environ.get("APP_PUSH_MEDIA_ENABLED", "1").strip().lower() not in ("0", "false", "no", "off")


def _key() -> Optional[bytes]:
    own = (os.environ.get(SECRET_ENV) or "").strip()
    if own:
        return own.encode("utf-8")
    base = (os.environ.get("PUSH_SECRET") or "").strip()
    if not base:
        return None
    return hmac.new(base.encode("utf-8"), _DOMAIN, hashlib.sha256).digest()


def public_base() -> str:
    """The origin the phone downloads from. Only our own host: the apps refuse any other (uct-ios
    UCTRichNotification / UCTRichNotifications.java)."""
    return "https://uctintelligence.com"


def clean_symbol(sym) -> Optional[str]:
    s = str(sym or "").strip().upper()
    return s if _SYM_RE.match(s) else None


def _sign(key: bytes, sym: str, exp: int, uid: str) -> str:
    mac = hmac.new(key, f"{TOKEN_VERSION}|{sym}|{exp}|{uid}".encode("utf-8"), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(mac[:16]).decode("ascii").rstrip("=")


def media_path(sym, user_id, *, now: Optional[float] = None, ttl: int = MEDIA_TTL_SECONDS) -> Optional[str]:
    """The signed path (`/api/app/push/chart/NVDA.png?e=..&u=..&s=..`), or None: off, no key, a symbol the route
    would refuse, or no member. The URL-quoting of the symbol: none needed (`_SYM_RE` allows only URL-safe text
    except `^`, which is quoted)."""
    try:
        if not is_enabled():
            return None
        key = _key()
        s = clean_symbol(sym)
        uid = str(user_id or "").strip()
        if key is None or s is None or not _UID_RE.match(uid):
            return None
        exp = int(now if now is not None else time.time()) + max(1, min(int(ttl), MAX_TTL_SECONDS))
        sig = _sign(key, s, exp, uid)
        return f"{ROUTE_PREFIX}{s.replace('^', '%5E')}.png?e={exp}&u={uid}&s={sig}"
    except Exception as e:  # noqa: BLE001 -- a push without its picture is still the push
        _logger.warning("push media: could not sign (%s)", type(e).__name__)
        return None


def media_url(sym, user_id, *, now: Optional[float] = None) -> Optional[str]:
    path = media_path(sym, user_id, now=now)
    return public_base() + path if path else None


#: Why the route refused: each is a 403 except NOT_FOUND (404: switched off / no key).
VALID, BAD_SIGNATURE, EXPIRED, UNKNOWN_MEMBER, NOT_FOUND = "valid", "bad_signature", "expired", "unknown_member", "off"


def verify(sym, e, u, s, *, now: Optional[float] = None,
           member_exists: Optional[Callable[[str], bool]] = None) -> str:
    """Classify one request. Signature FIRST (nothing unsigned steers what runs next), then expiry, then the member.
    Never raises."""
    try:
        if not is_enabled():
            return NOT_FOUND
        key = _key()
        if key is None:
            return NOT_FOUND
        sym_c = clean_symbol(sym)
        uid = str(u or "")
        sig = str(s or "")
        if sym_c is None or sym_c != str(sym or "") or not _UID_RE.match(uid) or not _SIG_RE.match(sig):
            return BAD_SIGNATURE
        try:
            exp = int(str(e))
        except (TypeError, ValueError):
            return BAD_SIGNATURE
        if str(exp) != str(e):
            return BAD_SIGNATURE
        if not hmac.compare_digest(sig, _sign(key, sym_c, exp, uid)):
            return BAD_SIGNATURE
        t = int(now if now is not None else time.time())
        if exp <= t or exp - t > MAX_TTL_SECONDS:
            return EXPIRED
        exists = member_exists if member_exists is not None else _member_exists
        if not exists(uid):
            return UNKNOWN_MEMBER
        return VALID
    except Exception as ex:  # noqa: BLE001
        _logger.warning("push media: verify failed (%s)", type(ex).__name__)
        return BAD_SIGNATURE


def _member_exists(uid: str) -> bool:
    try:
        from api.services import auth_service
        return auth_service.get_user_by_id(uid) is not None
    except Exception as e:  # noqa: BLE001 -- unreadable store: refuse (fail closed), the push keeps its words
        _logger.warning("push media: member lookup failed (%s)", type(e).__name__)
        return False


# ── words ─────────────────────────────────────────────────────────────────────────────────────

def level_text(sym: str, v: float) -> str:
    """A level as the notification prints it: `189.00`, `1,234.50`; a ratio in four decimals (`0.9312`). No `$`:
    the brokers' notifications print the bare number, and an index or a breadth value has no currency."""
    try:
        from api.services import ratio_symbol
        if ratio_symbol.is_ratio(sym):
            return f"{v:.4f}" if abs(v) < 100 else f"{v:,.2f}"
        from api.services import crypto_rows
        if crypto_rows.pair_shaped(sym):
            return crypto_rows.price_text(v)
    except Exception:  # noqa: BLE001
        pass
    return f"{v:,.2f}"


def et_time(now: Optional[datetime] = None) -> str:
    """`10:42 AM ET` (no leading zero)."""
    t = (now or datetime.now(timezone.utc)).astimezone(_ET)
    return f"{t.hour % 12 or 12}:{t.minute:02d} {'AM' if t.hour < 12 else 'PM'} ET"


def change_pct(price, prev_close) -> Optional[float]:
    try:
        p, c = float(price), float(prev_close)
        if c <= 0 or p <= 0:
            return None
        return (p / c - 1.0) * 100.0
    except (TypeError, ValueError):
        return None


def pct_text(pct: float) -> str:
    """`+2.31%`, `-0.40%`, `0.00%` (a true minus sign would not match the site's tables; ASCII it is)."""
    if abs(pct) < 0.005:
        return "0.00%"
    return f"{pct:+.2f}%"


def price_credit(source) -> Optional[str]:
    """The credit a notification owes for the price it shows, or None: "Data provided by CoinGecko" for a price that
    is CoinGecko's. Their plan asks for it beside every price they supply (`coingecko.ATTRIBUTION`).

    THE ONE RULE, the page's and the widgets': the price's own quote says `source` == `coingecko.SOURCE`
    (CoinGeckoCredit.jsx `isCoinGeckoSource`, app_extensions `_row`). Never a list of symbols: the same coin is FMP's
    price one minute and CoinGecko's the next, and only the quote knows which."""
    from api.services import coingecko
    return coingecko.ATTRIBUTION if source == coingecko.SOURCE else None


def price_alert_text(sym: str, *, direction: str, level: float, price: float, prev_close=None,
                     is_move: bool = False, now: Optional[datetime] = None, source=None) -> tuple[str, str]:
    """(title, body) of a price alert's phone notification.

        level:  "NVDA crossed above 189.00"  /  "Now 189.20 · +2.31% today · 10:42 AM ET"
        move:   "NVDA up 5% today"           /  "Now 199.50 · +5.12% today · 10:42 AM ET"
    Without the session before's close the change is left out ("Now 189.20 · 10:42 AM ET"), never guessed.

    `source`: whose price `price` is, as its own quote says it. A CoinGecko price ends the body with their credit
    (`price_credit`): "Now 97,250.00 · +2.31% today · 10:42 AM ET · Data provided by CoinGecko". Last, so the price
    and the move still lead; about 75 characters, far inside the 400 every push door sends (`apns.build_payload`,
    `fcm.build_message`, `web_push.build_payload`), so it is never the part that is cut.
    Any other source, and none, reads exactly as before."""
    up = direction == "above"
    if is_move:
        title = f"{sym} {'up' if up else 'down'} {level:g}% today"
    else:
        title = f"{sym} {'crossed above' if up else 'dropped below'} {level_text(sym, level)}"
    parts = [f"Now {level_text(sym, price)}"]
    pct = change_pct(price, prev_close)
    if pct is not None:
        parts.append(f"{pct_text(pct)} today")
    parts.append(et_time(now))
    credit = price_credit(source)
    if credit:
        parts.append(credit)
    return title, " · ".join(parts)


# ── the image ─────────────────────────────────────────────────────────────────────────────────

def _bar_dt(t) -> Optional[datetime]:
    """An intraday bar time (unix s / ms) as ET wall clock."""
    try:
        n = int(float(str(t)))
    except (TypeError, ValueError):
        return None
    if n > 10_000_000_000:
        n //= 1000
    return datetime.fromtimestamp(n, tz=timezone.utc).astimezone(_ET)


def _serve(sym: str, tf: str, n: int) -> list:
    """The ONE bars adapter (the Discord chart's): the /api/bars core in-process, so every routing rule applies.
    Only a 200 with bars counts."""
    import json
    from api.routers import bars as bars_router
    resp = bars_router.serve_bars(sym, tf, n, "", "", 0)
    if getattr(resp, "status_code", 200) != 200:
        return []
    try:
        payload = json.loads(getattr(resp, "body", b"") or b"{}")
    except ValueError:
        return []
    rows = payload.get("bars") if isinstance(payload, dict) else None
    return rows if isinstance(rows, list) else []


def session_series(sym: str, fetch: Optional[Callable[[str, str, int], list]] = None) -> Optional[dict]:
    """{"points": [(minute of day, close)], "prev_close", "date"} for the newest regular session, or None.
    `fetch(sym, tf, n)` returns bar dicts ({t, c}); default the bars core."""
    get = fetch or _serve
    rows = get(sym, INTRADAY_TF, INTRADAY_BARS) or []
    pts: list[tuple[datetime, float]] = []
    for b in rows:
        if not isinstance(b, dict):
            continue
        dt = _bar_dt(b.get("t"))
        try:
            c = float(b.get("c"))
        except (TypeError, ValueError):
            continue
        if dt is None or not (c > 0):
            continue
        if (9, 30) <= (dt.hour, dt.minute) < (16, 0):
            pts.append((dt, c))
    if not pts:
        return None
    pts.sort(key=lambda x: x[0])
    day = pts[-1][0].date()
    today = [(d.hour * 60 + d.minute, c) for d, c in pts if d.date() == day]
    if len(today) < MIN_POINTS:
        return None
    prev = None
    try:
        daily = get(sym, "D", 5) or []
        closes = []
        for b in daily:
            if not isinstance(b, dict):
                continue
            key = str(b.get("t"))
            when = key[:10] if "-" in key else None
            if when is None:
                dt = _bar_dt(b.get("t"))
                if dt is None:
                    continue
                # a date timeframe's unix time is a UTC-midnight key
                when = datetime.fromtimestamp(int(float(key)) // (1000 if float(key) > 1e10 else 1),
                                              tz=timezone.utc).strftime("%Y-%m-%d")
            closes.append((when, float(b.get("c"))))
        closes = [x for x in closes if x[1] > 0 and x[0] < day.isoformat()]
        if closes:
            prev = sorted(closes)[-1][1]
    except Exception:  # noqa: BLE001 -- the line at yesterday's close is optional
        prev = None
    return {"points": today, "prev_close": prev, "date": day.isoformat()}


def render_png(sym: str, series: dict) -> Optional[bytes]:
    """Draw the chart. Pure (no I/O beyond the font files): the tests call it with a made-up series."""
    try:
        from PIL import Image, ImageDraw, ImageFont
        pts = series.get("points") or []
        if len(pts) < MIN_POINTS:
            return None
        prev = series.get("prev_close")
        last = pts[-1][1]
        ref = prev if isinstance(prev, (int, float)) and prev > 0 else pts[0][1]
        up = last >= ref
        color = _BULL if up else _BEAR
        W, H = WIDTH * _SS, HEIGHT * _SS

        def s(v):
            return int(v * _SS)

        def font(name, pt):
            try:
                return ImageFont.truetype(os.path.join(_ASSETS, name), s(pt))
            except Exception:  # noqa: BLE001 -- a missing font draws with the default one
                return ImageFont.load_default()

        img = Image.new("RGB", (W, H), _BG)
        d = ImageDraw.Draw(img)
        f_sym, f_px, f_lbl = font("DejaVuSans-Bold.ttf", 30), font("DejaVuSans-Bold.ttf", 26), font("DejaVuSans.ttf", 15)

        # header: symbol left, last price + change right
        pad = s(24)
        d.text((pad, s(18)), sym, font=f_sym, fill=_TXT)
        pct = change_pct(last, prev)
        right = level_text(sym, last) + (f"  {pct_text(pct)}" if pct is not None else "")
        rw = d.textlength(right, font=f_px)
        d.text((W - pad - rw, s(21)), right, font=f_px, fill=color)

        # plot area: the session's clock (9:30 -> 16:00) across, so a morning alert shows how early in the day it is
        top, bottom = s(78), H - s(40)
        left, rightx = pad, W - pad
        lo = min(c for _, c in pts)
        hi = max(c for _, c in pts)
        if isinstance(prev, (int, float)) and prev > 0:
            lo, hi = min(lo, prev), max(hi, prev)
        span = hi - lo or max(abs(hi) * 0.002, 0.01)
        lo -= span * 0.08
        hi += span * 0.08
        t0, t1 = 9 * 60 + 30, 16 * 60

        def xy(m, c):
            x = left + (rightx - left) * (min(max(m, t0), t1) - t0) / (t1 - t0)
            y = bottom - (bottom - top) * (c - lo) / (hi - lo)
            return x, y

        for frac in (0.25, 0.5, 0.75):
            y = top + (bottom - top) * frac
            d.line([(left, y), (rightx, y)], fill=_GRID, width=s(1))
        line = [xy(m, c) for m, c in pts]
        # soft fill under the line
        fill = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        fd = ImageDraw.Draw(fill)
        fd.polygon(line + [(line[-1][0], bottom), (line[0][0], bottom)], fill=color + (38,))
        img.paste(fill, (0, 0), fill)
        d = ImageDraw.Draw(img)
        if isinstance(prev, (int, float)) and prev > 0:
            _, py = xy(t0, prev)
            x = left
            while x < rightx:
                d.line([(x, py), (min(x + s(8), rightx), py)], fill=_DIM, width=s(1))
                x += s(14)
            d.text((left, py - s(20) if py - s(20) > top else py + s(4)), "Prev close", font=f_lbl, fill=_DIM)
        d.line(line, fill=color, width=s(3), joint="curve")
        lx, ly = line[-1]
        r = s(6)
        d.ellipse([lx - r, ly - r, lx + r, ly + r], fill=color)
        # the clock along the bottom
        for label, m in (("9:30", t0), ("12:00", 12 * 60), ("4:00", t1)):
            x, _ = xy(m, lo)
            tw = d.textlength(label, font=f_lbl)
            x = min(max(x - tw / 2, left), rightx - tw)
            d.text((x, bottom + s(10)), label, font=f_lbl, fill=_DIM)

        out = img.resize((WIDTH, HEIGHT), Image.LANCZOS)
        buf = io.BytesIO()
        out.save(buf, format="PNG", optimize=True)
        raw = buf.getvalue()
        return raw if len(raw) <= MAX_PNG_BYTES else None
    except Exception as e:  # noqa: BLE001
        _logger.warning("push media: render failed (%s)", type(e).__name__)
        return None


_cache: "OrderedDict[tuple[str, int], Optional[bytes]]" = OrderedDict()
_cache_lock = threading.Lock()
_inflight: dict = {}


def _cache_key(sym: str, now: Optional[float]) -> tuple[str, int]:
    return sym, int((now if now is not None else time.time()) // 60)


def chart_png(sym, *, now: Optional[float] = None,
              fetch: Optional[Callable[[str, str, int], list]] = None) -> Optional[bytes]:
    """The image for one symbol this minute, from the cache or built once (concurrent asks for the same key wait
    for the one build). None when there is nothing to draw (no regular-session bars yet, an unknown symbol).
    A None is cached too: a symbol with no bars is not re-fetched by every member's phone in the same minute."""
    s = clean_symbol(sym)
    if s is None:
        return None
    key = _cache_key(s, now)
    with _cache_lock:
        if key in _cache:
            _cache.move_to_end(key)
            return _cache[key]
        ev = _inflight.get(key)
        owner = ev is None
        if owner:
            ev = threading.Event()
            _inflight[key] = ev
    if not owner:
        ev.wait(8.0)
        with _cache_lock:
            return _cache.get(key)
    png = None
    try:
        series = session_series(s, fetch=fetch)
        png = render_png(s, series) if series else None
    except Exception as e:  # noqa: BLE001
        _logger.warning("push media: build failed (%s)", type(e).__name__)
        png = None
    finally:
        with _cache_lock:
            _cache[key] = png
            _cache.move_to_end(key)
            while len(_cache) > CACHE_ENTRIES:
                _cache.popitem(last=False)
            _inflight.pop(key, None)
        ev.set()
    return png


def _reset_cache_for_tests() -> None:
    with _cache_lock:
        _cache.clear()
        _inflight.clear()


def for_push(sym, user_id, *, now: Optional[float] = None,
             fetch: Optional[Callable[[str, str, int], list]] = None) -> Optional[str]:
    """The media URL to put on ONE member's push, or None. Builds (and caches) the image FIRST, on the push
    executor: a URL is offered only when there is a picture behind it, and the phone's download is then a cache hit
    on this process. Never raises."""
    try:
        if not is_enabled() or _key() is None or clean_symbol(sym) is None:
            return None
        if chart_png(sym, now=now, fetch=fetch) is None:
            return None
        return media_url(clean_symbol(sym), user_id, now=now)
    except Exception as e:  # noqa: BLE001
        _logger.warning("push media: unavailable (%s)", type(e).__name__)
        return None
