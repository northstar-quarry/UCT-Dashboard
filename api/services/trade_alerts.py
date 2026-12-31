"""Trade alerts in Discord: /entry, /exit and /trades.

    /entry NVDA                      long at the live price, right now
    /entry ANT side:Short via:ANTD price:3.74 size:<0.1%
    /entry NVDA contract:145c 1/15   an option: its own price and result, on the stock's chart
    /exit  (pick one of your trades) all of it at the live price, or part of it
    /trades                          who is in what, and how it is doing
    /trades who:@Sam                 one person: what they have on, and their record

Every entry also carries Trim, Exit, Add, Edit and Update buttons that only its trader can use. Edit is for
what a trader adds once the alert is out: the setup, the size, the stop, a note. It changes the alert
quietly; Update posts a new one: how the trade is doing now, with a note, a new stop, or both. An /entry in
something the trader already holds adds to that trade: one position, one average price.

The bot writes to a trader privately when a stop is reached and at the end of the day
(trade_alert_watch). The buttons on those messages arrive here too, from a direct message.

SPEED IS THE FEATURE. A follower acts on the words, so the words never wait for the picture:

1. The first answer to Discord IS the alert (type 4), not a "thinking…" placeholder. All
   that can stand in front of it is one live-price lookup, when no price was typed.
2. The chart is added to that same message a moment later. It is drawn in this process
   (trade_alert_chart), never by the browser renderer behind /chart.
3. The price and the candles are fetched while the trader is still typing the ticker: the
   autocomplete request names it seconds before the command is sent.

If step 1 has no answer inside ANSWER_BUDGET_S it falls back to a deferred reply, so a slow
vendor costs a "thinking…" and never "the application did not respond".

Blocking work runs on this module's own small thread pools, not the app-wide one: that pool
is shared by every page and chart render, and an alert must not queue behind them (OI-36 in
the /buzz handler measured 2 s of waiting for a free thread).
"""
from __future__ import annotations

import asyncio
import datetime as dt
import functools
import json as _json
import logging
import math
import os
import re
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass, replace
from fractions import Fraction
from typing import Callable

from api.services import discord_interactions as di
from api.services import rth_calendar as cal
from api.services import trade_alert_chart as chart
from api.services import trade_alert_line as line
from api.services import trade_alert_options as opt
from api.services import trade_alert_record as record
from api.services import trade_alert_store as store
from api.services.trade_alert_store import Add, Fill, Trade, TradeError, Update

log = logging.getLogger(__name__)

ENTRY, EXIT, TRADES = "entry", "exit", "trades"
COMMANDS = (ENTRY, EXIT, TRADES)
PREFIX = "ta"                       # custom_id: ta|<action>|<row id>|<trader's user id>

ANSWER_BUDGET_S = 1.6               # Discord allows 3 s for the first answer, transport included
BARS_WAIT_S = 12.0
BARS_TTL_S, QUOTE_TTL_S = 15.0, 2.5
TAIL_S = 240                        # this much of the day's low and high is read second by second
CHART_BARS = 160                    # visible candles plus plenty of lead-in for the average
#: Discord creates the message from our answer; an edit can overtake that by a few
#: milliseconds and is told 404. Waits between tries, in seconds.
EDIT_RETRY_S = (0.0, 0.15, 0.3, 0.6, 1.2, 2.0)
REPLY_TOKEN_LIFE_S = 14 * 60        # Discord's reply tokens last 15 minutes
FAR_FROM_MARKET = 0.25              # a typed price this far from the live one is probably a typo
WIDE_MARKET = 0.20                  # an option whose bid and ask are this far apart has no one price
STOCK_WAIT_S = 0.4                  # an option alert waits this long for its stock's price, no longer
CHECK_WAIT_S = 0.8                  # and, when the trader typed the price, this long to check the contract
DISCORD_CDN = "https://cdn.discordapp.com"
FACE_TTL_S, FACE_WAIT_S = 60, 0.5   # a trader's picture: shared this long; a card with its candles waits this long more
LOGO_WAIT_S = 0.2                   # and this long for the company's logo, which is only a file to read
FACE_MAX_BYTES = 512 * 1024
NOTE_MAX, SIZE_MAX, SETUP_MAX = 300, 16, 40
BOARD_MAX = 40              # trades given a live price at once
BOARD_TEXT = 3900           # Discord's limit is 4096
SIZES = ("5%", "10%", "15%", "20%", "Starter", "Half", "Full")      # offered after the trader's own

#: Uncharted Territory's ADMIN and Contributor roles: the desk. TRADE_ALERT_ROLE_IDS replaces the
#: set (comma-separated), and "*" lets every member post.
DEFAULT_ROLE_IDS = frozenset({"1000761575910674432", "1112808703389872188"})
#: Who may read the /trades board besides the traders: paying members (Exclusive VIP Access).
#: The desk's positions are what they pay for. TRADE_ALERT_VIEW_ROLE_IDS replaces the set.
DEFAULT_VIEW_ROLE_IDS = frozenset({"1001324657804325046"})
#: The private dev server has none of those roles; everyone in it is staff.
STAFF_GUILDS = frozenset({"1524909611054792786"})
SEND_MESSAGES_BIT = 1 << 11

#: The firm's setup names, as the Model Book's Setup Library has them (setupCatalog.js; a test holds
#: this list to it). A trader can also type any other name, and is offered it from then on.
SETUPS = ("Flat Base Breakout", "Bull Flag", "IPO Base", "Launchpad", "Cup & Handle", "20 EMA Pullback", "EMA Crossback",
          "Wedge Pop", "Wedge Drop", "Episodic Pivot", "Power Earnings Gap", "News/Earnings Gapper", "High Volume Edge",
          "Gap Support", "Kicker Candle", "2B Reversal", "U&R (Undercut & Rally)", "Slingshot", "Oops Reversal", "Remount",
          "Failed H&S / Rounded Top", "Parabolic Long", "Parabolic Short", "ORB (Opening Range Break)", "30-Minute Pivot",
          "Go Signal")

GREEN, RED, GREY = 0x2EC486, 0xF05268, 0x8E96A3

_IO = ThreadPoolExecutor(4, thread_name_prefix="trade-io")          # vendor and bars reads
_ANSWER = ThreadPoolExecutor(4, thread_name_prefix="trade-answer")  # what the first reply waits on
_AFTER = ThreadPoolExecutor(3, thread_name_prefix="trade-after")    # charts, receipts, clean-up
_FACES = ThreadPoolExecutor(2, thread_name_prefix="trade-face")     # its own, so a picture never holds up a price


# ── who and where ────────────────────────────────────────────────────────────

def _ids(var: str) -> set:
    return {x.strip() for x in (os.environ.get(var) or "").split(",") if x.strip()}


def _has_role(interaction: dict, allowed) -> bool:
    return "*" in allowed or bool(set(map(str, (interaction.get("member") or {}).get("roles") or [])) & allowed)


def can_post(interaction: dict) -> bool:
    return (di.member_is_administrator(interaction) or str(interaction.get("guild_id") or "") in STAFF_GUILDS
            or _has_role(interaction, _ids("TRADE_ALERT_ROLE_IDS") or DEFAULT_ROLE_IDS))


#: What one member may post in 24 hours. Exits and changes to what they have on are never counted.
MEMBER_POSTS = 10


def member_place(interaction: dict) -> bool:
    """A channel where every member who can see it may post their own trades (TRADE_ALERT_MEMBER_CHANNEL_IDS;
    unset, there is none). Their alerts say Member, never ping, and stay off the traders' board."""
    return str(interaction.get("channel_id") or "") in _ids("TRADE_ALERT_MEMBER_CHANNEL_IDS")


def may_post(interaction: dict) -> bool:
    return can_post(interaction) or member_place(interaction)


def _member_limit(interaction: dict, now: float) -> None:
    gid, uid = str(interaction.get("guild_id") or ""), trader(interaction)[0]
    if not can_post(interaction) and store.member_posts(gid, uid, now - 24 * 3600) >= MEMBER_POSTS:
        raise TradeError(f"That is {MEMBER_POSTS} entries in 24 hours, the most a member can post. "
                         "You can still exit and edit what you have on.")


def can_view(interaction: dict) -> bool:
    return can_post(interaction) or _has_role(interaction, _ids("TRADE_ALERT_VIEW_ROLE_IDS") or DEFAULT_VIEW_ROLE_IDS)


def channel_refusal(interaction: dict) -> str | None:
    """Why an alert may not be posted here, or None. TRADE_ALERT_CHANNEL_IDS unset = anywhere for a trader,
    who may also post where members do. "channelId:userId" is that one trader's own channel; a channel alone
    is open to every trader. The dev server is for trying things out, so it has no such list."""
    listed = [tuple(p.strip() for p in x.partition(":")[::2])
              for x in (os.environ.get("TRADE_ALERT_CHANNEL_IDS") or "").split(",") if x.strip()]
    if not listed or member_place(interaction) or str(interaction.get("guild_id") or "") in STAFF_GUILDS:
        return None
    uid = trader(interaction)[0]
    yours = [c for c, who in listed if who == uid] + [c for c, who in listed if not who]
    if str(interaction.get("channel_id") or "") in yours:
        return None
    if not yours:
        return "There is no channel set up for your trade alerts yet."
    return f"Trade alerts go in {' or '.join(f'<#{c}>' for c in yours[:6])}."


def ping_role(trade: Trade) -> str | None:
    """The role to notify for this trader's alerts, from TRADE_ALERT_PINGS ("userid:roleid,…"). It follows
    the person, not the channel; "*:roleid" is for a trader with no role of their own. Unset, nobody is
    ever pinged; nor by a member's trade, nor by a test on the dev server."""
    if trade.member or trade.guild_id in STAFF_GUILDS:
        return None
    roles = {who.strip(): role.strip() for who, _, role in (p.partition(":") for p in _ids("TRADE_ALERT_PINGS"))
             if role.strip().isdigit()}
    return roles.get(trade.user_id) or roles.get("*")


def trader(interaction: dict) -> tuple[str, str, str]:
    """(user id, the name this server sees, avatar URL)."""
    member = interaction.get("member") or {}
    user = member.get("user") or interaction.get("user") or {}
    uid = str(user.get("id") or "")
    name = str(member.get("nick") or user.get("global_name") or user.get("username") or "A trader")[:80]
    cdn, gid = DISCORD_CDN, interaction.get("guild_id")
    if member.get("avatar"):
        avatar = f"{cdn}/guilds/{gid}/users/{uid}/avatars/{member['avatar']}.png?size=64"
    elif user.get("avatar"):
        avatar = f"{cdn}/avatars/{uid}/{user['avatar']}.png?size=64"
    else:
        avatar = f"{cdn}/embed/avatars/{(int(uid) >> 22) % 6 if uid.isdigit() else 0}.png"
    return uid, name, avatar


# ── what the trader typed ────────────────────────────────────────────────────

def parse_ticker(raw) -> str | None:
    """A ticker out of the field; None when blank. The picker's label ("NVDA - Nvidia Corp") can
    arrive instead of its value when a member clicks back into the field."""
    t = str(raw or "").strip().split(" - ", 1)[0].strip().upper().lstrip("$")
    if not t:
        return None
    if not di._TICKER_RE.match(t):
        raise TradeError(f"`{t[:20]}` is not a ticker I can read.")
    return t


_PRICE = re.compile(r"^\$?\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d*\.?\d+|\d+\.)$")


def parse_price(raw, what: str = "price", *, zero: bool = False) -> float | None:
    """`zero` allows 0: what an option that expired worthless was sold for."""
    s = str(raw or "").strip()
    if not s:
        return None
    if zero and re.fullmatch(r"\$?0*\.?0+", s):
        return 0.0
    m = _PRICE.match(s)
    value = float(m.group(1).replace(",", "")) if m else 0.0
    if not 0 < value < 10_000_000:
        raise TradeError(f"`{s[:20]}` is not a {what} I can read. Try `3.74`.")
    return value


_FRACTION_WORDS = {"": None, "all": None, "full": None, "rest": None, "everything": None,
                   "half": Fraction(1, 2), "third": Fraction(1, 3), "quarter": Fraction(1, 4)}


_AMOUNT = re.compile(r"^(\d{1,3}/\d{1,3}|\d{0,3}\.?\d{1,6}%?)$")


def parse_fraction(raw) -> Fraction | None:
    """A share of the original position: "half", "1/3", "25%", ".5", or None for all that is left.
    A bare number from 1 up is a percentage: someone who types 50 means half."""
    s = str(raw or "").strip().lower().replace(" ", "")
    if s in _FRACTION_WORDS:
        return _FRACTION_WORDS[s]
    value = Fraction(0)
    if _AMOUNT.match(s):
        try:
            value = Fraction(s.rstrip("%"))
            if s.endswith("%") or (value >= 1 and "/" not in s):
                value /= 100
        except (ValueError, ZeroDivisionError):
            pass
    if not 0 < value <= 1:
        raise TradeError(f"`{s[:20]}` is not an amount I can read. Try `half`, `1/3` or `25%`.")
    return value


def parse_size(raw) -> str:
    """The position size in the trader's words; a bare number is a percentage."""
    s = " ".join(str(raw or "").split())[:SIZE_MAX]
    return s + "%" if re.fullmatch(r"[<>~]?\s*\d*\.?\d+", s) else s


def _setup_key(name: str) -> str:
    return re.sub(r"[^a-z0-9& ]", "", name.lower().replace("-", " ").replace("/", " "))


def parse_setup(raw) -> str:
    """The setup, in the library's spelling when it can only be one of the library's: "kicker" is the
    Kicker Candle, "launch pad" the Launchpad. Anything else ("gap", "support") is kept as typed."""
    text = " ".join(str(raw or "").split())[:SETUP_MAX]
    key = _setup_key(text)
    if not key.strip():
        return ""
    same = [s for s in SETUPS if _setup_key(s).replace(" ", "") == key.replace(" ", "")]
    hits = same or [s for s in SETUPS if " " + key in " " + _setup_key(s)]
    return hits[0] if len(hits) == 1 and (same or _setup_key(hits[0]).startswith(key)) else text


def parse_note(raw) -> str:
    return " ".join(str(raw or "").split())[:NOTE_MAX]


_EDGE = re.compile(r"(lod|low(?: of (?:the )?day)?)|(hod|high(?: of (?:the )?day)?)", re.I)


def parse_stop(raw, symbol: str, entry: float | None = None, sign: int = 1) -> float | None:
    """A stop as a price: "138", the low or high of the day as it stands ("LOD", "HOD"), or, on shares,
    so far from the entry ("5%", "-5%"). Every place a stop can be typed takes all three. An option's: `option_stop`."""
    text = " ".join(str(raw or "").split())
    if m := _EDGE.fullmatch(text):
        day = _soon(day_range(symbol), 5)
        if not day:
            raise TradeError(f"I have no {'low' if m[1] else 'high'} of the day for {symbol} right now. "
                             "Type the stop as a price.")
        return day[0] if m[1] else day[1]
    if text.endswith("%"):
        share = parse_price(text[:-1].lstrip("-"), "stop")
        if entry is None or not share or share >= 100:
            raise TradeError(f"`{text[:10]}` is not a stop I can use. Type it as a price.")
        return _rounded(entry * (1 - sign * share / 100))
    return parse_price(text, "stop")


def _options(interaction: dict) -> dict:
    return {o.get("name"): o.get("value") for o in ((interaction.get("data") or {}).get("options") or [])
            if isinstance(o, dict)}


def _modal_values(interaction: dict) -> dict:
    out, stack = {}, list((interaction.get("data") or {}).get("components") or [])
    while stack:
        c = stack.pop()
        if isinstance(c, dict):
            stack += list(c.get("components") or []) + ([c["component"]] if c.get("component") else [])
            if c.get("custom_id"):
                out[c["custom_id"]] = c.get("value")
    return out


# ── prices and candles, fetched once and early ───────────────────────────────

_warm: dict = {}                    # key -> (started, Future)
_warm_lock = threading.Lock()


def _shared(key: tuple, ttl: float, fn: Callable, pool: ThreadPoolExecutor = _IO) -> Future:
    """The result of `fn`, started now or shared with whoever started it under `ttl` ago."""
    now = time.monotonic()
    with _warm_lock:
        hit = _warm.get(key)
        if hit and now - hit[0] < ttl and not (hit[1].done() and (hit[1].exception() or hit[1].result() is None)):
            return hit[1]
        for k in [k for k, (t, _) in _warm.items() if now - t > 60]:
            del _warm[k]
        future = pool.submit(fn)
        _warm[key] = (now, future)
        return future


def latest_trade(snapshot: dict) -> float | None:
    """The newest price in a vendor snapshot, unrounded. The last trade and the current minute's
    close can disagree (SPY's last trade sits frozen at the 4 PM close after hours), so whichever
    is newer by its own timestamp wins."""
    trade, minute = snapshot.get("lastTrade") or {}, snapshot.get("min") or {}
    seen = [(float(trade.get("t") or 0) / 1e9, trade.get("p")), (float(minute.get("t") or 0) / 1e3, minute.get("c"))]
    seen = [(t, float(p)) for t, p in seen if isinstance(p, (int, float)) and p > 0]
    return max(seen)[1] if seen else None


def fetch_price(symbol: str) -> float | None:
    if symbol in opt.INDICES:           # the vendor prices no index; its level comes from the candles
        return None
    from api.services import massive
    try:
        return latest_trade(massive._get_client().get_quote(symbol).value or {})
    except Exception as e:  # noqa: BLE001 — no live quote is an answer: the candles may still have one
        log.info("[trade-alert] no live quote for %s: %s", symbol, type(e).__name__)
        return None


def session(now: float) -> tuple[float, float] | None:
    """(open, close) of today's regular session, or None on a day without one."""
    day = dt.datetime.fromtimestamp(now, cal.ET)
    if not cal.is_trading_day(day.date()):
        return None
    midnight = day.replace(hour=0, minute=0, second=0, microsecond=0)
    opens, closes = cal.RTH_OPEN_MIN, cal.rth_close_min(int(day.strftime("%Y%m%d")))
    return tuple(midnight.replace(hour=m // 60, minute=m % 60).timestamp() for m in (opens, closes))


def _newest_seconds(client, symbol: str, now: float) -> list[dict]:
    """The session's last minutes, second by second. They only help: [] when they cannot be read."""
    today = session(now)
    if not today or not today[0] <= now < today[1] + TAIL_S:
        return []
    start, end = int(max(today[0], now - TAIL_S) * 1000), int(min(now, today[1]) * 1000) - 1
    try:
        return client.get_rest_json(f"/v2/aggs/ticker/{symbol}/range/1/second/{start}/{end}?adjusted=true&sort=asc&limit=500",
                                    timeout=2.0).get("results") or []
    except Exception as e:  # noqa: BLE001 — the day's own low and high are still there
        log.info("[trade-alert] no last seconds for %s: %s", symbol, type(e).__name__)
        return []


def fetch_day(symbol: str) -> tuple[float, float] | None:
    """The low and high of today's regular session so far. None before it opens, and for an index. The vendor's
    day runs up to two minutes behind (measured 2026-12-30), so the newest seconds are read as well."""
    if symbol in opt.INDICES:
        return None
    from api.services import massive
    try:
        day = (massive._get_client().get_quote(symbol).value or {}).get("day") or {}
        low, high = float(day.get("l") or 0), float(day.get("h") or 0)
        now = time.time()
        newest = _newest_seconds(massive._get_client(), symbol, now)
    except Exception as e:  # noqa: BLE001 — the trader is asked for a price instead
        log.info("[trade-alert] no day range for %s: %s", symbol, type(e).__name__)
        return None
    if low <= 0 or high <= 0:               # the first minute has no candle yet, but its seconds are all there
        return (min(r["l"] for r in newest), max(r["h"] for r in newest)) if newest and now - session(now)[0] < TAIL_S else None
    return min([low, *(r["l"] for r in newest)]), max([high, *(r["h"] for r in newest)])


def fetch_prices(symbols: list[str]) -> dict[str, float]:
    from api.services import massive
    try:
        rows = massive._get_client().get_batch_quotes(symbols).value or {}
    except Exception as e:  # noqa: BLE001 — the board still lists the trades without prices
        log.warning("[trade-alert] prices for the board failed: %s", type(e).__name__)
        return {}
    return {s: p for s, p in ((s, latest_trade(row)) for s, row in rows.items()) if p}


def fetch_face(url: str) -> bytes | None:
    """A trader's Discord picture. Only ever read from Discord's own picture host."""
    if not url.startswith(DISCORD_CDN + "/"):
        return None
    import httpx
    r = httpx.get(url.replace("?size=64", "?size=128"), timeout=2.0)
    return r.content if r.is_success and len(r.content) <= FACE_MAX_BYTES else None


def face(url: str) -> Future:
    return _shared(("face", url), FACE_TTL_S, lambda: fetch_face(url), _FACES)


def fetch_logo(symbol: str) -> bytes | None:
    """The company's logo as the site keeps it. One it does not have yet is found for the next card, not this one."""
    from api.services import ticker_logos
    kind, data = ticker_logos.lookup(symbol)
    if kind == "miss":
        ticker_logos.schedule_resolve(symbol)
    return data


def logo(trade: Trade) -> Future | None:
    """None for an index, and for a fund used to short a stock: what comes back for those is often another company's."""
    from api import index_bars
    if trade.instrument != trade.ticker or index_bars.is_index(trade.ticker):
        return None
    return _shared(("logo", trade.ticker), FACE_TTL_S, lambda: fetch_logo(trade.ticker), _FACES)


def quote(symbol: str) -> Future:
    return _shared(("quote", symbol), QUOTE_TTL_S, lambda: fetch_price(symbol))


def day_range(symbol: str) -> Future:
    return _shared(("day", symbol), QUOTE_TTL_S, lambda: fetch_day(symbol))


def candles(symbol: str, tf: str, bars_fn: Callable) -> Future:
    return _shared(("bars", symbol, tf), BARS_TTL_S, lambda: bars_fn(symbol, tf, CHART_BARS))


def live_price(symbol: str, bars_fn: Callable) -> float | None:
    """The live price; for a name the quote feed does not carry, the last candle's close."""
    price = quote(symbol).result(timeout=10)
    if price is None:
        bars = candles(symbol, "5", bars_fn).result(timeout=10)
        price = float(bars[-1]["c"]) if bars else None
    return price


def contracts(symbol: str, strike: float, cp: str) -> Future:
    """Every expiration at one strike, live. None when the vendor did not answer."""
    return _shared(("options", symbol, strike, cp), QUOTE_TTL_S,
                   lambda: opt.fetch_strike(symbol, strike, cp, time.time()))


def contract_now(trade: Trade) -> opt.Contract | None:
    """The option a trade is in, as the market has it now."""
    _, _, cp, strike = opt.read_occ(trade.contract)
    listed = _soon(contracts(trade.instrument, strike, cp), 10)
    return next((c for c in listed or [] if c.occ == trade.contract), None)


def _soon(future: Future, wait: float):
    try:
        return future.result(timeout=wait)
    except Exception:  # noqa: BLE001 — late or failed: the caller has another way
        return None


# ── how it reads ─────────────────────────────────────────────────────────────

def fmt_pct(v: float) -> str:
    v = 0.0 if abs(v) < 0.05 else v
    return f"{v:+.1f}%" if v else "0.0%"


def fmt_fraction(f: Fraction) -> str:
    return f"{f.numerator}/{f.denominator}" if f.denominator <= 10 else f"{float(f) * 100:.0f}%"


def fmt_held(seconds: float) -> str:
    m = max(0, int(seconds // 60))
    if m < 60:
        return f"{m}m"
    big, small = (f"{m // 60}h", f"{m % 60}m") if m < 24 * 60 else (f"{m // 1440}d", f"{m % 1440 // 60}h")
    return big if small[:-1] == "0" else f"{big} {small}"


def fmt_result(trade: Trade, price: float) -> str:
    r = trade.r_multiple(price)
    return fmt_pct(trade.pct(price)) + (f" · {r:+.1f}R" if r is not None else "")


def money(trade: Trade, price: float) -> str:
    """A price of what the trade is in. Options are quoted in cents; shares under $1 are not."""
    if not trade.contract:
        return f"${chart.fmt_price(price)}"
    return f"${price:,.2f}" if abs(price - round(price, 2)) < 1e-9 else f"${price:,.4f}".rstrip("0")


def headline(trade: Trade, dollar: str = "$") -> str:
    if trade.contract:
        return f"{dollar}{trade.ticker} {opt.say(trade.contract, trade.opened_at, many=True)}"
    side = trade.side.capitalize()
    via = f" via {dollar}{trade.instrument}" if trade.instrument != trade.ticker else ""
    return f"{side} {dollar}{trade.ticker}{via}"


def cost(trade: Trade) -> str:
    """What the trade cost: its entry, or its average price once it was added to."""
    return money(trade, _paid(trade))


def _paid(trade: Trade) -> float:
    return _rounded(trade.average) if trade.adds else trade.entry


def _rounded(v: float) -> float:
    return round(v, 2 if v >= 1 else 4)


def _cost_word(trade: Trade) -> str:
    return "Average" if trade.adds else "Entry"


def _color(v: float) -> int:
    return GREEN if v >= 0.05 else RED if v <= -0.05 else GREY


def _embed(trade: Trade, title: str, lines: list, color: int) -> dict:
    who = f"{trade.user_name} · Member" if trade.member else trade.user_name
    return {"author": {"name": who, "icon_url": trade.avatar_url}, "title": title,
            "description": "\n".join(x for x in lines if x), "color": color}


def entry_embed(trade: Trade) -> dict:
    stop = ""
    if trade.stop and trade.contract and not trade.stop_on:         # a price of the stock, so measured on the stock
        stop = f"Stop {trade.ticker} at ${chart.fmt_price(trade.stop)}"
    elif trade.stop:
        stop = f"Stop {_stop_told(trade, trade.entry)}"
    stock = f"{trade.ticker} at ${chart.fmt_price(trade.under_entry)}" if trade.contract and trade.under_entry else ""
    size = f"Position size {trade.size}" if trade.size else ""
    setup = f"Setup: {trade.setup}" if trade.setup else ""
    return _embed(trade, headline(trade), [f"Entry @ {money(trade, trade.entry)}", stock, size, stop, setup, trade.note],
                  RED if trade.side == "short" else GREEN)


def stop_price(trade: Trade) -> str:
    """"$138.00", or "$1.50 on the call" when that is what the stop is a price of."""
    if not trade.stop_on:
        return f"${chart.fmt_price(trade.stop)}"
    return f"{money(trade, trade.stop)} on the {opt.say_side(opt.read_occ(trade.contract)[2])}"


def _stop_pct(trade: Trade, base: float) -> float:
    """Where the stop is from a price paid, in percent of it: negative while it is a risk."""
    return trade.sign * (trade.stop / base - 1) * 100


def _even(v: float) -> bool:
    return abs(v) < 0.05


def _stop_told(trade: Trade, base: float) -> str:
    """"$95.00 (-5.0%)": the stop, and where it is from a price paid."""
    off = _stop_pct(trade, base)
    return f"{stop_price(trade)} ({'break even' if _even(off) else fmt_pct(off)})"


def full_size(trade: Trade) -> str:
    """The size of the whole position. Sizes in words cannot be added up, so the first one stands."""
    parts = [store.plain_size(x.size) for x in (trade, *trade.adds)]
    return f"{float(sum(parts)):g}%" if trade.adds and all(parts) else trade.size


def size_now(trade: Trade) -> str:
    """The size of what is on after an add: every buy, less what was trimmed. "" when a size was in words."""
    parts, held = [store.plain_size(x.size) for x in (trade, *trade.adds)], trade.position
    if not all(parts):
        return ""
    return f"{round(float(parts[0] * held.left) * held.average / trade.entry, 2):g}%"


def add_embed(trade: Trade, more: Add) -> dict:
    size = size_now(trade)
    size = f"Position size {size}" + (f" ({more.size} added)" if size != more.size and more.size else "") if size else ""
    stop = f"Stop {stop_price(trade)}" if trade.stop else ""
    link = message_link(trade)
    return _embed(trade, f"Add · {headline(trade)}",
                  [f"Added @ {money(trade, more.price)}", f"Average {cost(trade)}, from {money(trade, trade.entry)}", size, stop,
                   more.note, f"[See the entry]({link})" if link else ""], RED if trade.side == "short" else GREEN)


def exit_embed(trade: Trade, fill: Fill) -> dict:
    left, whole = trade.remaining, fill.fraction == 1
    verb = "Exit" if not left else f"Trim {fmt_fraction(fill.fraction)}"
    lines = [f"Exit @ {money(trade, fill.price)} · {fmt_result(trade, fill.price)}",
             f"{_cost_word(trade)} @ {cost(trade)} · Held {fmt_held(fill.at - trade.opened_at)}"]
    if trade.contract and trade.under_entry and fill.under:
        lines.append(f"{trade.ticker} ${chart.fmt_price(trade.under_entry)} → ${chart.fmt_price(fill.under)}")
    if left:
        lines.append(f"{fmt_fraction(left)} still on")
    elif not whole:
        lines.append(f"Whole trade {fmt_pct(trade.realized_pct())} over {len(trade.fills)} exits")
    link = message_link(trade)
    return _embed(trade, f"{verb} · {headline(trade)}",
                  lines + [fill.note, f"[See the entry]({link})" if link else ""], _color(trade.pct(fill.price)))


def update_embed(trade: Trade, news: Update) -> dict:
    """How it is doing, and the stop as it is now. Nothing here is a result: the trade is still on."""
    stop = ""
    if trade.stop:
        where = (f"{trade.ticker} at {stop_price(trade)}" if trade.contract and not trade.stop_on else
                 _stop_told(trade, trade.average))
        stop = f"**New stop** {where}" if news.moved else f"Stop {where}"
    stock = (f"{trade.ticker} ${chart.fmt_price(trade.under_entry)} → ${chart.fmt_price(news.under)}"
             if trade.contract and trade.under_entry and news.under else "")
    link = message_link(trade)
    return _embed(trade, f"Update · {headline(trade)}",
                  [f"Now @ {money(trade, news.price)} · {fmt_result(trade, news.price)}",
                   f"{_cost_word(trade)} @ {cost(trade)} · Held {fmt_held(news.at - trade.opened_at)}", stock,
                   f"{fmt_fraction(trade.remaining)} still on" if trade.fills else "", stop, news.note,
                   f"[See the entry]({link})" if link else ""], _color(trade.pct(news.price)))


def message_link(trade: Trade) -> str | None:
    if not trade.message_id:
        return None
    return f"https://discord.com/channels/{trade.guild_id}/{trade.channel_id}/{trade.message_id}"


def _size_pct(size: str) -> float | None:
    m = re.fullmatch(r"[<>~]?\s*(\d*\.?\d+)\s*%", size)
    return float(m.group(1)) if m else None


def _fine_pct(v: float) -> str:
    return "<0.01%" if v < 0.005 else f"{v:.1f}%" if v >= 1 else f"{v:.2f}%"


def _stop_fact(trade: Trade, base: float, now: float | None = None) -> chart.Fact:
    """The stop, and how far off it is: from the price paid, or from the price `now`, until it is at the money or better."""
    if not trade.stop:
        return chart.Fact("Stop", "", wide=1.1)
    value, hint = f"${chart.fmt_price(trade.stop)}", "stock price"
    if trade.stop_on or not trade.contract:
        value = money(trade, trade.stop)
        v = _stop_pct(trade, base)
        hint = "break even" if _even(v) else f"locks in {v:.1f}%" if v > 0 else f"{-_stop_pct(trade, now or base):.1f}% away"
    return chart.Fact("Stop", value, hint, chart.DOWN, wide=1.1)


def _risk(trade: Trade) -> tuple[str, str]:
    """The house rule, position size x stop distance, as a share of the account. A bought option can lose
    what was paid and no more, so its risk is its size, unless its stop is a price of the option too."""
    size = _size_pct(trade.size)
    if trade.contract and not trade.stop_on:
        return (trade.size, "at most") if size else ("", "")
    if not trade.stop:
        return "", ""
    away = max(0.0, -_stop_pct(trade, trade.entry))
    if not size or away < 0.05:
        return f"{away:.1f}%" if away >= 0.05 else "0%", "to the stop"
    share = _fine_pct(size * away / 100)
    return share if share[0] == "<" or trade.size[0] not in "<>~" else trade.size[0] + share, ""


def entry_facts(trade: Trade) -> tuple:
    """The boxes under an entry's chart. What was paid is the card's big number, so it is not one of them."""
    value, hint = _risk(trade)
    return (_stop_fact(trade, trade.entry), _size_fact(trade.size), chart.Fact("Risk", value, hint, wide=0.9),
            _setup_fact(trade))


def _picture_words(trade: Trade) -> str:
    """The trade, beside the big ticker: "Long", "Short ANT", "$145 call · Jan 15"."""
    if trade.contract:
        return opt.say(trade.contract, trade.opened_at)
    return trade.side.capitalize() + (f" {trade.ticker}" if trade.instrument != trade.ticker else "")


def _setup_fact(trade: Trade) -> chart.Fact:
    return chart.Fact("Setup", trade.setup.split(" (")[0], wide=1.4)    # "U&R (Undercut & Rally)" is "U&R" in a small space


def _size_fact(size: str) -> chart.Fact:
    return chart.Fact("Size", size, wide=0.75)


def _tag(trade: Trade, word: str) -> str:
    """What a price tag on the chart is called. An option's chart is the stock's, so its tags name the
    stock: "Entry" there would be a second entry price beside the option's own."""
    return trade.instrument if trade.contract else word


def _side_color(trade: Trade) -> tuple:
    """The tag beside the ticker: green for long, red for short. A contract is named in plain black."""
    return chart.INK if trade.contract else chart.DOWN if trade.side == "short" else chart.UP


def entry_chart(trade: Trade, tf: str = "") -> chart.Spec:
    marks = [chart.Mark(_tag(trade, "Entry"), trade.under_entry if trade.contract else trade.entry, trade.opened_at)]
    if trade.stop and not trade.stop_on:
        marks.append(chart.Mark("Stop", trade.stop, color=chart.DOWN))
    return chart.Spec(
        symbol=trade.instrument, headline=_picture_words(trade), signature=trade.user_name,
        member=bool(trade.member), facts=entry_facts(trade), tone=_side_color(trade), number=money(trade, trade.entry),
        tf=tf or trade.chart or usual_chart(trade.user_id), marks=tuple(m for m in marks if m.price))


def add_chart(trade: Trade, more: Add, tf: str) -> chart.Spec:
    sized = all(store.plain_size(x.size) for x in (trade, *trade.adds))
    marks = [chart.Mark(_tag(trade, "Added"), (more.under if trade.contract else more.price) or 0, more.at)]
    if not trade.contract:              # an option's average is not a price on its stock's chart
        marks.append(chart.Mark("Average", trade.average, color=chart.MUTED))
    if trade.stop and not trade.stop_on:
        marks.append(chart.Mark("Stop", trade.stop, color=chart.DOWN))
    word = _picture_words(trade)
    return chart.Spec(
        symbol=trade.instrument, headline=f"Add {word.lower() if word in ('Long', 'Short') else word}",
        signature=trade.user_name, member=bool(trade.member), tone=_side_color(trade), number=money(trade, more.price), tf=tf,
        facts=(chart.Fact("Average", cost(trade), "" if sized else "if equal shares", wide=1.2),
               _size_fact(size_now(trade)), _stop_fact(trade, trade.average), _setup_fact(trade)),
        marks=tuple(m for m in marks if m.price))


def exit_chart(trade: Trade, fill: Fill, tf: str) -> chart.Spec:
    pct, r = trade.pct(fill.price), trade.r_multiple(fill.price)
    good, bad = pct >= 0.05, pct <= -0.05
    verb = "Exit" if not trade.remaining else f"Trim {fmt_fraction(fill.fraction)}"
    word = _picture_words(trade)
    word = word.lower() if word in ("Long", "Short") else word
    start, end = (trade.under_entry, fill.under) if trade.contract else (trade.average, fill.price)
    mood = chart.UP if good else chart.DOWN if bad else None
    marks = (chart.Mark(_tag(trade, _cost_word(trade)), start or 0, trade.opened_at),
             chart.Mark(_tag(trade, verb.split()[0]), end or 0, fill.at, mood or chart.MUTED, line=False))
    return chart.Spec(
        symbol=trade.instrument, headline=f"{verb} {word}", signature=trade.user_name, member=bool(trade.member), tf=tf,
        number=fmt_pct(pct), number_tone=mood or chart.INK, beside=f"{r:+.1f}R" if r is not None else "", mood=mood, boxed=True,
        facts=(chart.Fact(_cost_word(trade), cost(trade)), chart.Fact(verb.split()[0], money(trade, fill.price)),
               chart.Fact("Held", fmt_held(fill.at - trade.opened_at)), _size_fact(full_size(trade)), _setup_fact(trade)),
        marks=tuple(m for m in marks if m.price))


def update_chart(trade: Trade, news: Update, tf: str) -> chart.Spec:
    """An exit's picture for a trade that is still on: no shade, and the stop on it."""
    pct, r, word = trade.pct(news.price), trade.r_multiple(news.price), _picture_words(trade)
    mood = None if _even(pct) else chart.UP if pct > 0 else chart.DOWN
    start, now = (trade.under_entry, news.under) if trade.contract else (trade.average, news.price)
    marks = [chart.Mark(_tag(trade, _cost_word(trade)), start or 0, trade.opened_at),
             chart.Mark(_tag(trade, "Now"), now or 0, news.at, mood or chart.MUTED, line=False)]
    if trade.stop and not trade.stop_on:
        marks.append(chart.Mark("Stop", trade.stop, color=chart.DOWN))
    left = size_now(trade)
    return chart.Spec(
        symbol=trade.instrument, headline=f"Update {word.lower() if word in ('Long', 'Short') else word}",
        signature=trade.user_name, member=bool(trade.member), tf=tf, number=fmt_pct(pct), number_tone=mood or chart.INK,
        beside=f"{r:+.1f}R" if r is not None else "",
        facts=(chart.Fact(_cost_word(trade), cost(trade)), chart.Fact("Now", money(trade, news.price)),
               _stop_fact(trade, trade.average, news.price),
               chart.Fact("Still on", fmt_fraction(trade.remaining) if trade.fills else "All", left, wide=0.95),
               chart.Fact("Held", fmt_held(news.at - trade.opened_at))),
        marks=tuple(m for m in marks if m.price))


def _button(label: str, action: str, row_id: str, uid: str, style: int = 2) -> dict:
    return {"type": 2, "style": style, "label": label, "custom_id": f"{PREFIX}|{action}|{row_id}|{uid}"}


def _row(*buttons: dict) -> list:
    return [{"type": 1, "components": list(buttons)}]


def _trade_buttons(trade: Trade, *actions: str) -> list:
    return _row(*(_button(a.capitalize(), a, trade.id, trade.user_id) for a in actions))


# ── the timeframe ────────────────────────────────────────────────────────────

FIRST_CHART = "D"                               # until a trader has picked one
CHART_PICKS = ("D", "60", "30", "5")            # the buttons under every private receipt
_TF_ACTION = {"entry": "tf", "add": "atf", "exit": "xtf", "update": "utf"}


def usual_chart(uid: str) -> str:
    """The timeframe this trader picked last."""
    return store.last_chart(uid) or FIRST_CHART


def trade_tf(trade: Trade, now: float) -> str:
    """For a later picture of a trade: the one it was posted with, or the next one up that still shows it all."""
    return chart.pick_tf(trade.opened_at, now, trade.chart or usual_chart(trade.user_id))


def chart_row(kind: str, row_id: str, uid: str, tf: str) -> list:
    """One tap to draw that alert's chart in another timeframe. The one it has now is the coloured one."""
    return _row(*(_button(chart.TF_WORD[c], f"{_TF_ACTION[kind]}{c}", row_id, uid, 1 if c == tf else 2) for c in CHART_PICKS))


def entry_buttons(trade: Trade) -> list:
    return _trade_buttons(trade, "trim", "exit", "add", "edit", "update")


def add_buttons(trade: Trade) -> list:
    return _trade_buttons(trade, "trim", "exit", "add")


def stop_buttons(trade: Trade) -> list:
    """Under the private note that a stop was reached."""
    return _row(_button("Exit now", "exitnow", trade.id, trade.user_id, 4),
                _button("Exit at my price", "exit", trade.id, trade.user_id),
                _button("Move my stop", "stop", trade.id, trade.user_id),
                _button("Still in", "keep", trade.id, trade.user_id))


def day_menu(action: str, trades: list[Trade], uid: str) -> list:
    """Under the end-of-day note: pick a trade that is really closed and post its exit ("close"), or one that is on
    and say how it is going ("say"). Nothing is posted by itself."""
    options = [{"label": _line(t)[:100], "value": t.id} for t in trades[:25]]
    return _row({"type": 3, "custom_id": f"{PREFIX}|{action}|day|{uid}", "options": options,
                 "placeholder": f"Post an {_FROM_DAY[action]} {'for' if action == 'close' else 'on'} one of these"}) if options else []


_FROM_DAY = {"close": "exit", "say": "update"}


# ── answering ────────────────────────────────────────────────────────────────

@dataclass
class Answer:
    """What to send now, and what to do once it is sent. `kind`: "post" a message, "update" the
    (private) one the button is on, or "redraw" the alert it is on, which `after` does.
    `after(app_id, token)` runs on the _AFTER pool."""
    data: dict
    after: Callable | None = None
    kind: str = "post"

    @property
    def private(self) -> bool:
        return self.kind == "post" and self.data.get("flags") == di.EPHEMERAL


def private(text: str) -> Answer:
    return Answer({"content": text, "flags": di.EPHEMERAL, "allowed_mentions": di.NO_MENTIONS})


def _guard(work: Callable[[], Answer]) -> Callable[[], Answer]:
    def run() -> Answer:
        try:
            return work()
        except TradeError as e:
            log.info("[trade-alert] refused: %s", e)
            return private(str(e))
        except Exception:  # noqa: BLE001 — a trader is watching: say so rather than go silent
            log.exception("[trade-alert] failed")
            return private("That did not go through. Nothing was posted. Please try again.")
    return run


#: The placeholder a slow answer falls back to. Its visibility is fixed when it is sent.
DEFER_PUBLIC, DEFER_PRIVATE, DEFER_UPDATE = {"type": 5}, {"type": 5, "data": {"flags": di.EPHEMERAL}}, {"type": 6}


async def answer(work: Callable[[], Answer], app_id: str, token: str,
                 defer: dict = DEFER_PUBLIC) -> tuple[dict, Callable | None]:
    """(the response for Discord, an async follow-up or None). See the module docstring: the
    finished alert when it is ready in time, a deferred reply that turns into it otherwise."""
    loop, started = asyncio.get_running_loop(), time.monotonic()
    future = loop.run_in_executor(_ANSWER, _guard(work))
    try:
        ans = await asyncio.wait_for(asyncio.shield(future), ANSWER_BUDGET_S)
    except asyncio.TimeoutError:
        log.warning("[trade-alert] answer took over %.1fs, deferring", ANSWER_BUDGET_S)

        async def late():
            ans = await future
            await loop.run_in_executor(_AFTER, _deliver_late, ans, app_id, token, defer)
        return defer, late
    log.info("[trade-alert] answered in %.0f ms", (time.monotonic() - started) * 1000)
    response = DEFER_UPDATE if ans.kind == "redraw" else {"type": 7 if ans.kind == "update" else 4, "data": ans.data}
    if ans.after is None:
        return response, None

    async def follow_up():
        await loop.run_in_executor(_AFTER, _run_after, ans, app_id, token)
    return response, follow_up


def _run_after(ans: Answer, app_id: str, token: str) -> None:
    try:
        ans.after(app_id, token)
    except Exception:  # noqa: BLE001 — the alert is already posted; losing its extras is logged, not raised
        log.exception("[trade-alert] follow-up failed")


def _deliver_late(ans: Answer, app_id: str, token: str, defer: dict) -> None:
    """Finish a deferred reply. A private answer (a refusal) cannot be written into a public
    placeholder, or over the message a button sits on: it is sent on its own."""
    if ans.private and defer is not DEFER_PRIVATE:
        if defer is DEFER_PUBLIC:
            _call("DELETE", f"/webhooks/{app_id}/{token}/messages/@original")
        _call("POST", f"/webhooks/{app_id}/{token}", json=ans.data)
        return
    if ans.kind != "redraw":
        _call("PATCH", f"/webhooks/{app_id}/{token}/messages/@original", json=ans.data)
    if ans.after:
        _run_after(ans, app_id, token)


def _request(method: str, path: str, *, bot: bool = False, **kw):
    """One Discord request; None when there was no answer. `bot` signs it as the bot, for messages
    whose reply token has run out and for ones the bot sends itself."""
    import httpx
    headers = {}
    if bot:
        token = (os.environ.get("DISCORD_BOT_TOKEN") or "").strip()
        if not token:
            return None
        headers["Authorization"] = f"Bot {token}"
    try:
        r = httpx.request(method, di.DISCORD_API + path, headers=headers, timeout=10.0, **kw)
    except httpx.HTTPError as e:
        log.warning("[trade-alert] Discord %s failed: %s", method, type(e).__name__)
        return None
    if not r.is_success:
        log.warning("[trade-alert] Discord %s answered %s: %s", method, r.status_code, r.text[:200])
    return r


def _call(method: str, path: str, *, bot: bool = False, **kw) -> bool:
    r = _request(method, path, bot=bot, **kw)
    return r is not None and r.is_success


def _send_as_bot(channel_id: str, data: dict) -> str | None:
    """A message from the bot itself. Its id, or None when it is not there."""
    r = _request("POST", f"/channels/{channel_id}/messages", bot=True, json=data)
    return str(r.json().get("id") or "") or None if r is not None and r.is_success else None


def write_privately(uid: str, data: dict) -> bool | None:
    """A direct message to a trader. False when they do not take messages from the bot, None when
    Discord did not say."""
    r = _request("POST", "/users/@me/channels", bot=True, json={"recipient_id": uid})
    if r is not None and r.is_success:
        r = _request("POST", f"/channels/{r.json().get('id')}/messages", bot=True, json=data)
    if r is None or r.status_code == 429 or r.status_code >= 500:
        return None
    return r.is_success


def _with_picture(data: dict, png: bytes, filename: str) -> dict:
    """The request arguments that put a card with its picture on a message."""
    card = {**data["embeds"][0], "image": {"url": f"attachment://{filename}"}}
    body = {"embeds": [card], "attachments": [{"id": 0, "filename": filename}], "allowed_mentions": di.NO_MENTIONS}
    return {"data": {"payload_json": _json.dumps(body)}, "files": {"files[0]": (filename, png, "image/png")}}


def _on_message(method: str, trade: Trade, row: Trade | Fill | Add | Update, sent_at: float, **kw) -> bool:
    """Act on an alert already in the channel: with its own reply token while that lives, as the
    bot after that."""
    if row.reply_token and time.time() - sent_at < REPLY_TOKEN_LIFE_S:
        if _call(method, f"/webhooks/{row.app_id}/{row.reply_token}/messages/@original", **kw):
            return True
    if not row.message_id:
        return False
    return _call(method, f"/channels/{trade.channel_id}/messages/{row.message_id}", bot=True, **kw)


def _attach_chart(app_id: str, token: str, *, data: dict, png: bytes | None, filename: str) -> str | None:
    """Put the chart into the alert's card. Returns the message's id, chart or no chart."""
    embeds = data["embeds"]
    if png:
        embeds = [{**embeds[0], "image": {"url": f"attachment://{filename}"}}, *embeds[1:]]
    for wait in EDIT_RETRY_S:
        time.sleep(wait)
        if png:
            sent = di.edit_original(app_id, token, content=data.get("content", ""), png=png, filename=filename,
                                    embeds=embeds)
        else:
            sent = di.fetch_original(app_id, token)
        if sent:
            return str(sent.get("id") or "") or None if isinstance(sent, dict) else None
        if png and (di.last_edit_failure() or {}).get("status") not in (404, None):
            png = None                  # refused, not early: keep the words, still learn the id
    return None


def _with_today(bars: list, symbol: str, now: float) -> list:
    """Before the open a daily chart ends yesterday, and a trade is on today: a flat candle at the price now."""
    today = dt.datetime.fromtimestamp(now, chart.ET).date()
    if not bars or not cal.is_trading_day(today) or chart.bar_epoch(bars[-1]["t"]) >= chart.bar_epoch(today):
        return bars
    price = _soon(quote(symbol), STOCK_WAIT_S)
    return [*bars, {"t": today.isoformat(), "o": price, "h": price, "l": price, "c": price, "v": 0}] if price else bars


def _picture(spec: chart.Spec, bars_fn: Callable, trade: Trade, avatar_url: str = "") -> bytes | None:
    who, company = face(avatar_url or trade.avatar_url), logo(trade)        # both load while the candles do
    try:
        bars = candles(spec.symbol, spec.tf, bars_fn).result(timeout=BARS_WAIT_S)
        if spec.tf == "D":
            bars = _with_today(bars, spec.symbol, time.time())
        return chart.render(replace(spec, face=_soon(who, FACE_WAIT_S) or b"", logo=company and _soon(company, LOGO_WAIT_S) or b""), bars)
    except Exception as e:  # noqa: BLE001 — the words are already out; an alert without a picture still stands
        log.warning("[trade-alert] no chart for %s %s: %s", spec.symbol, spec.tf, e or type(e).__name__)
        return None


def _finish(kind: str, row: Trade | Fill | Add | Update, trade: Trade, data: dict, late: Callable[[], tuple], bars_fn: Callable,
            app_id: str, token: str, private_reply: bool = False) -> tuple[bool, bool]:
    """Everything after the words: which message the alert is, and its picture. `late` gives the
    card and the chart once anything the words did not wait for is in. When the trader answered a
    private message there is no alert in the channel yet, so the bot posts it first.
    Returns (the alert is in the channel, it has its picture)."""
    t0, name, mid = time.monotonic(), f"{trade.instrument}_{kind}.png", None
    market = None if trade.contract else quote(trade.instrument)    # as it is now: the picture takes a while
    if private_reply:
        mid, token = _send_as_bot(trade.channel_id, data), ""
    store.set_message(kind, row.id, message_id=mid, app_id=app_id, reply_token=token)
    embed, spec = late()
    png = _picture(spec, bars_fn, trade)
    if not private_reply:
        mid = _attach_chart(app_id, token, data={**data, "embeds": [embed]}, png=png, filename=name)
        store.set_message(kind, row.id, message_id=mid, app_id=app_id, reply_token=token)
    elif mid and png:
        _call("PATCH", f"/channels/{trade.channel_id}/messages/{mid}", bot=True,
              **_with_picture({"embeds": [embed]}, png, name))
    held = contract_now(trade) if trade.contract else None
    seen = (held.mark if held else None) if market is None else _soon(market, STOCK_WAIT_S)
    if seen and kind != "update":       # an update is always at the market's price
        store.set_market(kind, row.id, seen)
    log.info("[trade-alert] %s %s%s chart=%s in %.0f ms", kind, trade.instrument, " option" if trade.contract else "",
             bool(png), (time.monotonic() - t0) * 1000)
    return bool(mid) or not private_reply, bool(png)


def _receipt(app_id: str, token: str, text: str, action: str, row_id: str, uid: str, rows: list | None = None) -> None:
    """The trader's own private note under their alert: what to double-check, and an Undo. `rows` for more."""
    _call("POST", f"/webhooks/{app_id}/{token}",
          json={"content": text, "flags": di.EPHEMERAL, "allowed_mentions": di.NO_MENTIONS,
                "components": rows or _row(_button("Undo", action, row_id, uid, 4))})


def _publish(embed: dict, words: str, trade: Trade, components: list | None, ping: bool = True) -> dict:
    """The public alert. Text a trader typed can never ping: only the one role configured for
    them may be mentioned, and only in this first send (an edit never notifies)."""
    role = ping_role(trade) if ping else None
    data = {"content": f"<@&{role}> {words}" if role else "", "embeds": [embed],
            "allowed_mentions": {"parse": [], "roles": [role]} if role else di.NO_MENTIONS}
    if components:
        data["components"] = components
    return data


def typo_check(typed: float | None, live: Future) -> str:
    """A line for the trader when the price they typed is nowhere near the market, else ""."""
    if typed is None:
        return ""
    try:
        market = live.result(timeout=5)
    except Exception:  # noqa: BLE001 — only a double-check
        market = None
    if not market or abs(typed / market - 1) <= FAR_FROM_MARKET:
        return ""
    return f"**Check the price:** you posted ${chart.fmt_price(typed)} and it is trading at ${chart.fmt_price(market)}."


def option_check(typed: float | None, c: opt.Contract | None) -> str:
    """The same double-check for an option, against its bid and ask."""
    if c is None:
        return ""
    if not c.verified:
        return "**Check the contract:** the options feed did not answer, so I posted it exactly as you typed it."
    if not (c.bid > 0 and c.ask > 0):
        return ""
    market = f"${c.bid:,.2f} bid, ${c.ask:,.2f} ask"
    if typed is None:
        if c.ask - c.bid <= max(0.10, WIDE_MARKET * c.mark):
            return ""
        return f"**Check your fill:** the market is wide ({market}), so I posted the middle, ${c.mark:,.2f}."
    if c.bid * (1 - FAR_FROM_MARKET) <= typed <= c.ask * (1 + FAR_FROM_MARKET):
        return ""
    return f"**Check the price:** you posted ${typed:,.2f} and the contract is {market}."


# ── the three commands ───────────────────────────────────────────────────────

def check_stop(stop: float, entry: float, sign: int, done: str = "posted") -> None:
    if (entry - stop) * sign <= 0:
        raise TradeError(f"A stop at ${chart.fmt_price(stop)} is on the wrong side of an entry at "
                         f"${chart.fmt_price(entry)}. Nothing was {done}.")


def option_stop(raw, ticker: str, cp: str, *, stock: float | None, now: float | None, paid: float | None,
                done: str = "posted") -> tuple[float | None, str]:
    """(an option's stop, what it is a price of: store.ON_OPTION, or "" for the stock). Traders say it both ways,
    and the number says which: "138" with the stock at 140, "1.50" on a call bought at 2.35. "50%" is of what was
    `paid`, "LOD" is the stock's. `now` is the option's price: a stop on it is below that, for a put as well."""
    text, call = " ".join(str(raw or "").split()), opt.say_side(cp)
    stop = parse_stop(text, ticker, paid)
    if stop is None:
        return None, ""
    said = f"A stop at ${chart.fmt_price(stop)}"
    if text.endswith("%"):
        if now and stop >= now:
            raise TradeError(f"The {call} is at ${now:,.2f}, already past a stop at ${stop:,.2f}. Nothing was {done}.")
        return stop, store.ON_OPTION
    past = bool(stock) and (stock - stop) * (1 if cp == "C" else -1) <= 0
    if now and stop < now and not _EDGE.fullmatch(text):
        if not stock or past or abs(math.log(stop / now)) < abs(math.log(stop / stock)):
            return stop, store.ON_OPTION
    if stock and abs(stop / stock - 1) > 0.5:
        of = f"nor the {call}, at ${now:,.2f}" if now else f"and I have no price for the {call} right now"
        raise TradeError(f"{said} does not fit {ticker}, at ${chart.fmt_price(stock)}, {of}. "
                         f"It can be a price of either one, or like `50%`. Nothing was {done}.")
    if past:
        raise TradeError(f"{said} is on the wrong side for a {call} with {ticker} at ${chart.fmt_price(stock)}. "
                         f"Nothing was {done}.")
    return stop, ""


def _on_stock(raw) -> bool:
    """Whether an option's stop can be a price of the stock, which then has to be looked up."""
    return bool(text := str(raw or "").strip()) and not text.endswith("%")


def _share_entry(o: dict, ticker: str, bars_fn: Callable) -> tuple[dict, Callable[[], str]]:
    """(what the log needs to know, a double-check to run after posting) for shares."""
    instrument = parse_ticker(o.get("via")) or ticker
    side = "short" if str(o.get("side") or "").lower() == "short" else "long"
    typed = parse_price(o.get("price"))
    candles(instrument, o["chart"], bars_fn)        # start the chart's data now, use it later
    live = quote(instrument)
    if _EDGE.fullmatch(str(o.get("stop") or "").strip()):
        day_range(instrument)
    price = typed if typed is not None else live_price(instrument, bars_fn)
    if price is None:
        raise TradeError(f"I could not get a live price for ${instrument}. Add yours: "
                         f"`/entry {ticker} price:12.34`.")
    # Buying an inverse fund to be short is still a long position in the fund.
    sign = -1 if side == "short" and instrument == ticker else 1
    stop = parse_stop(o.get("stop"), instrument, price, sign)
    if stop is not None:
        check_stop(stop, price, sign)
    return ({"ticker": ticker, "instrument": instrument, "side": side, "sign": sign, "entry": price, "stop": stop},
            lambda: typo_check(typed, live))


def _option_entry(o: dict, ticker: str, bars_fn: Callable, now: float) -> tuple[dict, Callable[[], str]]:
    """The same for an option. The words wait for the contract and its price; the stock's price is
    only for the chart, so it gets STOCK_WAIT_S and is filled in later if it misses that."""
    ticker = opt.UNDERLYING.get(ticker, ticker)
    if o.get("via"):
        raise TradeError("Use `via` or `contract`, not both. For options on a fund, make the fund the ticker.")
    if str(o.get("side") or "").lower() == "short":
        raise TradeError("Options here are ones you bought: a call is up, a put is down. Leave `side` out.")
    ask = opt.read(o.get("contract"), ticker, now)
    typed = parse_price(o.get("price"))
    typed = ask.premium if typed is None else typed
    candles(ticker, o["chart"], bars_fn)
    live = quote(ticker)
    if _EDGE.fullmatch(str(o.get("stop") or "").strip()):
        day_range(ticker)
    listed = _soon(contracts(ticker, ask.strike, ask.cp), 10 if typed is None else CHECK_WAIT_S)
    pick = opt.choose(ask, listed, ticker, dt.datetime.fromtimestamp(now, chart.ET).date())
    price = pick.mark if typed is None else typed
    if price is None:
        raise TradeError("I could not get a live price for that contract. Add what you paid in `price`. "
                         "Nothing was posted.")
    stock = live_price(ticker, bars_fn) if _on_stock(o.get("stop")) else _soon(live, STOCK_WAIT_S)
    if typed and stock and pick.mark and typed > 3 * pick.mark and abs(typed / stock - 1) < 0.1:
        raise TradeError(f"${chart.fmt_price(typed)} looks like the stock's price. `price` is what you paid for the "
                         f"contract, now about ${pick.mark:,.2f}. Nothing was posted.")
    stop, on = option_stop(o.get("stop"), ticker, ask.cp, stock=stock, now=price, paid=price)
    return ({"ticker": ticker, "instrument": ticker, "side": "long" if ask.cp == "C" else "short", "sign": 1,
             "entry": price, "stop": stop, "stop_on": on, "contract": pick.occ, "under_entry": stock},
            lambda: option_check(typed, pick))


def _held(gid: str, uid: str, fields: dict) -> Trade | None:
    """The trade a second entry in the same thing adds to."""
    what = [fields.get(k, "") for k in ("instrument", "contract", "side", "sign")]
    return next((t for t in store.open_trades(gid, uid) if [t.instrument, t.contract, t.side, t.sign] == what), None)


def _setup_names(gid: str, uid: str) -> list[str]:
    return list(dict.fromkeys([*store.setups_used(gid, uid), *SETUPS]))


def _just_ticker(raw) -> str | None:
    """The ticker when that is all there is: "NVDA", or the picker's own "NVDA - Nvidia Corp"."""
    text = str(raw or "").strip()
    try:
        ticker = parse_ticker(text)
    except TradeError:
        return None
    if " - " in text and not any(c["name"] == text for c in ticker_choices(ticker or "")):
        return None                     # "NVDA - stop 138" is a line, and its stop must not be lost
    return ticker


def read_line(o: dict, gid: str, uid: str, now: float) -> dict:
    """`/entry`'s boxes, with the one line taken apart into the ones left empty. A filled box wins."""
    raw = o.get("trade") or o.get("ticker")         # `ticker` is what the box was called at first
    boxes = {k: v for k, v in o.items() if k not in ("trade", "ticker") and str(v or "").strip()}
    if ticker := _just_ticker(raw):
        return {**boxes, "ticker": ticker}
    said = line.read_entry(raw, now, _setup_names(gid, uid))
    if said.problem and not (said.needs == "contract" and boxes.get("contract")):
        raise TradeError(f"{said.problem} Nothing was posted.")
    note = " ".join(str(x) for x in (said.fields.get("note"), boxes.get("note")) if x)
    return {**said.fields, **boxes, "ticker": parse_ticker(said.fields["ticker"]), "note": note}


def make_entry(interaction: dict, bars_fn: Callable, now: float) -> Answer:
    _member_limit(interaction, now)
    gid = str(interaction.get("guild_id") or "")
    o = read_line(_options(interaction), gid, trader(interaction)[0], now)
    picked = o.get("chart") or ""
    o["chart"] = picked or usual_chart(trader(interaction)[0])
    ticker = o["ticker"]
    fields, double_check = (_option_entry(o, ticker, bars_fn, now) if str(o.get("contract") or "").strip()
                            else _share_entry(o, ticker, bars_fn))
    uid, name, avatar = trader(interaction)
    if held := _held(gid, uid, fields):
        return _add_answer(held, uid, bars_fn, now, price=fields["entry"], size=parse_size(o.get("size")),
                           note=parse_note(o.get("note")), stop=(fields["stop"], fields.get("stop_on", "")),
                           setup=parse_setup(o.get("setup")), stock=fields.get("under_entry"), double_check=double_check, tf=picked)
    trade = store.add(Trade(
        id=store.new_id(), guild_id=gid,
        channel_id=str(interaction.get("channel_id") or ""), user_id=uid, user_name=name, avatar_url=avatar,
        size=parse_size(o.get("size")), note=parse_note(o.get("note")), setup=parse_setup(o.get("setup")), opened_at=now,
        member=int(not can_post(interaction)), chart=o["chart"], chart_at=now if picked else None, **fields))
    data = _entry_message(trade)

    def late() -> tuple[dict, chart.Spec]:
        posted = store.get(trade.id) or trade                           # it may have been edited already
        if trade.contract and not trade.under_entry and (stock := _stock_price(trade, bars_fn)):
            store.set_under("entry", trade.id, stock)
            posted = replace(posted, under_entry=stock)
        return entry_embed(posted), entry_chart(posted)

    def after(app_id: str, token: str) -> None:
        _, drawn = _finish("entry", trade, trade, data, late, bars_fn, app_id, token)
        checks = [double_check(), "" if drawn else f"**Check the ticker:** I found no chart for ${trade.instrument}."]
        missing = [k for k in ("setup", "size", "stop") if not getattr(trade, k)]
        done = ("Posted. Pick what is missing and I will put it on the alert. Undo takes the alert down." if missing else
                "Posted. Undo takes the alert down. Edit, on the alert, changes the setup, size, stop or note.")
        _receipt(app_id, token, "\n".join([c for c in checks if c] + [done + _watch_words(trade)]),
                 "undoentry", trade.id, uid, finish_rows(trade, missing))
    return Answer(data, after)


OTHER = "other"         # the last line of a pick list: type it instead


def finish_rows(trade: Trade, asked: list[str]) -> list:
    """Under the private receipt of a quick entry: what the alert does not say yet, a tap or two each.
    What was picked stays on show, so a slip is put right by picking again."""
    def menu(what: str, hint: str, names: list[str], last: str) -> list:
        now = getattr(trade, what)
        names = list(dict.fromkeys([now, *names] if now and now not in names else names))[:24]
        picks = [{"label": n, "value": n, **({"default": True} if n == now else {})} for n in names]
        return [{"type": 1, "components": [{"type": 3, "custom_id": f"{PREFIX}|tag{what}|{trade.id}|{trade.user_id}",
                                            "placeholder": hint, "options": [*picks, {"label": last, "value": OTHER}]}]}]
    rows = []
    if "setup" in asked:
        rows += menu("setup", "Setup", _setup_names(trade.guild_id, trade.user_id), "Type another setup")
    if "size" in asked:
        rows += menu("size", "Size", [*store.sizes_used(trade.guild_id, trade.user_id), *SIZES], "Type another size")
    rows += chart_row("entry", trade.id, trade.user_id, trade.chart)
    stop = [_button("Move the stop" if trade.stop else "Set a stop", "tagstop", trade.id, trade.user_id)]
    return rows + _row(*(stop if "stop" in asked else []), _button("Undo", "undoentry", trade.id, trade.user_id, 4))


def make_tag(interaction: dict, trade_id: str, uid: str, what: str, raw, bars_fn: Callable, now: float) -> Answer:
    """A pick on the receipt: the alert and its picture say it a moment later."""
    trade = _still_open(trade_id)
    if what == "stop":
        stop, on = _new_stop(trade, raw, bars_fn)
        trade = store.edit_entry(trade_id, uid, now, stop=stop, stop_on=on)
    else:
        trade = store.edit_entry(trade_id, uid, now, **{what: {"setup": parse_setup, "size": parse_size}[what](raw)})
    message = interaction.get("message") or {}
    there = str(message.get("components") or "")
    asked = [k for k in ("setup", "size", "stop") if f"{PREFIX}|tag{k}|" in there]
    said = [trade.setup, trade.size and f"size {trade.size}", trade.stop and f"stop {stop_price(trade)}"]
    said = [w for w in said if w]
    checks = [part for part in str(message.get("content") or "").split("\n") if part.startswith("**Check")]
    text = f"On the alert: {', '.join(said)}." if said else "Taken off the alert."
    return Answer({"content": "\n".join(checks + [text + _watch_words(trade)]), "components": finish_rows(trade, asked),
                   "allowed_mentions": di.NO_MENTIONS},
                  lambda *_: _redraw(trade.id, bars_fn), kind="update")


#: One at a time for one alert, and always from the log as it is by then: with two quick picks the last
#: picture to land has both.
_REDRAWS = [threading.Lock() for _ in range(16)]


def _redraw(trade_id: str, bars_fn: Callable, send: Callable | None = None, tf: str = "") -> None:
    """Draw an entry's alert again. `send(trade, card, png, filename)` puts it there; without one it goes
    to the message the log knows. `tf` is a timeframe just picked: it is drawn even if the trade is older."""
    with _REDRAWS[hash(trade_id) % len(_REDRAWS)]:
        trade = store.get(trade_id)
        if not trade or tf and trade.chart != tf:       # undone, or another one tapped, in the meantime
            return
        png = _picture(entry_chart(trade, tf or trade_tf(trade, time.time())), bars_fn, trade)
        card, name = {"embeds": [entry_embed(trade)]}, f"{trade.instrument}_entry.png"
        if send:
            send(trade, card, png, name)
        else:
            _on_message("PATCH", trade, trade, trade.opened_at, **(_with_picture(card, png, name) if png else {"json": card}))


def make_chart(interaction: dict, kind: str, tf: str, row_id: str, uid: str, bars_fn: Callable, now: float) -> Answer:
    """A timeframe tapped on a receipt: the same alert, with its chart drawn again."""
    found = (store.get(row_id), None) if kind == "entry" else store.as_of(kind, row_id, uid)
    trade, row = found or (None, None)
    if not trade:
        raise TradeError("That alert was taken down.")
    store.choose_chart(trade.id, uid, tf, now)
    candles(trade.instrument, tf, bars_fn)
    message = interaction.get("message") or {}
    rows = message.get("components") or []
    for b in (b for r in rows for b in r.get("components") or []):
        _, action, *_ = [*str(b.get("custom_id") or "").split("|"), "", ""]
        if b.get("type") == 2 and action.startswith(_TF_ACTION[kind]):
            b["style"] = 1 if action == _TF_ACTION[kind] + tf else 2

    def after(*_) -> None:
        if kind == "entry":
            return _redraw(trade.id, bars_fn, tf=tf)
        with _REDRAWS[hash(row_id) % len(_REDRAWS)]:
            if (store.get(trade.id) or trade).chart != tf or not store.as_of(kind, row_id, uid):
                return                          # another one tapped, or it was undone, in the meantime
            embed, draw = {"exit": (exit_embed, exit_chart), "add": (add_embed, add_chart),
                           "update": (update_embed, update_chart)}[kind]
            card, spec = embed(trade, row), draw(trade, row, tf)
            if png := _picture(spec, bars_fn, trade, trader(interaction)[2]):
                picture = _with_picture({"embeds": [card]}, png, f"{trade.instrument}_{kind}.png")
                _on_message("PATCH", trade, row, row.at, **picture)
    return Answer({"content": message.get("content") or "", "components": rows, "allowed_mentions": di.NO_MENTIONS}, after,
                  kind="update")


def watching() -> bool:
    """Whether the bot can write to a trader when a stop is reached. TRADE_ALERT_WATCH=off silences it."""
    return (bool((os.environ.get("DISCORD_BOT_TOKEN") or "").strip())
            and (os.environ.get("TRADE_ALERT_WATCH") or "").strip().lower() not in ("off", "0"))


def _watch_words(trade: Trade) -> str:
    if not trade.stop or not watching():
        return ""
    what, price = (f"the {opt.say_side(opt.read_occ(trade.contract)[2])}", money(trade, trade.stop)) if trade.stop_on else (
        trade.instrument, stop_price(trade))
    return f" I will message you if {what} reaches {price} while the market is open."


def _add_answer(held: Trade, uid: str, bars_fn: Callable, now: float, *, price: float, size: str, note: str,
                stop: tuple[float | None, str], setup: str, stock: float | None, double_check: Callable[[], str],
                tf: str = "") -> Answer:
    trade, more = store.add_to(held.id, uid, price=price, size=size, note=note, at=now, under=stock, stop=stop[0],
                               stop_on=stop[1], setup=setup)
    if tf:
        store.choose_chart(trade.id, uid, tf, now)
    tf = tf or trade_tf(trade, now)
    candles(trade.instrument, tf, bars_fn)
    embed = add_embed(trade, more)
    data = _publish(embed, f"{embed['title']} @ {money(trade, price)}, average {cost(trade)}", trade,
                    add_buttons(trade))

    def late() -> tuple[dict, chart.Spec]:
        bought = more
        if trade.contract and not more.under and (seen := _stock_price(trade, bars_fn)):
            store.set_under("add", more.id, seen)
            bought = replace(more, under=seen)
        return embed, add_chart(trade, bought, tf)

    def after(app_id: str, token: str) -> None:
        _finish("add", more, trade, data, late, bars_fn, app_id, token)
        since = opt.say_day(*(dt.datetime.fromtimestamp(t, chart.ET).date() for t in (trade.opened_at, now)))
        text = (f"Added to the ${trade.ticker} trade you opened {since} at {money(trade, trade.entry)}. Undo takes the add off "
                "again. For a separate trade, exit that one first.")
        _receipt(app_id, token, (double_check() + "\n" + text + (_watch_words(trade) if stop[0] else "")).strip(), "undoadd",
                 more.id, uid, chart_row("add", more.id, uid, tf) + _row(_button("Undo", "undoadd", more.id, uid, 4)))
    return Answer(data, after)


def make_add(interaction: dict, trade_id: str, uid: str, v: dict, bars_fn: Callable, now: float) -> Answer:
    """The Add form, under an alert."""
    _member_limit(interaction, now)
    trade = _still_open(trade_id)
    price, stock, double_check = _price_now(trade, parse_price(v.get("price")), now, bars_fn)
    stop = _new_stop(trade, v.get("stop"), bars_fn)
    return _add_answer(trade, uid, bars_fn, now, price=price, size=parse_size(v.get("size")), note=parse_note(v.get("note")),
                       stop=stop, setup="", stock=stock, double_check=double_check)


def _stop_typed(trade: Trade) -> str:
    """The stop as a form shows it: every digit, or sending the form back unchanged would move it."""
    return f"{trade.stop:.10g}" if trade.stop else ""


_AT_COST = re.compile(r"b/?e|break[ -]?even|(?:my )?(?:entry|average|cost)", re.I)


def _new_stop(trade: Trade, raw, bars_fn: Callable, done: str = "changed") -> tuple[float | None, str]:
    """(the stop, what it is a price of) from a form, for a trade that is on. A stop may follow a trade into
    profit, so a moved one is held against the price now, not the entry. "breakeven" is what the trade cost."""
    text = " ".join(str(raw or "").split())
    if text == _stop_typed(trade):
        return trade.stop, trade.stop_on
    if not text:
        return None, ""
    even = bool(_AT_COST.fullmatch(text))
    if trade.contract:
        held, call = contract_now(trade), opt.say_side(opt.read_occ(trade.contract)[2])
        if even:
            if held and _paid(trade) >= held.mark:
                raise TradeError(f"The {call} is at {money(trade, held.mark)}, already past a stop at {cost(trade)}. "
                                 f"Nothing was {done}.")
            return _paid(trade), store.ON_OPTION
        stock = _stock_price(trade, bars_fn) if _on_stock(text) else None
        return option_stop(text, trade.ticker, opt.read_occ(trade.contract)[2], stock=stock or trade.under_entry,
                           now=held.mark if held else trade.average, paid=trade.entry, done=done)
    stop = _paid(trade) if even else parse_stop(text, trade.instrument, trade.entry, trade.sign)
    price = _stock_price(trade, bars_fn)
    if price and (price - stop) * trade.sign <= 0:
        raise TradeError(f"{trade.instrument} is at ${chart.fmt_price(price)}, already past a stop at "
                         f"${chart.fmt_price(stop)}. Nothing was {done}.")
    return stop, ""


def _still_open(trade_id: str) -> Trade:
    trade = store.get(trade_id)
    if not trade or trade.closed_at:
        raise TradeError("That trade is already closed.")
    return trade


def _entry_message(trade: Trade) -> dict:
    return _publish(entry_embed(trade), f"{headline(trade)} @ {money(trade, trade.entry)}", trade,
                    entry_buttons(trade))


def make_edit(trade_id: str, uid: str, v: dict, bars_fn: Callable, now: float) -> Answer:
    """The Edit form: save what changed and draw the same alert again."""
    trade = _still_open(trade_id)
    stop, on = _new_stop(trade, v.get("stop"), bars_fn)
    said = str(v.get("chart") or "").strip()
    tf = line.chart_code(said)
    if said and not tf:
        raise TradeError(f"`{said[:20]}` is not a chart I can draw. Use `daily`, `1h`, `30m` or `5m`. Nothing was changed.")
    trade = store.edit_entry(trade_id, uid, now, setup=parse_setup(v.get("setup")), size=parse_size(v.get("size")), stop=stop,
                             stop_on=on, note=parse_note(v.get("note")))
    tf = "" if tf == trade_tf(trade, now) else tf
    if tf:
        store.choose_chart(trade_id, uid, tf, now)
    candles(trade.instrument, tf or trade_tf(trade, now), bars_fn)

    def after(app_id: str, token: str) -> None:
        def send(now_: Trade, card: dict, png: bytes | None, name: str) -> None:
            if png:
                _attach_chart(app_id, token, data=_entry_message(now_), png=png, filename=name)
            else:
                _call("PATCH", f"/webhooks/{app_id}/{token}/messages/@original", json=card)
        _redraw(trade_id, bars_fn, send, tf)
    return Answer({}, after, kind="redraw")


def make_update(interaction: dict, trade_id: str, uid: str, v: dict, bars_fn: Callable, now: float) -> Answer:
    """The Update form, from an alert or the end-of-day note: a new card in the trade's channel that says how it is
    doing. Only a new stop pings, because that is what a follower may have to act on."""
    trade, by_message = _still_open(trade_id), from_our_dm(interaction)
    if trade.member and store.updates_posted(trade.guild_id, uid, now - 24 * 3600) >= MEMBER_POSTS:
        raise TradeError(f"That is {MEMBER_POSTS} updates in 24 hours, the most a member can post.")
    if expired(trade, now):
        raise TradeError("That contract has expired. Post an exit with what you got, or `0` if it expired worthless.")
    note, typed, tf = parse_note(v.get("note")), str(v.get("stop") or "").strip(), trade_tf(trade, now)
    candles(trade.instrument, tf, bars_fn)
    try:
        at, stock, _ = _price_now(trade, None, now, bars_fn)
    except TradeError:
        raise TradeError(f"I could not get a live price for {headline(trade)}. Nothing was posted. "
                         "Please try again in a minute.") from None
    stop = _new_stop(trade, typed, bars_fn, "posted") if typed else None
    trade, news = store.post_update(trade_id, uid, price=at, note=note, stop=stop, at=now, under=stock)
    if not by_message:
        trade = replace(trade, avatar_url=trader(interaction)[2] or trade.avatar_url)
    embed = update_embed(trade, news)
    data = _publish(embed, f"{embed['title']}: stop moved to {stop_price(trade)}" if news.moved else "", trade, None, news.moved)
    check = ""
    if not typed and re.search(r"\b(?:stops?|sl)\b", note, re.I):
        check = ("**Check the stop:** your note talks about one, but its box was empty, so "
                 + (f"it is still {stop_price(trade)}" if trade.stop else "this trade has none")
                 + ". To move it, Undo this and post it again with the stop in its box.\n")
    rows = chart_row("update", news.id, uid, tf) + _row(_button("Undo", "undoupdate", news.id, uid, 4))

    def late() -> tuple[dict, chart.Spec]:
        seen = news
        if trade.contract and not news.under and (price := _stock_price(trade, bars_fn)):
            store.set_under("update", news.id, price)
            seen = replace(news, under=price)
        return update_embed(trade, seen), update_chart(trade, seen, tf)

    def after(app_id: str, token: str) -> None:
        up, _ = _finish("update", news, trade, data, late, bars_fn, app_id, token, by_message)
        if not by_message:
            _receipt(app_id, token, f"{check}Posted. Undo takes the update down"
                     + (f" and puts your stop back.{_watch_words(trade)}" if news.moved else "."), "undoupdate", news.id, uid, rows)
        elif not up:
            _call("POST", f"/webhooks/{app_id}/{token}", json=private(
                f"Discord would not let me post it in <#{trade.channel_id}>. Please tell an admin.").data)
        if news.moved:
            _redraw(trade.id, bars_fn)              # the entry's own card says where the stop is too
    if not by_message:
        return Answer(data, after)
    return Answer({"content": f"{check}{embed['title']}, {fmt_pct(trade.pct(at))}. Posting it in <#{trade.channel_id}>."
                              f"{_watch_words(trade) if news.moved else ''}",
                   "components": rows, "flags": di.EPHEMERAL, "allowed_mentions": di.NO_MENTIONS}, after)


def make_stop(interaction: dict, trade_id: str, uid: str, v: dict, bars_fn: Callable, now: float) -> Answer:
    """"Move my stop", from the private note that it was reached."""
    trade = _still_open(trade_id)
    stop, on = _new_stop(trade, v.get("stop"), bars_fn)
    trade = store.move_stop(trade_id, uid, stop, now, on)
    text = (f"Your {trade.instrument} stop is now {stop_price(trade)}. I will message you if it is reached." if stop else
            f"Your {trade.instrument} trade has no stop now, so I am no longer watching it.")

    def after(app_id: str, token: str) -> None:
        _redraw(trade_id, bars_fn)
        _drop_nag(interaction)
    if from_our_dm(interaction):
        return Answer({"content": text, "embeds": [], "components": []}, after, kind="update")
    return replace(private(text), after=after)


def _stock_price(trade: Trade, bars_fn: Callable) -> float | None:
    """The stock behind an option, for its chart. The alert is already out, so this may take a moment."""
    try:
        return live_price(trade.instrument, bars_fn)
    except Exception as e:  # noqa: BLE001 — the alert stands without it
        log.info("[trade-alert] no stock price for %s: %s", trade.instrument, type(e).__name__)
        return None


def _line(t: Trade) -> str:
    return f"{headline(t, '')} @ {cost(t)[1:]}"


#: What the list adds after a trade's own words: how much is left and how long it has been on.
_LISTED = re.compile(r"^(?:\s*·\s*\S+ left)?(?:\s*·\s*\d+[mhd](?: \d+[mh])?(?=\s|$))?")


def pick_trade(raw, mine: list[Trade]) -> tuple[Trade, str]:
    """(the trade /exit means, whatever else was said): one picked from the list (its id), or a typed
    ticker, with "half 3.10" after it or not."""
    text = " ".join(str(raw or "").split())
    first, _, rest = text.partition(" ")
    for t in mine:
        if t.id == first:
            return t, rest
    if re.fullmatch(r"[0-9a-f]{12}", first):    # an id that is not open: a button on a finished trade
        raise TradeError("That trade is already closed.")
    if not mine:
        raise TradeError("You have no open trades. Post one with `/entry`.")
    # The list's own line can arrive instead of its value when a member clicks back into the field.
    picked = [t for t in mine if text.startswith(_line(t))]
    if len(picked) == 1:
        return picked[0], _LISTED.sub("", text[len(_line(picked[0])):]).lstrip(" ·")
    hits, rest = _named(text, mine)
    if len(hits) == 1:
        return hits[0], rest
    symbol = hits[0].ticker if hits else re.split(r"[\s·-]", text, maxsplit=1)[0].upper().lstrip("$")
    if hits:
        raise TradeError(f"You have {len(hits)} open ${symbol} trades. Pick the one you mean from the list.")
    raise TradeError(f"You have no open trade in `{symbol[:12] or '?'}`. Open now: "
                     + ", ".join(sorted({f'${t.ticker}' for t in mine})) + ".")


def _named(text: str, mine: list[Trade]) -> tuple[list[Trade], str]:
    """(the open trades a typed line names, the line without the words that named them)."""
    words = text.split()
    for i, word in enumerate(words):
        symbol = word.strip(",.:;·-()").upper().lstrip("$")
        if hits := [t for t in mine if symbol in (t.ticker, t.instrument)]:
            rest = " ".join(words[:i] + words[i + 1:])
            if m := opt.STRIKE.search(rest.lower()):        # "nvda 145c half": which of the two
                want = float(m[1] or m[4]), (m[2] or m[3])[0].upper()
                hits = [t for t in hits if t.contract and opt.read_occ(t.contract)[3:1:-1] == want]
                rest = rest[:m.start()] + " " + rest[m.end():]
                try:                                        # "jan 15" is part of the name, never a price
                    window, at = opt.find_expiry(rest.lower(), time.time(), (m.start(), m.start()))
                except TradeError:
                    window, at = None, None
                if at:
                    rest = rest[:at[0]] + " " + rest[at[1]:]
                    hits = [t for t in hits if window[0] <= opt.read_occ(t.contract)[1] <= window[1]] or hits
            return hits, " ".join(rest.split())
    return [], text


def _price_now(trade: Trade, typed: float | None, now: float, bars_fn: Callable) -> tuple:
    """(the price of what the trade is in, its stock's price when that is something else, a double-check
    to run after posting)."""
    live = quote(trade.instrument)
    if trade.contract:
        held = contract_now(trade) if typed is None else None       # a typed price waits for nobody
        at = (held.mark if held else None) if typed is None else typed
        if at is None:
            raise TradeError(_no_option_price(trade, now))
        return at, _soon(live, STOCK_WAIT_S), lambda: option_check(typed, held or contract_now(trade))
    at = typed if typed is not None else live_price(trade.instrument, bars_fn)
    if at is None:
        raise TradeError(f"I could not get a live price for ${trade.instrument}. Run it again with a price.")
    return at, None, functools.partial(typo_check, typed, live)


def make_exit(interaction: dict, bars_fn: Callable, now: float, *, trade_ref, price, fraction, note) -> Answer:
    uid, _, avatar = trader(interaction)
    picked = ""
    by_message = from_our_dm(interaction)
    if by_message:
        trade = _still_open(str(trade_ref))
    else:
        trade, rest = pick_trade(trade_ref, store.open_trades(str(interaction.get("guild_id") or ""), uid))
        said = line.read_exit(rest)     # a box that was filled in wins over the line
        if said.problem:
            raise TradeError(f"{said.problem} Nothing was posted.")
        fraction, price = fraction or said.fields.get("amount"), price or said.fields.get("price")
        note, picked = " ".join(x for x in (said.fields.get("note"), note) if x), said.fields.get("chart") or ""
        # Today's picture: the one from the entry may be gone by now. A direct message only knows the
        # trader's general one, not the one they use in the server.
        avatar = avatar or trade.avatar_url
    share, words = parse_fraction(fraction), parse_note(note)
    typed = parse_price(price, zero=bool(trade.contract))
    tf = picked or trade_tf(trade, now)
    candles(trade.instrument, tf, bars_fn)
    at, stock, double_check = _price_now(trade, typed, now, bars_fn)
    trade, fill = store.exit_trade(trade.id, uid, price=at, fraction=share, note=words, at=now, under=stock)
    if picked:
        store.choose_chart(trade.id, uid, picked, now)
    rows = chart_row("exit", fill.id, uid, tf) + _row(_button("Undo", "undoexit", fill.id, uid, 4))
    if not by_message:
        trade = replace(trade, avatar_url=avatar)
    embed = exit_embed(trade, fill)
    data = _publish(embed, f"{embed['title']} @ {money(trade, at)}, {fmt_pct(trade.pct(at))}", trade, None)

    def late() -> tuple[dict, chart.Spec]:
        sold = fill
        if trade.contract and not fill.under and (seen := _stock_price(trade, bars_fn)):
            store.set_under("exit", fill.id, seen)
            sold = replace(fill, under=seen)
        return exit_embed(trade, sold), exit_chart(trade, sold, tf)

    def after(app_id: str, token: str) -> None:
        up, _ = _finish("exit", fill, trade, data, late, bars_fn, app_id, token, by_message)
        if by_message:
            missing = "" if up else (f"I logged the exit, but Discord would not let me post it in <#{trade.channel_id}>. "
                                     "Please tell an admin.")
            if text := (double_check() + "\n" + missing).strip():
                _call("POST", f"/webhooks/{app_id}/{token}", json=private(text).data)
        else:
            text = "Posted. Made a mistake? Undo takes the alert down and puts the position back on."
            _receipt(app_id, token, (double_check() + "\n" + text).strip(), "undoexit", fill.id, uid, rows)
            _drop_nag(interaction)
        if not trade.remaining:         # a closed trade's buttons have nothing left to do
            _on_message("PATCH", trade, trade, trade.opened_at, json={"components": []})
            for more in trade.adds:
                _on_message("PATCH", trade, more, more.at, json={"components": []})
    if not by_message:
        return Answer(data, after)
    said = {"content": f"{embed['title']} @ {money(trade, at)}, {fmt_pct(trade.pct(at))}. Posting it in <#{trade.channel_id}>.",
            "components": rows, "allowed_mentions": di.NO_MENTIONS}
    if _nag_id(interaction):            # the note about the stop is answered, so it becomes the answer
        return Answer({**said, "embeds": []}, after, kind="update")
    return Answer({**said, "flags": di.EPHEMERAL}, after)


def from_our_dm(interaction: dict) -> bool:
    """A press of one of this module's own buttons in the bot's direct messages. Nothing else from
    outside our servers is answered (di.guild_allowed). Discord signs who pressed it, and every one of
    these acts only on a trade the log says is theirs."""
    return (interaction.get("type") in (3, 5) and not interaction.get("guild_id") and interaction.get("context") == 1
            and is_ours(interaction))


def _drop_nag(interaction: dict) -> None:
    """Take down an answered note about a stop that had to be posted in the channel."""
    if interaction.get("guild_id") and (nag := _nag_id(interaction)):
        _call("DELETE", f"/channels/{interaction.get('channel_id')}/messages/{nag}", bot=True)


def _nag_id(interaction: dict) -> str | None:
    """The message pressed, when it is the note that a stop was reached."""
    message = interaction.get("message") or {}
    pressed = [b.get("custom_id") or "" for r in message.get("components") or [] for b in r.get("components") or []]
    return str(message.get("id") or "x") if any(c.startswith(f"{PREFIX}|exitnow|") for c in pressed) else None


def expired(trade: Trade, now: float) -> bool:
    return bool(trade.contract) and opt.read_occ(trade.contract)[1] < opt.first_day(now)


def _no_option_price(trade: Trade, now: float) -> str:
    if expired(trade, now):
        return "That contract has expired. Run it again with the price you got, or `0` if it expired worthless."
    return "I could not get a live price for that contract. Run it again with what you sold it for."


def undo(action: str, row_id: str, uid: str, bars_fn: Callable) -> Answer:
    after = None
    if action == "undoentry":
        updates, trade = store.updates_of(row_id), store.undo_entry(row_id, uid)
        for news in updates:            # an update on a trade that never was
            _on_message("DELETE", trade, news, news.at)
        row, sent_at, done = trade, trade.opened_at, f"Undone. ${trade.ticker} is off the log."
    elif action == "undoadd":
        trade, row = store.undo_add(row_id, uid)
        stop = f", with its stop at {stop_price(trade)}" if trade.stop else ""
        sent_at, done = row.at, f"Undone. Your ${trade.ticker} trade is back to {cost(trade)}{stop}."
    elif action == "undoupdate":
        trade, row = store.undo_update(row_id, uid)
        sent_at, done = row.at, f"Undone. The update on your ${trade.ticker} trade is down."
        if row.moved and not trade.closed_at:
            done += f" Its stop is {stop_price(trade)}." if trade.stop else " It has no stop."
            after = lambda *_: _redraw(trade.id, bars_fn)                                           # noqa: E731
    else:
        trade, row = store.undo_exit(row_id, uid)
        on = "All" if trade.remaining == 1 else fmt_fraction(trade.remaining)
        sent_at, done = row.at, f"Undone. {on} of your ${trade.ticker} position is on again."
        _on_message("PATCH", trade, trade, trade.opened_at, json={"components": entry_buttons(trade)})
        for more in trade.adds:
            _on_message("PATCH", trade, more, more.at, json={"components": add_buttons(trade)})
    if not _on_message("DELETE", trade, row, sent_at):
        done += " Discord would not let me delete the message, so please ask an admin to remove it."
    return Answer({"content": done, "embeds": [], "components": []}, after, kind="update")


def board_prices(rows: list[Trade]) -> dict[str, float]:
    """The live price of each trade, by trade id: one vendor call for every stock together, and one
    per option strike, all at once and shared by everyone looking at the board."""
    symbols = tuple(sorted({t.instrument for t in rows if not t.contract}))
    options = [t for t in rows if t.contract]
    for t in options:
        _, _, cp, strike = opt.read_occ(t.contract)
        contracts(t.instrument, strike, cp)
    stocks = (_shared(("board", symbols), QUOTE_TTL_S, lambda: fetch_prices(list(symbols))).result(timeout=10)
              if symbols else {})
    out = {t.id: stocks.get(t.instrument) for t in rows if not t.contract}
    for t in options:
        held = contract_now(t)
        out[t.id] = held.mark if held else None
    return {k: v for k, v in out.items() if v}


def board_line(t: Trade, price: float | None, now: float) -> str:
    """One open trade: what it is, what it cost, where it is now."""
    state = " · expired" if expired(t, now) else ""
    if price:
        state = f" → {money(t, price)} · **{fmt_result(t, price)}**"
    part = f" · {fmt_fraction(t.remaining)} left" if t.fills else ""
    past = " · stop reached" if t.stop_hit_at else ""
    link = message_link(t)
    name = f"[{headline(t)}]({link})" if link else headline(t)
    return f"{name} @ {cost(t)}{state}{part}{past} · {fmt_held(now - t.opened_at)}"


def _people(rows: list[Trade], uid: str) -> dict[str, list[Trade]]:
    """The open trades by who posted them: the viewer first, then whoever traded last."""
    by: dict = {}
    for t in sorted(rows, key=lambda t: t.user_id != uid):
        by.setdefault(t.user_id, []).append(t)
    return by


def people_menu(people: dict[str, list[Trade]], uid: str, picked: str) -> list:
    """Under the board: one person's trades, or everyone's again. Discord allows 25 names in a menu."""
    options = [{"label": "Everyone", "value": ALL}]
    options += [{"label": trades[0].user_name[:100], "value": who, "description": f"{len(trades)} open"}
                for who, trades in people.items()]
    for o in options:
        o["default"] = o["value"] == picked
    return [row for i in range(0, min(len(options), 125), 25)
            for row in _row({"type": 3, "custom_id": f"{PREFIX}|board{i // 25}|-|{uid}", "options": options[i:i + 25],
                             "placeholder": "See one trader and their record" if not i else "More traders"})]


def _person(trades: list[Trade], prices: dict, now: float, most: int = BOARD_TEXT) -> str:
    """One person's open trades, the newest first. A line, or a link in it, is never cut in half."""
    lines, size = [f"**{trades[0].user_name}**{' · Member' if trades[0].member else ''} · {len(trades)} open"], 0
    for t in trades[:BOARD_MAX]:
        text = board_line(t, prices.get(t.id), now)
        if (size := size + len(text) + 1) > most - 150:
            break
        lines.append(text)
    if (older := len(trades) - len(lines) + 1) > 0:
        lines.append(f"and {older} older")
    return "\n".join(lines)


def _long_board(people: dict[str, list[Trade]], priced: set, prices: dict, now: float) -> str:
    """More than fits in one message: the first people in full, then the others by their tickers, so that
    nobody with a trade on is missing. A name picked in the menu shows that person's in full."""
    if len(people) == 1:
        return _person(*people.values(), prices, now)

    def brief(trades: list[Trade]) -> str:
        said = f"**{trades[0].user_name}** · {len(trades)} open: " + ", ".join(dict.fromkeys(f"${t.ticker}" for t in trades))
        return said if len(said) <= 160 else said[:160].rsplit(",", 1)[0] + "…"
    short, full, room = [brief(trades) for trades in people.values()], [], BOARD_TEXT - 200
    size = sum(len(one) + 1 for one in short)               # a line for everyone first, then what still fits in full
    for trades in people.values():
        block = _person(trades, prices, now, room if full else max(1200, room - size))
        grown = size + len(block) + 1 - len(short[0])
        if full and (grown > room or not all(t.id in priced for t in trades)):
            break
        full.append(block)
        short.pop(0)
        size = grown
    gone = 0
    while short and size > room:
        size -= len(short.pop()) + 1
        gone += 1
    last = "Pick a name below for their trades in full." + (f" The menu has {gone} more." if gone else "")
    return "\n\n".join(x for x in (*full, "\n".join(short), last) if x)


ALL = "all"


def board_is_shared(interaction: dict) -> bool:
    """Whether /trades answers the whole channel. Open trades are paid content, so only where alerts are posted (channels
    just members can see), and only for someone who may write there. Anywhere else the board is theirs alone."""
    listed = {x.partition(":")[0].strip() for x in (os.environ.get("TRADE_ALERT_CHANNEL_IDS") or "").split(",")}
    here = (str(interaction.get("channel_id") or "") in listed - {""} or member_place(interaction)
            or str(interaction.get("guild_id") or "") in STAFF_GUILDS)
    may = str((interaction.get("member") or {}).get("permissions") or "0")
    return here and may.isdigit() and bool(int(may) & (di.ADMINISTRATOR_BIT | SEND_MESSAGES_BIT))


def make_board(interaction: dict, who: str = ALL, shared: bool = False) -> Answer:
    """The UCT traders' open trades, for whoever may see those, or the page of `who`, a member too. On the board
    a member's own trades are only for them: first on a private one, in a private note under a shared one."""
    uid, gid = trader(interaction)[0], str(interaction.get("guild_id") or "")
    all_ = store.open_trades(gid)
    desk = [t for t in all_ if not t.member] if can_view(interaction) else []
    own = [t for t in all_ if t.member and t.user_id == uid]
    if who != ALL and (can_view(interaction) or who == uid) and (theirs := store.trades_of(gid, who)):
        ans = _page(theirs)
        ans.data["components"] = people_menu(_people(desk if shared else own + desk, uid), uid, who)
        if shared:
            del ans.data["flags"]
        return ans
    shared = shared and bool(desk)
    rows = desk if shared else own + desk
    if not rows:
        none = private("Nobody has an open trade right now." if can_view(interaction) else "You have no open trade.")
        return replace(none, data={**none.data, "embeds": [], "components": []})
    ans = _board(rows, uid)
    if not shared:
        return ans
    del ans.data["flags"]
    if own:
        ans.after = lambda app_id, token: _call("POST", f"/webhooks/{app_id}/{token}", json=_board(own, uid).data)
    return ans


def _named_person(data: dict, uid: str) -> str:
    """How the server calls somebody picked in the command's box."""
    found = data.get("resolved") or {}
    member, user = ((found.get(k) or {}).get(uid) or {} for k in ("members", "users"))
    name = member.get("nick") or user.get("global_name") or user.get("username") or "That person"
    return re.sub(r"[*_`~|<>@\\\[\]()]", "", str(name))[:80] or "That person"


def _board(rows: list[Trade], uid: str) -> Answer:
    people = _people(rows, uid)
    priced = [t for trades in people.values() for t in trades][:BOARD_MAX]
    now, prices = time.time(), board_prices(priced)
    text = "\n\n".join(_person(trades, prices, now) for trades in people.values())
    if len(priced) < len(rows) or len(text) > BOARD_TEXT:
        text = _long_board(people, {t.id for t in priced}, prices, now)
    ans = private("")
    ans.data["embeds"] = [{"title": f"Open trades · {len(rows)}", "description": text, "color": GREY,
                           "footer": {"text": _prices_at(now)}}]
    ans.data["components"] = people_menu(people, uid, ALL)
    return ans


def _prices_at(now: float) -> str:
    return f"Prices at {dt.datetime.fromtimestamp(now, chart.ET).strftime('%I:%M %p').lstrip('0')} ET"


LAST_CLOSED = 5
MOVED = "\\*"                     # a star Discord shows, and does not read as italics


def _page(trades: list[Trade]) -> Answer:
    """One person: what they have on, what their closed trades did, and the last few of those."""
    now, latest = time.time(), trades[0]
    on = [t for t in trades if t.closed_at is None]
    closed = sorted((t for t in trades if t.closed_at is not None), key=lambda t: -t.closed_at)
    results = [record.result(t) for t in closed]
    top = (_person(on, board_prices(on[:BOARD_MAX]), now, BOARD_TEXT // 2) if on else
           f"**{latest.user_name}**{' · Member' if latest.member else ''} · nothing open")
    parts = [top, _record(results, trades)]
    if results:
        parts.append("\n".join(["**Last closed**", *map(_closed_line, results[:LAST_CLOSED])]))
    if moved := sum(r.moved for r in results):
        parts.append(f"{MOVED} {moved} {'is' if moved == 1 else 'are'} measured at the market's price when posted: "
                     "the typed one was better.")
    ans = private("")
    ans.data["embeds"] = [{"description": "\n\n".join(parts), "color": GREY, "thumbnail": {"url": latest.avatar_url},
                           **({"footer": {"text": _prices_at(now)}} if on else {})}]
    return ans


def _closed_line(r: record.Result) -> str:
    link, name = message_link(r.trade), headline(r.trade)
    how = fmt_pct(r.pct) + (f" · {r.r:+.1f}R" if r.r is not None else "")
    name = f"[{name}]({link})" if link else name
    return f"{name} **{how}**{f' {MOVED}' if r.moved else ''} · {_day(r.trade.closed_at)}"


def _day(at: float) -> str:
    day = dt.datetime.fromtimestamp(at, chart.ET)
    return f"{day:%b} {day.day}" + (f", {day.year}" if day.year != dt.datetime.now(chart.ET).year else "")


def _record(results: list[record.Result], trades: list[Trade]) -> str:
    """Shares and options apart: 80% on an option and 8% on a stock have no average worth reading."""
    if not results:
        return "**Record**\nNo closed trades yet."
    lines = [f"**Record** · since {_day(min(t.opened_at for t in trades))}"]
    kinds = {"Shares": [r for r in results if not r.trade.contract], "Options": [r for r in results if r.trade.contract]}
    for kind, some in kinds.items():
        if not some:
            continue
        s = record.summary(some)
        flat = s.closed - s.up - s.down
        lines.append(f"{kind}: {s.closed} closed, {s.up} up, {s.down} down" + (f", {flat} flat" if flat else ""))
        if s.closed < record.ENOUGH:
            continue
        lines.append(f"Win rate **{s.win_rate:.0f}%** · average **{fmt_pct(s.average)}**" + (
            f" · **{s.r:+.1f}R**" + (f" on the {s.with_stop} with a stop" if s.with_stop < s.closed else "")
            if s.r is not None else ""))
        lines.append(" · ".join(f"average {word} {fmt_pct(v)}" for word, v in (("win", s.average_up), ("loss", s.average_down))
                                if v is not None).capitalize())
    if any(0 < len(some) < record.ENOUGH for some in kinds.values()):
        lines.append(f"Win rate and averages show from {record.ENOUGH} closed trades.")
    return "\n".join(lines)


# ── autocomplete ─────────────────────────────────────────────────────────────

def ticker_choices(typed: str) -> list[dict]:
    from api.routers import ticker_search as ts
    q = str(typed or "").strip().upper().lstrip("$")[:12]
    if not q:
        return []
    out = []
    for row in (ts.ticker_search(q=q, limit=15, type="") or {}).get("results") or []:
        t = str(row.get("ticker") or "")
        # Things a trader can hold: not breadth series, economic series, or an index without options.
        if not di._TICKER_RE.match(t) or (row.get("type") in ("breadth", "economic", "index") and t not in opt.INDICES):
            continue
        out.append({"name": (f"{t} - {row['name']}" if row.get("name") else t)[:100], "value": t})
    if not any(c["value"] == q for c in out) and di._TICKER_RE.match(q):
        out.append({"name": q, "value": q})     # an unlisted name is still tradable
    return out[:25]


def trade_choices(guild_id: str, uid: str, typed: str) -> list[dict]:
    q, now = str(typed or "").strip().upper().lstrip("$"), time.time()
    out = []
    for t in store.open_trades(guild_id, uid):
        if q and not (t.ticker.startswith(q) or t.instrument.startswith(q)):
            continue
        part = f" · {fmt_fraction(t.remaining)} left" if t.fills else ""
        out.append({"name": f"{_line(t)}{part} · {fmt_held(now - t.opened_at)}"[:100],
                    "value": t.id})
    return out[:25]


def exit_choices(guild_id: str, uid: str, typed: str) -> list[dict]:
    """`/exit nvda half 3.10`, read back for each open trade it could mean."""
    mine = store.open_trades(guild_id, uid)
    hits, rest = _named(typed, mine)
    if not hits:
        try:
            return [_say(pick_trade(typed, mine)[0].ticker, typed)]
        except TradeError as e:
            return [_say(str(e), typed)]
    said = line.read_exit(rest)
    f = said.fields
    try:
        if said.problem:
            raise TradeError(said.problem)
        share, price = parse_fraction(f.get("amount")), parse_price(f.get("price"), zero=True)
    except TradeError as e:
        return [_say(str(e), typed)]
    out = []
    for t in hits:
        at = f"@ {money(t, price)[1:]}" if price is not None else "at the live price"
        words = f"sell {fmt_fraction(share) if share else 'all of it'} {at}"
        value = " ".join([t.id, f.get("amount", ""), f"@{f['price']}" if f.get("price") else "",
                          line.CHART_WORDS.get(f.get("chart"), ""), f"note {f['note']}" if f.get("note") else ""]).split()
        if len(" ".join(value)) <= 100:     # longer, and Discord sends what was typed, read the same way
            tf = f.get("chart") and f"{chart.TF_WORD[f['chart']]} chart"
            out.append(_say(" · ".join(x for x in (_line(t), words, tf, f.get("note")) if x), " ".join(value)))
    return out[:25]


def _say(text: str, value: str) -> dict:
    """One line of a picker. Discord allows 100 characters of each. A longer value becomes one that posts
    nothing: the first 100 characters of a line can be another trade, without the stop or the mistake."""
    text = text.replace("`", "")
    return {"name": text if len(text) <= 100 else text[:99] + "…", "value": value if len(value) <= 100 else "?"}


def listed_contracts(ticker: str, typed: str, bars_fn: Callable, now: float) -> list[opt.Contract]:
    """Real contracts with their live price: every expiration of a strike once one is typed, and the
    strikes around the stock's price before that."""
    want, first = opt.read(typed, ticker, now, strict=False), opt.first_day(now)
    window = (want.start or first, want.target or dt.date.max)
    sides = [want.cp] if want.cp else ["C", "P"]
    if want.strike:
        found = [contracts(ticker, want.strike, cp) for cp in sides]
    else:
        spot = live_price(ticker, bars_fn)
        if not spot:
            return []
        found = [_shared(("near", ticker, round(spot, 1), w), 10, functools.partial(opt.fetch_near, ticker, spot, w, now))
                 for w in ([window] if want.target else opt.near_windows(now))]
    rows = [c for f in found for c in f.result(timeout=10) or [] if window[0] <= c.expiry <= window[1] and c.cp in sides]
    if not want.strike:                     # the two strikes nearest the stock, a side, an expiration
        near: dict = {}
        for c in sorted(rows, key=lambda c: abs(c.strike - spot)):
            near.setdefault((c.expiry, c.cp), []).append(c)
        rows = [c for some in near.values() for c in some[:2]]
    return sorted(rows, key=lambda c: (c.expiry, c.cp, c.strike))[:25]


def contract_choices(ticker: str, typed: str, bars_fn: Callable, now: float) -> list[dict]:
    today = dt.datetime.fromtimestamp(now, chart.ET).date()
    return [{"name": opt.label(c, today), "value": c.occ} for c in listed_contracts(ticker, typed, bars_fn, now)]


def line_choices(interaction: dict, typed: str, bars_fn: Callable, now: float) -> list[dict]:
    """The one line read back, with the live price, before anything is posted: what is shown is what the
    choice posts. When it cannot be posted as it stands the choice says why, or offers the contracts."""
    if not re.search(r"\d", typed) and (named := ticker_choices(typed)):
        return named                        # "advanced micro": still looking for the ticker
    uid = trader(interaction)[0]
    said = line.read_entry(typed, now, _setup_names(str(interaction.get("guild_id") or ""), uid))
    f = said.fields
    try:
        ticker, via = parse_ticker(f.get("ticker")), parse_ticker(f.get("via"))
        if not ticker:
            raise TradeError(said.problem)
        symbol = via or (opt.UNDERLYING.get(ticker, ticker) if f.get("contract") else ticker)
        quote(symbol)
        f["tf"] = f.get("chart") or usual_chart(uid)
        candles(symbol, f["tf"], bars_fn)
        if _EDGE.fullmatch(f.get("stop", "")):
            day_range(symbol)
        if said.problem and said.needs != "contract":
            raise TradeError(said.problem)
        if said.needs:
            picks = listed_contracts(symbol, f.get("contract", ""), bars_fn, now)
            if not picks:
                raise TradeError(said.problem)
        elif f.get("contract"):
            ask = opt.read(f["contract"], symbol, now)
            picks = [opt.choose(ask, _soon(contracts(symbol, ask.strike, ask.cp), 1.0), symbol,
                                dt.datetime.fromtimestamp(now, chart.ET).date())]
        else:
            picks = [None]
        gid = str(interaction.get("guild_id") or "")
        out = []
        for c in picks:
            value = line.write_entry(f, c.occ if c and c.verified else "")
            value = typed if len(value) > 100 and not said.needs else value
            if len(value) <= 100:           # longer, and Discord posts what was typed, read the same way
                out.append(_say(read_back(f, c, symbol, gid, uid, now), value))
        if said.needs and not out:
            raise TradeError(said.problem)
        return out
    except TradeError as e:
        return [_say(str(e), typed)]


def read_back(f: dict, c: opt.Contract | None, symbol: str, gid: str, uid: str, now: float) -> str:
    """"NVDA $145 call Jan 15 @ 2.35 now · stop 138 · size 5% · Launchpad". It reads back the same way too,
    for when a member clicks into the field again and Discord sends these words instead of the value."""
    ticker, side = f["ticker"], f.get("side", "long")
    sign = -1 if side == "short" and not f.get("via") and not c else 1
    typed, stock = parse_price(f.get("price")), _soon(quote(symbol), STOCK_WAIT_S)
    price = typed if typed is not None else c.mark if c else stock
    if price is None and not c:
        raise TradeError(f"I have no live price for {symbol}. Check the ticker, or add your price, like `@12.34`.")
    if c:
        stop, on = option_stop(f.get("stop"), symbol, c.cp, stock=stock, now=price, paid=price)
    else:
        stop, on = parse_stop(f.get("stop"), symbol, price, sign), ""
        if stop is not None:
            check_stop(stop, price, sign)
    held = _held(gid, uid, {"instrument": symbol, "contract": c.occ if c else "", "sign": sign,
                            "side": ("long" if c.cp == "C" else "short") if c else side})
    what = (f"{line.mark(symbol)} {opt.say(c.occ, now).replace(' ·', '')}" if c else
            line.mark(ticker) + (f" via {f['via']}" if f.get("via") else ""))
    head = ("Add to " if held else "") + ("Short " if side == "short" and not c else "") + what
    if price is not None:
        head += f" @ {f'{price:,.2f}' if c else chart.fmt_price(price)}{'' if typed is not None else ' now'}"
    rest = [stop is not None and f"stop {chart.fmt_price(stop)}{f' on the {opt.say_side(c.cp)}' if on else ''}", f.get("size") and f"size {f['size']}", f.get("setup"),
            f"{chart.TF_WORD[f['tf']]} chart", f.get("note") and f"note {f['note']}"]
    return " · ".join([head, *(x for x in rest if x)])


def setup_choices(gid: str, uid: str, typed: str) -> list[dict]:
    """The trader's own labels first, then the library's. What they are typing is always offered."""
    key = _setup_key(str(typed or "")).replace(" ", "")
    names = [s for s in _setup_names(gid, uid) if key in _setup_key(s).replace(" ", "")]
    own = parse_setup(typed)
    if own and own not in names:
        names.append(own)
    return [{"name": s, "value": s} for s in names[:25]]


def suggest(interaction: dict, bars_fn: Callable) -> list[dict]:
    """The picker's choices. Also the head start: a ticker typed in full has its price and
    candles fetched now, so they are waiting when the command arrives."""
    name = (interaction.get("data") or {}).get("name")
    option, typed = di.focused_option(interaction)
    if not may_post(interaction):
        return []
    face(trader(interaction)[2])
    now = time.time()
    if name == ENTRY and option in ("trade", "ticker") and " " in typed.strip():
        return line_choices(interaction, typed, bars_fn, now)
    if name == ENTRY and option in ("trade", "ticker", "via"):
        choices = ticker_choices(typed)
        want = str(typed or "").strip().upper().lstrip("$")
        if len(want) > 1 and any(c["value"] == want and c["name"] != want for c in choices):
            quote(want)
            candles(want, usual_chart(trader(interaction)[0]), bars_fn)
        return choices
    if name == ENTRY and option == "setup":
        return setup_choices(str(interaction.get("guild_id") or ""), trader(interaction)[0], typed)
    if name == ENTRY and option == "contract":
        o = _options(interaction)
        said = o.get("trade") or o.get("ticker")
        ticker = _just_ticker(said) or line.read_entry(said, now).fields.get("ticker")
        if not ticker:
            return []
        ticker = opt.UNDERLYING.get(ticker, ticker)
        quote(ticker)                               # keep the head start warm while they pick
        candles(ticker, usual_chart(trader(interaction)[0]), bars_fn)
        return contract_choices(ticker, typed, bars_fn, now)
    if name == EXIT and option == "trade":
        uid, gid = trader(interaction)[0], str(interaction.get("guild_id") or "")
        choices = (exit_choices if " " in typed.strip() else trade_choices)(gid, uid, typed)
        if len(choices) == 1:
            t = store.get(choices[0]["value"].split(" ")[0])
            if t:
                quote(t.instrument)
                if t.contract:
                    contracts(t.instrument, opt.read_occ(t.contract)[3], opt.read_occ(t.contract)[2])
                candles(t.instrument, trade_tf(t, time.time()), bars_fn)
        return choices
    return []


# ── dispatch ─────────────────────────────────────────────────────────────────

def is_ours(interaction: dict) -> bool:
    data = interaction.get("data") or {}
    if interaction.get("type") in (2, 4):
        return data.get("name") in COMMANDS
    return interaction.get("type") in (3, 5) and str(data.get("custom_id") or "").startswith(PREFIX + "|")


_FORMS = {"stop": "Move the stop,", "tagstop": "Stop,", "tagsetup": "Setup,", "tagsize": "Size,", "update": "Update"}


def modal(action: str, trade_id: str, uid: str, about: str = "", trade: Trade | None = None) -> dict:
    def box(cid: str, label: str, hint: str, value: str = "", style: int = 1, most: int = 20) -> dict:
        field_ = {"type": 4, "custom_id": cid, "label": label, "style": style, "required": False,
                  "placeholder": hint, "max_length": NOTE_MAX if style == 2 else most}
        return {"type": 1, "components": [{**field_, "value": value} if value else field_]}
    rows = [box("price", "Price", "Leave blank for the live price"),
            box("note", "Note", "Optional", style=2)]
    stop_box = box("stop", "Stop: the stock's price or the option's" if trade and trade.contract else "Stop",
                   "e.g. 138.50, 1.20, 50% or LOD" if trade and trade.contract else "e.g. 138.50, 5% or LOD",
                   _stop_typed(trade) if trade else "")
    if action == "edit":                # filled in with what the trade says now; a cleared box clears it
        rows = [box("setup", "Setup", "e.g. Kicker, Launchpad, Bull Flag", trade.setup, most=SETUP_MAX),
                box("size", "Position size", "e.g. 5%", trade.size, most=SIZE_MAX),
                stop_box, box("chart", "Chart", "daily, 1h, 30m or 5m", chart.TF_WORD[trade_tf(trade, time.time())]),
                box("note", "Note", "Optional", trade.note, style=2)]
    if action in ("stop", "tagstop"):
        rows = [stop_box]
    if action == "tagsetup":
        rows = [box("setup", "Setup", "e.g. Gap fill", trade.setup, most=SETUP_MAX)]
    if action == "tagsize":
        rows = [box("size", "Position size", "e.g. 5%", trade.size, most=SIZE_MAX)]
    if action == "add":
        rows = [rows[0], box("size", "Size you are adding", "e.g. 2%", most=SIZE_MAX), stop_box, rows[1]]
    if action == "update":              # blank keeps the stop, and says so: this one is posted
        now = f"New stop (blank keeps {stop_price(trade)})" if trade.stop else "Stop"
        rows = [box("stop", now[:45], "e.g. breakeven, 138.50 or LOD"), box("note", "Note", "Optional, e.g. holding for 150", style=2)]
    if action == "trim":
        rows.insert(0, box("amount", "How much of the position?", "half, 1/3 or 25% (blank means half)", "half"))
    return {"type": 9, "data": {"custom_id": f"{PREFIX}|{action}|{trade_id}|{uid}",
                                "title": f"{_FORMS.get(action) or action.capitalize()} "
                                         f"{about or 'this trade'}"[:45],
                                "components": rows}}


async def handle(interaction: dict, bars_fn: Callable) -> tuple[dict, Callable | None]:
    """(the response for Discord, an async follow-up to run once it is sent, or None)."""
    itype, data = interaction.get("type"), interaction.get("data") or {}
    if itype == 4:
        try:
            work = asyncio.get_running_loop().run_in_executor(_ANSWER, suggest, interaction, bars_fn)
            choices = await asyncio.wait_for(work, ANSWER_BUDGET_S)
        except Exception as e:  # noqa: BLE001 — an empty picker still lets the trader type the ticker
            log.warning("[trade-alert] suggestions failed: %s", type(e).__name__)
            choices = []
        return {"type": 8, "data": {"choices": choices}}, None

    def refuse(text: str) -> tuple[dict, None]:
        return {"type": 4, "data": private(text).data}, None

    app_id = str(interaction.get("application_id") or os.environ.get("DISCORD_CHART_APP_ID") or "")
    token = str(interaction.get("token") or "")
    uid, now = trader(interaction)[0], time.time()
    if not app_id or not token or not uid:
        return refuse("Discord did not say who you are. Please try again.")

    if itype == 2 and data.get("name") == TRADES:
        if not can_view(interaction) and not member_place(interaction):
            return refuse("The open trades board is for VIP members.")
        shared, who = board_is_shared(interaction), str(_options(interaction).get("who") or "") or ALL
        if who not in (ALL, trader(interaction)[0]) and not can_view(interaction):
            return refuse("Other people's trades are for VIP members.")

        def board() -> Answer:
            if who != ALL and not store.trades_of(str(interaction.get("guild_id") or ""), who, 1):
                raise TradeError(f"{_named_person(data, who)} has not posted a trade here yet.")
            return make_board(interaction, who, shared)
        return await answer(board, app_id, token, DEFER_PUBLIC if shared else DEFER_PRIVATE)
    if itype == 2:
        if not may_post(interaction):
            there = sorted(_ids("TRADE_ALERT_MEMBER_CHANNEL_IDS"))
            return refuse(f"Members can post their trades in {' or '.join(f'<#{c}>' for c in there)}." if there else
                          "Trade alerts are posted by UCT traders. `/trades` shows what they have on.")
        elsewhere = channel_refusal(interaction)
        if elsewhere:
            return refuse(elsewhere)
        if data.get("name") == ENTRY:
            return await answer(lambda: make_entry(interaction, bars_fn, now), app_id, token)
        o = _options(interaction)
        return await answer(lambda: make_exit(interaction, bars_fn, now, trade_ref=o.get("trade"), price=o.get("price"),
                                              fraction=o.get("amount"), note=o.get("note")), app_id, token)

    # A button on an alert, or the form it opened. The trader's id rides in the button, so the
    # check needs no lookup; the store checks ownership again before anything is written.
    parts = str(data.get("custom_id") or "").split("|")
    if len(parts) != 4:
        return refuse("That button is no longer in use.")
    _, action, row_id, owner = parts
    picked = str((data.get("values") or [""])[0])
    if itype == 3 and re.fullmatch(r"board\d", action):       # make_board shows only what its presser may see
        if uid != owner:                    # the board is whoever asked for it's to change; this is a copy of their own
            return await answer(lambda: make_board(interaction, picked), app_id, token, DEFER_PRIVATE)
        shared = not int((interaction.get("message") or {}).get("flags") or 0) & di.EPHEMERAL
        return await answer(lambda: replace(make_board(interaction, picked, shared), kind="update", after=None), app_id, token,
                            DEFER_UPDATE)
    if uid != owner:
        return refuse("Only the trader who posted this can use these buttons.")
    by_message, trade = from_our_dm(interaction), None
    if action in ("add", "update") and not by_message and not may_post(interaction):
        return refuse("Trade alerts are posted by UCT traders. You can still exit what you have on.")
    if itype == 3 and action in _FROM_DAY:          # picked from an end-of-day list
        action, row_id = _FROM_DAY[action], picked
    if itype == 3 and action in ("tagsetup", "tagsize") and picked != OTHER:
        return await answer(lambda: make_tag(interaction, row_id, uid, action[3:], picked, bars_fn, now), app_id, token,
                            DEFER_UPDATE)
    if itype == 3 and (action in ("edit", "add", "update", "stop", "tagsetup", "tagsize", "tagstop") or action == "exit" and by_message):
        trade = await asyncio.get_running_loop().run_in_executor(_ANSWER, store.get, row_id)
        if not trade or trade.closed_at or trade.user_id != uid:
            return refuse("That trade is already closed.")
        return modal(action, row_id, uid, headline(trade), trade), None
    if itype == 3 and action in ("trim", "exit"):
        embeds = (interaction.get("message") or {}).get("embeds") or [{}]
        return modal(action, row_id, uid, str(embeds[0].get("title") or "").removeprefix("Add · ")), None
    if itype == 3 and action == "keep":
        text = "Okay, still in. I will stay quiet about this stop. To hear about a new one, move it with Edit on the alert."
        if by_message:
            return {"type": 7, "data": {"content": text, "embeds": [], "components": []}}, None
        return await answer(lambda: replace(private(text), after=lambda *_: _drop_nag(interaction)), app_id, token,
                            DEFER_PRIVATE)
    if itype == 3 and (tapped := re.fullmatch(r"([axu]?tf)(D|60|30|5)", action)):
        kind = next(k for k, v in _TF_ACTION.items() if v == tapped[1])
        return await answer(lambda: make_chart(interaction, kind, tapped[2], row_id, uid, bars_fn, now), app_id, token,
                            DEFER_UPDATE)
    if itype == 3 and action in ("undoentry", "undoexit", "undoadd", "undoupdate"):
        return await answer(lambda: undo(action, row_id, uid, bars_fn), app_id, token, DEFER_UPDATE)
    v = _modal_values(interaction)
    if itype == 5 and action == "edit":
        return await answer(lambda: make_edit(row_id, uid, v, bars_fn, now), app_id, token, DEFER_UPDATE)
    if itype == 5 and action in ("tagsetup", "tagsize", "tagstop"):
        return await answer(lambda: make_tag(interaction, row_id, uid, action[3:], v.get(action[3:]), bars_fn, now), app_id,
                            token, DEFER_UPDATE)
    if itype == 5 and action == "stop":
        return await answer(lambda: make_stop(interaction, row_id, uid, v, bars_fn, now), app_id, token,
                            DEFER_UPDATE if by_message else DEFER_PRIVATE)
    if itype == 5 and action == "add":
        return await answer(lambda: make_add(interaction, row_id, uid, v, bars_fn, now), app_id, token)
    if itype == 5 and action == "update":
        return await answer(lambda: make_update(interaction, row_id, uid, v, bars_fn, now), app_id, token,
                            DEFER_PRIVATE if by_message else DEFER_PUBLIC)
    if itype == 5 and action in ("trim", "exit") or itype == 3 and action == "exitnow":
        share = (v.get("amount") or "").strip() or "half" if action == "trim" else None
        defer = DEFER_PUBLIC if not by_message else DEFER_UPDATE if _nag_id(interaction) else DEFER_PRIVATE
        return await answer(lambda: make_exit(interaction, bars_fn, now, trade_ref=row_id, price=v.get("price"),
                                              fraction=share, note=v.get("note")), app_id, token, defer)
    return refuse("That button is no longer in use.")


# ── registration ─────────────────────────────────────────────────────────────

def build_trade_commands() -> list[dict]:
    def text(name: str, description: str, **extra) -> dict:
        return {"name": name, "type": 3, "description": description, "required": False, **extra}

    def choices(*pairs) -> list:
        return [{"name": n, "value": v} for n, v in pairs]

    price = text("price", "Your fill. Leave it out to use the live price", max_length=20)
    note = text("note", "Anything to add, e.g. the setup or your plan", max_length=NOTE_MAX)
    return [
        {"name": ENTRY, "type": 1, "description": "Post a trade entry with a chart, or add to one you have on",
         "options": [
             text("trade", "The ticker, or all of it: nvda 145c 1/15 stop 138 5% launchpad daily", required=True,
                  autocomplete=True),
             price,
             text("contract", "Trading an option? e.g. 145c 1/15. The chart stays on the stock", autocomplete=True),
             text("setup", "The setup, e.g. Kicker, Launchpad, Bull Flag", autocomplete=True),
             text("size", "Position size, e.g. 5% or half", max_length=SIZE_MAX),
             text("side", "Long unless you say Short", choices=choices(("Long", "long"), ("Short", "short"))),
             text("stop", "A price, a percent, LOD or HOD. For an option: the stock's price, or the option's", max_length=20),
             text("via", "The fund you used instead, e.g. short ANT via ANTD", autocomplete=True),
             note]},
        {"name": EXIT, "type": 1, "description": "Post an exit or a trim on one of your open trades",
         "options": [
             text("trade", "Which trade, or all of it: nvda half 3.10", required=True, autocomplete=True),
             price,
             text("amount", "How much of the original position (all of it unless you say)",
                  choices=choices(("All of it", "all"), ("3/4", "3/4"), ("2/3", "2/3"), ("Half", "1/2"),
                                  ("1/3", "1/3"), ("1/4", "1/4"))),
             note]},
        {"name": TRADES, "type": 1, "description": "The traders' open trades, or one person's trades and record",
         "options": [{"name": "who", "type": 6, "required": False,
                      "description": "A trader or a member: their open trades and their record"}]},
    ]
