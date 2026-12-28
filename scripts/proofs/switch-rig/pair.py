"""ONE PAIR of a cloud A/B (one GitHub job): the base build and the candidate build timed AT THE SAME TIME on this
runner, then both sessions signed out, both browser profiles removed, and a checked copy of the rows exported.

    python scripts/proofs/switch-rig/pair.py --pair N --base-dist DIR --cand-dist DIR --raw DIR --out DIR
        [--minutes 12] [--seed N] [--device slow|normal] [--aa] [--mix core|all] [--chrome-version X.Y.Z.W] [--run-id ID]
    python scripts/proofs/switch-rig/pair.py --signout-leftovers --raw DIR     (the workflow's `if: always()` step)

Both sides run sweep.mjs with the same seed (the same tickers), each in its own new browser profile under --raw, each
on its own DevTools port. WHICH SIDE IS FIRST ALTERNATES BY PAIR: in an odd pair the base build takes slot 1 (and
the first bench account), in an even pair the candidate does, so a difference between the two slots or the two
accounts cancels over an even number of pairs (the owner PC's pairs-conc.sh rule).

ACCOUNTS. BENCH_EMAIL / BENCH_PASSWORD and, when set, BENCH_EMAIL_2 / BENCH_PASSWORD_2: slot 1 signs in as the first,
slot 2 as the second (one account: both sides share it, which --isolate browser allows). Each sweep is handed ONLY its
own account's login; this script never prints, writes or passes on the command line any of them.

THE END OF EVERY RUN, whatever happened (a `finally`): a sweep that did not confirm its own sign-out has its session
signed out from its profile (signout.mjs), then BOTH profiles are deleted and proved gone. The raw folders are never
uploaded: export_rows.py copies an allowlist of text files into --out/pair-<N>/<side>/, scrubbed and then checked,
and that folder (with pair.json, written here) is the artifact.

Exit: 0 both sides exported rows and signed out; 1 a side has no rows or ended wrongly; 3 a credential shape survived
the scrub (that file is not exported) or a session could not be signed out.
Standard library only.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import signal
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import export_rows  # noqa: E402

# the device packs a returning member's browser holds, less xD: a NEW device takes these at once when their timeframe is
# on screen (sweep.mjs seedBoard), while xD (the daily bars of the symbols outside the cap universe, which a --popular
# sweep never opens) always waits the app's random 0-10 minute start
PACKS = "1,5,15,30,60,D,W,M,x1,x5,x15,x30,x60"
MAIN_WAIT_MIN = 15
# slow = the PC rig's low-end tier (3x CPU throttle, deviceMemory 4, 4 cores), with the throttle CHOSEN per runner so its
# timed loop takes ~470 ms as on the PC (sweep.mjs --cpu-target-ms: the runners are not one CPU). slow-soft = the same
# without Chrome's software GL (a measurement of the rig's own CPU cost). normal = the runner as it is.
SLOW = ["--cpu-target-ms", "470", "--device-memory", "4", "--cores", "4"]
TIERS = {"slow": SLOW, "slow-soft": [*SLOW, "--chrome-flag=--disable-gpu"], "normal": []}
# THE TRIGGER MIX (2026-12-24). core = /charts alone: clicks, arrows, typed tickers and timeframe presses (every A/B before this
# date). all = the PC rig's range board too: range presets and a date typed into the go-to-date box, each followed by the way
# back to the present. (2026-12-25) TIME-BOXED, not counted by tickers: rounds of 600 s of the clock, the range board the first
# 360 s of each and /charts the 240 s after, from ONE epoch both sides take when both are ready (sweep.mjs --timebox, --sync:
# lib meetPeers), so the two sides are on the same board at the same moment. Counted by tickers (range=16,charts=100) the
# first mix=all A/A gave each side's range board a different time (and its /charts stages never loaded: sweep.mjs loadBoard). The share is sized from that A/A's own rows (a range-board
# ticker ~10 s: one date jump and two range presses; a /charts switch ~2.4 s): a 20-minute slow side makes ~27 date jumps
# (24 at least), ~105 range presses, and >= 23 of each of typed, click and arrow (verdict.py's MIN_PER_TRIGGER 15); a normal
# side ~33 dates, >= 31 of each. plan_ab.py asks 20 minutes or more of a mix-all run (18 left arrow at 14 a side on slow).
# The range board's rows carry `board: range` (its clicks and tf presses are never timed with the core's). A mix-all A/B needs
# 8 pairs (plan_ab.py) and reads only a mix-all A/A's noise (noise.json `device.<device>/all`; verdict.py's self-check holds
# these two tables to its own).
MIXES = {"core": ["--surfaces", "charts"], "all": ["--surfaces", "range,charts", "--timebox", "600", "--box-share", "range=0.6"]}
#: the triggers each mix asks verdict.py to grade beyond typed / click / arrow (recorded in pair.json)
MIX_TRIGGERS = {"core": ["tf"], "all": ["tf", "date", "range"]}
#: THE RIG DESIGN of each mix (recorded in pair.json `design`; verdict.py keeps noise per design and never reads one design's A/A
#: for another's A/B). all 3 (2026-12-26): the date jumps of the two sides are taken in TURNS through --sync (lib.mjs dateTurn),
#: each side's page SETTLED (no long frame, no bars request, for 1 s; at most 8 s) before it hands over, and each row stamped
#: quiet AFTER the jump only when no jump of the other side overlapped it. Design 1 timed them side by side: the mix=all A/A of
#: 2026-12-25 had slot 2 faster on every pair's date p50 (-40 ms normal, -55 slow; slow p90 -545), the other browser's CPU (the
#: other side's own date jump), not production warmed by one side for the other (lib.mjs THE QUIET DATE TURN). Design 2 was the
#: turns with no settle and a stamp predicted before the jump (its A/A stays readable). Design 3 locksteps the whole range
#: board, so every range-board trigger's contention differs from design 1, not only date's. The turns and settles cost each side
#: a share of its range-board steps; expect ~20-25 date jumps a 20-minute side (verdict.py MIN_EXTRA 8, counted on quiet rows).
#: Design 4 (2026-12-26): both sides drive ONE ticker / date sequence, the range plan drawn from the seed before anything is timed
#: (lib.mjs THE RANGE PLAN); design 3's two slots clicked different tickers (each account's list as shown, each side's own queue).
#: Design 5 (2026-12-26, review R5): the plan is drawn from the rig's own range-universe.json by (seed, pair) alone, a miss skips
#: its step; and BOTH MIXES start both sides from ONE synthetic member snapshot (member-snapshot.json, answered in the browser as
#: the account's preferences: a saved layout, groups, a drawings doc), so core is design 2: its sides no longer start from the two
#: bench accounts' own boards. Design 6 (2026-12-26, all only: it needs --sync): THE TYPED GAP, a ticker the peer typed first is
#: typed 8 s after the peer's stamp at the soonest (design 5's second typist found the server warm for it: lib.mjs DESIGN 6), and
#: the /charts stage takes its tickers by its window's length, so two sides that both run a stage take the same tickers. Each design
#: reads only its own A/A noise (`<device>/core@2`, `<device>/all@7`). Design 7 (2026-12-27, all only): a range press's first paint is
#: the move of its view, never the store's rows arriving under the old one (page-probe viewThere, lib.mjs viewSteps): the range rows'
#: times and the all mix's staged counts are not design 6's (core takes no range press: it stays design 2).
MIX_DESIGN = {"core": 2, "all": 7}
SIDES = ("base", "cand")


def accounts() -> list[tuple[str, str]]:
    out = []
    for sfx in ("", "_2"):
        e, p = os.environ.get("BENCH_EMAIL" + sfx), os.environ.get("BENCH_PASSWORD" + sfx)
        if e and p:
            out.append((e, p))
    return out


def clean_env() -> dict:
    """This process's environment without ANY login: a sweep is then given its own account's and no other."""
    return {k: v for k, v in os.environ.items() if not export_rows.CRED_ENV.match(k)}


def ended_as(stop_why) -> str:
    s = str(stop_why or "")
    if "minute limit" in s:
        return "limit"
    if s.startswith("the tickers are done") or s.startswith("every ticker"):
        return "tickers"
    for mark, name in (("STOP file", "stop-file"), ("SIG", "signal"), ("browser is gone", "browser-gone"), ("page crashed", "page-crashed"), ("error", "error")):
        if mark in s:
            return name
    return "unknown"


def sign_out_leftover(profile: str, port: int, chrome_version: str) -> str:
    """The session a dead sweep left in `profile`, signed out through the page (no cookie is read here). Returns a status word."""
    if not os.path.isdir(profile):
        return "no-profile"
    cmd = ["node", os.path.join(HERE, "signout.mjs"), "--profile", profile, "--port", str(port)]
    if chrome_version:
        cmd += ["--chrome-version", chrome_version]
    try:
        r = subprocess.run(cmd, env=clean_env(), capture_output=True, text=True, timeout=180)
    except (OSError, subprocess.TimeoutExpired) as e:
        return f"failed ({type(e).__name__})"
    for line in (r.stdout or "").splitlines():
        if line.startswith("leftover session:"):
            return line.split(":", 1)[1].strip()[:80]
    return f"failed (exit {r.returncode})"


def remove(path: str) -> bool:
    for _ in range(8):
        shutil.rmtree(path, ignore_errors=True)
        if not os.path.exists(path):
            return True
        time.sleep(1.5)
    return not os.path.exists(path)


def leftovers(raw: str, chrome_version: str) -> int:
    """Every profile still under `raw` (a pair that was killed): signed out, then deleted. 0 when none is left."""
    bad = 0
    names = sorted(n for n in (os.listdir(raw) if os.path.isdir(raw) else []) if n.startswith("prof-"))
    for i, n in enumerate(names):
        p = os.path.join(raw, n)
        st = sign_out_leftover(p, 9360 + i, chrome_version)
        gone = remove(p)
        print(f"leftover profile {n}: session {st}; profile {'removed' if gone else 'STILL ON DISK'}")
        if not gone or st.startswith("failed"):
            bad += 1
    if not names:
        print("no leftover profile: every sweep closed its own browser")
    return bad


def tail_of(path: str, n: int = 25) -> list[str]:
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            lines = [x.rstrip("\n") for x in f]
    except OSError:
        return []
    keep = [x for x in lines if any(m in x for m in ("required packs", "main packs", "isolation:", "build:", "CPU throttle", "device store", "SURFACE", "run stopped", "HARD STOP", "RIG ERROR", "up:"))][:20]
    return keep + ["   ..."] + lines[-n:]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--pair", type=int)
    ap.add_argument("--base-dist")
    ap.add_argument("--cand-dist")
    ap.add_argument("--raw", required=True)
    ap.add_argument("--out")
    ap.add_argument("--minutes", type=int, default=12)
    ap.add_argument("--seed", type=int, default=1797480000)
    ap.add_argument("--device", choices=sorted(TIERS), default="slow")
    ap.add_argument("--aa", action="store_true")
    # (round 7) a SMOKE (rig-ab.yml `smoke`): recorded in pair.json, so verdict.py never grades it nor keeps its noise
    ap.add_argument("--smoke", action="store_true")
    ap.add_argument("--mix", choices=sorted(MIXES), default="core")
    ap.add_argument("--chrome-version", default="")
    ap.add_argument("--run-id", default="local")
    ap.add_argument("--signout-leftovers", action="store_true")
    a = ap.parse_args()
    if a.signout_leftovers:
        return 3 if leftovers(a.raw, a.chrome_version) else 0
    if a.pair is None or not a.base_dist or not a.cand_dist or not a.out:
        ap.error("--pair, --base-dist, --cand-dist and --out are required")
    if not 1 <= a.minutes <= 60:
        ap.error("--minutes 1-60")
    accts = accounts()
    if not accts:
        print("::error::BENCH_EMAIL / BENCH_PASSWORD are not set (repository secrets)")
        return 1
    os.makedirs(a.raw, exist_ok=True)
    pair_out = os.path.join(a.out, f"pair-{a.pair}")
    os.makedirs(pair_out, exist_ok=False)
    base_slot = 1 if a.pair % 2 else 2
    slots = {"base": base_slot, "cand": 3 - base_slot}
    dists = {"base": a.base_dist, "cand": a.cand_dist}
    run_tag = "".join(c for c in str(a.run_id) if c.isalnum() or c in "-_")[:24] or "local"
    procs, logs, profiles = {}, {}, {}
    # (a time-boxed mix) where the two sides meet before the box starts: a new folder each pair
    sync = os.path.join(a.raw, "sync")
    shutil.rmtree(sync, ignore_errors=True)
    os.makedirs(sync)
    boxed = "--timebox" in MIXES[a.mix]
    t0 = time.time()
    record = {"pair": a.pair, "aa": bool(a.aa), "device": a.device, "minutes": a.minutes, "seed": a.seed, "slots": slots,
              "mix": a.mix, "triggers": MIX_TRIGGERS[a.mix], "design": MIX_DESIGN[a.mix], "smoke": bool(a.smoke),
              "accounts": len(accts), "account": {s: (slots[s] - 1) % len(accts) + 1 for s in SIDES}, "sides": {},
              "runner": {"name": "github" if os.environ.get("GITHUB_ACTIONS") else "local", "cores": os.cpu_count()}}
    code = 0
    try:
        for side in sorted(SIDES, key=lambda s: slots[s]):
            email, password = accts[(slots[side] - 1) % len(accts)]
            env = clean_env()
            env.update({"BENCH_EMAIL": email, "BENCH_PASSWORD": password, "CLICK_REST_MS": "200", "RIG_SLOT": str(slots[side])})
            profiles[side] = os.path.join(a.raw, f"prof-{side}")
            cmd = ["node", os.path.join(HERE, "sweep.mjs"), "--full", "--popular", *MIXES[a.mix], "--minutes", str(a.minutes), "--seed", str(a.seed),
                   "--out", os.path.join(a.raw, side), "--dist", dists[side], "--slot", str(slots[side]), "--pair", str(a.pair), "--tag", f"r{run_tag}-p{a.pair}-{side}",
                   "--profile", profiles[side], "--require-packs", PACKS, "--main-wait", str(MAIN_WAIT_MIN), *TIERS[a.device]]
            if boxed:
                cmd += ["--sync", sync]
            if a.chrome_version:
                cmd += ["--chrome-version", a.chrome_version]
            logs[side] = open(os.path.join(a.raw, f"{side}.stdout.log"), "w", encoding="utf-8")
            procs[side] = subprocess.Popen(cmd, env=env, stdout=logs[side], stderr=subprocess.STDOUT, start_new_session=(os.name != "nt"))
            print(f"pair {a.pair}: {side} started in slot {slots[side]} (account {record['account'][side]} of {len(accts)})", flush=True)
        # the sweep's own clock ends it (--minutes, plus the wait for its packs); this is only the backstop
        deadline = t0 + (a.minutes + MAIN_WAIT_MIN + 12) * 60
        while any(p.poll() is None for p in procs.values()) and time.time() < deadline:
            time.sleep(5)
        for side, p in procs.items():
            if p.poll() is None:
                print(f"pair {a.pair}: {side} is past the backstop: asked to stop", flush=True)
                p.send_signal(signal.SIGTERM)
        end = time.time() + 120
        while any(p.poll() is None for p in procs.values()) and time.time() < end:
            time.sleep(2)
    finally:
        for side, p in procs.items():
            if p.poll() is None:
                p.kill()
                p.wait(timeout=30)
        for f in logs.values():
            f.close()
        # every session signed out, every profile gone: first what each sweep says of itself, then the leftovers
        for side in SIDES:
            if side not in procs:
                continue
            said = ""
            try:
                with open(os.path.join(a.raw, f"{side}.stdout.log"), encoding="utf-8", errors="replace") as f:
                    said = f.read()
            except OSError:
                pass
            signed_in = "sign-in status 200" in said
            signed_out = "sign-out status 200" in said
            how = "by the sweep" if signed_out else "never signed in" if not signed_in else ""
            if signed_in and not signed_out:
                st = sign_out_leftover(profiles[side], 9350 + slots[side], a.chrome_version)
                how = f"from its profile afterwards ({st})"
                signed_out = "-> logout 200" in st or st.startswith("me 401")
            gone = remove(profiles[side])
            record["sides"][side] = {"exit": procs[side].returncode, "signedIn": signed_in, "signedOut": bool(signed_out or not signed_in), "signOut": how, "profileRemoved": gone}
            if (signed_in and not signed_out) or not gone:
                code = 3
                print(f"::error::pair {a.pair} {side}: session signed out: {signed_out}; profile removed: {gone}")
    # ── the export: the allowlist, scrubbed, checked
    for side in SIDES:
        rec = record["sides"].setdefault(side, {})
        raw_side = os.path.join(a.raw, side)
        if not os.path.isdir(raw_side):
            rec.update({"rows": 0, "ended": "never-started"})
            code = code or 1
            continue
        wrote, refused = export_rows.export(raw_side, os.path.join(pair_out, side))
        for r in refused:
            print(f"::error::pair {a.pair} {side}: {r}")
        if refused:
            code = 3
        meta = {}
        try:
            with open(os.path.join(pair_out, side, "rig-meta.json"), encoding="utf-8") as f:
                meta = json.load(f)
        except (OSError, ValueError):
            meta = {}
        rec.update({"rows": wrote.get("results.jsonl", 0), "exported": sorted(wrote), "refused": len(refused), "ended": ended_as(meta.get("stopWhy")) if meta else "no-record",
                    "meta": {k: meta.get(k) for k in ("chrome", "runner", "tier", "packsWaitSec", "mainWaitSec", "calib", "rows", "isolation", "served", "load", "seed", "minutes", "box", "turns", "rangePlan", "bootCheck", "packsMissing", "packReopens", "packStall", "stopWhy")}})
        if not rec["rows"] or rec["ended"] not in ("limit", "tickers"):
            code = code or 1
        print(f"── pair {a.pair} {side}: exit {rec.get('exit')}, ended by {rec['ended']}, {rec['rows']} rows, packs held after {meta.get('packsWaitSec')} s, session signed out {rec.get('signOut') or '-'}")
        for line in tail_of(os.path.join(pair_out, side, "log.txt")):
            print("   | " + line)
    record["wallMin"] = round((time.time() - t0) / 60, 1)
    record["exit"] = code
    tmp = os.path.join(pair_out, "pair.json.tmp")
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        json.dump(record, f, indent=1)
    if export_rows.violations(open(tmp, encoding="utf-8").read()):
        os.remove(tmp)
        print(f"::error::pair {a.pair}: pair.json held a credential shape: not written")
        return 3
    os.replace(tmp, os.path.join(pair_out, "pair.json"))
    print(f"pair {a.pair} done in {record['wallMin']} min, exit {code}")
    return code


if __name__ == "__main__":
    sys.exit(main())
