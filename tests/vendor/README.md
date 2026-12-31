# Two Autark packages with what no release has yet

The `vendored` leg of the E2E workflow (`.github/workflows/e2e.yml`) unpacks both in place of npm's copies and runs the tests that need them. Nothing else reads this folder, and no package ships it.

Once Autark releases the changes of a package, its tarball goes and `tests/playwright.config.ts` collects its test file with the others. With the last one, the leg and this folder go too.

## An autk-map whose tiles can be selected, and asked for by their edges, with a lens people drag

`urban-toolkit-autk-map-5.0.0-curio.6.tgz` is autk-map 5.0.0 with changes that no autk-map on npm has yet. `tests/basemap-tiles.spec.ts` needs it, which selects the tiles of a basemap and asks for them by their edges, and so does `tests/lens.spec.ts`, which drags a map's lens. With npm's, a run refuses a lens, which `tests/grammar.spec.ts` shows. The lens is [urban-toolkit/autark#178](https://github.com/urban-toolkit/autark/pull/178), and the other changes are on Autark's main:

- People can select the tiles of a tile layer.
- When the map's menu clears a selection, the map sends its click event with an empty selection.
- Picks have small fixes, such as dropping a double-click on a hidden layer rather than keeping it until the layer shows again.
- The address of a tile source can name each tile by its edges, `{bbox-epsg-3857}`, instead of `{z}`, `{x}` and `{y}` or beside them.
- A map can hold a lens, which people drag and which the layers in it are drawn inside alone. An outline that runs behind the camera of a tilted map is drawn up to there.
- A message about a tile that failed to load leaves out the query of its address.
- Flow arrows and the shapes of autk-map's own drawing tools are drawn in the canvas, where 5.0.0 lays an SVG over it, and borders and thin lines stay whole on terrain.
- A raster is colored once, when it is drawn, and the color beside its empty parts fades out, where 5.0.0 draws a dark line.

SHA-256: `6a3d72c6796973c95b0ae60862ac93044d2c677cfe01d3f97c382e0673db6465`

## An autk-compute that takes the looks themselves, counts classes and pixels, and takes pictures from the sun

`urban-toolkit-autk-compute-5.0.0-curio.2.tgz` is autk-compute 5.0.0 with changes that no autk-compute on npm has yet. `tests/impact.spec.ts` needs it, whose render passes look each row's own way and count by class, and whose impact passes count each building's pixels, and so does `tests/shade.spec.ts`, whose passes measure shade. With npm's, a run refuses them, which `tests/grammar.spec.ts` shows.

- A pass can take its looks one by one, `viewpoints.samples`, in place of a strategy and a sampling.
- A layer can count under a name of its own, `countAs`, in place of its type.
- A count of objects can add up each one's pixels, `coverage: 'tile-pixels'`, as Autark's main does.
- A pass hands the GPU its work in smaller pieces, so a long one does not hang the page. The numbers stay the same.
- `ComputeRender` takes pictures of a mesh from given directions, such as the sun's, and says which points it hides from each, and `ComputeRaycast` follows rays through it, as both do on Autark's main. `GpuWorkspace` keeps their answers on the graphics card for the next kernel.

SHA-256: `5ccc696caa6ef08a63cff09d2e21286ee9896efba0df2c2765a4910342bc2b9e`
