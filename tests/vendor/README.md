# An autk-map whose tiles can be selected

`urban-toolkit-autk-map-5.0.0-curio.1.tgz` is autk-map 5.0.0 with two changes that no autk-map on npm has yet, both proposed to Autark in [urban-toolkit/autark#162](https://github.com/urban-toolkit/autark/pull/162):

- People can select the tiles of a tile layer.
- When the map's menu clears a selection, the map sends its click event with an empty selection.

The `vendored` leg of the E2E workflow (`.github/workflows/e2e.yml`) unpacks the tarball in place of npm's autk-map and runs the browser tests with it, those of `tests/basemap-tiles.spec.ts` included, which select the tiles of a basemap. Nothing else reads this folder, and no package ships it.

Once Autark releases the changes, this folder and the leg go, and `tests/playwright.config.ts` collects `basemap-tiles.spec.ts` with the other tests.
