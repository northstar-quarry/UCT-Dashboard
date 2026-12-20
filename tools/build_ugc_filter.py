"""Build api/data/ugc_filter_terms.json (the community content filter's term list) from a PRIVATE
plain-text list. iOS app program PR-6; the filter is api/services/ugc_filter.py.

⛔ The repository is PUBLIC. The plain-text list never enters it: keep it outside the repo (the
owner's copy: `%USERPROFILE%\\.uct-private\\ugc-filter-terms.txt`). Only the hashes are committed,
and `tests/test_ugc_filter.py` fails if the JSON holds anything but 64-character hex keys.

Input, one term per line, three fields separated by `|`:

    block|hate|<term>          # refused in enforce mode (slurs, threats)
    review|other|<term>        # published, and a moderator is asked to look (strong profanity)

`#` starts a comment. The category is one of the report reasons (spam, harassment, hate, sexual,
violence, impersonation, other). A term may be 1 to 3 words; it is normalised exactly as the
filter normalises posts (`ugc_filter.normalize`), so leetspeak, zero-width characters and
stretched letters in a post still match.

    python tools/build_ugc_filter.py <private-list.txt>            # writes the JSON
    python tools/build_ugc_filter.py <private-list.txt> --check    # exit 1 if the JSON is stale
"""
from __future__ import annotations

import argparse
import json
import pathlib
import sys

REPO = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO))

from api.services import ugc_filter  # noqa: E402

CATEGORIES = ("spam", "harassment", "hate", "sexual", "violence", "impersonation", "other")


def build(lines) -> dict:
    out = {"block": {}, "review": {}}
    for n, raw in enumerate(lines, 1):
        line = raw.split("#", 1)[0].strip()
        if not line:
            continue
        parts = [p.strip() for p in line.split("|", 2)]
        if len(parts) != 3 or parts[0] not in out or parts[1] not in CATEGORIES or not parts[2]:
            raise SystemExit(f"line {n}: expected <block|review>|<category>|<term>")
        words = ugc_filter._WORD.findall(ugc_filter.normalize(parts[2]))
        if not 1 <= len(words) <= 3:
            raise SystemExit(f"line {n}: a term is 1 to 3 words")
        out[parts[0]][ugc_filter.term_hash(parts[2])] = parts[1]
    return {
        "_readme": "SHA-256 of normalised terms (api/services/ugc_filter.py). Built by "
                   "tools/build_ugc_filter.py from a private list; never commit plain text here.",
        "block": dict(sorted(out["block"].items())),
        "review": dict(sorted(out["review"].items())),
    }


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("source")
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args(argv)
    data = build(pathlib.Path(args.source).read_text(encoding="utf-8").splitlines())
    text = json.dumps(data, indent=1) + "\n"
    if args.check:
        current = ugc_filter.TERMS_PATH.read_text(encoding="utf-8") if ugc_filter.TERMS_PATH.exists() else ""
        if current != text:
            print("ugc_filter_terms.json is stale: re-run without --check")
            return 1
        print("ugc_filter_terms.json is current")
        return 0
    ugc_filter.TERMS_PATH.parent.mkdir(parents=True, exist_ok=True)
    ugc_filter.TERMS_PATH.write_text(text, encoding="utf-8", newline="\n")
    print(f"wrote {ugc_filter.TERMS_PATH.relative_to(REPO)}: "
          f"{len(data['block'])} block, {len(data['review'])} review")
    return 0


if __name__ == "__main__":
    sys.exit(main())
