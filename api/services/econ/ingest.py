"""The ingest pipeline: fetch -> archive -> validate -> diff -> write -> derive -> publish -> state.

    run_fetch(store, specs, mode, now, http, adapter, ...) -> FetchOutcome
    backfill(store, specs, start=None, *, http, now, ...) -> list[FetchOutcome]

EVERY STEP IS IDEMPOTENT. Re-running a fetch that returns the same data writes
zero observation rows AND zero release rows (a release row is created only when
there is something to write under it).

ORDER (one call)
  1. record_acquisition (one 'call:' row per adapter call; one row per FetchResult)
  2. adapter.fetch through a DEFERRING http proxy: every GET is made with
     defer_validators=True and any commit_validators() the adapter makes is
     queued -- ETag/Last-Modified are committed ONLY after the whole call
     validated, so a payload that fails validation can never turn every future
     poll into a 304.
  3. optional raw archive (ECON_ARCHIVE=local -> ECON_ARCHIVE_DIR/<adapter>/<sha256>.bin, once per
     sha256); refused if the bytes contain a configured secret. Retention: only history/backfill/
     reconcile payloads, payloads that FAILED validation, and live payloads that WROTE >= 1 row
     (decided after step 6; `archive_wanted`).
  4. validate.assess_fetch per (series, result). Any blocking reason -> validation_event
     + VALIDATION_FAILED facts; NOTHING is written for that series; last good kept.
     A REVISION never blocks: one outside the registry window lands as a new vintage when
     it is sized like an agency revision ('warn' event), an anomalous one is held back on
     its own ('quarantine' event) and the rest of the payload -- new periods included -- lands.
  5. diff against the stored latest vintages; classify every new/changed row
     into a RELEASE (see "Release keys") with an available_at (see "Time rules").
  6. store.write_observations; a StoreConflict (same release + period, different
     value = an intra-release correction) is written under '<release_key>#c<n>'
     at DETECTION time -- never an overwrite.
  7. derive.derive_and_write for every enabled derived series downstream of a
     changed series (transitively).
  8. publish hook (api.services.econ.publish.publish_series, guarded import);
     `series_ops.publish_pending_at` is stamped BEFORE the write and cleared
     after publish, so a crash in between is re-published on the next boot.
  9. currentness.refresh_state for every touched series.

RELEASE KEYS
  live, event matched   '<calendar_key>:<period_label>'          (bls:cpi:2026-09)
  live, no event        '<adapter>:<series>:<detected UTC date>'
  backfill / gap fill   'backfill:<series>:<run_id>'
  correction            '<key>#c<n>'

TIME RULES (available_at; never earlier than the scheduled time, never later
than the first sighting)
  live, event matched, seen within ON_TIME_TOLERANCE_S of the schedule
        -> scheduled_at (method 'scheduled'); a provider publication time at/after
           the schedule and <= first-seen wins ('source_timestamp')
  live, event matched, seen later  -> provider time if stated (>= schedule, <= first-seen)
                                      else first-seen ('detected')
  live, seen BEFORE the schedule   -> scheduled_at (the row is invisible to as-of
                                      reads until then: no future-release leakage)
  live, no event                   -> provider time if stated and <= first-seen, else first-seen
  backfill / gap fill              -> backfill_timing.place: registry lag_rule + holiday/
                                      closure/era bounds (late side), funding-lapse floor
                                      (time only; the class is backfill_timing.pit_for),
                                      then SNAPPED to the authoritative release
                                      time of the period when one is known (release history
                                      / calendar event); an unsnapped time is capped at
                                      first-seen; never earlier than a matched schedule
  revision found by a history pull -> first-seen ('detected'), never before the superseded vintage
  a period first seen in a payload WE refused -> that payload's sighting (`place_first_sightings`): the refusal
                                      was ours, the figure was public
"""
from __future__ import annotations

import logging
import os
import time
from dataclasses import dataclass, field
from datetime import date
from typing import Callable, Iterable, Optional

from . import backfill_timing
from . import calendar as cal
from . import currentness as cur
from . import secrets, timeutil, validate
from .adapters.base import SeriesSpec, as_specs
from .model import AvailableAtMethod as M, MalformedPayload, PitClass, ValidationFailed
from .store import StoreConflict

log = logging.getLogger(__name__)

ON_TIME_TOLERANCE_S = 180
GAPFILL_PREFIX = "backfill"


# ─────────────────────────────── helpers ─────────────────────────────────────

class StoreValidators:
    """HttpClient.validator_store backed by econ.db's http_validator table."""

    def __init__(self, store):
        self.store = store

    def get(self, key: str):
        v = self.store.get_validator(key)
        return (v["etag"], v["last_modified"]) if v else None

    def put(self, key: str, etag, last_modified) -> None:
        self.store.put_validator(key, etag, last_modified)


class DeferringHttp:
    """Wraps the HttpClient handed to an adapter: validators are held back until
    the pipeline says the payload validated (`commit()`), whatever the adapter does."""

    def __init__(self, http):
        self._h = http
        self.pending: list = []

    def get(self, url, params=None, headers=None, conditional_key=None, defer_validators=True):
        resp = self._h.get(url, params=params, headers=headers, conditional_key=conditional_key,
                           defer_validators=True)
        if conditional_key and getattr(resp, "validators", None):
            self.pending.append((conditional_key, resp))
        return resp

    def commit_validators(self, conditional_key, resp) -> None:     # adapter's own call: deferred
        if conditional_key and getattr(resp, "validators", None) and \
                not any(k == conditional_key and r is resp for k, r in self.pending):
            self.pending.append((conditional_key, resp))

    def commit(self) -> int:
        n = 0
        for k, r in self.pending:
            self._h.commit_validators(k, r)
            n += 1
        self.pending.clear()
        return n

    def drop(self) -> None:
        self.pending.clear()

    def __getattr__(self, name):
        return getattr(self._h, name)


def _g(obj, key, default=None):
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def _spec_key(spec) -> str:
    return (_g(spec, "release") or {}).get("calendar_key") or ""


def rule_available_at(spec, period_start: str, period_end: str) -> Optional[int]:
    """Registry lag_rule -> unix seconds (step 1 of backfill placement only; the full
    late-side placement is `backfill_timing.place`). None if no rule."""
    return backfill_timing.registry_rule(spec, period_start, period_end)


def live_available_at(scheduled_at: Optional[int], first_seen: int,
                      published_at: Optional[int]) -> tuple[int, str]:
    """(available_at, method) for a live sighting -- module doc 'Time rules'."""
    sp = published_at if (published_at is not None and published_at <= first_seen) else None
    if scheduled_at is None:
        return (sp, M.SOURCE_TIMESTAMP.value) if sp is not None else (first_seen, M.DETECTED.value)
    if sp is not None and sp >= scheduled_at:
        return sp, M.SOURCE_TIMESTAMP.value
    if first_seen <= scheduled_at + ON_TIME_TOLERANCE_S:
        return scheduled_at, M.SCHEDULED.value
    return max(first_seen, scheduled_at), M.DETECTED.value


def _has_secret(payload: bytes) -> bool:
    text = payload.decode("utf-8", "replace") if isinstance(payload, bytes) else str(payload)
    try:
        values = secrets._secret_values()          # configured values only (param NAMES may be legit data)
    except Exception:  # noqa: BLE001
        return secrets.redact(text) != text
    for v in values:
        for f in secrets._value_forms(v):
            if f and f in text:
                return True
    return False


def archive_payload(adapter: str, payload: Optional[bytes], sha: Optional[str]) -> Optional[str]:
    """ECON_ARCHIVE=local -> write once under ECON_ARCHIVE_DIR; returns the ref or None."""
    mode = (os.environ.get("ECON_ARCHIVE") or "off").strip().lower()
    if mode != "local" or not payload or not sha:
        return None
    if _has_secret(payload):
        log.warning("econ.ingest: archive refused for %s: payload contains configured secret material", adapter)
        return None
    root = os.environ.get("ECON_ARCHIVE_DIR") or "./econ_archive"
    d = os.path.join(root, adapter)
    os.makedirs(d, exist_ok=True)
    path = os.path.join(d, f"{sha}.bin")
    if not os.path.exists(path):
        tmp = path + ".tmp"
        with open(tmp, "wb") as f:
            f.write(payload)
        os.replace(tmp, path)
    return f"local:{adapter}/{sha}.bin"


# ─────────────────────────────── outcome ─────────────────────────────────────

@dataclass
class SeriesResult:
    symbol: str
    status: str = "pending"          # written|unchanged|not_modified|rejected|error|empty
    inserted: int = 0
    revised: int = 0
    release_keys: list = field(default_factory=list)
    reasons: list = field(default_factory=list)


@dataclass
class FetchOutcome:
    adapter: str
    mode: str
    now: int
    ok: bool = True
    error: Optional[str] = None
    error_kind: Optional[str] = None
    series: dict = field(default_factory=dict)
    acq_ids: list = field(default_factory=list)
    results: int = 0
    derived: dict = field(default_factory=dict)
    published: list = field(default_factory=list)
    validators_committed: int = 0
    elapsed_s: Optional[float] = None       # wall time of the call (backfill fills it)
    requests: Optional[int] = None          # HTTP attempts during the call (backfill fills it)

    @property
    def written(self) -> int:
        return sum(r.inserted + r.revised for r in self.series.values())

    @property
    def changed(self) -> list:
        return sorted(s for s, r in self.series.items() if r.inserted or r.revised)


# ─────────────────────────────── classification ──────────────────────────────

@dataclass
class _Group:
    release_key: str
    calendar_key: Optional[str]
    kind: str
    scheduled_at: Optional[int]
    rows: list = field(default_factory=list)


def _match_new(spec, events, period_start: str):
    """The latest-scheduled NEW-kind event expecting `period_start`."""
    best = None
    for ev in events:
        exp = cal.expected_period(spec, ev)
        if exp and exp.kind == "new" and exp.period_start == period_start:
            best = ev if best is None or ev.scheduled_at >= best.scheduled_at else best
    return best


def _current_event(spec, events, now: int):
    """The event whose window contains `now` (incl. the pre-window probe), if any."""
    key, freq = _spec_key(spec), str(_g(spec, "frequency") or "").upper()
    cand = None
    for ev in events:
        if cal.expected_period(spec, ev) is None or ev.is_hole:
            continue
        if ev.scheduled_at - ON_TIME_TOLERANCE_S <= now < cur.window_end(ev, key, freq):
            cand = ev if cand is None or ev.scheduled_at >= cand.scheduled_at else cand
    return cand


def _classify(store, spec, accepted, *, purpose: str, now: int, events, published_at, adapter: str,
              run_id: str, acq_id: Optional[int]) -> list[_Group]:
    sym = spec.symbol
    key = _spec_key(spec)
    if not accepted:
        return []
    stored = {r.period_start: r for r in store.latest_rows(sym, start=min(o.period_start for o in accepted))}
    newest_stored = store.period_bounds(sym)["newest"]
    groups: dict[str, _Group] = {}
    day = time.strftime("%Y-%m-%d", time.gmtime(now))

    def grp(rk, ck, kind, sched) -> _Group:
        if rk not in groups:
            groups[rk] = _Group(rk, ck, kind, sched)
        return groups[rk]

    def row(o, avail, method, pit):
        return (o.period_start, o.period_end, o.value, o.flag or "", int(avail), method, pit, acq_id, None)

    known_periods: list = []

    def rule_row(o):
        # backfill placement (backfill_timing.place): registry rule -> holiday/closure/era
        # bounds -> backcast PIT -> funding-lapse floor -> snap to the authoritative release
        # time of THIS period -> capped at first sighting, never before a known schedule
        if not known_periods:
            known_periods.extend(sorted({timeutil.as_date(p.period_end) for p in accepted} |
                                        {timeutil.as_date(r.period_end) for r in stored.values()}))
        pl = backfill_timing.place(spec, o.period_start, o.period_end, now=now, events=events,
                                   periods=known_periods)
        if pl is None:
            raise ValidationFailed(sym, ["schema: no backfill lag_rule; cannot place history"])
        return row(o, pl.available_at, pl.method, pl.pit_class)

    detected_key = f"{adapter}:{sym}:{day}"
    cur_ev = _current_event(spec, events, now) if purpose == "live" else None
    for o in accepted:
        prev = stored.get(o.period_start)
        is_new = prev is None
        if not is_new and validate._same(prev.value, o.value) and (prev.flag or "") == (o.flag or ""):
            continue
        per_row_pub = o.source_published_at if o.source_published_at is not None else published_at
        if purpose != "live":
            if is_new:
                grp(f"{GAPFILL_PREFIX}:{sym}:{run_id}", None, "backfill", None).rows.append(rule_row(o))
            else:
                grp(detected_key, None, "live", None).rows.append(
                    # a revision found by a history pull is placed at FIRST SIGHT, never before the vintage it
                    # supersedes: an as-of read at any earlier instant keeps seeing what it saw
                    row(o, max(now, int(prev.available_at)), M.DETECTED.value, PitClass.TRUE_VINTAGE.value))
            continue
        if is_new:
            ev = _match_new(spec, events, o.period_start)
            if newest_stored is None and (ev is None or ev is not cur_ev):
                # first-ever data for this series: history, not a live capture
                grp(f"{GAPFILL_PREFIX}:{sym}:{run_id}", None, "backfill", None).rows.append(rule_row(o))
                continue
            if newest_stored is not None and o.period_start < newest_stored and ev is None:
                grp(f"{GAPFILL_PREFIX}:{sym}:{run_id}", None, "backfill", None).rows.append(rule_row(o))
                continue
            if ev is not None:
                s = ev.scheduled_at
                if now > cur.window_end(ev, key, str(_g(spec, "frequency") or "")):
                    avail, method = max(now, s), M.DETECTED.value      # late beyond its window
                else:
                    avail, method = live_available_at(s, now, per_row_pub)
                grp(f"{ev.calendar_key}:{ev.period_label}", ev.calendar_key, "live", s).rows.append(
                    row(o, avail, method, PitClass.TRUE_VINTAGE.value))
            else:
                avail, method = live_available_at(None, now, per_row_pub)
                grp(detected_key, None, "live", None).rows.append(row(o, avail, method, PitClass.TRUE_VINTAGE.value))
        else:
            if cur_ev is not None:
                s = cur_ev.scheduled_at
                avail, method = live_available_at(s, now, per_row_pub)
                grp(f"{cur_ev.calendar_key}:{cur_ev.period_label}", cur_ev.calendar_key, "live", s).rows.append(
                    row(o, avail, method, PitClass.TRUE_VINTAGE.value))
            else:
                avail, method = live_available_at(None, now, per_row_pub)
                grp(detected_key, None, "live", None).rows.append(row(o, avail, method, PitClass.TRUE_VINTAGE.value))
    # a new-period release also carries the revisions published with it
    out = list(groups.values())
    return out


def _next_correction_key(store, release_key: str) -> str:
    n = store.conn.execute("SELECT COUNT(*) FROM release WHERE release_key LIKE ? ESCAPE '\\'",
                           (release_key.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "#c%",)
                           ).fetchone()[0]
    return f"{release_key}#c{int(n) + 1}"


def _write_group(store, sym: str, g: _Group, acq_id: Optional[int], now: int, res: SeriesResult) -> None:
    rid = store.upsert_release(g.release_key, g.calendar_key, g.kind, g.scheduled_at, acq_id)
    try:
        st = store.write_observations(sym, rid, g.rows, now=now)
        res.release_keys.append(g.release_key)
    except StoreConflict:
        ck = _next_correction_key(store, g.release_key)
        rows = [(ps, pe, v, f, max(now, a), M.DETECTED.value, pit, acq, inp)
                for (ps, pe, v, f, a, _m, pit, acq, inp) in g.rows]
        rid = store.upsert_release(ck, g.calendar_key, g.kind, g.scheduled_at, acq_id)
        st = store.write_observations(sym, rid, rows, now=now)
        res.release_keys.append(ck)
    res.inserted += st.inserted
    res.revised += st.revised


# ─────────────────────────────── derive + publish ────────────────────────────

def _registry_entries(entries):
    if entries is not None:
        return list(entries)
    from . import registry
    return registry.load_registry()


def downstream_derived(changed: Iterable[str], entries) -> list[dict]:
    """Enabled derived entries whose inputs (transitively) include a changed symbol,
    in dependency order."""
    derived = [e for e in entries if e.get("derivation") and e.get("status") == "enabled"]
    todo, out, seen = set(changed), [], set()
    progress = True
    while progress:
        progress = False
        for e in derived:
            if e["symbol"] in seen:
                continue
            if set(e["derivation"].get("inputs") or []) & todo:
                out.append(e)
                seen.add(e["symbol"])
                todo.add(e["symbol"])
                progress = True
    return out


def default_publisher() -> Optional[Callable]:
    try:
        from . import publish
    except ImportError:
        return None
    fn = getattr(publish, "publish_series", None)
    if fn is None:
        return None

    def _pub(store, symbol, now=None):
        return fn(store, symbol, now=now)
    return _pub


def publish_symbols(store, symbols: Iterable[str], now: int, publisher=None) -> list:
    """Publish + clear publish_pending_at on success. A failing publish stays pending."""
    publisher = default_publisher() if publisher is None else publisher
    done = []
    for sym in symbols:
        if publisher is None:
            break
        try:
            publisher(store, sym, now=now)
        except Exception as e:  # noqa: BLE001 -- publishing never fails an ingest
            log.warning("econ.ingest: publish %s failed: %s", sym, secrets.safe_exc(e))
            continue
        cur.update_series_ops(store, sym, now, publish_pending_at=None)
        done.append(sym)
    return done


def republish_pending(store, now: int, publisher=None) -> list:
    """Boot recovery: re-publish every series whose rows were written but whose
    publish was never confirmed (crash between write and publish). Idempotent."""
    cur.ensure_ops_schema(store)
    pend = [r[0] for r in store.conn.execute(
        "SELECT series_id FROM series_ops WHERE publish_pending_at IS NOT NULL ORDER BY series_id")]
    return publish_symbols(store, pend, now, publisher)


RECLASS_PREFIX = "reclass"

_LATEST_BACKFILL_SQL = (
    "SELECT series_id, period_start, period_end, value, flag, available_at, available_method, pit_class, acq_id,"
    " inputs FROM (SELECT o.*, r.kind, ROW_NUMBER() OVER (PARTITION BY o.series_id, o.period_start"
    " ORDER BY o.available_at DESC, o.release_id DESC) rn FROM observation o JOIN release r USING(release_id))"
    " WHERE rn = 1 AND kind = 'backfill'")


def reclassify_backfill(store, now: int, *, entries=None, publisher=None, publish: bool = True) -> dict:
    """Bring the PIT class of every stored BACKFILL row into line with `backfill_timing.pit_for` --
    append-only. {symbol: rows re-classed} (derived series included, by the rows derive appended).

    The class of a backfilled row is a fact about the REGISTRY's declaration (unrevised -> U) and the
    period (back-cast -> L), so when the rule that assigned it is corrected the stored rows must follow,
    and the store refuses UPDATE. So for each period whose CURRENT latest vintage is a backfill row of
    the wrong class, one new vintage is appended under the release 'reclass:<SYMBOL>:<now>' carrying
    the SAME value, flag, available_at, method and acquisition -- only `pit_class` differs. At the same
    available_at the higher release wins (`latest_rows`, `derive`), so every as-of read from then on sees
    the corrected class, and the old row stays as the record of what was stored before.

    Only BACKFILL rows are touched (a live capture is V by what it is, a derived row follows its inputs:
    the derived series downstream of a re-classed one are re-derived here, and `derive._reconcile`
    appends a class correction where only the class moved). Idempotent: a second run finds nothing.
    2026-11-30: the funding-lapse rule stopped forcing L (backfill_timing step 4), which re-classes NSA
    CPI Sep-2025..Feb-2026 (and the earlier lapse months) to U, and with them CPI YoY."""
    from . import backfill_timing
    ents = _registry_entries(entries)
    by = {e["symbol"]: e for e in ents if not e.get("derivation")}
    fixes: dict[str, list] = {}
    for (sid, ps, pe, value, flag, avail, method, pit, acq, inputs) in store.conn.execute(_LATEST_BACKFILL_SQL):
        e = by.get(sid)
        if e is None:
            continue                       # a series the registry no longer names: never guessed at
        want, _ = backfill_timing.pit_for(e, ps)
        if want != pit:
            fixes.setdefault(sid, []).append((ps, pe, value, flag or "", int(avail), method, want, acq, inputs))
    out: dict[str, int] = {}
    for sid in sorted(fixes):
        rows = sorted(fixes[sid])
        rid = store.upsert_release(f"{RECLASS_PREFIX}:{sid}:{int(now)}", None, "backfill", None, None)
        n = store.append_vintages(sid, [r + (rid,) for r in rows], now=now)
        cur.update_series_ops(store, sid, now, publish_pending_at=now)
        moved = sorted({r[6] for r in rows})
        log.info("econ.reclass: %s %d backfill row(s) re-classed to %s (%s..%s)", sid, n, ",".join(moved),
                 rows[0][0], rows[-1][0])
        out[sid] = n
    return _derive_and_publish(store, out, ents, now, "reclass", publisher, publish)


def _derive_and_publish(store, out: dict, ents, now: int, what: str, publisher, publish: bool) -> dict:
    """After a correction appended rows to `out`'s series: the derived series follow, then all of them are published."""
    if not out:
        return out
    for d in downstream_derived(list(out), ents):
        cur.update_series_ops(store, d["symbol"], now, publish_pending_at=now)
        try:
            n = _derive(store, d)
        except Exception as e:  # noqa: BLE001 -- a derivation bug never undoes the parent's correction
            log.warning("econ.%s: derive %s failed: %s", what, d["symbol"], secrets.safe_exc(e))
            continue
        if n:
            log.info("econ.%s: %s %d derived row(s) appended", what, d["symbol"], n)
        out[d["symbol"]] = n
    if publish:
        publish_symbols(store, list(out), now, publisher)
    return out


FIRST_SIGHTING_PREFIX = "firstseen"
#: distinct refused payloads read back per series and pass (a day's H.15 file is 4.3 MB)
MAX_REFUSED_PAYLOADS = 60
#: a late row no archived payload explains is looked at again at every boot, about 4 s a payload; not for ever
LATE_ROW_DAYS = 120

_LATE_ROWS_SQL = (
    "SELECT o.period_start, o.period_end, o.value, o.flag, o.available_at, o.pit_class, r.scheduled_at"
    " FROM observation o JOIN release r USING(release_id) WHERE o.series_id = ? AND r.kind = 'live'"
    " AND o.available_method = 'detected' AND r.scheduled_at IS NOT NULL AND o.available_at > r.scheduled_at + ?"
    " AND o.ingested_at >= ?"
    " AND o.available_at = (SELECT MIN(m.available_at) FROM observation m WHERE m.series_id = o.series_id"
    " AND m.period_start = o.period_start) ORDER BY o.period_start")
_REFUSED_SQL = (
    "SELECT v.at, a.acq_id, a.payload_sha256, a.archive_ref, a.source_published_at FROM validation_event v"
    " JOIN acquisition a USING(acq_id) WHERE v.series_id = ? AND v.severity IN ('reject', 'quarantine')"
    " AND a.outcome = 'rejected' AND a.archive_ref IS NOT NULL AND v.at >= ? AND v.at < ? ORDER BY v.at, v.id")


class _KeptPayload:
    """An HttpClient that answers every request with one archived payload: the adapter that read it then reads it again."""

    def __init__(self, content: bytes):
        self.content = content

    def get(self, url, params=None, headers=None, conditional_key=None, defer_validators=True):
        from .http import Response
        return Response(status=200, headers={}, content=self.content, url_redacted="archive")

    def post_json(self, url, body, params=None, headers=None, conditional_key=None):       # BLS
        return self.get(url)

    def post_form(self, url, data, params=None, headers=None, conditional_key=None):       # DOL
        return self.get(url)

    def commit_validators(self, conditional_key, resp) -> None:
        return None


def _archived(ref: Optional[str]) -> Optional[bytes]:
    """The bytes behind an `archive_payload` ref, or None (gone, or not a local ref)."""
    if not ref or not ref.startswith("local:"):
        return None
    root = os.path.realpath(os.environ.get("ECON_ARCHIVE_DIR") or "./econ_archive")
    path = os.path.realpath(os.path.join(root, ref[len("local:"):]))
    if os.path.commonpath([root, path]) != root or not os.path.isfile(path):
        return None
    with open(path, "rb") as f:
        return f.read()


def place_first_sightings(store, spec, adapter, now: int) -> int:
    """A period whose first stored vintage is LATE only because WE refused the payload that carried it gets a vintage at
    the refused payload's sighting, append-only. Rows appended.

    2026-12-24: the Fed's quarter point of 2026-12-10 was in our hands at its scheduled minute (12-11 09:00 ET) and
    quarantined, by a rule of ours, until 12-24. Accepted then, all ten days were 'detected' on 12-24, so every chart put
    the move two weeks late and an as-of read of 12-15 still answered the old rate. The refusal was ours; the figure was
    public. The refused payloads are archived (`archive_wanted`), so this is read, not assumed: the FIRST archived
    payload at or after the period's schedule that carries the period with the SAME value and flag is the sighting, and
    `live_available_at` places it as it would have placed that poll. A payload that is gone, does not parse, or carries
    another value proves nothing, and the row stays where it is.

    The late vintage stays as the latest one (same value), so nothing is overwritten; the period's FIRST availability,
    where a point is drawn, moves. Idempotent: a placed period has no refused payload before its first availability."""
    sym = spec.symbol
    late = store.conn.execute(_LATE_ROWS_SQL, (sym, ON_TIME_TOLERANCE_S, int(now) - LATE_ROW_DAYS * 86400)).fetchall()
    if not late:
        return 0
    refused, seen = [], set()
    for ev in store.conn.execute(_REFUSED_SQL, (sym, min(int(r[6]) for r in late), max(int(r[4]) for r in late))):
        if ev[2] not in seen:
            seen.add(ev[2])
            refused.append(tuple(ev))
    todo = {r[0]: tuple(r) for r in late}
    rows, unread = [], []
    for at, acq, _sha, ref, published in refused[:MAX_REFUSED_PAYLOADS]:
        open_ = {ps for ps, r in todo.items() if int(r[6]) <= int(at) < int(r[4])}
        body = _archived(ref) if open_ else None
        if not body:
            continue
        try:
            results = adapter.fetch([spec], mode="latest", http=_KeptPayload(body))
        except Exception as e:  # noqa: BLE001 -- a payload refused for its shape proves nothing
            unread.append(secrets.safe_exc(e))
            continue
        for o in (o for r in results or [] for o in r.observations if o.series_id == sym and o.period_start in open_):
            ps, pe, value, flag, avail, pit, sched = todo[o.period_start]
            if not validate._same(value, o.value) or (flag or "") != (o.flag or ""):
                continue
            pub = o.source_published_at if o.source_published_at is not None else published
            seen_at, method = live_available_at(int(sched), int(at), pub)
            if seen_at < int(avail):
                rows.append((ps, pe, value, flag or "", seen_at, method, pit, acq, None))
            todo.pop(o.period_start)
    if unread:
        log.info("econ.firstseen: %s: %d archived payload(s) do not parse (%s)", sym, len(unread), unread[-1])
    if not rows:
        return 0
    rid = store.upsert_release(f"{FIRST_SIGHTING_PREFIX}:{sym}:{int(now)}", None, "live", None, None)
    n = store.append_vintages(sym, [r + (rid,) for r in sorted(rows)], now=now)
    log.info("econ.firstseen: %s %d period(s) placed at the refused payload that first carried them (%s..%s)", sym, n,
             min(r[0] for r in rows), max(r[0] for r in rows))
    return n


def place_all_first_sightings(store, now: int, adapter_for: Callable, *, entries=None, publisher=None,
                              publish: bool = True) -> dict:
    """`place_first_sightings` for every enabled source series that ever refused an archived payload (the service's boot).
    {symbol: rows appended}, derived series included."""
    ents = _registry_entries(entries)
    ever = {r[0] for r in store.conn.execute(
        "SELECT DISTINCT v.series_id FROM validation_event v JOIN acquisition a USING(acq_id)"
        " WHERE v.severity IN ('reject', 'quarantine') AND a.archive_ref IS NOT NULL")}
    out: dict[str, int] = {}
    for e in ents:
        if e["symbol"] not in ever or e.get("derivation") or e.get("status") != "enabled":
            continue
        spec = SeriesSpec(e)
        try:
            n = place_first_sightings(store, spec, adapter_for(spec.adapter), now)
        except Exception as ex:  # noqa: BLE001 -- one series never keeps the others
            log.warning("econ.firstseen: %s failed: %s", e["symbol"], secrets.safe_exc(ex))
            continue
        if n:
            cur.update_series_ops(store, e["symbol"], now, publish_pending_at=now)
            out[e["symbol"]] = n
    return _derive_and_publish(store, out, ents, now, "firstseen", publisher, publish)


# ─────────────────────────────── the pipeline ────────────────────────────────

# A provider that says its quota is spent (BLS keyless: REQUEST_NOT_PROCESSED "daily threshold") is
# blocked for QUOTA_PROBE_S, capped at the adapter's `not_before`. Not "until the next ET midnight":
# observed 2026-09-29 00:11 ET, BLS v1 still refused after the ET day rolled over (4 queries in), so
# the provider's reset time is unknown; a 3 h probe costs at most ~8 refused queries a day.
QUOTA_PROBE_S = 3 * 3600


def _classify_error(e: BaseException) -> str:
    if isinstance(e, (MalformedPayload, ValidationFailed)):
        return "validation"
    if getattr(e, "reason", None) == "quota":
        return "quota"
    return "source"


def quota_block_until(e: BaseException, now: int) -> int:
    nb = getattr(e, "not_before", None)
    until = now + QUOTA_PROBE_S
    return min(int(nb), until) if isinstance(nb, (int, float)) and nb > now else until


def run_fetch(store, specs, mode: str, now: int, http, adapter, *, start: Optional[date] = None,
              end: Optional[date] = None, purpose: Optional[str] = None, run_id: Optional[str] = None,
              entries=None, publisher=None, publish: bool = True, lookup=None,
              events_for: Optional[Callable] = None) -> FetchOutcome:
    """One adapter call for `specs` + everything downstream. mode: 'latest'|'history'.
    purpose: 'live' (default for latest) | 'backfill' (default for history) | 'reconcile'."""
    now = int(now)
    cur.ensure_ops_schema(store)
    specs = [s for s in as_specs(specs) if not s.derivation]
    purpose = purpose or ("live" if mode == "latest" else "backfill")
    run_id = run_id or f"{purpose}-{now}"
    out = FetchOutcome(adapter=getattr(adapter, "name", "?"), mode=mode, now=now)
    if not specs:
        return out
    syms = [s.symbol for s in specs]
    for s in syms:
        out.series[s] = SeriesResult(s)
    call_acq = store.record_acquisition(out.adapter, f"call:{out.adapter}:{mode}:{','.join(sorted(syms))}"[:900],
                                        started_at=now)
    out.acq_ids.append(call_acq)
    dh = DeferringHttp(http) if http is not None else None
    try:
        results = adapter.fetch(specs, mode=mode, start=start, end=end, http=dh)
    except Exception as e:  # noqa: BLE001 -- every failure is recorded, redacted, and survivable
        msg = secrets.safe_exc(e)
        kind = _classify_error(e)
        store.finish_acquisition(call_acq, outcome="error", error=msg, finished_at=now)
        out.ok, out.error, out.error_kind = False, msg, kind
        for s in syms:
            out.series[s].status = "error"
            out.series[s].reasons = [msg]
            if kind == "validation":
                store.add_validation_event(s, "reject", [f"schema: provider payload refused ({type(e).__name__})"],
                                           acq_id=call_acq, at=now)
            cur.note_failure(store, s, now, kind, msg,
                             blocked_until=quota_block_until(e, now) if kind == "quota" else None)
        cur.update_provider_ops(store, out.adapter, now, consecutive_failures=int(
            cur.provider_ops(store, out.adapter).get("consecutive_failures") or 0) + 1,
            last_error=msg[:500], last_error_at=now,
            **({"backoff_until": quota_block_until(e, now)} if kind == "quota" else {}))
        if dh:
            dh.drop()
        _refresh_states(store, specs, now, entries, lookup, events_for)
        return out
    results = list(results or [])
    out.results = len(results)
    store.finish_acquisition(call_acq, outcome="ok", http_status=results[0].http_status if results else None,
                             finished_at=now)
    cur.update_provider_ops(store, out.adapter, now, consecutive_failures=0, last_success_at=now)

    by_sym = {s.symbol: s for s in specs}
    per_result_acq = []
    rejected_any = False
    held_any = False
    accepted_by_sym: dict[str, list] = {}
    pub_by_sym: dict[str, Optional[int]] = {}
    seen_sym: set = set()
    archive_todo: list = []
    acq_by_sym: dict[str, int] = {}
    # history coverage is judged over ALL of this call's payloads for a series (validate.check_partial)
    union_by_sym: dict[str, set] = {}
    if mode == "history":
        for r in results:
            if not r.not_modified:
                for o in r.observations:
                    union_by_sym.setdefault(o.series_id, set()).add(o.period_start)
    for r in results:
        acq = store.record_acquisition(out.adapter, secrets.redact(r.request_key)[:900], started_at=now)
        out.acq_ids.append(acq)
        covered = sorted({o.series_id for o in r.observations} & set(syms)) or (syms if r.not_modified else [])
        outcome = "not_modified" if r.not_modified else "ok"
        if r.not_modified:
            for s in covered:
                seen_sym.add(s)
                if out.series[s].status == "pending":
                    out.series[s].status = "not_modified"
        else:
            extra = {o.series_id for o in r.observations} - set(syms)
            targets = covered or []
            if extra:
                targets = sorted(set(targets) | set(syms))
            for s in targets:
                seen_sym.add(s)
                verdict = validate.assess_fetch(by_sym[s], r, store, now=now, mode=mode,
                                                start=start.isoformat() if start else None,
                                                end=end.isoformat() if end else None, requested_ids=syms,
                                                covered_periods=union_by_sym.get(s, set()) if mode == "history" else None)
                acc, reasons = verdict.accepted, verdict.reasons
                if not reasons:
                    # out-of-window revisions that LANDED (warn) and anomalous revisions HELD on their own
                    # (quarantine): recorded, but they never block the rest of the payload
                    for sev, why in verdict.events(by_sym[s]):
                        store.add_validation_event(s, sev, why, acq_id=acq, at=now)
                    if verdict.held:
                        # a held period must be re-offered by the next poll: never arm a conditional GET on it
                        held_any = True
                if reasons:
                    rejected_any = True
                    outcome = "rejected"
                    store.add_validation_event(s, validate.severity(reasons), reasons, acq_id=acq, at=now)
                    out.series[s].status = "rejected"
                    out.series[s].reasons = reasons
                    accepted_by_sym.pop(s, None)
                    continue
                if out.series[s].status == "rejected":
                    continue
                accepted_by_sym.setdefault(s, []).extend(acc)
                acq_by_sym.setdefault(s, acq)          # rows cite the result that CARRIED the series
                if r.source_published_at is not None:
                    pub_by_sym[s] = max(pub_by_sym.get(s) or 0, int(r.source_published_at))
        fin = dict(outcome=outcome, http_status=r.http_status, payload_sha256=r.payload_sha256,
                   payload_bytes=r.payload_bytes, source_published_at=r.source_published_at, finished_at=now)
        store.finish_acquisition(acq, **fin)
        archive_todo.append((acq, r, fin, outcome, set(covered) | ({o.series_id for o in r.observations} & set(syms))))
        per_result_acq.append(acq)

    if dh is not None:
        # a rejected payload OR a requested series the payload did not carry must
        # not arm a conditional GET: the next poll would be a 304 and never recover
        if rejected_any or held_any or (set(syms) - seen_sym):
            dh.drop()
        else:
            out.validators_committed = dh.commit()

    acq_default = per_result_acq[0] if per_result_acq else call_acq
    touched: list[str] = []
    for s in syms:
        res = out.series[s]
        spec = by_sym[s]
        if res.status == "rejected":
            cur.note_failure(store, s, now, "validation", "; ".join(res.reasons)[:500])
            continue
        if s not in seen_sym:
            res.status = "empty"
            cur.note_failure(store, s, now, "empty", "provider returned no observations for this series")
            continue
        acc = accepted_by_sym.get(s, [])
        acq_for_rows = acq_by_sym.get(s, acq_default)
        uniq = {}
        for o in acc:
            uniq[o.period_start] = o
        acc = [uniq[p] for p in sorted(uniq)]
        evs = (events_for(spec) if events_for else cal.load_events(store, _spec_key(spec), now)) \
            if _spec_key(spec) else []
        try:
            groups = _classify(store, spec, acc, purpose=purpose, now=now, events=evs,
                               published_at=pub_by_sym.get(s), adapter=out.adapter, run_id=run_id,
                               acq_id=acq_for_rows)
        except ValidationFailed as e:
            res.status, res.reasons = "rejected", list(e.reasons)
            store.add_validation_event(s, "reject", e.reasons, acq_id=acq_for_rows, at=now)
            cur.note_failure(store, s, now, "validation", "; ".join(e.reasons))
            continue
        if any(g.rows for g in groups):
            cur.update_series_ops(store, s, now, publish_pending_at=now)
            for g in groups:
                if g.rows:
                    _write_group(store, s, g, acq_for_rows, now, res)
        if res.inserted or res.revised:
            res.status = "written"
            touched.append(s)
            if purpose == "live":
                try:
                    place_first_sightings(store, spec, adapter, now)
                except Exception as e:  # noqa: BLE001 -- a placement never loses the rows just written
                    log.warning("econ.firstseen: %s failed: %s", s, secrets.safe_exc(e))
        elif res.status == "pending":
            res.status = "unchanged"
        cur.note_success(store, s, now, published_at=pub_by_sym.get(s))
        if purpose == "reconcile":
            cur.update_series_ops(store, s, now, last_reconcile_at=now)
        elif purpose == "backfill":
            cur.update_series_ops(store, s, now, last_backfill_at=now)

    _archive_results(out, archive_todo, purpose, store)
    ents = _registry_entries(entries)
    derived_specs = downstream_derived(touched, ents) if touched else []
    if purpose == "backfill":
        # A NEWLY ENABLED derived series whose parents were already stored (unchanged here)
        # has never been computed: derive it now. Idempotent -- derive writes only differences.
        have = {d["symbol"] for d in derived_specs}
        for d in downstream_derived([_g(sp, "symbol") for sp in specs], ents):
            if d["symbol"] not in have and store.period_bounds(d["symbol"])["count"] == 0:
                derived_specs.append(d); have.add(d["symbol"])
    for d in derived_specs:
        cur.update_series_ops(store, d["symbol"], now, publish_pending_at=now)
        try:
            n = _derive(store, d)
        except Exception as e:  # noqa: BLE001 -- a derivation bug never loses the parent write
            log.warning("econ.ingest: derive %s failed: %s", d["symbol"], secrets.safe_exc(e))
            continue
        out.derived[d["symbol"]] = n
    if publish:
        pend = touched + [d["symbol"] for d in derived_specs]
        out.published = publish_symbols(store, pend, now, publisher)
    _refresh_states(store, list(specs) + [SeriesSpec(d) for d in derived_specs], now, ents, lookup, events_for)
    return out


def archive_wanted(purpose: str, outcome: str, wrote: bool) -> bool:
    """Archive retention (PERFORMANCE.md 'Raw archive'): a raw payload is kept when it
    is evidence -- a history/backfill/reconcile pull, a payload that FAILED validation,
    or a live poll that WROTE at least one observation row. The many identical live
    polls of a release burst (each a full provider file) are not kept; their bytes are
    already in the archive under the same sha256 whenever they ever wrote a row."""
    return purpose != "live" or outcome == "rejected" or wrote


def _archive_results(out, todo, purpose: str, store) -> None:
    for acq, r, fin, outcome, syms in todo:
        wrote = any((out.series[s].inserted or out.series[s].revised) for s in syms if s in out.series)
        if not archive_wanted(purpose, outcome, wrote):
            continue
        ref = archive_payload(out.adapter, r.raw_payload, r.payload_sha256)
        if ref:
            store.finish_acquisition(acq, archive_ref=ref, **fin)


def _derive(store, entry) -> int:
    from . import derive
    return derive.derive_and_write(store, entry, calendar_key=(entry.get("release") or {}).get("calendar_key"))


def _refresh_states(store, specs, now, entries, lookup, events_for) -> None:
    for sp in specs:
        try:
            evs = events_for(sp) if events_for else None
            cur.refresh_state(store, sp, now, events=evs, lookup=lookup)
        except Exception as e:  # noqa: BLE001
            log.warning("econ.ingest: state refresh %s failed: %s", _g(sp, "symbol"), secrets.safe_exc(e))


def _http_total(http, host: Optional[str] = None) -> int:
    stats = getattr(http, "stats", None)
    if not callable(stats):
        return 0
    st_ = stats()
    if host:
        return sum((st_.get("by_host") or {}).get(host, {}).values())
    return int(st_.get("total") or 0)


def backfill_refusal(spec) -> Optional[str]:
    """Why a backfill must NOT ingest this entry (None = allowed). Only enabled,
    production-eligible series are ever written as production data: an
    unverified / disabled / excluded / RED / FRED entry is refused here even when
    named explicitly on the command line."""
    raw = spec.raw if hasattr(spec, "raw") else spec
    status = raw.get("status")
    if status != "enabled":
        return f"status {status or 'missing'} (only enabled series are ingested)"
    from .licensing import production_eligible
    ok, why = production_eligible(raw)
    return None if ok else why


def backfill(store, specs, start: Optional[date] = None, *, http, now: int, adapter_for=None,
             end: Optional[date] = None,
             run_id: Optional[str] = None, entries=None, publisher=None, publish: bool = True,
             lease_wait_s: float = 120, sleep: Callable[[float], None] = time.sleep,
             clock: Callable[[], float] = time.time) -> list[FetchOutcome]:
    """Full history for `specs` (derived specs are recomputed from their inputs).
    One 'backfill:<series>:<run_id>' release per series; re-running writes nothing new.
    Non-production entries are refused (see `backfill_refusal`); BLS requests are
    charged to `provider_quota` so a running service sees the day's true usage."""
    from .adapters import get_adapter
    adapter_for = adapter_for or get_adapter
    run_id = run_id or f"run{int(now)}"
    groups: dict[str, list] = {}
    for s in as_specs(specs):
        why = backfill_refusal(s)
        if why:
            log.warning("econ.backfill: refusing %s: %s", s.symbol, why)
            continue
        if s.derivation:
            continue
        groups.setdefault(s.adapter, []).append(s)
    outs = []
    from .scheduler import default_owner
    owner = f"backfill:{default_owner()}"
    for name, group in sorted(groups.items()):
        # a provider that refused for quota (or is backing off) is not asked again by a backfill
        bo = cur.provider_ops(store, name).get("backoff_until")
        if bo and int(bo) > clock():
            outs.append(FetchOutcome(adapter=name, mode="history", now=now, ok=False, error_kind="backoff",
                                     error=f"provider {name} backing off until {int(bo)}; not sent"))
            continue
        # the same lease the service's scheduler takes, so a backfill never races a live job
        lease = f"ingest:{name}"
        deadline = clock() + lease_wait_s
        while not store.acquire_lease(lease, owner, 1800, now=int(clock())):
            if clock() >= deadline:
                break
            sleep(2)
        if store.lease_holder(lease, now=int(clock())) != owner:
            outs.append(FetchOutcome(adapter=name, mode="history", now=now, ok=False, error_kind="lease",
                                     error=f"lease {lease} held by another process; not sent"))
            continue
        host = "api.bls.gov" if name == "bls" else None
        t0, n0, b0 = time.perf_counter(), _http_total(http), _http_total(http, host)
        try:
            o = run_fetch(store, group, "history", now, http, adapter_for(name), start=start, end=end,
                          purpose="backfill", run_id=run_id, entries=entries, publisher=publisher,
                          publish=publish)
        finally:
            store.release_lease(lease, owner)
        o.elapsed_s = round(time.perf_counter() - t0, 3)
        o.requests = _http_total(http) - n0
        if host and http is not None:
            used = _http_total(http, host) - b0
            if used:
                from .scheduler import quota_add
                quota_add(store, name, now, used)
        outs.append(o)
    return outs
