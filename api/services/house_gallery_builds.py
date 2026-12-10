"""⭐⭐ VERIFIED HOUSE GALLERY BUILDS (2026-12-10, house gallery rounds 1-3).

A member who opens a house gallery entry ("Open in Create Indicator" on the library page) and sends its prompt as
placed gets a KNOWN-GOOD build, not a fresh model sample. Each press used to be a new roll: the same approved entry
graded 88 and then 15 (atr-trailing-stop), or 86, then 0, then 85 (pocket-pivot-marker), across runs on one sha.

`api/data/house_gallery_builds.json` keeps, per entry, the door's own answer to the entry's exact prompt that passed
the blind grade on a pinned sha (the sha is stored beside it). `answer` serves it, instantly and at no model cost, when
ALL of these hold:

  * the request names the entry by id (`gallery_id`, sent by the library's opener, never inferred from the text);
  * the entry is APPROVED (`house_gallery.approved_entries`: the owner rule; an unapproved build is never served);
  * the message is the entry's prompt exactly as placed (an edited ask is the member's own: built live);
  * the conversation is fresh (no working definition, no carried script);
  * the browser runs the build's lane (a script answer only for a browser that accepts scripts / JavaScript);
  * the build still passes the door's own self-verify on the CURRENT engine (`door_self_verify`), run on the build's
    own pinned chart (`chart`, the chart it was graded on) so the check is about the build, not the member's symbol:
    a finding NOT in the build's recorded baseline (`self_verify_baseline`, the codes that run found when the build
    was stored; a short-window judgment such as a rare signal not firing in a year is recorded, not a regression)
    means the stored build no longer holds: the door builds live and logs it. A check that cannot run here (no bars,
    no engine bundle) says nothing, and the graded build is served.

The answer is the ordinary door answer (same keys, same envelope / script), so every follow-up edits it as usual.
NEVER RAISES: any trouble means "build live" (None).
"""
from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any, Dict, Mapping, Optional

_log = logging.getLogger(__name__)

BUILDS_PATH = Path(__file__).resolve().parents[1] / "data" / "house_gallery_builds.json"
LANES = ("formula", "pine", "js")
#: what a served answer says it is (the client treats any `answered_by` it does not know as an ordinary answer)
ANSWERED_BY = "gallery"


def load(path: Optional[Path] = None) -> Dict[str, Dict[str, Any]]:
    """``{entry id: build}``. Raises on a missing or unreadable file (the rail reads it this way)."""
    with open(path or BUILDS_PATH, encoding="utf-8") as fh:
        doc = json.load(fh)
    builds = doc.get("builds") if isinstance(doc, dict) else None
    if not isinstance(builds, dict):
        raise ValueError("house_gallery_builds.json: `builds` must be an object")
    return builds


def _fresh(view: Any, script: Any) -> bool:
    if script:
        return False
    if not isinstance(view, Mapping):
        return True
    return view.get("definition") is None and not view.get("revision")


def _lane_open(lane: str, accepts: Any, admin: Any) -> bool:
    if lane == "formula":
        return True
    if lane == "js":
        from api.services import script_js_conversation as sjs
        return sjs.accepts_js(accepts)
    from api.services import script_conversation as sc
    return sc.lane_open(accepts, admin)


def verdict_of(build: Mapping[str, Any], chart: Any):
    """The door's own self-verify of a stored build on ``chart`` (``door_self_verify.Verdict``)."""
    from api.services import door_self_verify as dsv
    ans = build.get("answer") or {}
    message = build.get("prompt")
    lane = build.get("lane")
    if lane == "formula":
        return dsv.verify_formula(ans.get("envelope"), message, chart)
    script = ans.get("script") or {}
    if lane == "pine":
        return dsv.verify_pine(script.get("pine"), message, chart)
    return dsv.verify_js(script.get("source"), message, chart)


def regressions(build: Mapping[str, Any], verdict: Any) -> list:
    """The self-verify findings of ``verdict`` the build's recorded baseline does not hold (code: sentence). Empty when
    the check did not run, or found only what it found when the build was stored."""
    if not getattr(verdict, "ran", False):
        return []
    base = set(build.get("self_verify_baseline") or ())
    return [f"{f.code}: {f.sentence}" for f in verdict.findings if f.code not in base]


def answer(gallery_id: Any, message: Any, *, view: Any = None, script: Any = None, chart: Any = None,  # noqa: ARG001
           accepts: Any = None, admin: Any = False, path: Optional[Path] = None,
           gallery_path: Optional[Path] = None) -> Optional[Dict[str, Any]]:
    """The verified build's door answer for this request, or None (build live). NEVER RAISES."""
    try:
        if not isinstance(gallery_id, str) or not gallery_id or not isinstance(message, str):
            return None
        from api.services import house_gallery
        entry = next((e for e in house_gallery.approved_entries(gallery_path) if e.get("id") == gallery_id), None)
        if entry is None:
            return None                                     # the owner rule: approved entries only
        build = load(path).get(gallery_id)
        if not isinstance(build, dict) or build.get("lane") not in LANES:
            return None
        if message.strip() != str(entry.get("prompt", "")).strip() or build.get("prompt") != entry.get("prompt"):
            return None                                     # an edited ask, or a build for an older prompt
        if not _fresh(view, script) or not _lane_open(build["lane"], accepts, admin):
            return None
        new = regressions(build, verdict_of(build, build.get("chart")))
        if new:
            _log.warning("[house-gallery] %s: the verified build (sha %s) fails self-verify on this engine; building "
                         "live: %s", gallery_id, str(build.get("sha"))[:12], "; ".join(new)[:400])
            return None
        out = dict(build.get("answer") or {})
        if out.get("ok") is not True:
            return None
        out.update({"answered_by": ANSWERED_BY, "cost_usd": 0.0, "attempts": 0,
                    "gallery_build": {"id": gallery_id, "sha": build.get("sha")}})
        return out
    except Exception:                                       # noqa: BLE001 -- a gallery hit never breaks a turn
        _log.exception("[house-gallery] verified build for %r failed; building live", gallery_id)
        return None
