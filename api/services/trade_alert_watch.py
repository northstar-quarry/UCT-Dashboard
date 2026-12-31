"""The bot's side of a trade alert: it watches the stops and, after the close, what is still on.

A stop: while the market is open, every TICK_S seconds, one vendor call prices every stock that an open
trade has a stop on. An option's stop is a price of its stock, or of the option itself: that one is held against
the option's own bid and ask, one vendor call per strike. The trader is written to once when it is
reached. Nobody is taken out of a trade by this: the trader presses a button, or does nothing.

* A stop is judged on the bid and ask and on the vendor's candles, never on a single last trade: a late or
  odd-lot print is in the last trade and not in those. The bid and ask are the fast half: a minute's candle
  comes when the minute is over, up to a minute and a half late (measured 2026-12-30). It is reached when the
  whole market is there: for a long nobody asks more than the stop, for a short nobody bids less.
* The current minute's range counts only when that minute began after the stop was set, and the day's
  range only once it has been seen clear of the stop, so a low from before the trade is never called a
  hit. The day's range is what catches a touch between two looks.
* The log decides who is told (`claim_stop_hit`): one message per stop, over restarts and in any process.

After the close: one message to each trader with something still on, expired options first, with a list to
post an exit from and one to post an update from.

Messages are private. Only when a trader does not take messages from the bot does the stop alert go to
the channel the trade was posted in, naming the ticker and nothing else about the trade.

It runs in web's jobs process (jobs_split "trade_alert_watch"). TRADE_ALERT_WATCH=off silences it.
"""
from __future__ import annotations

import datetime as dt
import logging
import threading
import time

from api.services import discord_interactions as di
from api.services import rth_calendar as cal
from api.services import trade_alert_chart as chart
from api.services import trade_alert_options as opt
from api.services import trade_alert_store as store
from api.services import trade_alerts as ta
from api.services.trade_alert_store import Trade

log = logging.getLogger(__name__)

JOB_NAME = "trade_alert_watch"
TICK_S, IDLE_S = 10, 60
#: The last minute's candle is still filling when the bell rings.
AFTER_BELL_S = 60
#: The note about what is still on goes out this long after the close, or late if we were down.
NOTE_AFTER_S, NOTE_UNTIL_S = 5 * 60, 4 * 3600
#: Discord refused or was down: how long before the same message is tried again.
RETRY_S = 300
SPREAD_MAX = 0.01                   # a bid and an ask further apart than this say little; the candles decide
#: Discord cuts an embed's text at 4,096.
ROOM = 3900

_retry: dict[str, float] = {}
_started, _start_lock = False, threading.Lock()

session = ta.session


# ── the stop ─────────────────────────────────────────────────────────────────

def stop_is_below(trade: Trade) -> bool:
    """Whether the price has to FALL to reach the stop. An option's stop is on its stock, so a put's is above."""
    return opt.read_occ(trade.contract)[2] == "C" if trade.contract else trade.sign > 0


def _number(v) -> float | None:
    return float(v) if isinstance(v, (int, float)) and v > 0 else None


def standing(snap: dict, since: float, until: float) -> tuple[float, float] | None:
    """The bid and the ask, when they were given in that time and are close enough to be a price."""
    q = snap.get("lastQuote") or {}
    bid, ask = _number(q.get("p")), _number(q.get("P"))
    given = float(q.get("t") or 0) / 1e9
    return (bid, ask) if bid and ask and since <= given < until and bid <= ask <= bid * (1 + SPREAD_MAX) else None


def look(trade: Trade, snap: dict, opened: float, closed: float) -> tuple[float | None, bool]:
    """(the price to tell the trader when their stop has been reached, whether the day's range is clear of it)."""
    minute, day, below = snap.get("min") or {}, snap.get("day") or {}, stop_is_below(trade)

    def reached(price) -> bool:
        price = _number(price)
        return price is not None and (price <= trade.stop if below else price >= trade.stop)
    far, since = "l" if below else "h", trade.stop_at or trade.opened_at
    market = standing(snap, max(opened, since), closed)
    if market and reached(market[1] if below else market[0]):
        return round(sum(market) / 2, 4), False
    began = float(minute.get("t") or 0) / 1e3
    last = _number(minute.get("c")) if opened <= began < closed else None
    # A stock's newest minute is a finished one, up to two minutes old: what it says, and the day's range with it, can be
    # from before the stop was set. The bid and the ask watch the time until the first minute after that.
    fresh = float(snap.get("as_of") or began) >= since
    hit = last is not None and (fresh and reached(last) or began >= since and reached(minute.get(far)))
    clear = fresh and _number(day.get(far)) is not None and not reached(day.get(far))
    if not hit and not clear and (trade.stop_clear_at or 0) >= opened:
        hit = reached(day.get(far))
    return (last or trade.stop) if hit else None, clear


def look_option(trade: Trade, c: opt.Contract | None, opened: float) -> float | None:
    """The price to tell the trader when a stop on the option itself has been reached. It is judged on the middle of
    the market, or, when that is wide, on the ask: nobody pays more than the stop. A quote from before today's open
    is yesterday's."""
    if not c or c.ask <= 0 or c.quoted < opened:
        return None
    middle = (c.bid + c.ask) / 2
    price = middle if c.bid > 0 and c.ask - c.bid <= ta.WIDE_MARKET * middle else c.ask
    return (c.mark or c.ask) if price <= trade.stop else None


def _snapshots(symbols: list[str]) -> dict[str, dict]:
    """The vendor's snapshot per stock. An index has none, so its newest candle stands in for the minute."""
    from api.services import massive
    out, stocks = {}, [s for s in symbols if s not in opt.INDICES]
    if stocks:
        out.update(massive._get_client().get_batch_quotes(stocks).value or {})
    for s in set(symbols) - set(stocks):
        from api.routers.discord_interactions import fetch_bars
        newest = (fetch_bars(s, "5", 2) or [{}])[-1]
        began = float(newest.get("t") or 0)
        out[s] = {"min": {**newest, "t": began * 1000}, "as_of": min(time.time(), began + 300)}     # still being drawn
    return out


def check_stops(now: float) -> int:
    """One look at every stop. How many traders were told."""
    today, told = session(now), 0
    if not today or not today[0] <= now <= today[1] + AFTER_BELL_S:
        return 0
    trades = [t for t in store.watched() if not ta.expired(t, now) and _retry.get(t.id, 0) <= now]
    if not trades:
        return 0
    for t in trades:
        if t.stop_on:                   # all asked at once, and waited for one by one below
            _, _, cp, strike = opt.read_occ(t.contract)
            ta.contracts(t.instrument, strike, cp)
    snaps = _snapshots(sorted({t.instrument for t in trades if not t.stop_on}))
    for trade in trades:
        price, clear = ((look_option(trade, ta.contract_now(trade), today[0]), False) if trade.stop_on else
                        look(trade, snaps.get(trade.instrument) or {}, *today))
        if price is None:
            if clear and (trade.stop_clear_at or 0) < today[0]:
                store.mark_stop_clear(trade, now)
        elif store.claim_stop_hit(trade, price, now):
            if tell_stop(trade, price):
                told += 1
            else:                       # nothing reached them: it is not told yet
                store.release_stop_hit(trade, now)
                _retry[trade.id] = now + RETRY_S
    return told


def stop_message(trade: Trade, price: float) -> dict:
    what, stop = trade.instrument, f"${chart.fmt_price(trade.stop)}"
    lines = [f"{trade.instrument} is at ${chart.fmt_price(price)}."]
    if trade.stop_on:
        _, _, cp, strike = opt.read_occ(trade.contract)
        what, stop = f"{trade.ticker} ${opt.say_strike(strike)} {opt.say_side(cp)}", ta.money(trade, trade.stop)
        lines[0] = f"The {opt.say_side(cp)} is at {ta.money(trade, price)}, {ta.fmt_result(trade, price)} on the trade."
    elif not trade.contract:
        lines[0] = f"{trade.instrument} is at ${chart.fmt_price(price)}, {ta.fmt_result(trade, price)} on the trade."
    link = ta.message_link(trade)
    if link:
        lines.append(f"[See the alert]({link})")
    return {"embeds": [{"title": f"{what} reached your {stop} stop", "color": ta.RED,
                        "description": "\n".join([ta.headline(trade), *lines, "Nothing is posted until you press Exit."])}],
            "components": ta.stop_buttons(trade), "allowed_mentions": di.NO_MENTIONS}


def tell_stop(trade: Trade, price: float) -> bool:
    sent = ta.write_privately(trade.user_id, stop_message(trade, price))
    if sent is False:                   # they do not take messages from the bot
        sent = bool(ta._send_as_bot(trade.channel_id, {
            "content": f"<@{trade.user_id}> check your ${trade.ticker} stop.", "components": ta.stop_buttons(trade),
            "allowed_mentions": {"parse": [], "users": [trade.user_id]}}))
    log.info("[trade-alert] stop reached on %s: told=%s", trade.instrument, bool(sent))
    return bool(sent)


# ── after the close ──────────────────────────────────────────────────────────

def day_message(trades: list[Trade], prices: dict[str, float], now: float) -> dict:
    gone = [t for t in trades if ta.expired(t, now)]
    blocks = []
    if gone:
        blocks.append("**Expired. Post what you got, or 0 if it expired worthless**\n"
                      + "\n".join(ta.board_line(t, None, now) for t in gone))
    if rest := [t for t in trades if t not in gone]:
        lines, room = [], ROOM - sum(map(len, blocks))
        for t in rest:
            line = ta.board_line(t, prices.get(t.id), now)
            if sum(map(len, lines)) + len(lines) + len(line) > room:
                lines.append(f"And {len(rest) - len(lines)} more. /trades has them all.")
                break
            lines.append(line)
        blocks.append(("**Still on**\n" if gone else "") + "\n".join(lines))
    n = len(trades)
    return {"embeds": [{"title": f"You have {n} open trade{'s' if n > 1 else ''}", "color": ta.GREY,
                        "description": "\n\n".join(blocks)}],
            "components": ta.day_menu("close", [*gone, *rest], trades[0].user_id) + ta.day_menu("say", rest, trades[0].user_id),
            "allowed_mentions": di.NO_MENTIONS}


def send_day_notes(now: float) -> int:
    """After the close, one message to each trader with something still on. How many were sent."""
    today = session(now)
    if not today or not today[1] + NOTE_AFTER_S <= now <= today[1] + NOTE_UNTIL_S:
        return 0
    day = dt.datetime.fromtimestamp(now, cal.ET).date().isoformat()
    by_trader: dict[str, list] = {}
    for t in store.open_everywhere():
        by_trader.setdefault(t.user_id, []).append(t)
    due = {uid: trades for uid, trades in by_trader.items()
           if _retry.get("day" + uid, 0) <= now and store.claim_note("day", uid, day, now)}
    if not due:
        return 0
    prices, sent = {}, 0
    try:
        prices = ta.board_prices([t for trades in due.values() for t in trades if not ta.expired(t, now)])
    except Exception:  # noqa: BLE001 — the list without prices is still the list
        log.exception("[trade-alert] prices for the day note failed")
    for uid, trades in due.items():
        answer = ta.write_privately(uid, day_message(trades, prices, now))
        if answer is None:              # no answer from Discord; a refusal is their choice and is left alone
            store.release_note("day", uid, day)
            _retry["day" + uid] = now + RETRY_S
        sent += bool(answer)
    log.info("[trade-alert] day notes: %d of %d traders", sent, len(due))
    return sent


# ── the clock ────────────────────────────────────────────────────────────────

def tick(now: float) -> float:
    """One look. The seconds until the next."""
    if not ta.watching():
        return IDLE_S
    today = session(now)
    for work in (check_stops, send_day_notes):
        try:
            work(now)
        except Exception as e:  # noqa: BLE001 — one bad look never ends the watch
            log.warning("[trade-alert] %s failed: %s: %s", work.__name__, type(e).__name__, e)
    if not today or now > today[1] + AFTER_BELL_S:
        return IDLE_S
    return TICK_S if now >= today[0] else min(IDLE_S, max(1.0, today[0] - now))


def _loop() -> None:
    while True:
        time.sleep(tick(time.time()))


def start_loop() -> bool:
    """Start the clock in THIS process; False when it already runs here."""
    global _started
    with _start_lock:
        if _started:
            return False
        _started = True
    from api.services import bars_cpu_pin
    threading.Thread(target=bars_cpu_pin.bg(_loop), daemon=True, name="trade-alert-watch").start()
    return True


def start_in_jobs() -> bool:
    """jobs_split starter. The log is SQLite on the shared volume, which the request path reads on every call."""
    return start_loop()
