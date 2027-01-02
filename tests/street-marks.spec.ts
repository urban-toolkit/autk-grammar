import { test, expect, type Page } from '@playwright/test';
import type { Geometry } from 'geojson';
import type { ComputeSpec, DataSourceSpec, MapLayerSpec, MapSpec, MarkSpec } from '@urban-toolkit/the-urban-grammar';
import { serveExtensions, type ExtensionRequests } from './duckdb-extensions';
import {
    at, block, colorsAt, exampleTiles, ground, inMeters, layerById, mapLayers, openTestPage, pickMiddle, runListening, runSpec, scene, serveTiles, tileOf, type SceneRow,
} from './test-page';

// Pieces of street, what lies near them and their corners, and the marks a map draws along them, which the package
// autk-streets works out. Its own tests hold what each of its options gives; these hold that a document gets it on a page:
// the tables from each source of points, in a workspace and after a pass, and the marks over, under and beside what else a
// map draws, by the rows they are of.

let pageErrors: string[] = [];
let extensionRequests: ExtensionRequests = { served: [], missing: [] };

test.beforeEach(async ({ page }) => {
    pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    extensionRequests = await serveExtensions(page);
    await openTestPage(page);
});

test.afterEach(() => {
    expect(pageErrors, 'uncaught errors in the page').toEqual([]);
    expect(extensionRequests.missing, "DuckDB asked for extensions the tests' copy does not hold").toEqual([]);
});

const line = (...points: Array<[number, number]>): Geometry => ({ type: 'LineString', coordinates: points.map(([x, y]) => at(x, y)) });

/** Two streets of 200 m, and one of 100 m that joins them at their north ends. */
const roads = scene('roads', [
    [line([0, 0], [0, 200]), { name: 'West', lanes: 1 }],
    [line([100, 0], [100, 200]), { name: 'East', lanes: 2 }],
    [line([0, 200], [100, 200]), { name: 'North', lanes: 0 }],
]);
const pieces: DataSourceSpec = { type: 'streets', dataRef: 'roads', outputTableName: 'pieces', density: 2 };
const nearby: DataSourceSpec = { type: 'nearby', dataRef: 'pieces', joinDataRef: 'labels', distance: 70, sum: ['n'] };
const corners: DataSourceSpec = { type: 'corners', dataRef: 'pieces', outputTableName: 'corners', mean: ['n'] };

/** What was seen at three places, `[x, y, n]`: between the two long streets, 10 m past the last of them, and 60 m past it. */
const seen = [[40, 100, 1], [110, 100, 10], [160, 100, 100]];
const wkt = seen.map(([x, y, n]) => ({ place: `POINT(${at(x, y).join(' ')})`, n }));
const byWkt = { geometryColumns: { wktColumnName: 'place', coordinateFormat: 'EPSG:32618' } };
const labels: Record<'GeoJSON' | 'CSV' | 'JSON', DataSourceSpec> = {
    GeoJSON: scene('labels', seen.map(([x, y, n]) => [{ type: 'Point', coordinates: at(x, y) }, { n }])),
    CSV: { type: 'csv', outputTableName: 'labels', csvObject: [['place', 'n'], ...wkt.map(({ place, n }) => [place, n])], ...byWkt },
    JSON: { type: 'json', outputTableName: 'labels', jsonObject: wkt, ...byWkt },
};

/** Some columns of the row that each of a layer's shapes is of, in the order the map numbers them. */
const drawn = (page: Page, layer: string, columns: string[]): Promise<unknown[][]> =>
    page.evaluate(([id, names]) => window.drawnRows('map0', id).map((row) => names.map((name) => row?.[name])), [layer, columns] as const);

for (const [kind, points] of Object.entries(labels)) {
    test(`cuts streets, adds up the points of a ${kind} source near each piece, also one past the last street, and finds the corners`, async ({ page }) => {
        await runSpec(page, {
            workspaces: inMeters,
            data: [roads, points, pieces, nearby, corners],
            map: { layerRefs: [{ dataRef: 'pieces', getFnv: 'n' }, { dataRef: 'corners' }] },
            plot: { dataRef: 'pieces', mark: 'bar', axis: ['piece_id', 'n'] },
        });
        // autk-db has one of the three points, as it cuts a table to the first one, here the streets.
        expect(await page.evaluate(() => window.dbRows('SELECT count(*) AS kept FROM labels'))).toEqual([{ kept: 1 }]);
        expect(await drawn(page, 'pieces', ['name', 'n'])).toEqual([['West', 1], ['West', 1], ['East', 10], ['East', 10], ['North', 0]]);
        // The ends of the two long streets, and where the third meets each: how many pieces, and the mean of theirs.
        expect((await drawn(page, 'corners', ['pieces', 'n'])).sort()).toEqual([[1, 1], [1, 10], [2, 0.5], [2, 5]]);
        expect((await page.evaluate(() => window.plotMarks())).map(({ datum }) => datum?.n)).toEqual([1, 1, 10, 10, 0]);
    });
}

test('measures in meters on the ground, in a workspace of its own, by a column that a pass wrote back', async ({ page }) => {
    const later = { workspace: 'west', after: 'compute' } as const;
    await runSpec(page, {
        // World Mercator, autk-db's own system, in which a meter of this place is 1.32 units.
        data: [
            { ...roads, workspace: 'west' }, { ...labels.CSV, workspace: 'west' },
            { ...pieces, density: { column: 'compute.pieces', domain: [0, 4], range: [0, 4] }, ...later } as DataSourceSpec,
            { ...nearby, distance: 30, ...later } as DataSourceSpec, { ...corners, ...later },
        ],
        compute: [{ workspace: 'west', dataRef: 'roads', attributes: { lanes: 'lanes' }, outputColumnName: 'pieces', wgslFunction: 'return lanes * 2.0;', writeBack: true }],
        map: { workspace: 'west', layerRefs: [{ dataRef: 'pieces' }] },
    });
    // Two pieces for the street of one lane, four for that of two, and none for that of none. The point past the last street
    // is 27 m from the middles of two of them, and 35 units.
    expect((await drawn(page, 'pieces', ['name', 'length', 'n'])).map(([name, length, n]) => [name, Math.round(Number(length)), n])).toEqual([
        ['West', 100, 0], ['West', 100, 0], ['East', 50, 0], ['East', 50, 10], ['East', 50, 10], ['East', 50, 0],
    ]);
    // The two ends of each of the two streets, in the workspace of the pieces.
    expect(await page.evaluate(() => window.dbRows('SELECT count(*) AS ends FROM west.corners'))).toEqual([{ ends: 4 }]);
});

const street = (x: number, properties: Record<string, unknown>): SceneRow => [line([x, 0], [x, 80]), { none: 0, ...properties }];
/** Four streets of 80 m, 40 m apart, after a row without a shape. The first has a value of 0, and the last no `c`. */
const blocks = scene('blocks', [
    [null, { name: 'nowhere', n: 20, m: 1, c: 3 }] as unknown as SceneRow, street(0, { name: 'empty', n: 0, m: 1, c: 3 }),
    street(40, { name: 'low', n: 10, m: 2, c: 1 }), street(80, { name: 'high', n: 20, m: 3, c: 3 }), street(120, { name: 'unknown', n: 20, m: 4, c: null }),
]);
/** The ground around them, and what covers it. */
const [plot, cover] = ['plot', 'cover'].map((name) => scene(name, [[block(-40, 160, -40, 120)]]));
const dot = (x: number, y: number): Geometry => ({ type: 'Point', coordinates: at(x, y) });
/** Three corners, of which the second has no value above 0. */
const crossings = scene('crossings', [[dot(0, 7), { name: 'first', a: 1, b: 3 }], [dot(20, 20), { name: 'none', a: 0, b: 0 }], [dot(-20, -20), { name: 'last', a: 2, b: 2 }]]);

/** Expects the map to have each color of `expected` at its place on the ground, but for what a graphics card rounds. */
async function expectColors(page: Page, name: string, expected: Array<[place: [number, number], color: number[]]>) {
    const colors = await colorsAt(page, expected.map(([[x, y]]) => [...at(x, y), 0]), name);
    expected.forEach(([place, wanted], i) => wanted.forEach((value, channel) =>
        expect(Math.abs(colors[i][channel] - value), `${name}: ${colors[i]} at ${place}, not ${wanted}`).toBeLessThan(4)));
}

test('draws marks above every other flat layer, in the order of layerRefs, each in its color, over the tiles', async ({ page }) => {
    await serveTiles(page);
    const trips: DataSourceSpec = { type: 'csv', outputTableName: 'trips', csvObject: [['x', 'y', 'u', 'v'], [-74.01217, 40.71335, -74.05, 40.69]] };
    await runSpec(page, {
        workspaces: inMeters, data: [plot, blocks, cover, trips],
        map: {
            showUi: false, camera: { zoom: 18.5 }, invalidValueColor: '#00ffff', basemap: { source: exampleTiles },
            // A trip that ends in a region far off begins here, as a disc of 55 m over the two streets in the east.
            regions: [{ name: 'far', color: '#126a82', ring: [[-74.06, 40.68], [-74.04, 40.68], [-74.04, 40.70], [-74.06, 40.70], [-74.06, 40.68]] }],
            flowData: { dataRef: 'trips', origin: ['x', 'y'], destination: ['u', 'v'] },
            layerRefs: [
                { dataRef: 'plot', color: '#d3d3d3' },
                { dataRef: 'blocks', title: 'Bars', getFnv: 'c', colorMapRange: [1, 3], mark: { method: 'rect', orientation: 'perpendicular', height: { column: 'n', range: [0, 30] } } },
                { dataRef: 'blocks', title: 'Lines', color: '#0000ff', mark: { width: 6 } },
                // Loaded after the marks, which lie all in them.
                { dataRef: 'blocks', title: 'Streets', layerType: 'roads', color: '#00ff00', width: 60 }, { dataRef: 'cover', color: '#808080' },
            ],
        },
    });
    // The others as autk-map orders them, by their types, and the marks over them.
    const order = ['Basemap', 'Streets', 'plot', 'cover', 'flow-origins', 'flow-destinations', 'Bars', 'Lines'];
    expect((await mapLayers(page)).map(({ id }) => id)).toEqual(order);
    expect(await drawn(page, 'Bars', ['name'])).toEqual([['low'], ['high'], ['unknown']]);
    const { Bars, Lines } = await layerById(page);
    expect([Bars.type, Bars.showBorders, Lines.type]).toEqual(['polygons', false, 'roads']);
    expect(Lines.polylinesWidthByComponent).toHaveLength(4);
    for (const width of Lines.polylinesWidthByComponent!) expect(width).toBeCloseTo(6, 1);

    // Each bar beside the line in its middle: none for a value of 0, one in the lowest color, one in the highest, and one
    // without a value to color it by.
    const [low, high] = await page.evaluate(() => [1, 3].map((value) => { const { r, g, b } = window.schemeColor(value, 'interpolateReds', [1, 3]); return [r, g, b]; }));
    await expectColors(page, 'marks over every other layer', [
        [[6, 40], [128, 128, 128]], [[45, 40], low], [[90, 40], high], [[130, 40], [0, 255, 255]], [[40, 40], [0, 0, 255]], [[80, 40], [0, 0, 255]],
    ]);

    // The trips are drawn again whenever a region moves, still under the marks.
    await page.evaluate(() => {
        const [map] = window.grammar.maps;
        map.removeLayer('flow-origins');
        map.loadCollection('flow-origins', { type: 'points', collection: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [583410, 4507380] } }] } });
    });
    expect((await mapLayers(page)).map(({ id }) => id)).toEqual(order);
});

test('a pick of a mark selects its row in a linked plot, and a row lights all its marks, and its place on other layers', async ({ page }) => {
    await runListening(page, {
        workspaces: inMeters, data: [scene('spot', [[block(-30, 30, -30, 30)]]), crossings],
        map: {
            id: 'map', showUi: false, camera: { zoom: 20 },
            layerRefs: [{ dataRef: 'spot', color: '#d3d3d3' }, { dataRef: 'crossings', title: 'Corners', pointSize: 1 }, {
                dataRef: 'crossings', title: 'Rings', isPick: true, getFnv: 'column', colorMapDomain: ['a', 'b'], colorMapCategoryColors: ['#ff0000', '#0000ff'],
                mark: { chart: { type: 'ring', columns: ['a', 'b'] } },
            }],
        },
        plot: { id: 'list', dataRef: 'crossings', mark: 'table', axis: ['name', 'a'], events: ['click'] },
        links: [{ source: 'list', target: 'map', layer: 'Rings' }],
    });
    expect(await drawn(page, 'Rings', ['name', 'column', 'value'])).toEqual([['first', 'a', 1], ['first', 'b', 3], ['last', 'a', 2], ['last', 'b', 2]]);
    // What a host reads of the layer: the marks as the map numbers them.
    expect(await page.evaluate(() => window.grammar.mapLayer('crossings')!.collection.features.map(({ properties }) => `${properties?.name} ${properties?.column}`)))
        .toEqual(['first a', 'first b', 'last a', 'last b']);
    const lit = async () => { const { Rings, Corners } = await layerById(page); return [Rings.highlightedIds, Corners.highlightedIds]; };
    const selected = () => page.evaluate(() => [...(window.grammar as any)._plotRegistry.get('list').selection]);

    // The middle of the map is 7 m south of the first corner, in its part for b, which is the second mark.
    await expectColors(page, 'rings', [[[0, 0], [0, 0, 255]]]);
    expect(await pickMiddle(page)).toEqual({ mapId: 'map', layerId: 'Rings', selection: [1] });
    expect(await selected()).toEqual([0]);
    // The plot has a row for the corner without a ring, so its third row is the third corner.
    await page.evaluate(() => window.grammar.setPlotSelection('list', [2]));
    expect(await lit()).toEqual([[2, 3], []]);
    await page.evaluate(() => window.grammar.setPlotSelection('list', [1]));
    expect(await lit()).toEqual([[], []]);
    // A call gives the positions of the layer that picks, and the other layer of the table lights the same row.
    await page.evaluate(() => window.grammar.highlightOnMap('crossings', [3]));
    expect([await lit(), await selected()]).toEqual([[[3], [2]], [2]]);
});

test('numbers marks as the map draws them, without one that is too short for it', async ({ page }) => {
    // The ends of the first bristle are one place to a graphics card, so autk-map draws the other two alone.
    await runSpec(page, {
        workspaces: inMeters, data: [scene('streets', [street(0, { name: 'short', n: 1e-9 }), street(40, { name: 'long', n: 10 }), street(80, { name: 'longer', n: 20 })])],
        map: { id: 'map', layerRefs: [{ dataRef: 'streets', getFnv: 'n', mark: { orientation: 'perpendicular', height: 'n', width: 'n' } }] },
        plot: { id: 'list', dataRef: 'streets', mark: 'table', axis: ['name'], events: ['click'] },
        links: [{ source: 'list', target: 'map' }],
    });
    expect(await page.evaluate(() => [window.drawnCount('map0', 'streets'), window.grammar.mapLayer('streets')!.collection.features.map(({ properties }) => properties?.name)])).toEqual([3, ['long', 'longer']]);
    const lit: unknown[] = [];
    for (const row of [0, 1, 2]) {
        await page.evaluate((id) => window.grammar.setPlotSelection('list', [id]), row);
        lit.push((await layerById(page)).streets.highlightedIds);
    }
    expect(lit).toEqual([[], [0], [1]]);
    // Each has its own width: half of 9 m for half of the greatest value, and 9 m.
    expect((await layerById(page)).streets.polylinesWidthByComponent!.map((width) => Math.round(width * 10) / 10)).toEqual([4.5, 9]);
});

test('stands upright marks on the ground as high as their value, and takes them for no building', async ({ page }) => {
    const house = scene('house', [[block(0, 30, 0, 12), { height: 10, building_id: 'h1' }]], 'buildings');
    const walls = scene('walls', [[line([0, -10], [30, -10]), { building_id: 'h1', n: 10 }], [line([0, 30], [30, 30]), { building_id: 'h1', n: 20 }]]);
    const facades: ComputeSpec = { type: 'windows', dataRef: 'house', rowHeight: 3.5, columns: ['building_id'], outputTableName: 'facades' };
    const bars: MapLayerSpec = { dataRef: 'walls', title: 'Bars', getFnv: 'n', isPick: true, mark: { method: 'rect', orientation: 'upright', height: { column: 'n', range: [0, 40] } } };
    const run = (layerRefs: MapLayerSpec[], more: Partial<MapSpec> = {}) =>
        runSpec(page, { workspaces: inMeters, data: [ground, house, walls], compute: [facades], map: { camera: { zoom: 19, pitch: 50 }, layerRefs, ...more } });
    await run([{ dataRef: 'house' }, bars, { dataRef: 'facades', title: 'Facades', layerType: 'windows', replaces: 'building_id' }]);
    // The windows take the place of the house, and of no bar, though the bars have its building_id too.
    const layers = await layerById(page);
    expect(layers.Bars).toMatchObject({ type: 'buildings', isColorMap: true, skippedIds: [] });
    expect(layers.house.skippedIds).toEqual([0]);
    expect((await page.evaluate(() => window.buildingTops('map0', 'Bars'))).map((top) => Math.round(top!))).toEqual([20, 40]);
    // Each is a wall of 2 m along its whole street.
    const [south] = await page.evaluate(() => window.meshCorners('map0', 'Bars'));
    const extent = (axis: number) => Math.max(...south.map((corner) => corner[axis])) - Math.min(...south.map((corner) => corner[axis]));
    expect([extent(0), extent(1)].map((size) => Math.round(size * 10) / 10)).toEqual([30, 2]);
    await expectColors(page, 'upright bars around a house', []);

    await expect(run([{ dataRef: 'house' }, bars], { buildingAnalysis: { type: 'summary', buildings: 'Bars' } })).rejects.toThrow('buildingAnalysis needs a buildings layer named Bars');
});

test('draws marks of a layer held in memory, and measures them on the ground where the map stretches it', async ({ page }) => {
    await runSpec(page, { data: [blocks], map: { layerRefs: [{ dataRef: 'blocks', mark: { width: 2 } }] } });
    expect(extensionRequests.served, 'extensions of a DuckDB the run started').toEqual([]);
    expect(await drawn(page, 'blocks', ['name'])).toEqual([['empty'], ['low'], ['high'], ['unknown']]);
    // World Mercator makes 1.317 units of a meter there.
    for (const width of (await layerById(page)).blocks.polylinesWidthByComponent!) expect(width).toBeCloseTo(2 * 1.317, 2);
});

test('draws each kind of mark a document asks for, and leaves out a layer without one', async ({ page }) => {
    const ofStreets: Record<string, [mark: MarkSpec, type: string, count: number]> = {
        line: [{ width: 'n' }, 'roads', 3], bristle: [{ orientation: 'perpendicular', alignment: 'left', height: 'n' }, 'roads', 3], bar: [{ method: 'rect', orientation: 'perpendicular', height: 'n' }, 'polygons', 3],
        dashes: [{ dash: 'n' }, 'roads', 4], wave: [{ squiggle: 'n' }, 'roads', 4], grid: [{ method: 'matrix', cells: ['n', 'm'], rows: 2 }, 'polygons', 8],
        lines: [{ chart: { type: 'lines', series: { one: ['n', 'm'] } } }, 'roads', 4], dots: [{ chart: { type: 'dots', series: { one: ['n', 'm'] } } }, 'polygons', 8], post: [{ orientation: 'upright', height: 'n' }, 'buildings', 3],
    };
    const warnings: string[] = [];
    page.on('console', (message) => { if (message.type() === 'warning') warnings.push(message.text()); });
    const none: MapLayerSpec = { dataRef: 'blocks', title: 'none', getFnv: 'n', mark: { width: 'none' } };
    const map = (...layerRefs: MapLayerSpec[]) => ({ workspaces: inMeters, data: [plot, blocks, crossings], map: { camera: { zoom: 18.5 }, layerRefs: [{ dataRef: 'plot', color: '#eeeeee' }, ...layerRefs] } });
    await runSpec(page, map(...Object.entries(ofStreets).map(([title, [mark]]) => ({ dataRef: 'blocks', title, mark, color: '#54278f' })), none, { dataRef: 'crossings', title: 'circle', color: '#000000', mark: { width: 'a' } }));
    const layers = await layerById(page);
    for (const [title, [, type, count]] of Object.entries({ ...ofStreets, circle: [{}, 'polygons', 3] as const }))
        expect([layers[title].type, (await drawn(page, title, [])).length], title).toEqual([type, count]);
    await expectColors(page, 'each kind of mark', [[[-20, -20], [0, 0, 0]]]);
    const why = 'none of the 4 features of the table "blocks" has a mark to draw, so the map has no layer of them: one without a value, or with a size of 0, has none.';
    expect(layers.none).toBeUndefined();
    expect(warnings.filter((text) => text.includes('mark'))).toEqual([`Layer "none": ${why}`]);
    await expect(runSpec(page, map({ ...none, legend: true }))).rejects.toThrow(`Layer "none": legend needs the layer, and ${why}`);
});

test('refuses marks a map cannot draw, naming the layer and what to do', async ({ page }) => {
    const refused = (layer: MapLayerSpec, message: string, crs = 'EPSG:32618') =>
        expect(runSpec(page, { workspaces: [{ coordinateFormat: crs, precisionGrid: crs === 'EPSG:4326' ? 1e-7 : 0.01 }], data: [plot, blocks, crossings], map: { layerRefs: [{ dataRef: 'plot' }, { title: 'Marks', ...layer }] } }), message).rejects.toThrow(message);
    await refused({ dataRef: 'blocks', mark: { heigth: 'n' } as MarkSpec }, 'Layer "Marks": mark has no key "heigth": it takes method,');
    await refused({ dataRef: 'blocks', mark: {}, width: 3 }, 'Layer "Marks": width is for the lines of a table, and the layer draws marks in their place: set mark.width instead.');
    await refused({ dataRef: 'plot', mark: {} }, 'Layer "Marks": marks are drawn along lines and at points, and "plot" is a polygons table: give the layer pieces of street, which a source of type "streets" makes');
    await refused({ dataRef: 'blocks', mark: { chart: { type: 'ring', columns: ['n'] } } }, 'Layer "Marks": A ring is a mark for corners, and these are pieces of street: give it the table of their corners.');
    await refused({ dataRef: 'crossings', mark: { dash: 'a' } }, 'Layer "Marks": A corner takes a circle, by its "width", or a ring: "dash" is for pieces of street.');
    await refused({ dataRef: 'blocks', mark: {} }, 'Layer "Marks": autk-core does not know EPSG:2263, the CRS of the map\'s workspace, so the sizes of its marks have no length in it: set the workspace\'s coordinateFormat to', 'EPSG:2263');
    await refused({ dataRef: 'blocks', mark: {} }, 'Layer "Marks": Streets and marks are measured in meters, and in EPSG:4326 a meter has no one length.', 'EPSG:4326');
});

test('draws the crimes along the streets of street-marks over map tiles, as bars and as bristles', async ({ page }) => {
    await page.route('https://tile.openstreetmap.org/**', (route) => route.fulfill({ contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: tileOf([240, 240, 240]) }));
    const { tables } = await page.evaluate(() => window.runExample('street-marks'));
    expect(tables.pieces.features).toBe(146);
    expect((await mapLayers(page)).map(({ id, type }) => `${id}: ${type}`)).toEqual(['Basemap: tiles', 'Crimes within 50 m: polygons', 'Crimes in winter: roads']);
    // Every piece has a crime within 50 m of it.
    const totals = (await drawn(page, 'Crimes within 50 m', ['Total_Crimes'])).flat() as number[];
    expect([totals.length, Math.min(...totals), Math.max(...totals)]).toEqual([146, 4, 188]);
    expect((await page.evaluate(() => window.legend()))?.title).toBe('Crimes within 50 m');
    await expectColors(page, 'street-marks', []);
});

test('stands the same bars among the buildings of street-marks-3d', async ({ page }) => {
    const { tables } = await page.evaluate(() => window.runExample('street-marks-3d'));
    expect(tables.pieces.features).toBe(146);
    expect(tables.city_buildings.features).toBeGreaterThan(300);
    expect((await layerById(page))['Crimes within 50 m'].type).toBe('buildings');
    const tops = await page.evaluate(() => window.buildingTops('map0', 'Crimes within 50 m'));
    expect([tops.length, Math.round(Math.max(...tops.map((top) => top!)))]).toEqual([146, 45]);
    await expectColors(page, 'street-marks-3d', []);
});
