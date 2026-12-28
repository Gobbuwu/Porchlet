# Licence texts for the release notices

`scripts/release/make-notices.py` appends `<licence id>.txt` to the notices when a component is under that licence, because npm packages may ship without the text (#257).

| File | Source | SHA-256 |
|---|---|---|
| `LGPL-3.0-or-later.txt` (LGPL-3.0, then the GPL-3.0 it refers to) | <https://raw.githubusercontent.com/spdx/license-list-data/v3.27.0/text/LGPL-3.0-or-later.txt> | `996af0513df21f7496288951c41428a03c174e9e4a9d63665c57d670f845ccb1` |

Copied unchanged from the SPDX licence list. A new GPL-family licence needs its text here, or the notices step fails.
