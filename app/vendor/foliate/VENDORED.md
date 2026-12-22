# foliate-js (vendored)

- Source: https://github.com/johnfactotum/foliate-js
- Commit: 78914aef4466eb960965702401634c2cb348e9b1 (2026-05-01)
- Licence: MIT (see LICENSE). Bundles zip.js (BSD-3-Clause), fflate (MIT), PDF.js (Apache-2.0).

Local changes are marked `DOGEAR PATCH`. In `paginator.js`:
1. Touch drags are ignored while text is selected, so extending a selection doesn't turn the page.
2. A tap without movement no longer triggers a page snap.
3. Layout callbacks are ignored while their page frame is loading or after it is removed.

In `fixed-layout.js`: jumping between two pages of an open spread now reports the new location.
In `view.js`: a location is 150 bytes instead of 1500, so the number moves on every page.

Source maps for PDF.js are left out to keep the offline download small.
