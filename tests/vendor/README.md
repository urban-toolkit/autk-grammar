# An autk-map whose tiles can be selected, and asked for by their edges

`urban-toolkit-autk-map-5.0.0-curio.2.tgz` is autk-map 5.0.0 with changes that no autk-map on npm has yet. They are proposed to Autark in [urban-toolkit/autark#162](https://github.com/urban-toolkit/autark/pull/162) and [urban-toolkit/autark#163](https://github.com/urban-toolkit/autark/pull/163), or already on its main:

- People can select the tiles of a tile layer.
- When the map's menu clears a selection, the map sends its click event with an empty selection.
- Picks have small fixes, such as dropping a double-click on a hidden layer rather than keeping it until the layer shows again.
- The address of a tile source can name each tile by its edges, `{bbox-epsg-3857}`, instead of `{z}`, `{x}` and `{y}` or beside them.
- A message about a tile that failed to load leaves out the query of its address.

SHA-256: `7096765c8f95dea64d677bfc2368cbc46a4773785ca6b7eb3277ed018723f87c`

The `vendored` leg of the E2E workflow (`.github/workflows/e2e.yml`) unpacks the tarball in place of npm's autk-map and runs `tests/basemap-tiles.spec.ts` with it, which selects the tiles of a basemap and asks for them by their edges. Nothing else reads this folder, and no package ships it.

Once Autark releases the changes, this folder and the leg go, and `tests/playwright.config.ts` collects `basemap-tiles.spec.ts` with the other tests.
