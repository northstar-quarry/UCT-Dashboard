"""Trade alerts in Discord: /entry, /exit and /trades.

    /entry NVDA                      long at the live price, right now
    /entry ANT side:Short via:ANTD price:3.74 size:<0.1%
    /exit  (pick one of your trades) all of it at the live price, or part of it
    /trades                          who is in what, and how it is doing (private)

Every entry also carries Trim and Exit buttons that only its trader can use.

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
import logging
import os
import re
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass
from fractions import Fraction
from typing import Callable

from api.services import discord_interactions as di
from api.services import trade_alert_chart as chart
from api.services import trade_alert_store as store
from api.services.trade_alert_store import Fill, Trade, TradeError

log = logging.getLogger(__name__)

ENTRY, EXIT, TRADES = "entry", "exit", "trades"
COMMANDS = (ENTRY, EXIT, TRADES)
PREFIX = "ta"                       # custom_id: ta|<action>|<row id>|<trader's user id>

ANSWER_BUDGET_S = 1.6               # Discord allows 3 s for the first answer, transport included
BARS_WAIT_S = 12.0
BARS_TTL_S, QUOTE_TTL_S = 15.0, 2.5
CHART_BARS = 160                    # visible candles plus plenty of lead-in for the average
#: Discord creates the message from our answer; an edit can overtake that by a few
#: milliseconds and is told 404. Waits between tries, in seconds.
EDIT_RETRY_S = (0.0, 0.15, 0.3, 0.6, 1.2, 2.0)
REPLY_TOKEN_LIFE_S = 14 * 60        # Discord's reply tokens last 15 minutes
FAR_FROM_MARKET = 0.25              # a typed price this far from the live one is probably a typo
NOTE_MAX, SIZE_MAX = 300, 16
BOARD_MAX = 40

#: Uncharted Territory's ADMIN and Contributor roles: the desk. TRADE_ALERT_ROLE_IDS replaces the
#: set (comma-separated), and "*" lets every member post.
DEFAULT_ROLE_IDS = frozenset({"1000761575910674432", "1112808703389872188"})
#: Who may read the /trades board besides the traders: paying members (Exclusive VIP Access).
#: The desk's positions are what they pay for. TRADE_ALERT_VIEW_ROLE_IDS replaces the set.
DEFAULT_VIEW_ROLE_IDS = frozenset({"1001324657804325046"})
#: The private dev server has none of those roles; everyone in it is staff.
STAFF_GUILDS = frozenset({"1524909611054792786"})

GREEN, RED, GREY = 0x2EC486, 0xF05268, 0x8E96A3

_IO = ThreadPoolExecutor(4, thread_name_prefix="trade-io")          # vendor and bars reads
_ANSWER = ThreadPoolExecutor(4, thread_name_prefix="trade-answer")  # what the first reply waits on
_AFTER = ThreadPoolExecutor(3, thread_name_prefix="trade-after")    # charts, receipts, clean-up


# ── who and where ────────────────────────────────────────────────────────────

def _ids(var: str) -> set:
    return {x.strip() for x in (os.environ.get(var) or "").split(",") if x.strip()}


def _has_role(interaction: dict, allowed) -> bool:
    return "*" in allowed or bool(set(map(str, (interaction.get("member") or {}).get("roles") or [])) & allowed)


def can_post(interaction: dict) -> bool:
    return (di.member_is_administrator(interaction) or str(interaction.get("guild_id") or "") in STAFF_GUILDS
            or _has_role(interaction, _ids("TRADE_ALERT_ROLE_IDS") or DEFAULT_ROLE_IDS))


def can_view(interaction: dict) -> bool:
    return can_post(interaction) or _has_role(interaction, _ids("TRADE_ALERT_VIEW_ROLE_IDS") or DEFAULT_VIEW_ROLE_IDS)


def channel_refusal(interaction: dict) -> str | None:
    """Why an alert may not be posted here, or None. TRADE_ALERT_CHANNEL_IDS unset = anywhere;
    the first id listed is the one a trader is pointed to."""
    raw = [x.strip() for x in (os.environ.get("TRADE_ALERT_CHANNEL_IDS") or "").split(",") if x.strip()]
    if not raw or str(interaction.get("channel_id") or "") in raw:
        return None
    return f"Trade alerts go in <#{raw[0]}>."


def ping_role(user_id: str) -> str | None:
    """The role to notify for this trader's alerts, from TRADE_ALERT_PINGS ("userid:roleid,…").
    Unset, nobody is ever pinged."""
    for pair in _ids("TRADE_ALERT_PINGS"):
        who, _, role = pair.partition(":")
        if who.strip() == user_id and role.strip().isdigit():
            return role.strip()
    return None


def trader(interaction: dict) -> tuple[str, str, str]:
    """(user id, the name this server sees, avatar URL)."""
    member = interaction.get("member") or {}
    user = member.get("user") or interaction.get("user") or {}
    uid = str(user.get("id") or "")
    name = str(member.get("nick") or user.get("global_name") or user.get("username") or "A trader")[:80]
    cdn, gid = "https://cdn.discordapp.com", interaction.get("guild_id")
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


def parse_price(raw, what: str = "price") -> float | None:
    s = str(raw or "").strip()
    if not s:
        return None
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


def parse_note(raw) -> str:
    return " ".join(str(raw or "").split())[:NOTE_MAX]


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


def _shared(key: tuple, ttl: float, fn: Callable) -> Future:
    """The result of `fn`, started now or shared with whoever started it under `ttl` ago."""
    now = time.monotonic()
    with _warm_lock:
        hit = _warm.get(key)
        if hit and now - hit[0] < ttl and not (hit[1].done() and (hit[1].exception() or hit[1].result() is None)):
            return hit[1]
        for k in [k for k, (t, _) in _warm.items() if now - t > 60]:
            del _warm[k]
        future = _IO.submit(fn)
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
    from api.services import massive
    try:
        return latest_trade(massive._get_client().get_quote(symbol).value or {})
    except Exception as e:  # noqa: BLE001 — no live quote is an answer: the candles may still have one
        log.info("[trade-alert] no live quote for %s: %s", symbol, type(e).__name__)
        return None


def fetch_prices(symbols: list[str]) -> dict[str, float]:
    from api.services import massive
    try:
        rows = massive._get_client().get_batch_quotes(symbols).value or {}
    except Exception as e:  # noqa: BLE001 — the board still lists the trades without prices
        log.warning("[trade-alert] prices for the board failed: %s", type(e).__name__)
        return {}
    return {s: p for s, p in ((s, latest_trade(row)) for s, row in rows.items()) if p}


def quote(symbol: str) -> Future:
    return _shared(("quote", symbol), QUOTE_TTL_S, lambda: fetch_price(symbol))


def candles(symbol: str, tf: str, bars_fn: Callable) -> Future:
    return _shared(("bars", symbol, tf), BARS_TTL_S, lambda: bars_fn(symbol, tf, CHART_BARS))


def live_price(symbol: str, bars_fn: Callable) -> float | None:
    """The live price; for a name the quote feed does not carry, the last candle's close."""
    price = quote(symbol).result(timeout=10)
    if price is None:
        bars = candles(symbol, "5", bars_fn).result(timeout=10)
        price = float(bars[-1]["c"]) if bars else None
    return price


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
    return f"{m // 60}h {m % 60}m" if m < 24 * 60 else f"{m // 1440}d {m % 1440 // 60}h"


def fmt_result(trade: Trade, price: float) -> str:
    r = trade.r_multiple(price)
    return fmt_pct(trade.pct(price)) + (f" · {r:+.1f}R" if r is not None else "")


def headline(trade: Trade, dollar: str = "$") -> str:
    side = trade.side.capitalize()
    via = f" via {dollar}{trade.instrument}" if trade.instrument != trade.ticker else ""
    return f"{side} {dollar}{trade.ticker}{via}"


def _color(v: float) -> int:
    return GREEN if v >= 0.05 else RED if v <= -0.05 else GREY


def session_word(at: float) -> str:
    t = dt.datetime.fromtimestamp(at, chart.ET)
    if t.weekday() >= 5 or t.hour < 4 or t.hour >= 20:
        return "Market closed"
    return {"pre": "Pre-market", "post": "After hours", "regular": ""}[chart.session_of(at)]


def when(verb: str, at: float, tf: str, *extra: str) -> str:
    t = dt.datetime.fromtimestamp(at, chart.ET)
    clock = t.strftime("%I:%M:%S %p").lstrip("0")
    bits = [f"{t:%b} {t.day}, {t.year}", f"{verb} {clock} ET ({chart.TF_WORD[tf]})", *extra, session_word(at)]
    return "  ·  ".join(b for b in bits if b)


def _embed(trade: Trade, title: str, lines: list, color: int) -> dict:
    return {"author": {"name": trade.user_name, "icon_url": trade.avatar_url}, "title": title,
            "description": "\n".join(x for x in lines if x), "color": color}


def entry_embed(trade: Trade) -> dict:
    stop = f"Stop ${chart.fmt_price(trade.stop)} ({fmt_pct(trade.pct(trade.stop))})" if trade.stop else ""
    size = f"Position size {trade.size}" if trade.size else ""
    return _embed(trade, headline(trade), [f"Entry @ ${chart.fmt_price(trade.entry)}", size, stop, trade.note],
                  RED if trade.side == "short" else GREEN)


def exit_embed(trade: Trade, fill: Fill) -> dict:
    left, whole = trade.remaining, fill.fraction == 1
    verb = "Exit" if not left else f"Trim {fmt_fraction(fill.fraction)}"
    lines = [f"Exit @ ${chart.fmt_price(fill.price)} · {fmt_result(trade, fill.price)}",
             f"Entry @ ${chart.fmt_price(trade.entry)} · Held {fmt_held(fill.at - trade.opened_at)}"]
    if left:
        lines.append(f"{fmt_fraction(left)} still on")
    elif not whole:
        lines.append(f"Whole trade {fmt_pct(trade.realized_pct())} over {len(trade.fills)} exits")
    link = message_link(trade)
    return _embed(trade, f"{verb} · {headline(trade)}",
                  lines + [fill.note, f"[See the entry]({link})" if link else ""], _color(trade.pct(fill.price)))


def message_link(trade: Trade) -> str | None:
    if not trade.message_id:
        return None
    return f"https://discord.com/channels/{trade.guild_id}/{trade.channel_id}/{trade.message_id}"


def entry_chart(trade: Trade) -> chart.Spec:
    word = trade.side.capitalize() + (f" {trade.ticker}" if trade.instrument != trade.ticker else "")
    return chart.Spec(
        symbol=trade.instrument, headline=word, bearish=trade.side == "short",
        subtitle=when("Entry", trade.opened_at, "5"), corner_label="POSITION SIZE", corner_value=trade.size,
        signature=trade.user_name, tf="5", marks=(chart.Mark("Entry", trade.entry),))


def exit_chart(trade: Trade, fill: Fill, tf: str) -> chart.Spec:
    pct = trade.pct(fill.price)
    tone = chart.UP if pct >= 0.05 else chart.DOWN if pct <= -0.05 else chart.MUTED
    verb = "Exit" if not trade.remaining else f"Trim {fmt_fraction(fill.fraction)}"
    word = f"{verb} {trade.side}" + (f" {trade.ticker}" if trade.instrument != trade.ticker else "")
    return chart.Spec(
        symbol=trade.instrument, headline=word, bearish=trade.side == "short",
        subtitle=when("Exit", fill.at, tf, f"Held {fmt_held(fill.at - trade.opened_at)}"),
        corner_label="RESULT", corner_value=fmt_pct(pct), corner_color=tone, headline_color=tone,
        signature=trade.user_name, tf=tf,
        marks=(chart.Mark("Entry", trade.entry, trade.opened_at), chart.Mark("Exit", fill.price, None, tone)))


def _button(label: str, action: str, row_id: str, uid: str, style: int = 2) -> dict:
    return {"type": 2, "style": style, "label": label, "custom_id": f"{PREFIX}|{action}|{row_id}|{uid}"}


def _row(*buttons: dict) -> list:
    return [{"type": 1, "components": list(buttons)}]


def entry_buttons(trade: Trade) -> list:
    return _row(_button("Trim", "trim", trade.id, trade.user_id), _button("Exit", "exit", trade.id, trade.user_id))


# ── answering ────────────────────────────────────────────────────────────────

@dataclass
class Answer:
    """What to send now, and what to do once it is sent. `kind`: post a message, or update the
    (private) one the button is on. `after(app_id, token)` runs on the _AFTER pool."""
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
    response = {"type": 7 if ans.kind == "update" else 4, "data": ans.data}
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
    _call("PATCH", f"/webhooks/{app_id}/{token}/messages/@original", json=ans.data)
    if ans.after:
        _run_after(ans, app_id, token)


def _call(method: str, path: str, *, bot: bool = False, **kw) -> bool:
    """One Discord request; False on any refusal. `bot` signs it as the bot, for messages whose
    reply token has run out."""
    import httpx
    headers = {}
    if bot:
        token = (os.environ.get("DISCORD_BOT_TOKEN") or "").strip()
        if not token:
            return False
        headers["Authorization"] = f"Bot {token}"
    try:
        r = httpx.request(method, di.DISCORD_API + path, headers=headers, timeout=10.0, **kw)
    except httpx.HTTPError as e:
        log.warning("[trade-alert] Discord %s failed: %s", method, type(e).__name__)
        return False
    if not r.is_success:
        log.warning("[trade-alert] Discord %s answered %s: %s", method, r.status_code, r.text[:200])
    return r.is_success


def _on_message(method: str, trade: Trade, row: Trade | Fill, sent_at: float, json: dict | None = None) -> bool:
    """Act on an alert already in the channel: with its own reply token while that lives, as the
    bot after that."""
    kw = {"json": json} if json is not None else {}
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


def _picture(spec: chart.Spec, bars_fn: Callable) -> bytes | None:
    try:
        return chart.render(spec, candles(spec.symbol, spec.tf, bars_fn).result(timeout=BARS_WAIT_S))
    except Exception as e:  # noqa: BLE001 — the words are already out; an alert without a picture still stands
        log.warning("[trade-alert] no chart for %s %s: %s", spec.symbol, spec.tf, e or type(e).__name__)
        return None


def _receipt(app_id: str, token: str, text: str, action: str, row_id: str, uid: str) -> None:
    """The trader's own private note under their alert: what to double-check, and an Undo."""
    _call("POST", f"/webhooks/{app_id}/{token}",
          json={"content": text, "flags": di.EPHEMERAL, "allowed_mentions": di.NO_MENTIONS,
                "components": _row(_button("Undo", action, row_id, uid, 4))})


def _publish(embed: dict, words: str, uid: str, components: list | None) -> dict:
    """The public alert. Text a trader typed can never ping: only the one role configured for
    them may be mentioned, and only in this first send (an edit never notifies)."""
    role = ping_role(uid)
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


# ── the three commands ───────────────────────────────────────────────────────

def make_entry(interaction: dict, bars_fn: Callable, now: float) -> Answer:
    o = _options(interaction)
    ticker = parse_ticker(o.get("ticker"))
    if not ticker:
        raise TradeError("Which ticker? For example `/entry NVDA`.")
    instrument = parse_ticker(o.get("via")) or ticker
    side = "short" if str(o.get("side") or "").lower() == "short" else "long"
    typed, stop = parse_price(o.get("price")), parse_price(o.get("stop"), "stop")
    candles(instrument, "5", bars_fn)               # start the chart's data now, use it later
    live = quote(instrument)
    price = typed if typed is not None else live_price(instrument, bars_fn)
    if price is None:
        raise TradeError(f"I could not get a live price for ${instrument}. Add yours: "
                         f"`/entry {ticker} price:12.34`.")
    # Buying an inverse fund to be short is still a long position in the fund.
    sign = -1 if side == "short" and instrument == ticker else 1
    if stop is not None and (price - stop) * sign <= 0:
        raise TradeError(f"A stop at ${chart.fmt_price(stop)} is on the wrong side of an entry at "
                         f"${chart.fmt_price(price)}. Nothing was posted.")
    uid, name, avatar = trader(interaction)
    trade = store.add(Trade(
        id=store.new_id(), guild_id=str(interaction.get("guild_id") or ""),
        channel_id=str(interaction.get("channel_id") or ""), user_id=uid, user_name=name, avatar_url=avatar,
        ticker=ticker, instrument=instrument, side=side, sign=sign, entry=price, stop=stop,
        size=parse_size(o.get("size")), note=parse_note(o.get("note")), opened_at=now))
    data = _publish(entry_embed(trade), f"{headline(trade)} @ ${chart.fmt_price(price)}", uid, entry_buttons(trade))

    def after(app_id: str, token: str) -> None:
        t0 = time.monotonic()
        store.set_message("entry", trade.id, message_id=None, app_id=app_id, reply_token=token)
        png = _picture(entry_chart(trade), bars_fn)
        mid = _attach_chart(app_id, token, data=data, png=png, filename=f"{instrument}_entry.png")
        log.info("[trade-alert] entry %s chart=%s in %.0f ms", instrument, bool(png), (time.monotonic() - t0) * 1000)
        store.set_message("entry", trade.id, message_id=mid, app_id=app_id, reply_token=token)
        checks = [typo_check(typed, live), "" if png else f"**Check the ticker:** I found no chart for ${instrument}."]
        _receipt(app_id, token, "\n".join([c for c in checks if c] + ["Posted. Made a mistake? Undo takes the alert down."]),
                 "undoentry", trade.id, uid)
    return Answer(data, after)


def pick_trade(raw, mine: list[Trade]) -> Trade:
    """The trade /exit means: one picked from the list (its id), or a typed ticker."""
    text = str(raw or "").strip()
    for t in mine:
        if t.id == text:
            return t
    if re.fullmatch(r"[0-9a-f]{12}", text):     # an id that is not open: a button on a finished trade
        raise TradeError("That trade is already closed.")
    if not mine:
        raise TradeError("You have no open trades. Post one with `/entry`.")
    symbol = re.split(r"[\s·-]", text, maxsplit=1)[0].upper().lstrip("$")
    hits = [t for t in mine if symbol in (t.ticker, t.instrument)]
    if len(hits) == 1:
        return hits[0]
    if hits:
        raise TradeError(f"You have {len(hits)} open ${symbol} trades. Pick the one you mean from the list.")
    raise TradeError(f"You have no open trade in `{symbol[:12] or '?'}`. Open now: "
                     + ", ".join(sorted({f'${t.ticker}' for t in mine})) + ".")


def make_exit(interaction: dict, bars_fn: Callable, now: float, *, trade_ref, price, fraction, note) -> Answer:
    uid, _, _ = trader(interaction)
    typed, share, words = parse_price(price), parse_fraction(fraction), parse_note(note)
    trade = pick_trade(trade_ref, store.open_trades(str(interaction.get("guild_id") or ""), uid))
    tf = chart.pick_tf(trade.opened_at, now)
    candles(trade.instrument, tf, bars_fn)
    live = quote(trade.instrument)
    at = typed if typed is not None else live_price(trade.instrument, bars_fn)
    if at is None:
        raise TradeError(f"I could not get a live price for ${trade.instrument}. Run it again with a price.")
    trade, fill = store.exit_trade(trade.id, uid, price=at, fraction=share, note=words, at=now)
    embed = exit_embed(trade, fill)
    data = _publish(embed, f"{embed['title']} @ ${chart.fmt_price(at)}, {fmt_pct(trade.pct(at))}", uid, None)

    def after(app_id: str, token: str) -> None:
        t0 = time.monotonic()
        store.set_message("exit", fill.id, message_id=None, app_id=app_id, reply_token=token)
        png = _picture(exit_chart(trade, fill, tf), bars_fn)
        mid = _attach_chart(app_id, token, data=data, png=png, filename=f"{trade.instrument}_exit.png")
        log.info("[trade-alert] exit %s chart=%s in %.0f ms", trade.instrument, bool(png),
                 (time.monotonic() - t0) * 1000)
        store.set_message("exit", fill.id, message_id=mid, app_id=app_id, reply_token=token)
        text = "Posted. Made a mistake? Undo takes the alert down and puts the position back on."
        _receipt(app_id, token, (typo_check(typed, live) + "\n" + text).strip(), "undoexit", fill.id, uid)
        if not trade.remaining:         # a closed trade's Trim and Exit buttons have nothing left to do
            _on_message("PATCH", trade, trade, trade.opened_at, {"components": []})
    return Answer(data, after)


def undo(action: str, row_id: str, uid: str) -> Answer:
    if action == "undoentry":
        trade = store.undo_entry(row_id, uid)
        row, sent_at, done = trade, trade.opened_at, f"Undone. ${trade.ticker} is off the log."
    else:
        trade, row = store.undo_exit(row_id, uid)
        on = "All" if trade.remaining == 1 else fmt_fraction(trade.remaining)
        sent_at, done = row.at, f"Undone. {on} of your ${trade.ticker} position is on again."
        _on_message("PATCH", trade, trade, trade.opened_at, {"components": entry_buttons(trade)})
    if not _on_message("DELETE", trade, row, sent_at):
        done += " Discord would not let me delete the message, so please ask an admin to remove it."
    return Answer({"content": done, "components": []}, kind="update")


def make_board(interaction: dict) -> Answer:
    rows = store.open_trades(str(interaction.get("guild_id") or ""))
    if not rows:
        return private("Nobody has an open trade right now.")
    symbols = tuple(sorted({t.instrument for t in rows}))       # one vendor call however many people look
    prices = _shared(("board", symbols), QUOTE_TTL_S, lambda: fetch_prices(list(symbols))).result(timeout=10)
    now = time.time()
    by_trader: dict = {}
    for t in rows[:BOARD_MAX]:
        by_trader.setdefault(t.user_id, []).append(t)
    blocks = []
    for trades in by_trader.values():
        lines = [f"**{trades[0].user_name}**"]
        for t in trades:
            price = prices.get(t.instrument)
            state = f" → ${chart.fmt_price(price)} · **{fmt_result(t, price)}**" if price else ""
            part = f" · {fmt_fraction(t.remaining)} left" if t.fills else ""
            link = message_link(t)
            name = f"[{headline(t)}]({link})" if link else headline(t)
            lines.append(f"{name} @ ${chart.fmt_price(t.entry)}{state}{part} · {fmt_held(now - t.opened_at)}")
        blocks.append("\n".join(lines))
    more = f"\n\n{len(rows) - BOARD_MAX} older trades not shown." if len(rows) > BOARD_MAX else ""
    # Whole traders only: cutting the text at Discord's limit would break a line, or a link, in half.
    text = ""
    for b in blocks:
        if len(text) + len(b) + len(more) + 2 > 4000:
            more = "\n\nMore open trades than fit here."
            break
        text += ("\n\n" if text else "") + b
    ans = private("")
    ans.data["embeds"] = [{"title": f"Open trades · {len(rows)}", "description": text + more, "color": GREY}]
    return ans


# ── autocomplete ─────────────────────────────────────────────────────────────

def ticker_choices(typed: str) -> list[dict]:
    from api.routers import ticker_search as ts
    q = str(typed or "").strip().upper().lstrip("$")[:12]
    if not q:
        return []
    out = []
    for row in (ts.ticker_search(q=q, limit=15, type="") or {}).get("results") or []:
        t = str(row.get("ticker") or "")
        # Things a trader can hold: not breadth series, economic series or index levels.
        if not di._TICKER_RE.match(t) or row.get("type") in ("breadth", "economic", "index"):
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
        out.append({"name": f"{headline(t, '')} @ {chart.fmt_price(t.entry)}{part} · {fmt_held(now - t.opened_at)}"[:100],
                    "value": t.id})
    return out[:25]


def suggest(interaction: dict, bars_fn: Callable) -> list[dict]:
    """The picker's choices. Also the head start: a ticker typed in full has its price and
    candles fetched now, so they are waiting when the command arrives."""
    name = (interaction.get("data") or {}).get("name")
    option, typed = di.focused_option(interaction)
    if not can_post(interaction):
        return []
    if name == ENTRY and option in ("ticker", "via"):
        choices = ticker_choices(typed)
        want = str(typed or "").strip().upper().lstrip("$")
        if len(want) > 1 and any(c["value"] == want and c["name"] != want for c in choices):
            quote(want)
            candles(want, "5", bars_fn)
        return choices
    if name == EXIT and option == "trade":
        uid = trader(interaction)[0]
        choices = trade_choices(str(interaction.get("guild_id") or ""), uid, typed)
        if len(choices) == 1:
            t = store.get(choices[0]["value"])
            if t:
                quote(t.instrument)
                candles(t.instrument, chart.pick_tf(t.opened_at, time.time()), bars_fn)
        return choices
    return []


# ── dispatch ─────────────────────────────────────────────────────────────────

def is_ours(interaction: dict) -> bool:
    data = interaction.get("data") or {}
    if interaction.get("type") in (2, 4):
        return data.get("name") in COMMANDS
    return interaction.get("type") in (3, 5) and str(data.get("custom_id") or "").startswith(PREFIX + "|")


def modal(action: str, trade_id: str, uid: str, about: str = "") -> dict:
    def box(cid: str, label: str, hint: str, value: str = "", style: int = 1) -> dict:
        field_ = {"type": 4, "custom_id": cid, "label": label, "style": style, "required": False,
                  "placeholder": hint, "max_length": NOTE_MAX if style == 2 else 20}
        return {"type": 1, "components": [{**field_, "value": value} if value else field_]}
    rows = [box("price", "Price", "Leave blank for the live price"),
            box("note", "Note", "Optional", style=2)]
    if action == "trim":
        rows.insert(0, box("amount", "How much of the position?", "half, 1/3 or 25% (blank means half)", "half"))
    return {"type": 9, "data": {"custom_id": f"{PREFIX}|{action}|{trade_id}|{uid}",
                                "title": f"{action.capitalize()} {about or 'this trade'}"[:45],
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
        if not can_view(interaction):
            return refuse("The open trades board is for VIP members.")
        return await answer(lambda: make_board(interaction), app_id, token, DEFER_PRIVATE)
    if itype == 2:
        if not can_post(interaction):
            return refuse("Trade alerts are posted by UCT traders. `/trades` shows what they have on.")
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
    if uid != owner:
        return refuse("Only the trader who posted this can use these buttons.")
    if itype == 3 and action in ("trim", "exit"):
        embeds = (interaction.get("message") or {}).get("embeds") or [{}]
        return modal(action, row_id, uid, str(embeds[0].get("title") or "")), None
    if itype == 3 and action in ("undoentry", "undoexit"):
        return await answer(lambda: undo(action, row_id, uid), app_id, token, DEFER_UPDATE)
    if itype == 5 and action in ("trim", "exit"):
        v = _modal_values(interaction)
        share = (v.get("amount") or "").strip() or "half" if action == "trim" else None
        return await answer(lambda: make_exit(interaction, bars_fn, now, trade_ref=row_id, price=v.get("price"),
                                              fraction=share, note=v.get("note")), app_id, token)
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
        {"name": ENTRY, "type": 1, "description": "Post a trade entry with a chart",
         "options": [
             text("ticker", "What you are trading, e.g. NVDA", required=True, autocomplete=True),
             price,
             text("size", "Position size, e.g. 5% or half", max_length=SIZE_MAX),
             text("side", "Long unless you say Short", choices=choices(("Long", "long"), ("Short", "short"))),
             text("stop", "Your stop price", max_length=20),
             text("via", "The fund you used instead, e.g. short ANT via ANTD", autocomplete=True),
             note]},
        {"name": EXIT, "type": 1, "description": "Post an exit or a trim on one of your open trades",
         "options": [
             text("trade", "Which trade", required=True, autocomplete=True),
             price,
             text("amount", "How much of the original position (all of it unless you say)",
                  choices=choices(("All of it", "all"), ("3/4", "3/4"), ("2/3", "2/3"), ("Half", "1/2"),
                                  ("1/3", "1/3"), ("1/4", "1/4"))),
             note]},
        {"name": TRADES, "type": 1, "description": "Every trader's open trades and how they are doing"},
    ]
