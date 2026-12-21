from api.services.journal_two.overview import profile_plain


def test_profile_excerpt_drops_title_meta_and_rules_and_leads_sections_in_bold():
    doc = "# Trader Profile\n_Last updated: 2026-12-07 · Compass_\n\n---\n\n## Trading style\nNo trades on record.\n\n## Risk\nUnknown."
    assert profile_plain(doc) == "**Trading style.** No trades on record. **Risk.** Unknown."


def test_plain_text_profile_is_unchanged():
    assert profile_plain("Swing trader, VCPs.") == "Swing trader, VCPs."
    assert profile_plain("") == ""
