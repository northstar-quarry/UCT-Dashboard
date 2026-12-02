"""Retire tickers from the rebuilt-history manifest WITHOUT the local lake (2026-12-01).

`daily_publish.py` builds a manifest from the local history lake (`--root`), which lives on a drive the owner rule
keeps off limits. Retiring needs none of it: the new manifest is the published one with the named tickers moved from
`symbols` to `retired`, at version live+1. Nothing else changes:
  * every kept ticker keeps its rev (its file stays at v<rev>, its served history_rev does not move);
  * each retired ticker's rev becomes the new version, so its epoch RISES (rev x 1e7, above any active term) and a
    browser holding the rebuilt copy replaces it with the stored series (`bars_rebuild.history_epoch`);
  * earlier retired tickers stay retired with their revs; `end`, `stage` and the other keys are carried as they are.
Only `daily-rebuild/manifest.json` is written (series files are untouched; a pod's sync drops the retired files).

  python -m tools.history_lake.daily_retire --retire IP,DHR,KMB,ADP,MMM,GE --dry     # prints the plan, writes nothing
  python -m tools.history_lake.daily_retire --retire IP,DHR,KMB,ADP,MMM,GE --expect-version 4
Credentials: the pod's DATA_SYNC_* (api.services.data_sync) or the same names in the environment.
Rails: tests/test_daily_retire.py.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

_HERE = Path(__file__).resolve()
if len(_HERE.parents) > 2:                      # the repo root, when run from the repo (not from a copy in /tmp)
    sys.path.insert(0, str(_HERE.parents[2]))

PREFIX = "daily-rebuild/"
MANIFEST_KEY = PREFIX + "manifest.json"


def plan_retire(prev: dict, retire, version: int | None = None) -> dict:
    """The manifest after retiring `retire` from `prev` (pure). Refuses (SystemExit) a name `prev` does not serve, an
    empty list, or a version that does not rise."""
    if not prev:
        raise SystemExit("refused: there is no published manifest to retire from")
    pv = int(prev.get("version") or 0)
    v = pv + 1 if version is None else int(version)
    if v <= pv:
        raise SystemExit(f"refused: version {v} is not above the published v{pv} (versions only rise)")
    want = sorted({str(s).strip().upper() for s in retire if str(s).strip()})
    if not want:
        raise SystemExit("refused: nothing named to retire")
    syms = [str(s).upper() for s in (prev.get("symbols") or ())]
    unknown = [s for s in want if s not in syms]
    if unknown:
        raise SystemExit(f"refused: {unknown} are not served by v{pv}")
    p_revs = {str(k).upper(): int(x) for k, x in (prev.get("revs") or {}).items()}
    p_ret = [str(s).upper() for s in (prev.get("retired") or ())]
    kept = [s for s in syms if s not in want]
    revs = {s: int(p_revs.get(s) or pv) for s in kept}
    revs.update({s: int(p_revs.get(s) or pv) for s in p_ret})
    revs.update({s: v for s in want})
    out = {k: x for k, x in prev.items() if k not in ("version", "built_at", "symbols", "retired", "revs", "hashes")}
    out.update(version=v, built_at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), symbols=kept,
               retired=sorted(set(p_ret) | set(want)), revs=revs)
    if "hashes" in prev:
        out["hashes"] = {k: x for k, x in (prev.get("hashes") or {}).items() if str(k).upper() not in want}
    return out


def read_manifest(client, bucket):
    """The published manifest, or None when there is none. ⛔ ONLY a missing key reads as "none"; any other error
    raises (daily_publish.read_manifest's rule, restated here because that module imports the history-lake pack
    chain, which needs `brotli`, absent from every service image: 2026-12-01 this tool failed on all three pods)."""
    try:
        return json.loads(client.get_object(Bucket=bucket, Key=MANIFEST_KEY)["Body"].read())
    except Exception as e:  # noqa: BLE001
        if "NoSuchKey" in type(e).__name__ or "NoSuchKey" in str(e) or "404" in str(e) or "Not Found" in str(e):
            return None
        raise


def _client():
    """(client, bucket): the pod's own data_sync client, else a plain boto3 client from the same DATA_SYNC_* names.
    ⛔ Never through tools.history_lake.publish (it imports the pack chain and `brotli`)."""
    try:
        from api.services import data_sync
        c, b = data_sync._client(), data_sync._bucket()
        if c is not None and b:
            return c, b
    except Exception:  # noqa: BLE001
        pass
    import os
    import boto3
    env = os.environ
    return boto3.client("s3", endpoint_url=env["DATA_SYNC_ENDPOINT_URL"], aws_access_key_id=env["DATA_SYNC_ACCESS_KEY"],
                        aws_secret_access_key=env["DATA_SYNC_SECRET_KEY"],
                        region_name=env.get("DATA_SYNC_REGION") or "auto"), env["DATA_SYNC_BUCKET"]


def main(argv=None, client=None, bucket=None) -> dict:
    ap = argparse.ArgumentParser()
    ap.add_argument("--retire", required=True, help="the tickers to retire (comma list), exactly")
    ap.add_argument("--expect-version", type=int, default=None, help="refuse unless the new version is this")
    ap.add_argument("--dry", action="store_true", help="print the plan; write nothing")
    a = ap.parse_args(argv)
    if client is None:
        client, bucket = _client()
    prev = read_manifest(client, bucket)
    new = plan_retire(prev, a.retire.split(","))
    if a.expect_version is not None and new["version"] != a.expect_version:
        raise SystemExit(f"refused: the new version would be v{new['version']}, not v{a.expect_version}")
    report = {"from": int(prev.get("version") or 0), "to": new["version"], "retiring": sorted(set(new["retired"]) - set(
        str(s).upper() for s in (prev.get("retired") or ()))), "serving": len(new["symbols"]),
        "retired_total": len(new["retired"]), "end": new.get("end"), "dry": a.dry}
    print("plan", json.dumps(report), flush=True)
    if a.dry:
        return report
    client.put_object(Bucket=bucket, Key=MANIFEST_KEY, Body=json.dumps(new).encode("utf-8"),
                      ContentType="application/json", CacheControl="no-store")
    print("manifest written", json.dumps(report), flush=True)
    return report


if __name__ == "__main__":
    main()
