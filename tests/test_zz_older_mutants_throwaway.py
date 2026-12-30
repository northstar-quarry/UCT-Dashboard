"""THROWAWAY (never in the pull request): each broken version of the kept pages must turn the cases named beside it red."""
import io
import os
import queue
import shutil
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
O = "api/services/ffseed_eth_older.py"
E = "api/services/ffseed_eth.py"
F = "api/services/ffseed.py"
J = "docs/feature_flags.json"
M = [
    # ---- S: the switch
    ("S1 another word arms it", O, '"dry": "dry"}.get(v, "off")', '"dry": "dry", "true": "on"}.get(v, "off")', "S1"),
    ("S2 on by default", O, '{"FFSEED_ETH_OLDER": ("0", ("0", "dry", "1"))}', '{"FFSEED_ETH_OLDER": ("1", ("0", "dry", "1"))}', "S1 or S5"),
    ("S3 dry packs use the pages", O, '    if mode() != "on":\n        return None\n    try:\n        at = [', '    if mode() == "off":\n        return None\n    try:\n        at = [', "S2"),
    ("S4 off, the loop's step works all the same", O, '        if mode() == "off":\n            return None\n        if mode() == "on":', '        if mode() == "on":', "S3"),
    ("S5 the comparison runs with the switch on", O, '    if mode() != "dry":\n        return None\n', '    if mode() == "off":\n        return None\n', "D4"),
    ("S6 the reads before the drain", F, '        drain_due()                        # (2026-12-24, FFSEED_ASK_HISTORY_DRAIN_S; dark) the build\'s queued history asks\n        ffseed_eth_older.run_due()', '        ffseed_eth_older.run_due()\n        drain_due()', "S4"),
    ("S7 the comparison at every turn", F, "    while True:\n        _pinned(_loop_once)\n        from api.services import ffseed_eth\n", "    while True:\n        ffseed_eth_older.start_dry()\n        _pinned(_loop_once)\n        from api.services import ffseed_eth\n", "S4"),
    ("S8 the ledger lacks a knob", J, "FFSEED_ETH_OLDER_REST (HH:MM", "FFSEED_ETH_OLDER_PAUSE (HH:MM", "S5"),
    # ---- P: the page
    ("P1 the page is not cut after the session", O, 'upto = [b for b in raw if b["t"] < end]', "upto = raw", "P1"),
    ("P2 cut a day early", O, "ctx.frame, end_of(ctx.asof)\n", "ctx.frame, end_of(ctx.asof - timedelta(days=1))\n", "P1 or C1"),
    ("P3 an answer still filling is kept", O, 'if j.get("filling") is True:', "if False:", "P2"),
    ("P4 an unverified end is kept", O, 'if j.get("tail_status") not in lo.TAIL_PROVEN:', "if False:", "P2"),
    ("P5 an unapplied split is kept", O, "    if ffseed.unapplied_splits(sym, rows):\n        return \"basis\"\n", "", "P3"),
    ("P6 a known-wrong bar is kept", O, "    if served.known_wrong(sym, tf, rows):\n        return \"known_wrong\"\n", "", "P3"),
    ("P7 the record is not compared with the answer", O, "    if fault or kept[:under] != rows[:under]:", "    if kept[:under] != rows[:under]:", "P3"),
    ("P8 the lake's part of the record is not compared", O, "    if fault or kept[:under] != rows[:under]:", "    if fault:", "P5b"),
    ("P9 past the grain is not told apart", O, '    except fmt.OffGrainError:\n        return "off_grain"\n', "", "P3b"),
    ("P10 a full page asks the lake", O, "    if len(raw) < asked:  ", "    if len(raw) <= asked:  ", "P7"),
    ("P11 an unreadable index is an answer", O, "        if _unread(ctx.lake, sym):\n            return lo.Later(\"lake_unread\")\n", "", "P7"),
    ("P12 a name the lake lacks is whole", O, "        whole = older is None\n", '        whole = older in (None, "not_in_lake")\n', "P4"),
    ("P13 joined whatever the seam says", O, "if got.rows and lake_rows.join_fault(raw, got) is None:", "if got.rows:", "P6"),
    ("P14 unreadable pieces are an answer", O, "            if got is None:\n                return lo.Later(\"lake_unread\")\n", "            got = got or lake_rows.LakeRows([], False, None, [])\n", "P7"),
    ("P15 longer than the chart asks", O, "asked - len(rows), lake=ctx.lake)", "ctx.depth - len(rows), lake=ctx.lake)", "P5"),
    ("P16 whole though the server holds older ones", O, "whole = got.to_start and lake_rows.is_number(held) and got.first_t <= held", "whole = got.to_start", "P5"),
    ("P17 whole though the lake holds more", O, "whole = got.to_start and lake_rows.is_number(held) and got.first_t <= held", "whole = lake_rows.is_number(held) and got.first_t <= held", "P5"),
    ("P18 the hour from the regular grid", O, 'LAKE_SERIES = {"60": "60e"}', "LAKE_SERIES = {}", "P4 or P5"),
    ("P19 the lake's rows are not told apart", O, "rows, under = got.rows + rows, len(got.rows)", "rows, under = got.rows + rows, 0", "P5"),
    # ---- C: the copy
    ("C1 the worker's rows are never read", O, "return len(pages) == len(ORDER) and all(p.session == self.asof for p in pages.values())", "return len(pages) == len(ORDER)", "C2"),
    ("C2 the page is not enough in its own session's build", O, "        if page.session == self.asof:\n            tell(\"older\")\n            return page.record()\n", "", "C1"),
    ("C3 silence without the proof of completeness", O, 'if quiet is None or not complete(sym, {"60": "15", "1": "5"}.get(page.tf, page.tf)):', "if quiet is None:", "C8"),
    ("C4 the hour asks its own proof", O, 'complete(sym, {"60": "15", "1": "5"}.get(page.tf, page.tf))', "complete(sym, page.tf)", "C8"),
    ("C5 a trade after the page is silence", O, "return day is not None and day <= page.session and not", "return day is not None and not", "C8"),
    ("C6 a split in the silence", O, "day <= page.session and not self._split_since(sym, page.session)", "day <= page.session", "C8"),
    ("C7 a filled copy counts the page", O, "        if len(new) >= n:\n            return None, \"\"\n", "", "C7"),
    ("C8 never apart", O, "        if not ratios and (beside or not reach or", "        if False and (beside or not reach or", "C4"),
    ("C9 rows beside the page alone prove the seam", O, "(beside or not reach or self.floor is None", "(not reach or self.floor is None", "C4"),
    ("C10 a store that begins later proves the seam", O, "(beside or not reach or self.floor is None", "(beside or self.floor is None", "C4"),
    ("C11 no floor is no doubt", O, "not reach or self.floor is None\n                           or mine[-1]", "not reach or self.floor is not None\n                           and mine[-1]", "C4"),
    ("C12 a page with rows since the floor proves the seam", O, "\n                           or mine[-1][\"t\"] >= end_of(self.floor - timedelta(days=1))):", "):", "C4"),
    ("C13 the floor's own day is before the floor", O, "end_of(self.floor - timedelta(days=1))", "end_of(self.floor)", "C4"),
    ("C14 two scales in one copy", O, "        if ratios and abs(statistics.median(ratios) - 1.0) > served.CLOSE_TOL:\n            return None, \"scale\"\n", "", "C5"),
    ("C15 a step up alone", O, "max(a, b) >= STEP * min(a, b)", "b >= STEP * a", "C5"),
    ("C16 a step of 1.3", O, "STEP = 1.4\n", "STEP = 1.3\n", "C5"),
    ("C17 a step of 2.5", O, "STEP = 1.4\n", "STEP = 2.5\n", "C5"),
    ("C30 a joined copy as deep as the pack", O, "        n = min(n, served.ETH_PAGE[page.tf])\n", "", "C2 or C4b or B8"),
    ("C31 one length at every timeframe", O, "        n = min(n, served.ETH_PAGE[page.tf])\n", "        n = min(n, 960)\n", "C2"),
    ("C18 the oldest rows are kept", O, "(mine + new)[-n:]", "(mine + new)[:n]", "C2"),
    ("C19 the worker's rows of the page's sessions too", O, "(mine + new)[-n:]", "(mine + beside + new)[-n:]", "C2"),
    ("C20 no known-wrong check of the joined rows", O, "        out = ffseed_known_wrong.checked(sym, page.tf, (mine + new)[-n:])\n        if not out:\n            return None, \"known_wrong\"\n", "        out = (mine + new)[-n:]\n", "C6"),
    ("C21 no declared split asked", O, "if self._split_since(sym, page.session) or ffseed.unapplied_splits(sym, out):", "if ffseed.unapplied_splits(sym, out):", "C5"),
    ("C22 no unapplied split asked", O, "if self._split_since(sym, page.session) or ffseed.unapplied_splits(sym, out):", "if self._split_since(sym, page.session):", "C5"),
    ("C23 a split of the page's own day", O, "return any(lo_ < str(d)[:10] <= hi for", "return any(lo_ <= str(d)[:10] <= hi for", "C5"),
    ("C24 not one of the as-of day", O, "return any(lo_ < str(d)[:10] <= hi for", "return any(lo_ < str(d)[:10] < hi for", "C5"),
    ("C25 one of a later day", O, "return any(lo_ < str(d)[:10] <= hi for", "return any(lo_ < str(d)[:10] for", "C5"),
    ("C26 whole although its first rows are cut off", O, 'page.record()[2] if facts["first"] == page.facts["first"] else None', "page.record()[2]", "C3"),
    ("C27 never whole", O, 'page.record()[2] if facts["first"] == page.facts["first"] else None', "None", "C3"),
    ("C28 a page left out is not counted", O, '            tell("older_left")\n', "", "C4"),
    ("C29 what no pack can hold is an error", O, "        except fmt.SeedError:\n            why = \"unencodable\"\n        except Exception:  # noqa: BLE001 - the worker's", "        except Exception:  # noqa: BLE001 - the worker's", "C6"),
    # ---- B: the build
    ("B1 the worker's record on top", E, "                    got.pop(tf, None)\n", "", "C2"),
    ("B2 the copies are not named", E, "                    out[\"older\"][tf].setdefault(page.session.isoformat(), []).append(sym)\n", "", "B1"),
    ("B3 one page in the pack: the writer stands down", E, "if 2 * alone >= len(pb):", "if alone:", "B2"),
    ("B4 only a pack of pages alone", E, "if 2 * alone >= len(pb):", "if alone == len(pb):", "B2"),
    ("B5 an unapplied split in the worker's rows", E, "            if ffseed.unapplied_splits(sym, rows):\n                out[\"count\"][\"basis\"] = out[\"count\"].get(\"basis\", 0) + 1\n                continue\n", "", "B3"),
    ("B6 an unreadable file is asked for every name", O, "            self.stores, out = [], {}\n", "            out = {}\n", "B4"),
    ("B7 a file of a later session", O, "for d in [x for x in _files(layer) if x <= asof][:1]]", "for d in _files(layer)[:1]]", "B5"),
    ("B30 a page of any age", O, "            at.remove((d, layer))\n", "", "B5"),
    ("B31 a page of the last day allowed is dropped", O, "(asof - x[0]).days > KEPT_DAYS]", "(asof - x[0]).days >= KEPT_DAYS]", "B5"),
    ("B8 a depth under the page's", O, "if at and (depth < max(served.ETH_PAGE.values()) or floor", "if at and (floor", "B5"),
    ("B9 a floor on the page's last day", O, "floor > min(at)[0]", "floor >= min(at)[0]", "B5"),
    ("B10 a floor behind the page", O, "depth < max(served.ETH_PAGE.values()) or floor is not None and floor > min(at)[0]", "depth < max(served.ETH_PAGE.values())", "B5"),
    ("B11 the first file's page", O, 'if tf not in out or (p.session, p.facts["bars"]) > (out[tf].session, out[tf].facts["bars"]):', "if tf not in out or p.session > out[tf].session:", "B6"),
    ("B12 the longest page whatever its session", O, '(p.session, p.facts["bars"]) > (out[tf].session, out[tf].facts["bars"])', 'p.facts["bars"] > out[tf].facts["bars"]', "B6"),
    ("B13 the children know nothing of the pages", E, "kept = ffseed_eth_older.for_build(asof, n, floor) if own else kept", "kept = None if own else kept", "C1 or B7"),
    ("B14 the sums of the parts are lost", E, "older[tf][session] = older[tf].get(session, 0) + len(names)", "older[tf][session] = len(names)", "B7"),
    ("B15 reach without a cut (rows)", E, "            if cut and reach is not None:\n                reach.add(tf)\n", "            if reach is not None:\n                reach.add(tf)\n", "C4"),
    ("B16 reach without a cut (1m)", E, "            if cut and len(kept) == len(rows) and reach is not None:\n", "            if reach is not None:\n", "C4"),
    ("B17 the 1m reaches nothing", E, "            if cut and len(kept) == len(rows) and reach is not None:\n                reach.add(\"1\")\n", "", "C4"),
    # ---- F: the files
    ("F1 a pass begins anew", O, "        if p != own:\n            _drop(p) ", "        if True:\n            _drop(p) ", "F2"),
    ("F2 what died stays", O, "        if p != own:\n            _drop(p) ", "        if False:\n            _drop(p) ", "F1"),
    ("F3 its journal stays", O, 'for p in (path, path + "-journal"):', "for p in (path,):", "F1"),
    ("F4 a second pass forgets the first", O, "    if not s.names and not os.path.exists(own) and os.path.exists(final):", "    if False:", "F4"),
    ("F5 a stopped pass waits for ever", O, "    elif why and others:", "    elif why:", "F3b"),
    ("F6 a stopped pass replaces a finished one", O, "    elif why and others:", "    elif False:", "F3"),
    ("F7 the older file stays", O, "        for d in others:\n            os.remove(path_of(d))\n", "", "F1"),
    ("F8 a trial is kept", O, "    part = trial if s.names else own\n", "    part = own\n", "F5"),
    ("F9 a trial reads the first names", O, "        todo = _spread(todo, s.names)\n", "        todo = todo[:s.names]\n", "F5"),
    ("F10 a refusal is final", O, "if p == pass_ or why not in UNSETTLED}", "if True}", "F4"),
    ("F11 a pass asks twice", O, "if p == pass_ or why not in UNSETTLED}", "if why not in UNSETTLED}", "F2"),
    ("F12 a kept page stays refused", O, '            self._c.execute("DELETE FROM refused WHERE sym = ? AND tf = ?", (sym, p.tf))\n', "", "F4"),
    ("F13 no look at the volume", O, "    if free < 2 * asked * PAGE_BYTES + DISK_SPARE:", "    if False:", "F6"),
    # ---- R: the reads
    ("R1 blocks of 200", O, "BLOCK_NAMES = 100 ", "BLOCK_NAMES = 200 ", "R3"),
    ("R2 the shared pace of vendor reads", O, "mono=mono, vendor_pace=PACE, **kw)", "mono=mono, **kw)", "R2"),
    ("R3 one failed read in a hundred, however few", O, "if failed > max(FAILED_FEW, FAILED_SHARE * n):", "if failed > FAILED_SHARE * n:", "R4"),
    ("R4 one in ten", O, "FAILED_SHARE, FAILED_FEW = 0.01, 5", "FAILED_SHARE, FAILED_FEW = 0.10, 5", "R3"),
    ("R5 every try counts", O, "self.failed += attempt == 0 ", "self.failed += 1 ", "R4"),
    ("R6 slower than 1.9 times", O, "SLOWER, SLOW_FLOOR_S = 2.0, 0.3", "SLOWER, SLOW_FLOOR_S = 1.9, 0.3", "R5"),
    ("R7 no floor for slow", O, "SLOWER, SLOW_FLOOR_S = 2.0, 0.3", "SLOWER, SLOW_FLOOR_S = 2.0, 0.0", "R5"),
    ("R8 slower than the block before", O, "if first is None and len(took) >= JUDGED_READS:", "if len(took) >= JUDGED_READS:", "R5"),
    ("R9 the pass never ends", O, '            if slowed:\n                why = f"the stop rule at half the pace: {bad}"\n            else:\n', "            if True:\n", "R3"),
    ("R10 it ends at once", O, "            if slowed:\n                why", "            if True:\n                why", "R3"),
    ("R11 the pace is not halved", O, "half the pace from here\"\n                reads.half()\n", "half the pace from here\"\n", "R3"),
    ("R12 a restart goes at the full pace", O, "    if slowed:\n        reads.half()\n", "", "R3"),
    ("R13 a restart forgets that it was slowed", O, 'bool(store.meta(f"slowed {pass_}"))', "False", "R3"),
    ("R14 the first block's answer is not kept", O, '**{f"first {pass_}": first, f"slowed', '**{f"first {pass_}": None, f"slowed', "R5"),
    ("R15 no rest", O, "            _rest(now, sleep)\n", "", "R6"),
    ("R16 the rest begins a moment late", O, "    if a <= t < b:", "    if a < t < b:", "R6"),
    ("R17 the rest never ends", O, "    if a <= t < b:", "    if a <= t:", "R6"),
    ("R18 a lake that failed is asked for ever", O, "if tree is None or tree.failed:", "if tree is None:", "R8"),
    ("R19 a new lake for every block", O, "if tree is None or tree.failed:", "if True:", "R8"),
    ("R20 kept at the end alone", O, "        store.commit()\n        log.warning(\"[ffseed-eth-older] block", "        log.warning(\"[ffseed-eth-older] block", "R1"),
    ("R21 the deadline is not said", O, 'why = reads.stopped or ("deadline" if "not_reached" in no else "")', 'why = reads.stopped or ""', "R7"),
    ("R22 a name not reached is a refusal", O, "                if g not in UNREACHED:\n", "                if True:\n", "R7"),
    # ---- T: the starts
    ("T1 a start is never too late", O, "and s.at - before <= ts < s.at + LATE_S]", "and s.at - before <= ts]", "T2"),
    ("T2 everything on a session's day", O, "elif why is None and not s.names and _session_day(at):", "elif False:", "T2"),
    ("T3 no trial on a session's day either", O, "elif why is None and not s.names and _session_day(at):", "elif why is None and _session_day(at):", "T2"),
    ("T4 in market hours", O, 'why = "market hours" if served.in_market_hours(at) else ffseed_intraday.cannot_run(session, ts)', "why = ffseed_intraday.cannot_run(session, ts)", "T2"),
    ("T5 whatever room is left", O, "elif why is None and ffseed_intraday.gap_end(session) - GAP_S - ts < (TRIAL_S if s.names else ROOM_MIN_S):", "elif False:", "T2"),
    ("T6 a trial asks the room of everything", O, "< (TRIAL_S if s.names else ROOM_MIN_S):", "< ROOM_MIN_S:", "T2"),
    ("T7 a pass that kills the process for ever", O, "        if begun >= STARTS_MAX:", "        if False:", "T3"),
    ("T8 a start is used again and again", O, "            _note_start(s.raw, done=True)\n", "", "T4"),
    ("T9 waits on a session's day", O, "                if not near or _session_day(at):", "                if not near:", "T5"),
    ("T10 waits for a trial", O, "in _open_starts(now(), HOLD_S) if not s.names and s.at > now()]", "in _open_starts(now(), HOLD_S) if s.at > now()]", "T5"),
    ("T11 waits 40 minutes", O, "HOLD_S = 35 * 60", "HOLD_S = 40 * 60", "T5"),
    ("T12 waits for nothing", O, "HOLD_S = 35 * 60", "HOLD_S = 0", "T4"),
    ("T13 dry takes the e packs' pages too", O, '        if mode() == "on":\n            keep_e()\n', "        keep_e()\n", "T7"),
    ("T14 600 rows are short", O, "held[s][at] < lo.COVER_ROWS", "held[s][at] <= lo.COVER_ROWS", "T8"),
    ("T15 the packs of another session", O, 'if str(m.get("asof") or "") == session.isoformat() else None', "if m else None", "T8"),
    ("T16 a main name twice", O, "for s in ffseed_eth.ext_universe(session) if s not in own]", "for s in ffseed_eth.ext_universe(session)]", "T8"),
    ("T17 a trial of any size", O, "not 0 < n <= TRIAL_MAX:", "not 0 < n:", "T1"),
    ("T18 a pass that breaks ends the loop's turn", O, "    except Exception:  # noqa: BLE001 - today's packs", "    except ValueError:  # noqa: BLE001 - today's packs", "T6"),
    # ---- E: the e packs' pages
    ("E1 this module's own marks are harvested", O, 'if isinstance(m, dict) and not m.get("older")]', "if isinstance(m, dict)]", "E2"),
    ("E2 the same build again and again", O, '            if s.meta("build") == held["build"]:\n                return None\n', "            pass\n", "E1"),
    ("E3 whole though its first row is not", O, 'sym in whole and int(whole[sym]) == e["first"]', "sym in whole", "E3"),
    ("E4 never whole", O, 'sym in whole and int(whole[sym]) == e["first"]', "False", "E3"),
    ("E5 the older session's file stays", O, '    for d in _files(".e"):\n        if d != session:\n            os.remove(path_of(d, ".e"))\n', "", "E2"),
    ("E6 an empty harvest replaces the file", O, '    if not out:\n        os.remove(path + ".part")\n        return None\n', "", "E2"),
    ("E7 the epoch for the revision", O, "rev=k.records[sym][0])", "rev=k.records[sym][1])", "E1"),
    # ---- D: the dry comparison
    ("D1 the closes alone are compared", O, 'for k in "ohlcv")]', 'for k in "c")]', "D1"),
    ("D2 a bar the copy lacks is not seen", O, "if t not in mine or t not in theirs or any(", "if t in mine and any(", "D3"),
    ("D3 a series written meanwhile is a fault", O, 'if apart and j.get("history_rev") != whole.rev(s, tf):', "if False:", "D2"),
    ("D4 every fault is a series written meanwhile", O, 'if apart and j.get("history_rev") != whole.rev(s, tf):', "if apart:", "D2"),
    ("D5 cut one session back", O, "DRY_BACK = 2 ", "DRY_BACK = 1 ", "D1"),
    ("D6 its files stay", O, "        old.close()\n        for p in paths:\n            _drop(p)\n", "        old.close()\n", "D1"),
    ("D7 in market hours", O, "            while served.in_market_hours(datetime.now(timezone.utc)):\n                time.sleep(300)\n", "", "D5"),
    ("D8 beside a pass", O, "            if _open_starts(time.time(), DRY_S):\n", "            if False:\n", "D4"),
    ("D9 nothing is listed", O, 'in out["differ"][:SAY]:', 'in out["differ"][:0]:', "D2"),
    ("D10 the worker's later rows are called differences", O, "                    if i:\n                        n, apart = _apart(rows, answer, upto, end)\n", "                    if i:\n                        n, apart = _apart(rows, answer, upto, end)\n                        out[\"differ\"] += [(s, tf, name, *x) for x in apart]\n", "D1"),
    # after the review of 5ca7e2252d
    ("V1 a stale answer is refused for good", O, '"unverified", "stale", "warming"', '"unverified", "warming"', "F4b"),
    ("V2 the scale within a fifth", O, "abs(statistics.median(ratios) - 1.0) > served.CLOSE_TOL", "abs(statistics.median(ratios) - 1.0) > 0.2", "C5"),
    ("V3 one kind of error is caught in the join", O, "except Exception:  # noqa: BLE001 - the worker's rows stand by themselves", "except ZeroDivisionError:", "C6"),
    ("V4 the comparison takes a session whose post-market runs", O, "session = ffseed.last_closed_session(datetime.fromtimestamp(t0, ffseed.ET), after_min=ffseed.BUILD_AFTER_MIN)", "session = ffseed.last_closed_session(datetime.fromtimestamp(t0, ffseed.ET))", "D6"),
    ("V5 a pass runs into the next pre-market", O, "end = min(ffseed_intraday.gap_end(session) - GAP_S, t0 + (TRIAL_S if s.names else LATE_S))", "end = t0 + (TRIAL_S if s.names else LATE_S)", "F7"),
    ("V6 the files stay open", E, "    if own and kept is not None:\n        kept.close()\n", "", "B9"),
    ("V7 a short page is refused as stale", O, "            if got.get(\"tail_status\") in lo.TAIL_PROVEN:\n                return got, \"\"\n", "", "A1 or A2"),
    ("V7b the same, seen without the route", O, "            if got.get(\"tail_status\") in lo.TAIL_PROVEN:\n                return got, \"\"\n", "", "F4b"),
    ("V8 a stale mark is an answer whatever its end", O, "            if got.get(\"tail_status\") in lo.TAIL_PROVEN:\n                return got, \"\"\n", "            return got, \"\"\n", "A3"),
    ("V9 all does not wait for the pre-open pass", O, "        elif why is None and not s.names and ffseed_preopen.starts_in(at) is not None:\n            why = \"the pre-open pass of that session comes first\"\n", "", "T2b"),
    ("V10 a trial waits for it too", O, "elif why is None and not s.names and ffseed_preopen.starts_in(at) is not None:", "elif why is None and ffseed_preopen.starts_in(at) is not None:", "T2b"),
    ("V11 it waits only for a pass that is due", O, "ffseed_preopen.starts_in(at) is not None:", "ffseed_preopen.starts_in(at) == 0.0:", "T2b"),
    ("V12 the proof of silence stands outside the try", O, "        try:\n            if rows is None:\n                if not self._silent(S, page, complete, quiet):\n                    return None\n", "        if rows is None:\n            if not self._silent(S, page, complete, quiet):\n                return None\n        try:\n            if rows is None:\n", "C9"),
    # FFSEED_ETH_OLDER_DROP
    ("W1 what was refused stays refused", O, 'for t in ("page", "refused"):\n            if "all" in names:', 'for t in ("page",):\n            if "all" in names:', "F8"),
    ("W2 a list is used at every start", O, 'if not names or store.meta("dropped") == names:', "if not names:", "F8"),
    ("W3 a pass that goes on drops what it has read since", O, 'if not names or store.meta("dropped") == names:', "if not names:", "F8c"),
    ("W4 the ticker ALL drops every name", O, 'if "all" in names:\n                self._q', 'if "all" in [x.lower() for x in names]:\n                self._q', "F8b"),
    ("W5 a trial says it dropped", O, "        if not s.names:\n            _drop_asked(store, s.raw)", "        _drop_asked(store, s.raw)", "F8b"),
    ("W6 one name's list drops every name", O, 'self._q(f"DELETE FROM {t} WHERE sym = ?", (sym,))', 'self._q(f"DELETE FROM {t}")', "F8"),
    ("W7 the list is not looked at", O, "            _drop_asked(store, s.raw)\n", "            pass\n", "F8"),
    ("W8 all drops nothing", O, '            if "all" in names:\n                self._q(f"DELETE FROM {t}")\n', "", "F8"),
    ("W9 a name it held nothing of is not said", O, 'if none else "")', 'if False else "")', "F8"),
    ("W10 0 is a name", O, '.split() if x != "0"]', ".split()]", "F8b"),
    ("W11 the second start drops again", O, 'if not names or store.meta("dropped") == names:', "if not names:", "F8d"),
    ("W12 the e packs' pages stay", O, '    for d in _files(".e"):                                # (the main', '    for d in ():                                # (the main', "F8e"),
    ("W13 the list works at 1 only", O, 'if not names or store.meta("dropped") == names:', 'if mode() != "on" or not names or store.meta("dropped") == names:', "F8d"),
    ("W14 a name with refusals only stays", O, "            for sym in names:\n                self._q(f", "            for sym in (x for x in names if x in had):\n                self._q(f", "F8"),
    ("W15 all beside a name is a name", O, 'if "all" in names:\n                self._q', 'if names == ["all"]:\n                self._q', "F8"),
    ("W16 a list of the same length is the same list", O, 'if not names or store.meta("dropped") == names:', 'if not names or len(store.meta("dropped") or ()) == len(names):', "F8"),
    ("W17 the e file keeps them", O, "            packs.commit()\n", "", "F8e"),
    ("W18 the e packs' file is written in place", O, '        whole, part = path_of(d, ".e"), path_of(d, ".e") + ".part"\n        _drop(part)                                       # (a journal left alone would be played into the copy)\n        shutil.copyfile(whole, part)                      # (a build sees a whole file or none)\n        packs = Store(part, d, write=True)\n        try:\n            for sym, n in packs.drop(names).items():\n                had[sym] = had.get(sym, 0) + n\n            packs.commit()\n        finally:\n            packs.close()\n        os.replace(part, whole)\n', '        packs = Store(path_of(d, ".e"), d, write=True)\n        try:\n            for sym, n in packs.drop(names).items():\n                had[sym] = had.get(sym, 0) + n\n            packs.commit()\n        finally:\n            packs.close()\n', "F8f"),
    ("W19 all does not reach the e packs' file", O, "for sym, n in packs.drop(names).items():", 'for sym, n in packs.drop([x for x in names if x != "all"]).items():', "F8e"),
    ("W20 a name in that file alone is said to be none", O, "had[sym] = had.get(sym, 0) + n", "had[sym] = had.get(sym, 0) + (n if had.get(sym) else 0)", "F8e"),
    ("R21b the deadline is the clock's alone", O, 'why = reads.stopped or ("deadline" if "not_reached" in no else "")', 'why = reads.stopped or ("deadline" if now() >= end else "")', "R7"),
]
WORKERS = 4
PART = (1, 2)     # (which, of how many): the list in two lane runs (one job may take 45 minutes)
M = M[PART[0]::PART[1]]
FILES = (["tests/test_ffseed_eth_older.py"], ["tests/test_ffseed_eth_older_door.py"])
LIMIT = 240      # seconds for one version: one that hangs is said, and is not "caught"


def _run(root, expr=None):
    try:
        r = subprocess.run([sys.executable, "-B", "-m", "pytest", "-q", "--no-header", "-p", "no:cacheprovider", "-p", "no:randomly",
                            *FILES[bool(expr) and expr.startswith("test_A")], *(["-k", expr] if expr else [])], cwd=root, capture_output=True, text=True,
                           env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "PYTEST_ADDOPTS": "", "PYTHONPATH": root}, timeout=LIMIT)
    except subprocess.TimeoutExpired:
        return 99, [], f"hung for {LIMIT} s"
    return r.returncode, [ln[7:].split(" - ")[0].split("::")[-1] for ln in r.stdout.splitlines() if ln.startswith("FAILED")], r.stdout[-600:]


def _tree(at):
    """a copy of all this suite reads (the page's own files as a link: nothing here writes them)"""
    os.makedirs(at)
    for n in os.listdir(ROOT):
        a, b = os.path.join(ROOT, n), os.path.join(at, n)
        if n in (".git", "node_modules", ".venv", "app"): os.symlink(a, b)
        elif os.path.isdir(a): shutil.copytree(a, b, symlinks=True, ignore=shutil.ignore_patterns("node_modules", "__pycache__"))
        else: shutil.copy2(a, b)
    return at


@pytest.mark.timeout(2500)
def test_every_broken_version_turns_its_cases_red(tmp_path):
    free = queue.Queue()
    for k in range(WORKERS): free.put(_tree(str(tmp_path / f"t{k}")))
    first = free.get()
    for expr in (None, "test_A1 or test_A2 or test_A3"):
        rc, red, out = _run(first, expr)
        print(f"control: exit {rc}, red {red}", flush=True); assert rc == 0, (expr, red, out)
    free.put(first)

    def one(m):
        name, path, old, new, cases = m
        root, t0 = free.get(), time.monotonic()
        p = os.path.join(root, path); src = io.open(p, encoding="utf-8", newline="").read()
        try:
            assert src.count(old) == 1, (name, src.count(old))
            io.open(p, "w", encoding="utf-8", newline="").write(src.replace(old, new))
            rc, red, out = _run(root, " or ".join(f"test_{c.strip()}" for c in cases.split(" or ")))
        finally:
            io.open(p, "w", encoding="utf-8", newline="").write(src); free.put(root)
        print(f"{'ok ' if rc == 1 and red else 'BAD'} {name} ({time.monotonic() - t0:.0f} s)", flush=True)
        return rc == 1 and bool(red), name, red or f"exit {rc}: {out}", time.monotonic() - t0

    with ThreadPoolExecutor(WORKERS) as ex: said = list(ex.map(one, M))
    print("\n".join(f"{'ok ' if ok else 'BAD'} {n} ({s:.0f} s): {', '.join(x) if isinstance(x, list) else x}" for ok, n, x, s in said))
    bad = [(n, x) for ok, n, x, _s in said if not ok]
    assert not bad, f"{len(bad)} of {len(said)} stayed green: {bad}"
