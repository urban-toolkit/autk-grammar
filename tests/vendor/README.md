# An autk-map whose tiles can be selected

`urban-toolkit-autk-map-5.0.0-curio.1.tgz` is autk-map 5.0.0 with changes that no autk-map on npm has yet. They are proposed to Autark in [urban-toolkit/autark#162](https://github.com/urban-toolkit/autark/pull/162), or already on its main:

- People can select the tiles of a tile layer.
- When the map's menu clears a selection, the map sends its click event with an empty selection.
- Picks have small fixes, such as dropping a double-click on a hidden layer rather than keeping it until the layer shows again.

SHA-256: `9cff56b92b6e097ceb690672ec80a0ed81562433f95846c8a5d20e329a1d3865`

The `vendored` leg of the E2E workflow (`.github/workflows/e2e.yml`) unpacks the tarball in place of npm's autk-map and runs `tests/basemap-tiles.spec.ts` with it, which selects the tiles of a basemap. Nothing else reads this folder, and no package ships it.

Once Autark releases the changes, this folder and the leg go, and `tests/playwright.config.ts` collects `basemap-tiles.spec.ts` with the other tests.
