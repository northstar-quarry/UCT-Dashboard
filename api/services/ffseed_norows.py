"""The device seed's KNOWN NO-ROWS list (2026-12-09): delisted names the server answers with no rows, proved one by one.

WHY. A typed ticker the build knows nothing about (outside the pack universe, not a registered dead entity, not an index
name) has no claim in the manifest's `absent` block. The device then asks the network, and the server's "no data"
arrives 224-658 ms later (the rig's 2026-12-09 records: SGK, SYKE, KZR, GKK, NLYPF, CFRPB...). This list names such
symbols under `absent.reasons.no_provider_data`, the reason the server's own no-data answer carries
(`bars_fetch.NO_PROVIDER_DATA_REASON`), so a device shows that answer at once from what it holds.

⛔ POSITIVE PROOF ONLY, NEVER SILENCE. A symbol is named only when ALL of these hold tonight:
  - tonight's whole reference (`ticker_search_index.fresh_reference`) lists it as DELISTED and lists it active in NO
    market. The candidates come only from that listing, never from "nobody asked about it";
  - the server's door for an intraday ask of it is the live stock path (`routers/bars._intraday_branch` == "provider":
    no alias, family, dead record or routed index answers it first). That path is where the answer below comes from;
  - the store holds no row of it under any spelling at any timeframe (`routers/bars._store_holds_any` is False);
  - within the last `max_age_days` nights, the server's own verdict (`bars_fetch.cold_fetch_finds_none`: the cold
    provider chain answered nothing and no provider faulted, so `/api/bars` answers `no_provider_data`) was True at
    EVERY intraday timeframe the claim speaks for (5 / 15 / 30 / 60). A False at any one of them drops the symbol
    from the ledger. A None (a fault, a missing key, any doubt) proves nothing, and a symbol with no standing proof
    is not named.
TWO STEPS, SO THE PUBLISH NEVER WAITS ON A PROVIDER (review of #4426):
  - `claim`, inside the build: asks NO provider. It reads the saved ledger and names a symbol only when its proof is
    standing AND, checked again now, it is still a delisted-only listing, still the live stock path and the store still
    holds nothing of it. A symbol that gained a row since its proof is never named.
  - `prove`, after the manifest is published: the provider asks, feeding the NEXT night's claim. A proof older than
    `max_age_days` is asked again, oldest first, before any new candidate; a symbol that fails any check leaves the
    ledger.
COST. Each proof is 4 cold-chain asks (Massive, FMP, yfinance), at most `budget` symbols a night on `workers` threads,
and stopped at `deadline_s`, all after the publish. The rest wait for the next night (`cursor` rotates through the
candidates).
OFF: `FFSEED_NOROWS=0` (nothing named; the `FFSEED_ABSENT_NPD=0` switch withdraws this list with the index list)."""
from __future__ import annotations

import json
import logging
import os
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from typing import Callable, Dict, Iterable, List, Optional

log = logging.getLogger(__name__)

#: the intraday timeframes the `absent` claim speaks for (ffseed.GATED_TFS), each one asked of the server's verdict
PROOF_TFS = ("5", "15", "30", "60")
_FILE = "ffseed_norows.json"


def enabled() -> bool:
    return os.environ.get("FFSEED_NOROWS", "1").strip() != "0"


def _int_env(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, "") or default)
    except ValueError:
        return default


def budget() -> int:
    return max(0, _int_env("FFSEED_NOROWS_PER_NIGHT", 400))


def max_age_days() -> int:
    return max(1, _int_env("FFSEED_NOROWS_MAX_AGE_DAYS", 7))


def deadline_s() -> int:
    return max(1, _int_env("FFSEED_NOROWS_DEADLINE_S", 600))


def workers() -> int:
    return max(1, _int_env("FFSEED_NOROWS_WORKERS", 4))


def _path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _FILE)


def load() -> dict:
    """`{"proved": {symbol: ISO day of its proof}, "cursor": str}`; missing or unreadable: nothing proved."""
    try:
        with open(_path(), encoding="ascii") as f:
            led = json.load(f)
        if isinstance(led, dict) and led.get("v") == 1 and isinstance(led.get("proved"), dict):
            return {"proved": {str(k): str(v) for k, v in led["proved"].items() if isinstance(v, str)},
                    "cursor": str(led.get("cursor") or "")}
    except Exception:  # noqa: BLE001
        pass
    return {"proved": {}, "cursor": ""}


def save(led: dict) -> None:
    try:
        tmp = _path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            json.dump({"v": 1, "proved": dict(sorted(led["proved"].items())), "cursor": led.get("cursor") or ""}, f)
        os.replace(tmp, _path())
    except Exception:  # noqa: BLE001 - an unsaved ledger proves again next night
        log.exception("[ffseed-norows] the ledger could not be saved")


def _defaults():
    from api.routers import bars as _bars_router
    from api.services import bars_fetch as _bf
    from api.services.ticker_search_index import reference_symbol
    return _bf.cold_fetch_finds_none, _bars_router._store_holds_any, _bars_router._intraday_branch, reference_symbol


def _verdict_of(verdict: Callable[[str, str], Optional[bool]], sym: str) -> Optional[bool]:
    """True: no rows at every proof timeframe; False: rows at one; None: no verdict (stops at the first non-True)."""
    for tf in PROOF_TFS:
        try:
            v = verdict(sym, tf)
        except Exception:  # noqa: BLE001 - no verdict
            return None
        if v is not True:
            return False if v is False else None
    return True


def _setup(ref, taken, verdict, holds_any, branch, spell):
    if verdict is None or holds_any is None or branch is None or spell is None:
        d_verdict, d_holds, d_branch, d_spell = _defaults()
        verdict, holds_any, branch, spell = verdict or d_verdict, holds_any or d_holds, branch or d_branch, spell or d_spell
    active = {spell(s) for s in ref.get("active") or () if s}
    gone = {spell(s) for s in ref.get("inactive") or () if s}
    off = {spell(s) for s in taken if s}
    cands = sorted(s for s in gone - active - off - {""})

    def eligible(s: str) -> bool:
        try:
            return branch(s) == "provider" and holds_any(s) is False
        except Exception:  # noqa: BLE001 - any doubt: not named
            return False
    return verdict, cands, eligible


def _day(book: Dict[str, str], s: str) -> date:
    try:
        return date.fromisoformat(book[s])
    except (KeyError, ValueError):
        return date.min


def claim(asof: date, ref: Optional[dict], taken: Iterable[str], *,
          holds_any: Optional[Callable[[str], Optional[bool]]] = None,
          branch: Optional[Callable[[str], Optional[str]]] = None,
          spell: Optional[Callable[[str], str]] = None,
          led: Optional[dict] = None) -> Optional[List[str]]:
    """The symbols named tonight (sorted), or None (off, or no whole reference: nothing is claimed). NO PROVIDER IS
    ASKED: a ledger proof younger than `max_age_days`, and every check of the module doc made again NOW (the listing,
    the door, nothing stored). `taken`: every symbol another claim, list or pack of this build speaks for."""
    if not enabled() or ref is None:
        return None
    _v, cands, eligible = _setup(ref, taken, lambda s, tf: None, holds_any, branch, spell)
    book = dict((led if led is not None else load()).get("proved") or {})
    oldest = asof - timedelta(days=max_age_days())
    cset = set(cands)
    out = sorted(s for s in book if s in cset and _day(book, s) > oldest and eligible(s))
    log.info("[ffseed-norows] %d named from the ledger's %d proofs (%d candidates)", len(out), len(book), len(cands))
    return out


def prove(asof: date, ref: Optional[dict], taken: Iterable[str], *,
          verdict: Optional[Callable[[str, str], Optional[bool]]] = None,
          holds_any: Optional[Callable[[str], Optional[bool]]] = None,
          branch: Optional[Callable[[str], Optional[str]]] = None,
          spell: Optional[Callable[[str], str]] = None,
          led: Optional[dict] = None, persist: bool = True,
          clock: Callable[[], float] = time.monotonic) -> Optional[dict]:
    """Tonight's provider asks (after the publish), feeding the next night's `claim`; the ledger written back.
    Returns the counts, or None (off, or no whole reference: the ledger is left as it is)."""
    if not enabled() or ref is None:
        return None
    verdict, cands, eligible = _setup(ref, taken, verdict, holds_any, branch, spell)
    led = led if led is not None else load()
    before = (dict(led.get("proved") or {}), str(led.get("cursor") or ""))
    book: Dict[str, str] = dict(led.get("proved") or {})
    cset = set(cands)
    for s in list(book):                 # every ledger symbol: still a candidate, the live stock path, nothing stored
        if s not in cset or not eligible(s):
            book.pop(s, None)
    oldest = asof - timedelta(days=max_age_days())
    due = sorted((s for s in book if _day(book, s) <= oldest + timedelta(days=1)), key=lambda s: _day(book, s))
    cursor = str(led.get("cursor") or "")
    fresh = [s for s in cands if s not in book]
    fresh = [s for s in fresh if s > cursor] + [s for s in fresh if s <= cursor]
    # new candidates are checked (door, store: no provider call) only until tonight's budget is filled
    room = max(0, budget() - len(due))
    picked: List[str] = []
    for s in fresh:
        if len(picked) >= room:
            break
        if eligible(s):
            picked.append(s)
    queue = (due + picked)[:budget()]
    t0 = clock()
    asked = named_new = dropped = undecided = 0
    picked_set = set(picked)
    last_new = cursor
    skipped = object()              # past the deadline: never asked (the cursor stops before it)

    def ask(x: str):
        if clock() - t0 > deadline_s():
            return skipped
        return _verdict_of(verdict, x)

    from api.services import bars_cpu_pin as _cpu_pin
    with ThreadPoolExecutor(workers(), initializer=_cpu_pin.to_background) as ex:
        futs = [(s, ex.submit(ask, s)) for s in queue]
        stopped = False
        for s, f in futs:
            v = f.result()
            if v is skipped:
                stopped = True
                continue
            if s in picked_set and not stopped:
                last_new = s        # asked, whatever its answer: the next night starts after it
            if v is None:
                undecided += 1
                continue
            asked += 1
            if v is True:
                named_new += 0 if s in book else 1
                book[s] = asof.isoformat()
            else:
                dropped += 1 if s in book else 0
                book.pop(s, None)
    led_out = {"proved": book, "cursor": last_new if fresh else ""}
    if persist and (led_out["proved"], led_out["cursor"]) != before:      # written only when it changed
        save(led_out)
    led.update(led_out)
    out = {"proofs": len(book), "new": named_new, "asked": asked, "candidates": len(cands), "dropped": dropped,
           "undecided": undecided, "secs": round(clock() - t0, 1)}
    log.info("[ffseed-norows] proved after the publish: %s", out)
    return out


def proved(asof: date, ref: Optional[dict], taken: Iterable[str], **kw) -> Optional[List[str]]:
    """`prove` then `claim` on the same ledger (one call: tests and a manual run). The build never calls it."""
    led = kw.pop("led", None)
    led = led if led is not None else load()
    claim_kw = {k: kw[k] for k in ("holds_any", "branch", "spell") if k in kw}
    if prove(asof, ref, taken, led=led, **kw) is None:
        return None
    return claim(asof, ref, taken, led=led, **claim_kw)
