# -*- coding: utf-8 -*-
"""The fix desk: the local half of the developers' hand-off (Support, Release 5).

The owner sends a report to the developers from the admin inbox. A coding session on this PC then works from a
brief, and tells the server where the fix stands:

    python -m tools.fix_desk pull                               the open briefs, into the private folder
    python -m tools.fix_desk list                               number, kind, state, page: one line each
    python -m tools.fix_desk picked R-1042                      a session has it
    python -m tools.fix_desk fixed R-1042 --pr 6301 --commit SHA    the fix is merged
    python -m tools.fix_desk live R-1042                        prove it is served, then mark it live
    python -m tools.fix_desk live --all                         the same, for every merged brief

Three rules hold everywhere in this package:

* A brief can hold a member's own words. They are written to the private folder and NOWHERE else: never printed,
  never logged, never put in an error. The private folder is refused when it is inside a git checkout or a folder
  that syncs to a cloud drive (briefs.private_root).
* The credential is the PUSH_SECRET of the owner's shell. It is never a flag, never read from a file and never
  printed. It goes only to https or to this machine, and it never follows a redirect (client.py).
* Nothing here reaches a member. The tool moves a hand-off to picked, merged and live. Telling the reporter is the
  owner's tap in the admin inbox.

Run it from the repository root. No dependency beyond the standard library.
"""
