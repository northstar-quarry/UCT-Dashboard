"""The /chart hot-chart warm: one cycle body for the leader's scheduler job and for web's jobs process (2026-12-01).

Re-renders the charts members keep asking for, just before their cache entry expires (a chart costs ~2.4 s of a
shared Chromium, and the same handful of names get asked over and over in a 750-member server). Bounded by the hot set
(a key nobody asked for recently stops being warmed), by `limit` and by the cycle budget.

⭐ WHY ITS OWN MODULE (2026-12-01, measured on production): on web's leader the generic pools were 21.5% of a core
(cpu-probe, ~1 h) and the most frequent named work in them was `discord_chart_house.render_house_chart`, this cycle,
every 60 s, sharing a GIL with every member request. It may run in the non-serving jobs process
(`jobs_split.MOVABLE["discord_chart_hot_warm"]`) because what it produces reaches the leader's slash command through
the PNG cache's copy on the volume (`discord_chart_cache`), and the demand it warms comes from the hot set the leader
writes to the volume (`discord_chart_hotset.load_shared`). ⛔ Never imports api.main.
"""
from __future__ import annotations

import logging
import os
import threading
import time

log = logging.getLogger(__name__)

#: The cycle's interval and its wall-clock budget, together (the budget is DERIVED from the interval: a cycle never
#: occupies more than a third of the gap before its own next run; measured on prod 2026-08-29 an unbounded cycle
#: averaged 15.9 s and peaked at 95 s against a 60 s interval).
INTERVAL_S = int(os.environ.get("DISCORD_CHART_WARM_INTERVAL_S", "60"))
BUDGET_S = INTERVAL_S / 3.0
#: The jobs process waits this long after its start before the first cycle (the pod's boot storm).
JOBS_BOOT_DELAY_S = float(os.environ.get("DISCORD_CHART_WARM_JOBS_DELAY_S", "90"))


def _cycle_body() -> None:
    if os.environ.get("DISCORD_CHART_HOTWARM_ENABLED", "1").strip().lower() in ("0", "false", "off", ""):
        return
    from api.services import discord_chart_house as house, discord_interactions as di
    from api.routers import discord_interactions as rt
    if not house.house_enabled():
        return
    # The day's names, so the FIRST member to ask gets a hit too. Seeded with zero hits, so anything a member
    # actually asked for outranks them. ⛔ The two sources are read SEPARATELY on purpose (one bad source must never
    # take the other down with it: `engine.get_movers` once killed both, a silent no-op from the day it shipped).
    size, _ = di.roster_budget()
    roster: list = []
    try:
        from api.services import engine
        roster += [r.get("sym") or r.get("ticker") for r in (engine.get_leadership() or [])[: size // 2]]
    except Exception as e:  # noqa: BLE001
        log.debug("[discord-chart] roster: no leadership (%s)", e)
    try:
        from api.services import massive
        movers = massive.get_movers() or {}
        roster += [x.get("sym") for x in (movers.get("ripping") or [])[: size // 4]]
        roster += [x.get("sym") for x in (movers.get("drilling") or [])[: size // 4]]
    except Exception as e:  # noqa: BLE001
        log.debug("[discord-chart] roster: no movers (%s)", e)
    seeded = di.seed_roster([s for s in roster if s], limit=size)
    if seeded:
        log.info("[discord-chart] roster seeded %d chart(s) from %d name(s)", seeded, len(roster))
    _, limit = di.roster_budget()
    di.warm_hot_charts(bars_fn=rt.fetch_bars, render_fn=rt.render_chart_png,
                       house_fn=house.render_house_chart, quote_fn=rt.fetch_ext_quote, limit=limit,
                       deadline_s=BUDGET_S)


def run_cycle() -> None:
    """One warm cycle. In the jobs process the leader's recorded demand is read from the volume first. Never raises."""
    try:
        from api.services import jobs_split
        if jobs_split.in_jobs_process:
            from api.services import discord_chart_hotset
            discord_chart_hotset.load_shared()
        _cycle_body()
    except Exception:  # noqa: BLE001
        log.exception("[discord-chart] hot warm cycle failed")


def start_in_jobs() -> None:
    """The jobs process's starter (jobs_split.MOVABLE): one cycle every INTERVAL_S on its own thread, never two at
    once (the loop is the only caller)."""
    def _loop():
        time.sleep(JOBS_BOOT_DELAY_S)
        while True:
            t0 = time.monotonic()
            run_cycle()
            time.sleep(max(1.0, INTERVAL_S - (time.monotonic() - t0)))

    threading.Thread(target=_loop, name="web-jobs-discord-chart-warm", daemon=True).start()
