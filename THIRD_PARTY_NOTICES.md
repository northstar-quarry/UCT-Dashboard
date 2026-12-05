# Third-party notices

Attribution for third-party source vendored into this repository, and for third-party
work whose *semantics* were used as a reference while implementing our own.

Policy: [`docs/pine/LICENSING.md`](docs/pine/LICENSING.md).

---

## Vendored source

- **Instrument Sans** (font), The Instrument Sans Project Authors,
  https://github.com/Instrument/instrument-sans, SIL Open Font License 1.1. The web app
  self-hosts Google Fonts' v4 woff2 files (`app/public/fonts/`); the Signature calendar
  cards use static TTF instances of them (`api/services/desk_assets/InstrumentSans*.ttf`,
  made by `tools/build_instrument_sans_ttf.py`: wght pinned at 400/500/600/700, latin and
  latin-ext merged, the tabular-figure cut kept as `InstrumentSansTab-*`). Unchanged
  glyphs. Licence text: `api/services/desk_assets/InstrumentSans-OFL.txt`.

This heading exists before the first entry on purpose. The moment a file is copied in is
exactly when attribution is easiest to skip and hardest to reconstruct later, so the
convention is here waiting rather than being invented under pressure.

When something is vendored, add a row with: what was taken, from where (project + URL +
commit), under which licence, where it now lives in this repo, and what was changed.

## Semantics referenced without copying code

*Nothing yet.*

Reading a permissively-licensed implementation to understand a behaviour — then writing
our own — is not vendoring and usually needs no notice. It is recorded here anyway when
the borrowed idea is substantial enough that a reader of our code would want to know
where it came from.

⛔ **AGPL projects are not read at all** (PineTS, piner, pyne, pinescription,
vela-pinets). Nothing about them belongs in this file, because nothing about them is
permitted to influence this codebase.

## Runtime dependencies with notable licences

Installed from PyPI via `requirements.txt`, not vendored. Listed because one carries an LGPL component.

- **pi-heif** (BSD-3-Clause), HEIC/HEIF decode for imported photos. Its wheels bundle **libheif** and **libde265** (both LGPL-3.0-or-later) as unmodified shared libraries; this is the decode-only build of pillow-heif, with no x265 encoder (GPL) included. Pillow's own wheels bundle libavif for AVIF decode.
- **linkify-it-py** (MIT), the Python port of markdown-it's `linkify-it`; finds bare URLs in imported text on the server.

## Pine Script®

Pine Script® is a trademark of TradingView, Inc. This project is not affiliated with,
endorsed by, or sponsored by TradingView. The mark is used descriptively only, to say
which language an imported indicator is written in.
