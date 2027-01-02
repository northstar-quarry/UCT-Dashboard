"""One note for each day (2027-01-02): the words that still stand in the Calendar's own row of a day, and how they get into the day's note.

What must never happen: a word is lost, a word stands there twice, a word is put where somebody else can read it, or something is written while
a member only looks."""
import json
import threading
import uuid

import pytest

from api.services.auth_db import get_connection, init_db
from api.services.auth_service import create_user
from api.services.journal_two import calendar as cal, note_daily, note_publish, note_shares, notes
from api.services.journal_two.note_personal_api import PersonalApiError, append_markdown, stored_doc

DAY = "2026-11-12"                                      # a Thursday
OLD = ("2026-11-12T13:05:00+00:00", "2026-11-12T22:40:00+00:00")


@pytest.fixture
def member():
    init_db()
    return create_user(f"dayword_{uuid.uuid4()}@example.com", "p")["id"]


@pytest.fixture
def conn():
    c = get_connection()
    try:
        yield c
    finally:
        c.close()


def box(uid, day=DAY, *, dated=None, **texts):
    """Write into the four boxes, as the old page does (or the voice)."""
    cal.upsert_day_notes(uid, day, texts)
    if dated:
        c = get_connection()
        c.execute("UPDATE j2_day_notes SET created_at = ?, updated_at = ? WHERE user_id = ? AND date = ?", (*dated, uid, day))
        c.commit()
        c.close()


def row_of(uid, day=DAY):
    c = get_connection()
    try:
        r = c.execute("SELECT * FROM j2_day_notes WHERE user_id = ? AND date = ?", (uid, day)).fetchone()
        return dict(r) if r else None
    finally:
        c.close()


def waits(uid, day=DAY):
    return {w["key"]: w["lines"] for w in cal.words_waiting(uid, day)}


def p(text=None):
    return {"type": "paragraph", **({"content": [{"type": "text", "text": text}]} if text else {})}


def h(text, level=2):
    return {"type": "heading", "attrs": {"level": level}, "content": [{"type": "text", "text": text}]}


RULE = {"type": "horizontalRule"}


def body_of(uid, note_id):
    return notes.get_note(uid, note_id)["bodyJson"]["content"]


def note_with(uid, *blocks, day=DAY):
    made = note_daily.open_daily_note(uid, day)["note"]
    return notes.update_note(uid, made["id"], {"bodyJson": {"type": "doc", "content": list(blocks)}}) if blocks else made


def all_notes(uid):
    c = get_connection()
    try:
        return [dict(r) for r in c.execute("SELECT * FROM j2_notes WHERE user_id = ? ORDER BY created_at", (uid,))]
    finally:
        c.close()


def move(uid, day=DAY, **how):
    return note_daily.add_calendar_words(uid, day, **how)


# ── what waits ───────────────────────────────────────────────────────────────

def test_every_line_that_is_not_in_the_note_waits(member):
    box(member, prepNotes="Watch NVDA over 450\r\n\r\n  Stop 441  \n", recapNotes="Sold too early.\n\nNext time half at 2R", notes="\n  \n")
    assert cal.words_waiting(member, DAY) == [
        {"key": "prepNotes", "name": "Pre-market prep", "lines": ["Watch NVDA over 450", "Stop 441"]},
        {"key": "recapNotes", "name": "Post-market recap", "lines": ["Sold too early.", "Next time half at 2R"]},
    ]
    assert cal.words_waiting(member, "2026-11-13") == []


def test_a_line_that_is_there_twice_has_to_be_moved_twice(member, conn):
    box(member, midDayNotes="Mistake: chased\nMistake: chased")
    cal.remember_moved(conn, member, DAY, [("mid_day_notes", "midDayNotes", "Mid-day review", ["Mistake: chased"])])
    conn.commit()
    assert waits(member) == {"midDayNotes": ["Mistake: chased"]}
    cal.remember_moved(conn, member, DAY, [("mid_day_notes", "midDayNotes", "Mid-day review", ["Mistake: chased"])])
    conn.commit()
    assert waits(member) == {}


def test_a_tick_or_a_picture_is_no_new_word(member):
    box(member, prepNotes="Plan")
    assert move(member)["state"] == "done"
    box(member, rules=[{"id": "r1", "label": "Wait for the open", "checked": True}])
    assert waits(member) == {} and row_of(member)["prep_notes"] == "Plan"


# ── the move ─────────────────────────────────────────────────────────────────

def test_a_day_without_a_note_gets_one_with_the_dates_of_its_words(member):
    box(member, dated=OLD, prepNotes="Watch NVDA over 450\nStop 441", recapNotes="Sold too early.\n\nNext time half at 2R")
    before = row_of(member)
    out = move(member)
    assert out["state"] == "done"
    note = out["note"]
    assert note["title"] == "2026-11-12 · Thursday" and note["dailyDate"] == DAY
    assert (note["createdAt"], note["updatedAt"]) == OLD
    assert note["bodyJson"]["content"] == [
        h("Pre-market prep"), p("Watch NVDA over 450"), p("Stop 441"),
        h("Post-market recap"), p("Sold too early."), p("Next time half at 2R"),
    ]
    held = all_notes(member)
    assert len(held) == 1 and held[0]["account_id"] is None and held[0]["folder_id"]
    after = row_of(member)
    assert {k: v for k, v in after.items() if not k.startswith("moved_")} == {k: v for k, v in before.items() if not k.startswith("moved_")}
    assert waits(member) == {}


def test_words_go_to_the_end_of_a_note_and_nothing_in_it_changes(member):
    mine = [h("My day", 1), p("NVDA over 182.50"), {"type": "taskList", "content": [
        {"type": "taskItem", "attrs": {"checked": True}, "content": [p("Stops in before the open")]}]}, p()]
    note = note_with(member, *mine)
    box(member, midDayNotes="Flat by noon", notes="Slept badly")
    out = move(member)
    assert out["state"] == "done" and out["note"]["id"] == note["id"]
    assert body_of(member, note["id"]) == [*mine, RULE, h("Mid-day review"), p("Flat by noon"), h("General notes"), p("Slept badly")]
    assert out["note"]["updatedAt"] > note["updatedAt"] and out["note"]["createdAt"] == note["createdAt"]
    kept = get_connection().execute("SELECT body_json FROM j2_note_versions WHERE note_id = ? ORDER BY created_at DESC LIMIT 1", (note["id"],)).fetchone()
    assert json.loads(kept["body_json"])["content"] == mine


def test_an_empty_note_takes_the_words_without_a_line_before_them(member):
    note = note_with(member, p())
    box(member, notes="Quiet day")
    assert move(member)["note"]["id"] == note["id"]
    assert body_of(member, note["id"]) == [h("General notes"), p("Quiet day")]


def test_a_second_press_writes_nothing(member):
    box(member, prepNotes="Plan")
    first = move(member)["note"]
    row = row_of(member)
    assert move(member) == {"state": "nothing", "note": None}
    assert notes.get_note(member, first["id"])["updatedAt"] == first["updatedAt"] and row_of(member) == row and len(all_notes(member)) == 1


def test_presses_at_the_same_time_make_one_note_with_each_line_once(member):
    box(member, prepNotes="a\nb\nc")
    gate, out = threading.Barrier(4), []

    def press():
        gate.wait()
        out.append(move(member)["state"])

    hands = [threading.Thread(target=press) for _ in range(4)]
    [t.start() for t in hands]
    [t.join() for t in hands]
    assert sorted(out) == ["done", "nothing", "nothing", "nothing"]
    (only,) = all_notes(member)
    assert json.loads(only["body_json"])["content"] == [h("Pre-market prep"), p("a"), p("b"), p("c")]


@pytest.mark.parametrize("has_note", [False, True])
def test_an_error_between_memory_and_note_leaves_neither(member, monkeypatch, has_note):
    if has_note:
        note_with(member, p("Mine"))
    box(member, prepNotes="Plan")
    notes_before, row_before = all_notes(member), row_of(member)

    def broken(*a, **k):
        raise RuntimeError("the lights went out")

    monkeypatch.setattr(notes, "_sync_note_sidecars", broken)
    with pytest.raises(RuntimeError):
        move(member)
    assert all_notes(member) == notes_before and row_of(member) == row_before and waits(member) == {"prepNotes": ["Plan"]}


def test_a_part_that_was_copied_by_hand_is_not_put_in_again(member):
    note = note_with(member, p("Watch   NVDA over 450"), {"type": "bulletList", "content": [{"type": "listItem", "content": [p("Stop 441")]}]})
    box(member, prepNotes="Watch NVDA over 450\nStop 441", recapNotes="Sold too early")
    move(member)
    assert body_of(member, note["id"])[2:] == [RULE, h("Post-market recap"), p("Sold too early")]
    assert waits(member) == {}


def test_when_all_of_it_was_copied_by_hand_the_note_is_not_touched(member):
    note = note_with(member, p("Stop 441"))
    box(member, prepNotes="Stop 441")
    assert move(member) == {"state": "nothing", "note": None}
    assert notes.get_note(member, note["id"])["updatedAt"] == note["updatedAt"] and waits(member) == {}


@pytest.mark.parametrize("block", [
    h("Followed my plan"),
    {"type": "taskList", "content": [{"type": "taskItem", "attrs": {"checked": False}, "content": [p("Followed my plan")]}]},
])
def test_a_heading_or_a_rule_to_tick_with_the_same_words_is_no_copy(member, block):
    note = note_with(member, block, p())
    box(member, recapNotes="Followed my plan")
    assert move(member)["state"] == "done"
    assert body_of(member, note["id"])[-2:] == [h("Post-market recap"), p("Followed my plan")]


def test_two_old_tabs_lose_no_line(member):
    """Each tab sends its whole box. What the first had saved is in the note; the other never saw it and saves without it."""
    box(member, recapNotes="a\nb\nc")
    move(member)
    box(member, recapNotes="a\nb\nd")
    assert waits(member) == {"recapNotes": ["d"]}
    out = move(member)["note"]
    assert out["bodyJson"]["content"] == [h("Post-market recap"), p("a"), p("b"), p("c"), RULE, h("Post-market recap"), p("d")]


def test_a_note_in_the_trash_gives_its_day_to_a_new_one(member):
    old = note_with(member, p("Gone"))
    notes.delete_note(member, old["id"])
    box(member, notes="Still here")
    out = move(member)["note"]
    assert out["id"] != old["id"] and out["bodyJson"]["content"] == [h("General notes"), p("Still here")]
    notes.delete_note(member, out["id"])                # and what was moved stays moved when its note goes too
    assert waits(member) == {} and move(member)["state"] == "nothing"


def test_a_bad_day_and_another_members_day(member):
    other = create_user(f"dayword_{uuid.uuid4()}@example.com", "p")["id"]
    box(member, notes="Mine")
    assert move(other) == {"state": "nothing", "note": None} and all_notes(other) == [] and waits(member) == {"notes": ["Mine"]}
    for bad in ("2026-02-30", "20261112", "", None, 5):
        with pytest.raises(note_daily.DailyNoteError):
            move(member, bad)


# ── what keeps the words out of a note ───────────────────────────────────────

def _lock(uid, note_id, c):
    c.execute("UPDATE j2_notes SET locked = 1 WHERE id = ?", (note_id,))


def _link(uid, note_id, c):
    note_shares.create_share(uid, note_id, conn=c)


def _page(uid, note_id, c):
    assert note_publish.publish_note(uid, note_id, conn=c)


def _folder(uid, note_id, c):
    folder = c.execute("SELECT folder_id FROM j2_notes WHERE id = ?", (note_id,)).fetchone()[0]
    assert note_publish.publish_folder(uid, folder, conn=c)


def _expired_page(uid, note_id, c):
    _page(uid, note_id, c)
    c.execute("UPDATE j2_note_publications SET expires_at = '2026-01-01T00:00:00+00:00' WHERE user_id = ?", (uid,))


def _unreadable(uid, note_id, c):
    c.execute("UPDATE j2_notes SET body_json = '{\"type\": \"doc\", \"con' WHERE id = ?", (note_id,))


def _full(uid, note_id, c):
    big = {"type": "doc", "content": [p("x" * (notes.MAX_BODY_JSON_BYTES - 120))]}
    c.execute("UPDATE j2_notes SET body_json = ? WHERE id = ?", (json.dumps(big), note_id))


@pytest.mark.parametrize("make, state", [
    (_lock, "locked"), (_link, "shared"), (_page, "shared"), (_folder, "shared"), (_expired_page, "shared"),
    (_unreadable, "unreadable"), (_full, "full"),
])
def test_the_note_cannot_take_them_and_nothing_changes(member, conn, make, state):
    note = note_with(member, p("Mine"))
    make(member, note["id"], conn)
    conn.commit()
    box(member, prepNotes="Private plan")
    notes_before, row_before = all_notes(member), row_of(member)
    assert move(member) == {"state": state, "note": None}
    assert all_notes(member) == notes_before and row_of(member) == row_before and waits(member) == {"prepNotes": ["Private plan"]}


@pytest.mark.parametrize("make", [_link, _page, _folder, _expired_page])
def test_a_yes_lifts_shared_and_nothing_else(member, conn, make):
    note = note_with(member, p("Mine"))
    make(member, note["id"], conn)
    conn.commit()
    box(member, prepNotes="Plan")
    assert move(member, pressed=True)["state"] == "done"
    assert body_of(member, note["id"])[-1] == p("Plan")
    box(member, prepNotes="Plan\nMore")
    _lock(member, note["id"], conn)
    conn.commit()
    assert move(member, pressed=True)["state"] == "locked"


def test_what_was_taken_back_is_over(member, conn):
    note = note_with(member, p("Mine"))
    _link(member, note["id"], conn)
    _page(member, note["id"], conn)
    conn.execute("UPDATE j2_note_shares SET revoked_at = '2026-12-01T00:00:00+00:00' WHERE user_id = ?", (member,))
    conn.execute("UPDATE j2_note_publications SET revoked_at = '2026-12-01T00:00:00+00:00' WHERE user_id = ?", (member,))
    conn.commit()
    box(member, prepNotes="Plan")
    assert note_publish.others_can_read(conn, member, note["id"]) is False and move(member)["state"] == "done"


def test_a_busy_database_is_said_and_the_words_wait(member, monkeypatch):
    box(member, prepNotes="Plan")
    holder = get_connection()
    holder.execute("BEGIN IMMEDIATE")
    real = note_daily.get_connection

    def impatient():
        c = real()
        c.execute("PRAGMA busy_timeout = 20")
        return c

    monkeypatch.setattr(note_daily, "get_connection", impatient)
    try:
        assert move(member) == {"state": "busy", "note": None}
    finally:
        holder.rollback()
        holder.close()
    assert waits(member) == {"prepNotes": ["Plan"]} and move(member)["state"] == "done"


# ── words that come another way ──────────────────────────────────────────────

def test_words_are_added_in_one_step(member):
    box(member, prepNotes="Plan", rules=[{"id": "r1", "label": "Wait", "checked": False}])
    cal.append_day_words(member, DAY, "Flat by noon", key="midDayNotes")
    cal.append_day_words(member, DAY, "  Mistake: chased ", key="midDayNotes", gap="\n")
    cal.append_day_words(member, DAY, "   ", key="midDayNotes")
    row = row_of(member)
    assert (row["prep_notes"], row["mid_day_notes"]) == ("Plan", "Flat by noon\nMistake: chased") and len(json.loads(row["rules"])) == 1
    cal.append_day_words(member, "2026-11-13", "First words")
    assert waits(member, "2026-11-13") == {"notes": ["First words"]}


def test_a_save_from_the_page_waits_for_the_words_and_keeps_them(member, monkeypatch):
    """The page saves between the read and the write of the voice. Before, the older four texts were written over the page's."""
    box(member, prepNotes="Plan")
    real, saved = cal.upsert_day_notes, threading.Event()

    def slow(uid, date, payload, conn=None):
        if conn is not None:                            # the voice, between its read and its write
            page = threading.Thread(target=lambda: (real(uid, date, {"recapNotes": "From the page"}), saved.set()))
            page.start()
            assert not saved.wait(0.3)                  # it waits for the lock
            out = real(uid, date, payload, conn=conn)
            page.join()
            return out
        return real(uid, date, payload)

    monkeypatch.setattr(cal, "upsert_day_notes", slow)
    cal.append_day_words(member, DAY, "From the voice", key="midDayNotes")
    row = row_of(member)
    assert (row["prep_notes"], row["mid_day_notes"], row["recap_notes"]) == ("Plan", "From the voice", "From the page")


def test_words_sent_again_are_kept_once_and_the_same_words_later_are_new(member):
    for _ in range(3):
        cal.append_day_words(member, DAY, "Typed early\nsecond line", once=True)
    assert waits(member) == {"notes": ["Typed early", "second line"]}
    move(member)
    cal.append_day_words(member, DAY, "Typed early\nsecond line", once=True)
    assert waits(member) == {"notes": ["Typed early", "second line"]}


def test_words_sent_again_with_more_behind_them_stand_once(member):
    """The answer got lost, more was typed, and the device sends both in one text. Before, the first line stood there twice."""
    cal.append_day_words(member, DAY, "Sold half NVDA", once=True)
    cal.append_day_words(member, DAY, "Sold half NVDA\nStop to 182.50", once=True)
    assert waits(member) == {"notes": ["Sold half NVDA", "Stop to 182.50"]}
    cal.append_day_words(member, DAY, "Stop to 182.50\nOut at 185", once=True)
    assert waits(member) == {"notes": ["Sold half NVDA", "Stop to 182.50", "Out at 185"]}
    cal.append_day_words(member, DAY, "Sold half NVDA", once=True)                       # not the last line: said again
    assert waits(member) == {"notes": ["Sold half NVDA", "Stop to 182.50", "Out at 185", "Sold half NVDA"]}


def test_a_part_of_which_one_line_was_copied_by_hand_goes_in_whole(member):
    note = note_with(member, p("Stop 441"))
    box(member, prepNotes="Watch NVDA over 450\nStop 441")
    assert move(member)["state"] == "done"
    assert body_of(member, note["id"]) == [p("Stop 441"), RULE, h("Pre-market prep"), p("Watch NVDA over 450"), p("Stop 441")]


def test_the_spaces_inside_a_line_make_no_other_line(member):
    note = note_with(member, p("Stop 441"))
    box(member, prepNotes="Stop   441")
    move(member)
    assert body_of(member, note["id"]) == [p("Stop 441")] and waits(member) == {}


def test_the_move_remembers_only_this_members_day(member):
    other = create_user(f"dayword_{uuid.uuid4()}@example.com", "p")["id"]
    for uid, day in ((member, DAY), (member, "2026-11-13"), (other, DAY)):
        box(uid, day, prepNotes="Plan")
    move(member)
    assert (waits(member), waits(member, "2026-11-13"), waits(other)) == ({}, {"prepNotes": ["Plan"]}, {"prepNotes": ["Plan"]})


def test_the_same_words_on_another_occasion_go_in_again(member):
    """What an earlier press put into the note is no copy by hand. Before, a mistake that was said again after the press was nowhere."""
    box(member, midDayNotes="Mistake: chased")
    note = move(member)["note"]
    cal.append_day_words(member, DAY, "Mistake: chased", key="midDayNotes", gap="\n")
    assert waits(member) == {"midDayNotes": ["Mistake: chased"]}
    assert move(member)["state"] == "done"
    assert body_of(member, note["id"]) == [h("Mid-day review"), p("Mistake: chased"), RULE, h("Mid-day review"), p("Mistake: chased")]
    box(member, recapNotes="Mistake: chased")
    assert move(member)["state"] == "done" and len(body_of(member, note["id"])) == 8


def test_words_of_the_field_that_come_again_after_the_press_are_not_put_in_again(member):
    """Only the answer got lost: another tab has moved them meanwhile, and the device sends them once more."""
    cal.append_day_words(member, DAY, "Sold half", once=True)
    note = move(member)["note"]
    cal.append_day_words(member, DAY, "Sold half", once=True)
    assert move(member) == {"state": "nothing", "note": None}
    assert body_of(member, note["id"]) == [h("General notes"), p("Sold half")] and waits(member) == {}


def test_the_voice_reads_what_waits_and_never_what_was_moved(member):
    from api.services import voice_journal_tools as voice
    box(member, prepNotes="Old secret plan")
    move(member)
    after = voice.get_my_daily_note(date=DAY, user_id=member)
    assert "secret" not in json.dumps(after)
    assert after["narration"] == f"Your note for {DAY} is in your Notebook. Open it there to read it."
    cal.append_day_words(member, DAY, "Flat by noon", key="midDayNotes")
    later = voice.get_my_daily_note(date=DAY, user_id=member)
    assert later["narration"] == "Mid-day: Flat by noon The rest of your note is in your Notebook."
    assert later["sections"] == [{"label": "Mid-day", "text": "Flat by noon"}]


# ── the mark ─────────────────────────────────────────────────────────────────

def marked(uid):
    c = get_connection()
    try:
        return cal.noted_days(uid, "2026-11-01", "2026-11-30", c)
    finally:
        c.close()


TEMPLATE = {"type": "doc", "content": [h("Plan"), p("What do I want to see?"), p()]}


def test_a_note_that_was_only_opened_is_no_note_and_one_with_a_word_is(member):
    made = notes.create_note(member, {"title": "2026-11-12 · Thursday", "bodyJson": TEMPLATE}, daily_date=DAY)
    assert marked(member) == set()
    notes.update_note(member, made["id"], {"bodyJson": {"type": "doc", "content": [*TEMPLATE["content"][:2], p("A gap and a hold")]}})
    assert marked(member) == {DAY}
    notes.set_note_archived(member, made["id"], True)
    assert marked(member) == {DAY}                      # an archived note still opens
    notes.update_note(member, made["id"], {"bodyJson": {"type": "doc", "content": [p(), p()]}})
    assert marked(member) == set()                      # emptied again


def test_a_picture_alone_counts_and_the_trash_and_the_example_do_not(member, conn):
    made = note_with(member, {"type": "image", "attrs": {"src": "/api/j2/attachments/x/y.png", "alt": ""}})
    assert marked(member) == {DAY}
    conn.execute("UPDATE j2_notes SET import_source = 'sample' WHERE id = ?", (made["id"],))
    conn.commit()
    assert marked(member) == set()
    conn.execute("UPDATE j2_notes SET import_source = NULL WHERE id = ?", (made["id"],))
    conn.commit()
    notes.delete_note(member, made["id"])
    assert marked(member) == set()


def test_the_row_counts_for_its_pictures_its_checklist_and_waiting_words(member):
    box(member, "2026-11-03", rules=[{"id": "r1", "label": "Wait", "checked": False}])
    box(member, "2026-11-04", attachments=[{"id": "a", "kind": "image", "url": "/api/j2/attachments/u/2026-11-04/a.png", "label": "a.png"}])
    box(member, "2026-11-05", notes="Words")
    box(member, "2026-11-06", notes=" \n ")
    assert marked(member) == {"2026-11-03", "2026-11-04", "2026-11-05"}


def test_words_that_were_moved_keep_their_mark_until_the_member_takes_them_out(member):
    box(member, dated=(OLD[0], OLD[0]), notes="Saved once")      # one date, so the note made of it has two equal ones
    note = move(member)["note"]
    assert note["createdAt"] == note["updatedAt"] and marked(member) == {DAY}
    notes.update_note(member, note["id"], {"bodyJson": {"type": "doc", "content": [p()]}})
    assert marked(member) == set()


def test_a_board_reads_the_days_again_when_a_days_note_changes(member, conn):
    from api.services.journal_two.widget_engine import run as boards

    def stamp():
        return boards.data_stamp(conn, member, "trading_days")

    seen = [stamp()]
    for step in (
        lambda: notes.create_note(member, {"title": "Not about a day"}),                    # says nothing about a day
        lambda: note_with(member, p("Words")),
        lambda: notes.delete_note(member, notes.find_daily_note_id(member, DAY, conn)),
        lambda: notes.restore_note(member, conn.execute("SELECT id FROM j2_notes WHERE user_id = ? AND daily_date = ?", (member, DAY)).fetchone()[0]),
        lambda: box(member, prepNotes="Plan"),
        lambda: move(member),
    ):
        step()
        seen.append(stamp())
    assert seen[1] == seen[0] and len(set(seen)) == 6, seen


# ── what the day's page is told ──────────────────────────────────────────────

def test_the_whole_note_in_lines(member):
    target = notes.create_note(member, {"title": "NVDA plan"})
    gone = "0" * 32
    blocks = [
        h("My day", 1), p("A very long line " * 30),
        {"type": "paragraph", "content": [{"type": "text", "text": "One"}, {"type": "hardBreak"}, {"type": "text", "text": "Two, see "},
                                          {"type": "noteLink", "attrs": {"noteId": target["id"]}}, {"type": "text", "text": " and "},
                                          {"type": "noteLink", "attrs": {"noteId": gone}}]},
        {"type": "taskList", "content": [
            {"type": "taskItem", "attrs": {"checked": True}, "content": [p("Stops in"), p("and checked")]},
            {"type": "taskItem", "attrs": {"checked": False}, "content": [p("Size halved")]}]},
        {"type": "bulletList", "content": [{"type": "listItem", "content": [p("Point"), {
            "type": "orderedList", "attrs": {"start": 3}, "content": [{"type": "listItem", "content": [p("third")]}, {"type": "listItem", "content": [p("fourth")]}]}]}]},
        {"type": "table", "content": [
            {"type": "tableRow", "content": [{"type": "tableHeader", "content": [p("Level")]}, {"type": "tableHeader", "content": [p("Why")]}]},
            {"type": "tableRow", "content": [{"type": "tableCell", "content": [p("450")]}, {"type": "tableCell", "content": [p("Breakout"), p("on volume")]}]},
            {"type": "tableRow", "content": [{"type": "tableCell", "content": [p("Setup")]}, {"type": "tableCell", "content": [
                {"type": "image", "attrs": {"src": "/api/j2/attachments/x/in.png", "alt": "", "width": 320}}]}]},
            {"type": "tableRow", "content": [{"type": "tableCell", "content": [p()]}, {"type": "tableCell", "content": [{"type": "widgetEmbed", "attrs": {}}]}]},
            {"type": "tableRow", "content": [{"type": "tableCell", "content": [p()]}, {"type": "tableCell", "content": [p()]}]}]},
        RULE,
        {"type": "image", "attrs": {"src": "/api/j2/attachments/x/y.png", "alt": "NVDA daily"}},
        {"type": "image", "attrs": {"src": "/api/j2/attachments/x/small.png", "alt": "Small", "width": 240, "align": "center"}},
        {"type": "image", "attrs": {"src": "/api/j2/attachments/x/wide.png", "alt": "Wide", "width": 240, "align": "full"}},
        {"type": "image", "attrs": {"src": "import-ref://chart.png"}},
        {"type": "widgetEmbed", "attrs": {"widgetId": "chart", "searchText": "NVDA chart, daily"}}, {"type": "widgetEmbed", "attrs": {}},
        {"type": "attachmentChip", "attrs": {"name": "plan.pdf"}}, {"type": "tableOfContents"},
        {"type": "codeBlock", "content": [{"type": "text", "text": "a = 1\n\nb = 2"}]},
        {"type": "blockquote", "content": [p("Quoted")]}, p(),
    ]
    note_with(member, *blocks)
    got = note_daily.daily_note_glance(member, DAY, full=True)
    assert got["lines"] == [
        {"kind": "heading", "level": 1, "text": "My day"}, {"kind": "text", "text": ("A very long line " * 30).strip()},
        {"kind": "text", "text": "One"}, {"kind": "text", "text": "Two, see NVDA plan and linked note"},
        {"kind": "task", "done": True, "text": "Stops in"}, {"kind": "text", "text": "and checked"}, {"kind": "task", "done": False, "text": "Size halved"},
        {"kind": "item", "text": "Point"}, {"kind": "item", "n": 3, "text": "third"}, {"kind": "item", "n": 4, "text": "fourth"},
        {"kind": "text", "text": "Level · Why"}, {"kind": "text", "text": "450 · Breakout on volume"},
        {"kind": "text", "text": "Setup"}, {"kind": "image", "src": "/api/j2/attachments/x/in.png", "text": "", "width": 320}, {"kind": "block", "text": ""},
        {"kind": "rule", "text": ""}, {"kind": "image", "src": "/api/j2/attachments/x/y.png", "text": "NVDA daily"},
        {"kind": "image", "src": "/api/j2/attachments/x/small.png", "text": "Small", "width": 240, "align": "center"},
        {"kind": "image", "src": "/api/j2/attachments/x/wide.png", "text": "Wide", "align": "full"}, {"kind": "block", "text": ""},
        {"kind": "block", "text": "NVDA chart, daily"}, {"kind": "block", "text": ""}, {"kind": "block", "text": "file: plan.pdf"},
        {"kind": "text", "text": "a = 1"}, {"kind": "text", "text": "b = 2"}, {"kind": "text", "text": "Quoted"},
    ]
    assert {k: got[k] for k in ("locked", "shared", "named", "more")} == {"locked": False, "shared": False, "named": False, "more": False}
    short = note_daily.daily_note_glance(member, DAY)
    assert set(short) == {"id", "title", "lines", "updatedAt"} and len(short["lines"]) == 12 and len(short["lines"][1]["text"]) == 240


def test_a_note_longer_than_the_page_shows_says_so(member):
    note = note_with(member, *[p(f"line {i}") for i in range(note_daily.WHOLE_LINES)], p(), p())
    got = note_daily.daily_note_glance(member, DAY, full=True)
    assert len(got["lines"]) == note_daily.WHOLE_LINES and got["more"] is False
    notes.update_note(member, note["id"], {"bodyJson": {"type": "doc", "content": [p(f"line {i}") for i in range(note_daily.WHOLE_LINES + 1)]}})
    got = note_daily.daily_note_glance(member, DAY, full=True)
    assert len(got["lines"]) == note_daily.WHOLE_LINES and got["more"] is True


def test_the_day_says_that_its_note_is_locked_shared_named_or_unreadable(member, conn):
    note = note_with(member, p("Mine"))
    notes.update_note(member, note["id"], {"title": "The day NVDA broke out"})
    _lock(member, note["id"], conn)
    _link(member, note["id"], conn)
    conn.commit()
    got = note_daily.daily_note_glance(member, DAY, full=True)
    assert (got["locked"], got["shared"], got["named"]) == (True, True, True)
    for title, named in ((note["title"], False), (DAY, False), (f"{note['title']} FOMC, stayed flat", True), (f"{DAY} FOMC day", True)):
        conn.execute("UPDATE j2_notes SET title = ? WHERE id = ?", (title, note["id"]))
        conn.commit()
        assert note_daily.daily_note_glance(member, DAY, full=True)["named"] is named, title
    _unreadable(member, note["id"], conn)
    conn.commit()
    assert note_daily.daily_note_glance(member, DAY, full=True)["lines"] == [{"kind": "block", "text": "This note can’t be read right now."}]


# ── the doors ────────────────────────────────────────────────────────────────

@pytest.fixture
def site(member):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.middleware.auth_middleware import get_current_user
    from api.routers.journal_two import router
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_current_user] = lambda: {"id": member, "role": "user"}
    return TestClient(app)


def test_looking_writes_nothing_and_old_is_there_only_while_words_wait(member, site):
    assert site.get(f"/api/j2/notes/daily?date={DAY}").json() == {"note": None}
    assert site.get(f"/api/j2/notes/daily?date={DAY}&full=1").json() == {"note": None}
    box(member, prepNotes="Plan")
    row = row_of(member)
    want = {"note": None, "old": [{"key": "prepNotes", "name": "Pre-market prep", "lines": ["Plan"]}]}
    for _ in range(3):
        assert site.get(f"/api/j2/notes/daily?date={DAY}&full=1").json() == want
        assert site.get(f"/api/j2/calendar/day/{DAY}").status_code == 200
    assert row_of(member) == row and all_notes(member) == []
    assert site.get(f"/api/j2/notes/daily?date={DAY}&full=2").status_code == 422
    assert site.get("/api/j2/notes/daily?date=2026-02-30").status_code == 400


def test_the_press_through_the_door(member, site):
    box(member, prepNotes="Plan")
    got = site.post("/api/j2/notes/daily/move", json={"date": DAY, "pressed": "yes"}).json()
    read = site.get(f"/api/j2/notes/{got['note']['id']}").json()["note"]
    assert got["state"] == "done" and got["note"] == {k: v for k, v in read.items() if k != "isFavorite"}      # as every save answers
    assert "old" not in site.get(f"/api/j2/notes/daily?date={DAY}&full=1").json()
    assert site.post("/api/j2/notes/daily/move", json={"date": DAY}).json() == {"state": "nothing", "note": None}
    for bad in ({}, {"date": "2026-02-30"}, {"date": 5}):
        assert site.post("/api/j2/notes/daily/move", json=bad).status_code == 400


def test_only_a_plain_yes_puts_words_into_a_shared_note(member, site, conn):
    note = note_with(member, p("Mine"))
    _link(member, note["id"], conn)
    conn.commit()
    box(member, prepNotes="Plan")
    for how in ({}, {"pressed": "true"}, {"pressed": 1}):
        assert site.post("/api/j2/notes/daily/move", json={"date": DAY, **how}).json()["state"] == "shared"
    assert site.post("/api/j2/notes/daily/move", json={"date": DAY, "pressed": True}).json()["state"] == "done"


def test_letters_that_were_typed_too_early_wait_on_their_day(member, site):
    for _ in range(2):
        assert site.post(f"/api/j2/calendar/day/{DAY}/words", json={"text": " First letters \n"}).json() == {"ok": True}
    assert waits(member) == {"notes": ["First letters"]}
    for bad in ({}, {"text": ""}, {"text": "  \n"}, {"text": 5}, {"text": "x" * (cal.MAX_NOTE_CHARS + 1)}):
        assert site.post(f"/api/j2/calendar/day/{DAY}/words", json=bad).status_code == 400
    assert site.post("/api/j2/calendar/day/tomorrow/words", json={"text": "x"}).status_code == 400
    assert waits(member) == {"notes": ["First letters"]}


def test_one_spelling_of_a_day(member, site):
    site.put("/api/j2/calendar/day/20261112/notes", json={"notes": "Words"})
    site.post("/api/j2/calendar/day/20261112/words", json={"text": "More"})
    assert waits(member) == {"notes": ["Words", "More"]}


# ── the folder of the days ───────────────────────────────────────────────────

def test_the_newest_days_are_in_the_side_list_and_first(member, conn):
    from datetime import date, timedelta
    made = note_with(member, day="2026-01-01")
    other = notes.create_folder(member, "Setups")["id"]
    for i in range(1, 230):
        day = (date(2026, 1, 1) + timedelta(days=i)).isoformat()
        for folder in (made["folderId"], other):
            conn.execute("INSERT INTO j2_notes (id, user_id, title, folder_id, created_at, updated_at) VALUES (?, ?, ?, ?, 'x', 'x')",
                         (uuid.uuid4().hex, member, f"{day} · A day", folder))
    conn.commit()
    got = notes.notes_for_folders(member, [made["folderId"], other])
    assert [n["title"][:10] for n in got[made["folderId"]]][:2] == ["2026-08-18", "2026-08-17"] and len(got[made["folderId"]]) == 200
    assert [n["title"][:10] for n in got[other]][:2] == ["2026-01-02", "2026-01-03"]


# ── a note that cannot be read ───────────────────────────────────────────────

@pytest.mark.parametrize("raw, want", [
    (None, {}), ("", {}), ("null", {}), ("{}", {}), ('{"type": "doc"}', {"type": "doc"}), ('{"type": "doc", "con', None), ("[]", None), ('"x"', None),
    ('{"type": "paragraph"}', None), ('{"type": "doc", "content": {"a": 1}}', None),
])
def test_a_stored_body_is_read_or_it_is_said_that_it_cannot_be(raw, want):
    assert stored_doc(raw) == want


def test_nothing_is_added_over_a_note_that_cannot_be_read(member, conn):
    note = note_with(member, p("Mine"))
    _unreadable(member, note["id"], conn)
    conn.commit()
    before = all_notes(member)
    with pytest.raises(PersonalApiError) as said:
        append_markdown(member, note["id"], "New words")
    assert said.value.status == 409 and all_notes(member) == before
