"""One public contact address: patrick@uctintelligence.com (App Store lane I2, owner decision 2026-12-19).

Every member- or public-facing surface (the web app, the static public pages, the emails we send, the
LICENSE in this public repo) names one address. The old ones are retired: the owner's personal Gmail must
never be shown, and contact@ / support@ are not mailboxes we answer. The only phone number shown is the
owner's business line, (612) 730-0632, and only where it already serves founder access.

Mutation proof: put 'contact@uctintelligence.com' back in Landing.jsx, or the Gmail address back in
ComingSoon.jsx or email_service.py -> test_every_shown_address_is_the_one_contact RED.
"""
from __future__ import annotations

import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONTACT = "patrick@uctintelligence.com"
SENDER = "noreply@uctintelligence.com"   # the From: address (Resend), never offered as a contact
PHONE_DIGITS = "6127300632"

# Placeholders, local fixtures and internal accounts: not addresses anyone is told to write to.
PLACEHOLDER_DOMAINS = ("example.com", "email.com", "local.dev", "harness.local", "uctintelligence.internal")

EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[a-z]{2,}")


def _public_files() -> list[Path]:
    out = subprocess.run(
        ["git", "ls-files", "app/src", "app/public", "app/index.html", "LICENSE", "api/services"],
        cwd=ROOT, capture_output=True, text=True, check=True).stdout.split()
    keep = []
    for rel in out:
        p = ROOT / rel
        name = p.name
        if rel.startswith("api/services/") and not ("email" in name and name.endswith(".py")):
            continue   # of the backend, only the modules that write email to members
        if ".test." in name or name.startswith("test_") or "__tests__" in rel or "/fixtures" in rel:
            continue
        if p.suffix.lower() not in (".js", ".jsx", ".ts", ".tsx", ".html", ".py", ".css", ".md", "") or not p.is_file():
            continue
        keep.append(p)
    return keep


def test_the_scan_sees_the_surfaces():
    files = {p.relative_to(ROOT).as_posix() for p in _public_files()}
    for must in ("app/src/pages/ComingSoon.jsx", "app/src/pages/Help.jsx", "app/src/pages/Landing.jsx",
                 "app/public/live-trading-room/privacy.html", "api/services/email_service.py", "LICENSE"):
        assert must in files, must


def test_every_shown_address_is_the_one_contact():
    bad = []
    for p in _public_files():
        text = p.read_text(encoding="utf-8", errors="replace")
        for m in EMAIL.finditer(text):
            addr = m.group(0).lower()
            if addr in (CONTACT, SENDER) or addr.endswith(tuple("@" + d for d in PLACEHOLDER_DOMAINS)):
                continue
            if addr.endswith(".png") or addr.endswith(".jpg") or addr.endswith(".webp") or addr.endswith(".svg"):
                continue   # retina asset names (logo@2x.png)
            line = text.count("\n", 0, m.start()) + 1
            bad.append(f"{p.relative_to(ROOT).as_posix()}:{line}: {addr}")
    assert not bad, "a public surface names an address other than " + CONTACT + ":\n" + "\n".join(bad)


def test_the_contact_is_actually_shown():
    for rel in ("app/src/pages/ComingSoon.jsx", "app/src/pages/Help.jsx", "api/services/email_service.py",
                "app/public/live-trading-room/terms.html"):
        assert CONTACT in (ROOT / rel).read_text(encoding="utf-8"), rel


def test_the_only_phone_number_is_the_business_line():
    seen = []
    for p in _public_files():
        if p.suffix.lower() not in (".jsx", ".html", ".py"):
            continue
        text = p.read_text(encoding="utf-8", errors="replace")
        for m in re.finditer(r'tel:\+?(\d+)|\((\d{3})\) (\d{3})-(\d{4})', text):
            digits = m.group(1) or "".join(m.group(i) for i in (2, 3, 4))
            seen.append((p.relative_to(ROOT).as_posix(), digits[-10:]))
    assert seen, "the scan found no phone number at all: it has gone blind"
    assert {d for _, d in seen} == {PHONE_DIGITS}, seen
