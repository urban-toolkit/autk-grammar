import { test, expect, type Page } from '@playwright/test';
import type { MapId } from '@urban-toolkit/autk-grammar';
import type { BasemapSpec, DataSourceSpec, MapSpec } from '@urban-toolkit/the-urban-grammar';
import { serveExtensions, type ExtensionRequests } from './duckdb-extensions';
import { exampleTiles, layerById, openTestPage, pickMiddle, runListening, runSpec, serveTiles, tileAt } from './test-page';

// Selecting the tiles of a basemap, and asking for them by their edges, which need an autk-map that can do both. npm has
// none yet, so only the `vendored` leg of the E2E workflow collects this file, which runs it with the autk-map of
// tests/vendor (see tests/playwright.config.ts). With another autk-map every test here fails.

let pageErrors: string[] = [];
let extensionRequests: ExtensionRequests = { served: [], missing: [] };

test.beforeEach(async ({ page }) => {
    pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    extensionRequests = await serveExtensions(page);
    await serveTiles(page);
    await openTestPage(page);
});

test.afterEach(() => {
    expect(pageErrors, 'uncaught errors in the page').toEqual([]);
    expect(extensionRequests.missing, 'DuckDB asked for extensions the tests\' copy does not hold: add them to EXTENSIONS in tests/duckdb-extensions.ts').toEqual([]);
});

/**
 * Where every map looks: a third of the way across the grid of web map tiles from the west, and a third of the way down
 * from the north. At every zoom the point lies one or two thirds of the way across its tile, each way. So the middle of
 * a map is well inside a tile, whatever the zoom of the tiles the map draws.
 */
const CENTER: [longitude: number, latitude: number] = [-60, (Math.atan(Math.sinh(Math.PI / 3)) * 180) / Math.PI];

/** A map that looks at `CENTER` from farther out than zoom 15, and draws nothing but a basemap, with the keys `basemap` and `map` add. */
const tileMap = (basemap: Partial<BasemapSpec>, map: Partial<MapSpec> = {}): MapSpec =>
    ({ layerRefs: [], camera: { center: CENTER, zoom: 12 }, ...map, basemap: { source: exampleTiles, ...basemap } });

/** `parcels`: one polygon around `CENTER`. */
const parcels: DataSourceSpec = {
    type: 'geojson',
    outputTableName: 'parcels',
    geojsonObject: {
        type: 'FeatureCollection',
        features: [{
            type: 'Feature',
            properties: { id: 0 },
            geometry: {
                type: 'Polygon',
                coordinates: [[[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([dx, dy]) => [CENTER[0] + dx * 0.02, CENTER[1] + dy * 0.01])],
            },
        }],
    },
};

/**
 * The tile the first map draws at its middle, `[z, x, y]`, once it has drawn every tile in view. Its zoom is the one the
 * map draws, which the test checks to be coarser than `pickZoom`; its column and row come from the camera's center.
 */
async function tileInTheMiddle(page: Page, pickZoom: number, title = 'Basemap'): Promise<number[]> {
    const stats = () => page.evaluate((id) => window.grammar.maps[0].getTileStats(id), title);
    await expect.poll(async () => {
        const now = await stats();
        return now !== null && now.selectedTiles > 0 && now.readyTiles === now.selectedTiles;
    }, 'every tile in view is drawn').toBe(true);
    const zoom = (await stats())!.zoom!;
    expect(zoom, 'the map draws tiles coarser than pickZoom').toBeLessThan(pickZoom);
    return tileAt(...CENTER, zoom);
}

/** The numbers of the tiles of `pickZoom` inside the tile `[z, x, y]`, in increasing order. */
function numbersInside([z, x, y]: number[], pickZoom: number): number[] {
    const side = 2 ** (pickZoom - z);
    return Array.from({ length: side * side }, (_, i) => (y * side + Math.floor(i / side)) * 2 ** pickZoom + x * side + (i % side));
}

/** Half the side of the square EPSG:3857 draws the world in, in meters. */
const HALF_WORLD = 20037508.342789244;

/** The west, south, east and north edges of the tile `[z, x, y]`, in EPSG:3857 meters. */
function edgesOf([z, x, y]: number[]): number[] {
    const side = (2 * HALF_WORLD) / 2 ** z;
    return [x * side - HALF_WORLD, HALF_WORLD - (y + 1) * side, (x + 1) * side - HALF_WORLD, HALF_WORLD - y * side];
}

/** Whether an address asks for the tile `[z, x, y]` by its edges, to within a millimeter: `bbox` holds them in order. */
function asksFor(address: string, tile: number[]): boolean {
    const asked = new URL(address).searchParams.get('bbox')!.split(',').map(Number);
    return asked.length === 4 && edgesOf(tile).every((edge, i) => Math.abs(edge - asked[i]) < 0.001);
}

/** The numbers of the tiles a basemap of the map on #canvasId holds selected, in increasing order. */
async function selectedTiles(page: Page, title = 'Basemap', canvasId = 'map0'): Promise<number[]> {
    return (await layerById(page, canvasId))[title].highlightedIds!.sort((a, b) => a - b);
}

test('selects every tile of pickZoom inside the tile under a double-click, drops them at the next, and completes a block selected in part', async ({ page }) => {
    await runListening(page, { map: tileMap({ isPick: true, pickZoom: 17 }, { id: 'photo' }) });
    const block = numbersInside(await tileInTheMiddle(page, 17), 17);
    const reported = (selection: number[]) => ({ mapId: 'photo', layerId: 'Basemap', selection });

    expect(await pickMiddle(page)).toEqual(reported(block));
    expect(await selectedTiles(page)).toEqual(block);
    expect(await pickMiddle(page)).toEqual(reported([]));
    expect(await selectedTiles(page)).toEqual([]);

    // Two tiles of the block, and tile 0, in the far northwest, out of sight. The pick adds the rest of the block, and its
    // event gives every tile the basemap holds selected, not only those it added.
    await page.evaluate((tiles) => window.grammar.highlightOnMap('Basemap', tiles), [0, block[1], block[2]]);
    expect(await pickMiddle(page)).toEqual(reported([0, ...block]));
    // The call sent no event of its own.
    expect(await page.evaluate(() => window.pickings.length)).toBe(3);
});

test("selects the tiles of pickedComps from the start, without an event, by their numbers at the source's finest zoom when there is no pickZoom", async ({ page }) => {
    // A tile in the middle of the map, and the last of zoom 15, in the far southeast.
    const [, x, y] = tileAt(...CENTER, 15);
    const [middle, last] = [y * 2 ** 15 + x, 4 ** 15 - 1];
    await runListening(page, {
        map: tileMap({ source: { ...exampleTiles, maxZoom: 15 }, title: 'Photo', isPick: true, pickedComps: [middle, last] }),
    });
    expect((await layerById(page)).Photo.isPick).toBe(true);
    expect(await selectedTiles(page, 'Photo')).toEqual([middle, last]);

    // The first event is the first pick's, which completes the block at zoom 15. It names the basemap by its own title, and
    // the map, which has no id, by its index.
    const block = numbersInside(await tileInTheMiddle(page, 15, 'Photo'), 15);
    expect(block).toContain(middle);
    expect(await pickMiddle(page)).toEqual({ mapId: 0, layerId: 'Photo', selection: [...block, last] });
    expect(await page.evaluate(() => window.pickings.length)).toBe(1);

    // autk-map would leave a number past the zoom's last tile out without a word.
    await expect(runSpec(page, { map: tileMap({ source: { ...exampleTiles, maxZoom: 15 }, isPick: true, pickedComps: [last + 1] }) }))
        .rejects.toThrow(`Map 0: the basemap's pickedComps names tile ${last + 1}, but the tiles of zoom 15, its source's finest, used without a pickZoom, are numbered from 0 to ${last}.`);
});

test('asks for each tile by its edges, beside its numbers or alone, and selects the tiles as any others', async ({ page }) => {
    const asked: string[] = [];
    page.on('request', (request) => {
        if (request.url().startsWith('https://tiles.example.test/')) asked.push(request.url());
    });

    // Beside the numbers, each request holds the edges of the tile its path names.
    const beside = 'https://tiles.example.test/{z}/{x}/{y}.png?bbox={bbox-epsg-3857}';
    await runSpec(page, { map: tileMap({ source: { ...exampleTiles, urlTemplate: beside } }) });
    await tileInTheMiddle(page, 17);
    expect(asked.length).toBeGreaterThan(0);
    const wrong = asked.filter((address) => !asksFor(address, new URL(address).pathname.match(/\d+/g)!.map(Number)));
    expect(wrong, 'requests whose edges are not those of their tile').toEqual([]);

    // Alone, as a server that is asked for a box takes them: the map draws every tile in view, asks for the one at its
    // middle by its edges, and a double-click there selects the tiles inside it.
    const alone = 'https://tiles.example.test/image?bbox={bbox-epsg-3857}&size=256,256';
    await runListening(page, { map: tileMap({ source: { ...exampleTiles, urlTemplate: alone }, isPick: true, pickZoom: 17 }) });
    const middle = await tileInTheMiddle(page, 17);
    const boxes = asked.filter((address) => address.startsWith('https://tiles.example.test/image?'));
    expect(boxes.some((address) => asksFor(address, middle)), 'a request for the tile at the middle of the map').toBe(true);
    expect((await pickMiddle(page)).selection).toEqual(numbersInside(middle, 17));
});

test("lights and clears tiles by a call with a basemap's title, on every map or on the one mapId names, unless a layer draws a table of that name", async ({ page }) => {
    const highlight = (name: string, tiles: number[], mapId?: MapId) =>
        page.evaluate(([n, t, id]) => window.grammar.highlightOnMap(n, t, id), [name, tiles, mapId] as const);
    const clear = (name: string, mapId?: MapId) =>
        page.evaluate(([n, id]) => window.grammar.clearHighlightOnMap(n, id), [name, mapId] as const);
    const lit = async () => [await selectedTiles(page, 'Photo', 'map0'), await selectedTiles(page, 'Photo', 'map1')];

    const photo = { title: 'Photo', pickZoom: 17 };
    await runListening(page, { map: [tileMap(photo, { id: 'before' }), tileMap(photo, { id: 'after' })] });
    await highlight('Photo', [5, 6]);
    expect(await lit()).toEqual([[5, 6], [5, 6]]);
    await highlight('Photo', [7], 'after');
    expect(await lit()).toEqual([[5, 6], [7]]);
    await highlight('Photo', [8], 0);
    expect(await lit()).toEqual([[8], [7]]);
    await clear('Photo', 'before');
    expect(await lit()).toEqual([[], [7]]);
    // Neither basemap has this title.
    await highlight('Basemap', [9]);
    expect(await lit()).toEqual([[], [7]]);
    await highlight('Photo', [9]);
    await clear('Photo');
    expect(await lit()).toEqual([[], []]);
    expect(await page.evaluate(() => window.pickings), 'a call sends no event').toEqual([]);

    // The first map draws a table named as the second map's basemap: the name means the table, whatever map is named.
    await runSpec(page, { data: [parcels], map: [{ layerRefs: [{ dataRef: 'parcels' }] }, tileMap({ title: 'parcels', pickZoom: 17 })] });
    await highlight('parcels', [0]);
    await highlight('parcels', [0], 1);
    expect((await layerById(page, 'map0')).parcels.highlightedIds).toEqual([0]);
    expect(await selectedTiles(page, 'parcels', 'map1')).toEqual([]);
});

test("reports an empty selection when the map's menu switches Click off on the basemap", async ({ page }) => {
    await runListening(page, { map: tileMap({ isPick: true, pickZoom: 17, pickedComps: [5] }, { id: 'photo' }) });
    expect(await selectedTiles(page)).toEqual([5]);
    // A layer's button in the menu goes from Click to Hover + Click, and from there to neither.
    await page.locator('#stage [id^="autkMapUi-"]').click();
    await page.getByRole('button', { name: 'Basemap: Click. Switch to Hover + Click' }).click();
    await page.getByRole('button', { name: 'Basemap: Hover + Click. Switch to Interaction only' }).click();
    await expect.poll(() => page.evaluate(() => window.pickings)).toEqual([{ mapId: 'photo', layerId: 'Basemap', selection: [] }]);
    expect((await layerById(page)).Basemap).toMatchObject({ isPick: false, highlightedIds: [] });
});

test('leaves the picks to a layer that picks, and refuses the pickedComps of a basemap that does not', async ({ page }) => {
    const basemap = { isPick: true, pickZoom: 17 };
    await runListening(page, { data: [parcels], map: tileMap(basemap, { layerRefs: [{ dataRef: 'parcels', isPick: true }] }) });
    const layers = await layerById(page);
    expect([layers.parcels.isPick, layers.Basemap.isPick]).toEqual([true, false]);
    await tileInTheMiddle(page, 17);
    expect(await pickMiddle(page)).toEqual({ mapId: 0, layerId: 'parcels', selection: [0] });
    expect(await selectedTiles(page)).toEqual([]);

    await expect(runSpec(page, { data: [parcels], map: tileMap({ ...basemap, pickedComps: [5] }, { layerRefs: [{ dataRef: 'parcels', isPick: true }] }) }))
        .rejects.toThrow('Map 0: the basemap\'s pickedComps draws tiles as selected, but layer "parcels" sets isPick too: set it on the basemap alone, since autk-map lets one layer of a map pick.');
    // The layer does not set isPick here: the plot linked to it makes it pick.
    await expect(runSpec(page, {
        data: [parcels],
        map: tileMap({ ...basemap, pickedComps: [5] }, { layerRefs: [{ dataRef: 'parcels' }] }),
        plot: { dataRef: 'parcels', mark: 'table', axis: ['id'], mapRef: 'parcels', events: ['click'] },
    })).rejects.toThrow('Map 0: the basemap\'s pickedComps draws tiles as selected on the layer that picks, but a link or a plot\'s mapRef made layer "parcels" of the map pick: autk-map lets one layer of a map pick.');
});
