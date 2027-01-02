"""Round 7, the second reader's case for change A (325b45eef5) together with #7229 (the 15 and 30 minute copies made of the 5 minute one).
Written from reading alone and NEVER RUN by its writer: a red one may be my mistake, please send me its text. Place: tests/, on 931ade9ea3 or
41dd863c6d (it needs `_sum_up`). Nothing here asks a vendor: `v` of tests/test_index_live.py stands for both, and for the clock.

RED means my finding 1 is right: for some minutes of a candle the processes of bars-api answer with two different pictures of it, in turns.
GREEN means it is not, and my NO GO falls with it. With the cure on the server it has to be green."""
import pytest

from api import index_bars
from api.services import bars_api_roles as roles
from api.services.cache import cache
from tests.test_index_live import LATE, STEP, TUE, WED, at, feed, v  # noqa: F401  (v: the world)

NAME, SYM = "SPX", "^GSPC"
KEYS = [f"idxbars_{NAME}_{tf}" for tf in ("5", "15", "30")]
WHO = ("leader", "follower 1", "follower 2")


class Process:
    """One process of bars-api with a memory of its own. The disk and the live prices are everybody's."""

    def __init__(self, monkeypatch, role):
        self.monkeypatch, self.role, self.memory = monkeypatch, role, {}

    def __enter__(self):
        for key in KEYS:
            cache.invalidate(key)
            if self.memory.get(key):
                cache.set(key, self.memory[key], ttl=86400)
        self.monkeypatch.setattr(roles, "_role", self.role)

    def __exit__(self, *_):
        self.memory = {key: cache.get(key) for key in KEYS}
        for key in KEYS:
            cache.invalidate(key)
        self.monkeypatch.setattr(roles, "_role", "solo")


@pytest.mark.parametrize("phase", [30, 150, 240])
@pytest.mark.parametrize("tf", ["15", "30"])
def test_R19_all_processes_show_the_same_candles(v, monkeypatch, tf, phase):
    """Nobody has SPX's 5 minute chart open, so the leader reads that copy at the warm loop's own pace: here `phase` seconds into a candle of
    `tf`, and 305 seconds before that. When the candle began, the chart on `tf` had its own copy read again, and that one lacks the new candle
    (Yahoo is 40 s late). One leader and two followers answer the chart, every two seconds another one."""
    begin, real = at(WED, "11:30"), index_bars._fetch_yf

    def fetch(sym, interval, *a):
        """(The volume is one a second as far as Yahoo has come. In the world itself it is 1000 for a candle of any size.)"""
        until = int(v.now) - LATE.get(sym, 40) + 1
        return [{**b, "v": min(b["t"] + STEP[interval], until) - b["t"]} for b in real(sym, interval, *a)]

    monkeypatch.setattr(index_bars, "_fetch_yf", fetch)
    team = [Process(monkeypatch, role) for role in ("leader", "follower", "follower")]

    def read(*tfs):
        """The leader asks Yahoo, and makes 15 and 30 of a new 5 (`warm_indices`, `_kick_bg_refresh`). How many it made."""
        made = 0
        with team[0]:
            for x in tfs:
                index_bars._refresh(NAME, x)
                if x == "5":
                    made += index_bars._sum_up(NAME)
        return made

    v.now = float(at(TUE, "17:00"))
    read("5", "15", "30")
    v.now = float(begin + phase - 305)
    feed(v, SYM, begin - 1500, v.now)
    assert read("5") == 2, index_bars._not_summed
    fed, seen = v.now + 1, []
    for s in range(-20, 330, 2):
        v.now = float(begin + s)
        feed(v, SYM, fed, v.now)
        fed = v.now + 1
        wanted = list(dict.fromkeys(x for _, x in v.later))            # what the answers before this one asked the leader for
        v.later.clear()
        read(*wanted)
        if s == phase:
            assert read("5") == 2, index_bars._not_summed
        who = s // 2 % 3
        with team[who]:
            bars = index_bars.fetch_index_bars(NAME, tf, 5000)["bars"]
        if bars[-1]["t"] == begin:
            seen.append((s, WHO[who], bars[-2], bars[-1]))

    assert len(seen) > 150 and {who for _, who, _, _ in seen} == set(WHO), "NON-VACUITY: all three answered with the new candle"
    assert (seen[-1][3]["v"] > 0) is (phase > 100), "NON-VACUITY: Yahoo's own candle came, or did not yet"
    turns = list(zip(seen, seen[1:]))
    back = [f"{s} s, {who}: {was[3]['v']} -> {b['v']}" for was, (s, who, _, b) in turns if b["v"] < was[3]["v"]]
    opens = [f"{s} s, {who}: {was[3]['o']} -> {b['o']}" for was, (s, who, _, b) in turns if b["o"] != was[3]["o"]]
    over = [f"{s} s, {who}: {was[2]} -> {b}" for was, (s, who, b, _) in turns if b != was[2]]
    assert back == [], "the running candle's volume went back"
    assert len(opens) <= 1, f"the running candle's open changed {len(opens)} times: {opens}"
    assert len(over) <= 1, f"the candle before it, finished, changed {len(over)} times: {over}"
