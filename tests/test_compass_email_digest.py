"""P5-O — Compass weekly email digest tests."""

import importlib
import os
import sqlite3
import tempfile
from datetime import date
from unittest.mock import patch

import pytest


@pytest.fixture
def db_conn(monkeypatch):
    tmp = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
    tmp.close()
    monkeypatch.setenv("AUTH_DB_PATH", tmp.name)
    from api.services import auth_db
    importlib.reload(auth_db)
    auth_db.init_db()
    conn = sqlite3.connect(tmp.name)
    conn.row_factory = sqlite3.Row
    yield conn
    conn.close()
    os.unlink(tmp.name)


def _seed_user_and_account(conn, *, user_id="u_dig", email="trader@example.com",
                           display_name="Pat"):
    conn.execute(
        """INSERT INTO users (id, email, display_name, password_hash, role, created_at)
           VALUES (?, ?, ?, 'x', 'user', '2026-01-01T00:00:00Z')""",
        (user_id, email, display_name),
    )
    conn.commit()
    from api.services.journal_two import accounts as accounts_service
    return accounts_service.get_or_migrate_default_account(user_id, conn=conn)


# ── previous_week_monday_iso ─────────────────────────────────────────────────

def test_previous_week_monday_from_sunday():
    from api.services.journal_two import coach_email_digest as ed
    # Sunday 2026-05-10 → previous Monday is 2026-05-04
    assert ed.previous_week_monday_iso(date(2026, 5, 10)) == "2026-05-04"


def test_previous_week_monday_from_monday():
    """On Monday we still want last week's Monday (the week that JUST ended)."""
    from api.services.journal_two import coach_email_digest as ed
    # Monday 2026-05-11 → last week's Monday is 2026-05-04
    assert ed.previous_week_monday_iso(date(2026, 5, 11)) == "2026-05-04"


def test_previous_week_monday_from_friday():
    from api.services.journal_two import coach_email_digest as ed
    # Friday 2026-05-08 → that same week's Monday is 2026-05-04
    assert ed.previous_week_monday_iso(date(2026, 5, 8)) == "2026-05-04"


@pytest.mark.parametrize("now, monday", [
    ("2026-05-13T12:00", "2026-05-04"), ("2026-05-15T15:59", "2026-05-04"), ("2026-05-15T16:00", "2026-05-11"),
    ("2026-05-17T08:00", "2026-05-11"), ("2026-05-18T09:00", "2026-05-11")])
def test_a_week_that_is_still_running_is_never_the_one_that_is_over(monkeypatch, now, monday):
    """A week's review is written once: one written on a Wednesday stood for good without the rest of its trades."""
    from datetime import datetime
    from api.services.journal_two import coach_email_digest as ed

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime.fromisoformat(now).replace(tzinfo=ed.ET).astimezone(tz)
    monkeypatch.setattr(ed, "datetime", Clock)
    assert ed.previous_week_monday_iso() == monday


@pytest.mark.parametrize("monday, said", [
    ("2026-05-04", "May 4–8, 2026"), ("2026-11-30", "Nov 30 – Dec 4, 2026"), ("2026-12-28", "Dec 28, 2026 – Jan 1, 2027")])
def test_a_week_over_new_year_names_both_years(monday, said):
    from api.services.journal_two import coach_email_digest as ed
    assert ed._format_week_range(monday) == said


# ── HTML composition ─────────────────────────────────────────────────────────

def test_compose_digest_html_includes_stats_and_focus():
    from api.services.journal_two import coach_email_digest as ed
    html = ed.compose_digest_html(
        display_name="Pat",
        account_name="Default",
        week_start="2026-05-04",
        review_body="## Wins\n\n- Held trail on AAPL\n\n## Losses\n\nFOMO entry on TSLA.",
        this_weeks_focus="Cut size to 1% until the cooling-off window clears.",
        stats={"trade_count": 12, "win_rate": 58.3, "avg_r": 1.4,
               "post_mortems": 3, "interventions": 1},
    )
    assert "Your Week with Compass" in html
    assert "Pat" in html
    assert "12" in html             # trade count
    assert "58.3%" in html          # win rate
    assert "+1.40R" in html         # avg R
    assert "Cut size to 1%" in html  # focus pullout
    assert "Held trail on AAPL" in html  # body bullet
    assert "Open Compass" in html   # CTA


def test_follow_up_b_5b_open_compass_opens_the_compass_tab_not_journal_today():
    """Follow-up B, item 5b: "Open Compass" pointed at bare `/journal`, which lands on the Journal's Today tab. It points
    at the Compass tab's own route, read from the Journal's nav item (not restated)."""
    import re
    from pathlib import Path
    from api.services.journal_two import coach_email_digest as ed
    layout = (Path(__file__).resolve().parent.parent / "app" / "src" / "pages" / "journal-2-0"
              / "JournalLayout.jsx").read_text(encoding="utf-8")
    nav = re.search(r"\{\s*to:\s*'([^']+)',\s*label:\s*'Compass'", layout)
    assert nav, "non-vacuity: the Journal nav has a Compass item"
    assert ed.COMPASS_PATH == nav.group(1) == "/journal/compass"
    html = ed.compose_digest_html(display_name="Pat", account_name="Default", week_start="2026-05-04",
                                  review_body="x", this_weeks_focus=None,
                                  stats={"trade_count": 0, "win_rate": 0, "avg_r": 0, "post_mortems": 0,
                                         "interventions": 0}, base_url="https://example.test")
    hrefs = re.findall(r'href="([^"]+)"', html)
    assert "https://example.test/journal/compass?part=week" in hrefs      # the review it is about
    assert "https://example.test/journal" not in hrefs


def test_md_to_html_escapes_html_and_renders_bullets():
    from api.services.journal_two.coach_email_digest import _md_to_html
    out = _md_to_html("**Watch out** for `<script>` injection\n\n- a\n- b")
    assert "<strong>Watch out</strong>" in out
    assert "&lt;script&gt;" in out
    assert "<ul" in out and "<li" in out
    # Raw <script> tag should NOT make it through
    assert "<script>" not in out


# ── send_digest_for_account ──────────────────────────────────────────────────

def test_the_strip_counts_the_trades_of_the_week(db_conn):
    """The figures stand one level down in what the assembler returns; the e-mail said "0 trades" and a dash every week (2026-12-30)."""
    from api.services.journal_two import coach_email_digest as ed
    acct = _seed_user_and_account(db_conn)
    for i, (day, result, r) in enumerate((("2026-05-04", "Win", 2.0), ("2026-05-08", "Loss", -1.0), ("2026-05-11", "Win", 3.0))):
        db_conn.execute(
            """INSERT INTO j2_trades (id, user_id, account_id, position_id, symbol, side, shares, entry_price, entry_date, exit_price, exit_date,
                   original_stop, pnl_dollar, pnl_percent, r_multiple, hold_days, result, context_at_entry, created_at, trading_day_et)
               VALUES (?, 'u_dig', ?, ?, 'NVDA', 'Long', 10, 100, ?, 110, ?, 95, ?, 0.1, ?, 0, ?, '{}', 'x', ?)""",
            (f"t{i}", acct["id"], f"p{i}", f"{day}T14:00:00Z", f"{day}T18:00:00Z", 100 * r, r, result, day))
    db_conn.commit()
    stats = ed._fetch_week_stats(db_conn, user_id="u_dig", account_id=acct["id"], week_start="2026-05-04")
    assert (stats["trade_count"], stats["win_rate"], stats["avg_r"], stats["r_count"]) == (2, 50.0, 0.5, 2)
    # a review counts as long as its trade is there: of three written this week one is about a trade that was deleted since
    for trade in ("t0", "t1", "deleted"):
        db_conn.execute("INSERT INTO j2_trade_reviews (id, user_id, account_id, trade_id, body, created_at) VALUES (?, 'u_dig', ?, ?, 'x', '2026-05-08T20:00:00Z')",
                        (f"r-{trade}", acct["id"], trade))
    db_conn.commit()
    assert ed._fetch_week_stats(db_conn, user_id="u_dig", account_id=acct["id"], week_start="2026-05-04")["post_mortems"] == 2
    # the warnings raised from Monday to Sunday in New York; read from a column that is not there, the e-mail always said 0
    said = [("2026-05-04T03:59:59.5+00:00", acct["id"]), ("2026-05-04T04:00:00.5+00:00", acct["id"]), ("2026-05-11T03:59:59+00:00", acct["id"]),
            ("2026-05-11T04:00:00+00:00", acct["id"]), ("2026-05-06T15:00:00+00:00", "_all_"), ("2026-05-06T15:00:00+00:00", "another")]
    for i, (at, where) in enumerate(said):
        db_conn.execute("INSERT INTO j2_interventions (id, user_id, account_id, rule, severity, message, fired_at, cooldown_until)"
                        " VALUES (?, 'u_dig', ?, 'rapid_fire_trading', 'info', 'x', ?, ?)", (f"i{i}", where, at, at))
    db_conn.commit()
    week = {where: ed._fetch_week_stats(db_conn, user_id="u_dig", account_id=where, week_start="2026-05-04") for where in (acct["id"], "_all_")}
    assert [(week[w]["post_mortems"], week[w]["interventions"]) for w in (acct["id"], "_all_")] == [(2, 2), (2, 3)]
    assert ">Average R<" in ed._stat_strip_html(stats)
    assert ">Average R (1 of 4 trades)<" in ed._stat_strip_html({"trade_count": 4, "win_rate": 25.0, "avg_r": 2.0, "r_count": 1})
    assert ">Average R<" in ed._stat_strip_html({"trade_count": 4, "win_rate": 25.0, "avg_r": None, "r_count": 0})


@pytest.mark.parametrize("closed, body, says, told", [
    ("2026-05-06T18:00:00Z", "# Body", {}, True), ("2026-05-06T18:00:00Z", "# Body", {"counts": "shares and options"}, False),
    ("2026-05-13T18:00:00Z", "# Body", {}, False), ("2026-05-06T18:00:00Z", "", {}, False)])
def test_a_review_from_before_says_what_its_figures_leave_out(db_conn, closed, body, says, told):
    from api.services.journal_two import coach_email_digest as ed
    from tests.test_widget_options_source import add_opt
    acct = _seed_user_and_account(db_conn)
    add_opt(db_conn, "u_dig", closed_at=closed, account=acct["id"])
    review = {"body": body, "metadata": {"week_start": "2026-05-04", **says}, "created_at": "2026-05-10T18:00:00+00:00"}
    with patch("api.services.journal_two.coach.generate_weekly_review", return_value=review), \
         patch("api.services.email_service.send_email", return_value=True) as send_mock:
        ed.send_digest_for_account(user_id="u_dig", account_id=acct["id"], week_start="2026-05-04", conn=db_conn)
    assert ("when only share trades were counted" in send_mock.call_args.args[2]) is told


def test_send_digest_skips_when_no_user_email(db_conn):
    from api.services.journal_two import coach_email_digest as ed
    # Account exists but user_id points to nobody
    from api.services.journal_two import accounts as accounts_service
    accounts_service.get_or_migrate_default_account("u_missing", conn=db_conn)
    acct_id = db_conn.execute(
        "SELECT id FROM j2_accounts WHERE user_id = ? LIMIT 1", ("u_missing",),
    ).fetchone()["id"]

    result = ed.send_digest_for_account(
        user_id="u_missing", account_id=acct_id,
        week_start="2026-05-04", conn=db_conn,
    )
    assert result["sent"] is False
    assert result["reason"] == "no_user_email"


def test_send_digest_idempotent_on_same_week(db_conn):
    from api.services.journal_two import coach_email_digest as ed
    acct = _seed_user_and_account(db_conn)

    fake_review = {"body": "# Week\n\nBody.", "metadata": {"this_weeks_focus": "Focus."}}
    with patch("api.services.journal_two.coach.generate_weekly_review",
               return_value=fake_review), \
         patch("api.services.email_service.send_email",
               return_value=True) as send_mock:
        first = ed.send_digest_for_account(
            user_id="u_dig", account_id=acct["id"],
            week_start="2026-05-04", conn=db_conn,
        )
        second = ed.send_digest_for_account(
            user_id="u_dig", account_id=acct["id"],
            week_start="2026-05-04", conn=db_conn,
        )

    assert first["sent"] is True
    assert second["sent"] is False
    assert second["reason"] == "already_sent"
    # send_email should only have been called once total
    assert send_mock.call_count == 1


def test_send_digest_skips_dead_week(db_conn):
    from api.services.journal_two import coach_email_digest as ed
    acct = _seed_user_and_account(db_conn)

    fake_review = {"body": "", "metadata": {}}
    with patch("api.services.journal_two.coach.generate_weekly_review",
               return_value=fake_review), \
         patch("api.services.email_service.send_email",
               return_value=True) as send_mock:
        result = ed.send_digest_for_account(
            user_id="u_dig", account_id=acct["id"],
            week_start="2026-05-04", conn=db_conn,
        )
    assert result["sent"] is False
    assert result["reason"] == "no_activity"
    assert send_mock.call_count == 0


def test_send_digest_force_bypasses_idempotency(db_conn):
    from api.services.journal_two import coach_email_digest as ed
    acct = _seed_user_and_account(db_conn)

    fake_review = {"body": "# Body", "metadata": {"this_weeks_focus": "F."}}
    with patch("api.services.journal_two.coach.generate_weekly_review",
               return_value=fake_review), \
         patch("api.services.email_service.send_email",
               return_value=True) as send_mock:
        ed.send_digest_for_account(
            user_id="u_dig", account_id=acct["id"],
            week_start="2026-05-04", conn=db_conn,
        )
        forced = ed.send_digest_for_account(
            user_id="u_dig", account_id=acct["id"],
            week_start="2026-05-04", conn=db_conn, force=True,
        )
    assert forced["sent"] is True
    assert send_mock.call_count == 2


# ── Unified ('_all_') weekly digest ──────────────────────────────────────────


def test_send_digest_for_all_sentinel_labels_all_accounts(db_conn):
    from api.services.journal_two import coach_email_digest as ed
    _seed_user_and_account(db_conn)  # creates user + a default account
    captured = {}

    def _capture(to, subject, html):
        captured["html"] = html
        captured["subject"] = subject
        return True

    fake_review = {"body": "# Portfolio week\n\nBody.", "metadata": {}}
    with patch("api.services.journal_two.coach.generate_weekly_review",
               return_value=fake_review), \
         patch("api.services.email_service.send_email", side_effect=_capture):
        result = ed.send_digest_for_account(
            user_id="u_dig", account_id="_all_",
            week_start="2026-05-04", conn=db_conn,
        )
    assert result["sent"] is True
    assert "All Accounts" in captured["html"]


def test_run_unified_skips_when_unified_compass_disabled(db_conn):
    from api.services.journal_two import coach_email_digest as ed
    from api.services.journal_two import unified_coach
    _seed_user_and_account(db_conn)
    unified_coach.get_or_create(db_conn, "u_dig")
    unified_coach.update_state(db_conn, "u_dig", compass_enabled=False)

    with patch("api.services.ai_consent.has_consent", return_value=True), \
         patch("api.services.journal_two.coach.generate_weekly_review",
               return_value={"body": "x", "metadata": {}}), \
         patch("api.services.email_service.send_email",
               return_value=True) as send_mock:
        report = ed.run_unified_for_all_users()
    assert report["sent"] == 0
    assert send_mock.call_count == 0


@pytest.mark.parametrize("said_yes", [True, False])
def test_run_unified_sends_one_per_enabled_user(db_conn, said_yes):
    """...who said yes to AI: without it nothing of theirs is given to a model (App Store 5.1.2(i))."""
    from api.services.journal_two import coach_email_digest as ed
    _seed_user_and_account(db_conn)

    fake_review = {"body": "# Wk\n\nBody.", "metadata": {}}
    with patch("api.services.ai_consent.has_consent", side_effect=lambda uid: said_yes and uid == "u_dig"), \
         patch("api.services.journal_two.coach.generate_weekly_review",
               return_value=fake_review) as write_mock, \
         patch("api.services.email_service.send_email",
               return_value=True) as send_mock:
        report = ed.run_unified_for_all_users()
    assert (report["sent"], report["skipped"]) == ((1, 0) if said_yes else (0, 1))
    assert send_mock.call_count == write_mock.call_count == int(said_yes)
