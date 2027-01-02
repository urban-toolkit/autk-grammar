import { test, expect, type Page } from '@playwright/test';
import type { Geometry, Position } from 'geojson';
import type { DataSourceSpec, MapLayerSpec, MapSpec } from '@urban-toolkit/the-urban-grammar';
import { serveExtensions, type ExtensionRequests } from './duckdb-extensions';
import { at, block, colorsAt, ground, inMeters, openTestPage, runSpec, scene } from './test-page';

// A lens that people drag, which needs an autk-map that has one. npm has none yet, so only the `vendored` leg of the E2E
// workflow collects this file, which runs it with the autk-map of tests/vendor (see tests/playwright.config.ts). With npm's,
// a run refuses a lens, which grammar.spec.ts shows. What a run refuses of any lens is in unit/lens.mts.
//
// The scenes are worked out by hand: a gray ground 2 km across, in meters, and layers that cover all of it or stand on a grid
// of places 200 m apart. A map draws it at about 3.6 meters a pixel.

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
    expect(extensionRequests.missing, 'DuckDB asked for extensions the tests\' copy does not hold: add them to EXTENSIONS in tests/duckdb-extensions.ts').toEqual([]);
});

type Place = [x: number, y: number];

const GRAY = [128, 128, 128], RED = [200, 0, 0];
const gray: MapLayerSpec = { dataRef: 'ground', color: '#808080', stroke: false };
const red: MapLayerSpec = { dataRef: 'red', color: '#c80000', stroke: false, isLens: true };
/** A map of the scene, without autk-map's own controls over it. */
const mapOf = (layerRefs: MapLayerSpec[], fields: Partial<MapSpec> = {}): MapSpec => ({ showUi: false, layerRefs, ...fields });

/** A table whose one shape goes from `west` to `east` and from `south` to `north` of the middle of the scene. */
const area = (name: string, west: number, east: number, south: number, north: number) => scene(name, [[block(west, east, south, north)]]);
const sources: DataSourceSpec[] = [ground, area('red', -1000, 1000, -1000, 1000), area('region', -400, 200, -300, 300)];

/** Where each map's lens is, in meters from the middle of the scene, or `null` where a map has none. */
const lensesOf = async (page: Page) => (await page.evaluate(() => window.grammar.maps.map((map) => (map as unknown as { lens: number[] | null }).lens)))
    .map((lens) => lens && lens.map((edge, i) => edge - at(0, 0)[i % 2]));

/** Expects every map's lens within 8 m, two pixels, of `expected`, and all of them in one place. */
async function expectLenses(page: Page, expected: number[], count: number) {
    const lenses = await lensesOf(page);
    expect(lenses).toEqual(Array.from({ length: count }, () => lenses[0]));
    lenses[0]!.forEach((edge, i) => expect(Math.abs(edge - expected[i]), `[${lenses[0]}] is not near [${expected}]`).toBeLessThan(8));
}

/** The color of the map on #canvasId at each of `places`. */
const colorsOf = (page: Page, places: Place[], name: string, canvasId = 'map0') => colorsAt(page, places.map((place) => [...at(...place), 0]), name, canvasId);

/** Where `places` fall on the page, over the map on #canvasId, which is brought into view. */
async function onPage(page: Page, canvasId: string, places: Place[]): Promise<Place[]> {
    const canvas = page.locator(`#${canvasId}`);
    await canvas.scrollIntoViewIfNeeded();
    const { x: left, y: top } = (await canvas.boundingBox())!;
    const points = await page.evaluate(([id, all]) => window.onCanvas(id, all), [canvasId, places.map((place) => [...at(...place), 0])] as const);
    return points.map(([x, y]) => [left + x, top + y]);
}

/** Presses the map on #canvasId at one place, drags to another, and lets go once `held` is done. */
async function drag(page: Page, canvasId: string, places: [from: Place, to: Place], held?: () => Promise<void>) {
    const [from, to] = await onPage(page, canvasId, places);
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 6 });
    await held?.();
    await page.mouse.up();
}

test('moves and resizes one lens on every map that shares it, and draws its layers inside it alone', async ({ page }) => {
    await runSpec(page, { workspaces: inMeters, data: sources, map: [mapOf([gray, red], { id: 'before', lens: { dataRef: 'region' } }), mapOf([gray, red], { lens: 'before' })] });
    const inside: Place = [-250, -150], beside: Place = [350, 250];
    const colors = async (name: string) => [await colorsOf(page, [inside, beside], `${name} map 0`), await colorsOf(page, [inside, beside], `${name} map 1`, 'map1')];

    // It starts at the extent of its table, on both maps.
    await expectLenses(page, [-400, -300, 200, 300], 2);
    expect(await colors('start')).toEqual([[RED, GRAY], [RED, GRAY]]);

    // Moved on the map that names the other, 300 m east and 100 m north: both draw it where it is now.
    await drag(page, 'map1', [[-100, 0], [200, 100]]);
    await expectLenses(page, [-100, -200, 500, 400], 2);
    expect(await colors('moved')).toEqual([[GRAY, RED], [GRAY, RED]]);

    // A corner and a side, on the map that is named.
    await drag(page, 'map0', [[500, 400], [700, 600]]);
    await expectLenses(page, [-100, -200, 700, 600], 2);
    await drag(page, 'map0', [[-100, 200], [100, 200]]);
    await expectLenses(page, [100, -200, 700, 600], 2);

    // Escape puts it back while the button is held, and the rest of that press does nothing.
    const kept = await lensesOf(page);
    const eye = () => page.evaluate(() => window.cameraState('map0').eye);
    const looked = await eye();
    await drag(page, 'map0', [[400, 200], [0, 0]], async () => {
        expect(await lensesOf(page)).not.toEqual(kept);
        await page.keyboard.press('Escape');
        expect(await lensesOf(page)).toEqual(kept);
        const [[x, y]] = await onPage(page, 'map0', [[-300, -300]]);
        await page.mouse.move(x, y, { steps: 3 });
    });
    expect(await lensesOf(page)).toEqual(kept);
    expect(await eye()).toEqual(looked);

    // A drag beside it pans the map, under which the lens stays on its ground.
    await drag(page, 'map0', [[-600, -600], [-500, -500]]);
    expect(await eye()).not.toEqual(looked);
    expect(await lensesOf(page)).toEqual(kept);

    // A call moves it everywhere too, and takes it away with its layers.
    await page.evaluate(() => (window.grammar.maps[1] as unknown as { setLens(bounds: null): void }).setLens(null));
    expect(await lensesOf(page)).toEqual([null, null]);
    expect(await colors('taken away')).toEqual([[GRAY, GRAY], [GRAY, GRAY]]);
});

/** A grid of places over the ground, 200 m apart. The lens of the next test ends midway between two of them on each side. */
const grid = Array.from({ length: 100 }, (_, i): Place => [(i % 10) * 200 - 900, Math.floor(i / 10) * 200 - 900]);
const isInside = ([x, y]: Place) => Math.abs(x) < 600 && Math.abs(y) < 600;

test('cuts a raster, areas, lines and points where the lens ends, seen from above and tilted', async ({ page }) => {
    // The raster covers the ground. Over it, each place of three of its quarters has a square, a line or a point.
    const quarter = (east: boolean, north: boolean) => grid.filter(([x, y]) => x > 0 === east && y > 0 === north);
    const kinds: Record<string, Place[]> = { areas: quarter(true, true), lines: quarter(false, true), points: quarter(true, false), 'a raster': quarter(false, false) };
    const data: DataSourceSpec[] = [
        ground, area('region', -600, 600, -600, 600),
        scene('areas', kinds.areas.map(([x, y]) => [block(x - 50, x + 50, y - 50, y + 50)])),
        scene('lines', [100, 300, 500, 700, 900].map((y) => [{ type: 'LineString', coordinates: [at(-1000, y), at(-60, y)] }])),
        scene('points', kinds.points.map((place) => [{ type: 'Point', coordinates: at(...place) }])),
        scene('spot', [[{ type: 'Point', coordinates: at(0, 0) }]]),
        { type: 'heatmap', outputTableName: 'heat', joinDataRef: 'spot', near: { distance: 5000 }, grid: { rows: 8, columns: 8 } },
    ];
    const layers = (isLens: boolean): MapLayerSpec[] => [
        gray,
        { dataRef: 'heat', isLens, colorMapInterpolator: 'interpolateBlues' as MapLayerSpec['colorMapInterpolator'], colorMapRange: [0, 2], transferFunction: { opacityMin: 1, opacityMax: 1 } },
        { dataRef: 'areas', isLens, color: '#c80000' }, { dataRef: 'lines', isLens, color: '#00a000', width: 60 }, { dataRef: 'points', isLens, color: '#e0c000', pointSize: 50 },
    ];
    for (const camera of [undefined, { pitch: 50, bearing: 30 }]) {
        // One map with the layers everywhere, one without them, and one with them in the lens.
        await runSpec(page, { workspaces: inMeters, data, map: [mapOf(layers(false), { camera }), mapOf([gray], { camera }), mapOf(layers(true), { camera, lens: { dataRef: 'region' } })] });
        const seen = (await onPage(page, 'map0', grid)).map(([x, y], i) => ({ place: grid[i], x, y }));
        const { x: left, y: top, width, height } = (await page.locator('#map0').boundingBox())!;
        const places = seen.filter(({ x, y }) => x > left + 5 && x < left + width - 5 && y > top + 5 && y < top + height - 5).map(({ place }) => place);
        const view = camera ? 'tilted' : 'from above';
        const [everywhere, without, cut] = [await colorsOf(page, places, `${view}, everywhere`), await colorsOf(page, places, `${view}, without`, 'map1'), await colorsOf(page, places, `${view}, cut`, 'map2')];
        const differ = (a: number[], b: number[]) => Math.max(...a.map((value, i) => Math.abs(value - b[i])));
        const compared: Record<string, number> = {};
        places.forEach((place, i) => {
            const kind = Object.keys(kinds).find((name) => kinds[name].includes(place))!;
            expect(differ(everywhere[i], without[i]), `${view}, the ${kind} at ${place} show`).toBeGreaterThan(30);
            expect(differ(cut[i], isInside(place) ? everywhere[i] : without[i]), `${view}, ${kind} at ${place}, ${isInside(place) ? 'in' : 'beside'} the lens: ${cut[i]}`).toBeLessThan(4);
            const side = `${kind} ${isInside(place) ? 'inside' : 'outside'}`;
            compared[side] = (compared[side] ?? 0) + 1;
        });
        for (const kind of Object.keys(kinds)) for (const side of ['inside', 'outside'])
            expect(compared[`${kind} ${side}`] ?? 0, `${view}, places of ${kind} ${side} the lens`).toBeGreaterThan(4);
    }
});

test('draws marks with isLens in the lens alone, over the other layers in it, and refuses upright ones there', async ({ page }) => {
    // A street from west to east, with a mark 150 m north of it on the whole map, and one 150 m south of it in the lens.
    const data = [...sources, scene('street', [[{ type: 'LineString', coordinates: [at(-900, 0), at(900, 0)] }]])];
    const mark = (title: string, fields: Partial<MapLayerSpec>): MapLayerSpec => ({ dataRef: 'street', title, mark: { width: 60, offset: 150, alignment: 'left' }, ...fields });
    const everywhere = mark('everywhere', { color: '#0000c8' }), inside = mark('inside', { color: '#00a000', isLens: true, mark: { width: 60, offset: 150, alignment: 'right' } });
    const map = (...marks: MapLayerSpec[]) => mapOf([gray, ...marks, red], { camera: { zoom: 15 }, lens: { dataRef: 'region' } });
    await runSpec(page, { workspaces: inMeters, data, map: map(everywhere, inside) });
    const [BLUE, GREEN] = [[0, 0, 200], [0, 160, 0]];
    expect(await colorsOf(page, [[-250, 150], [-250, 0], [-250, -150], [500, 150], [500, -150]], 'marks and a lens')).toEqual([BLUE, RED, GREEN, BLUE, GRAY]);
    await expect(runSpec(page, { workspaces: inMeters, data, map: map(mark('posts', { isLens: true, mark: { orientation: 'upright' } })) }))
        .rejects.toThrow('Layer "posts": the lens cuts what lies flat, and an upright mark stands up: take isLens out of the layer, or give the mark another orientation.');
});

test('starts and cuts over layers drawn from memory as over those of autk-db', async ({ page }) => {
    // A document that only draws GeoJSON layers, in no workspace of its own, starts no autk-db. In degrees: a street around
    // 600 m by 600, trees 100 m apart, and the edge of a plaza from 250 to 450 m east and north, where the lens starts.
    const degrees = ([east, north]: Place): Position => [-74.013 + east / 84300, 40.71 + north / 111050];
    const layer = (name: string, shapes: Geometry[]): DataSourceSpec => ({
        type: 'geojson', outputTableName: name, geojsonObject: { type: 'FeatureCollection', features: shapes.map((geometry) => ({ type: 'Feature', properties: {}, geometry })) },
    });
    const around = (low: number, high: number): Geometry => ({ type: 'LineString', coordinates: ([[low, low], [high, low], [high, high], [low, high], [low, low]] as Place[]).map(degrees) });
    const rows = [100, 200, 300, 400, 500];
    const data = [
        layer('street', [around(0, 600)]), layer('plaza', [around(250, 450)]),
        layer('trees', rows.flatMap((x) => rows.map((y): Geometry => ({ type: 'Point', coordinates: degrees([x, y]) })))),
    ];
    const layerRefs: MapLayerSpec[] = [{ dataRef: 'street', color: '#808080', width: 10 }, { dataRef: 'trees', color: '#c80000', pointSize: 40, isLens: true }];
    for (const [name, lens] of [['a table', { dataRef: 'plaza' }], ['a box', { bbox: [...degrees([250, 250]), ...degrees([450, 450])] }]] as Array<[string, MapSpec['lens']]>) {
        const spec = { data, map: mapOf(layerRefs, { lens }) };
        const boxes: number[][] = [];
        for (const way of ['memory', 'autk-db']) {
            const served = extensionRequests.served.length;
            if (way === 'memory') {
                await runSpec(page, spec);
                expect(extensionRequests.served.length, 'extensions of a DuckDB the run started').toBe(served);
            } else expect(await page.evaluate((s) => window.runWrapped(s), spec)).toMatchObject({ onHostDb: true, databases: 1 });
            const box = await page.evaluate(() => (window.grammar.maps[0] as unknown as { lens: number[] }).lens);
            boxes.push(box);
            // A place of the scene in the map's own CRS, World Mercator, by where it lies in the lens.
            const [west, south, east, north] = box;
            const onMap = ([x, y]: Place) => [west + ((x - 250) / 200) * (east - west), south + ((y - 250) / 200) * (north - south), 0];
            const [bare, ...trees] = await colorsAt(page, ([[350, 350], [300, 300], [400, 400], [100, 100], [200, 300], [500, 400]] as Place[]).map(onMap), `${name}, from ${way}`);
            expect(trees, `${name}, from ${way}: the two trees in the lens, and three outside it`).toEqual([RED, RED, bare, bare, bare]);
        }
        boxes[0].forEach((edge, i) => expect(Math.abs(edge - boxes[1][i]), `${name}: [${boxes[0]}] and [${boxes[1]}]`).toBeLessThan(0.02));
    }
});

test('starts at a box in degrees, at the whole of a table or not at all, and refuses what cannot be in a lens', async ({ page }) => {
    // The upright box around it in the map's meters, where parallels slant: its edges are those of its outermost corners.
    await runSpec(page, { workspaces: inMeters, data: sources, map: mapOf([gray, red], { lens: { bbox: [-74.0180, 40.7100, -74.0080, 40.7150] } }) });
    const [box] = await lensesOf(page);
    const corners = await page.evaluate(() => window.dbRows(`SELECT ST_X(p) AS x, ST_Y(p) AS y FROM (SELECT ST_Transform(ST_Point(lon, lat), 'EPSG:4326', 'EPSG:32618', always_xy := true) AS p
        FROM (VALUES (-74.0180, 40.7100), (-74.0080, 40.7100), (-74.0080, 40.7150), (-74.0180, 40.7150)) AS corner(lon, lat))`)) as Array<{ x: number; y: number }>;
    const [xs, ys] = [corners.map(({ x }) => x - at(0, 0)[0]), corners.map(({ y }) => y - at(0, 0)[1])];
    const around = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    around.forEach((edge, i) => expect(Math.abs(box![i] - edge)).toBeLessThan(0.1));

    // At a region with those corners, in degrees, it starts at the whole of it, though autk-db kept of it the lot loaded first.
    const drawn: DataSourceSpec = { type: 'geojson', outputTableName: 'drawn', geojsonObject: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: {
        type: 'Polygon', coordinates: [[[-74.0180, 40.7100], [-74.0080, 40.7100], [-74.0080, 40.7150], [-74.0180, 40.7150], [-74.0180, 40.7100]]],
    } }] } };
    await runSpec(page, { workspaces: inMeters, data: [area('lot', -50, 50, -50, 50), sources[1], drawn], map: mapOf([{ ...gray, dataRef: 'lot' }, red], { lens: { dataRef: 'drawn' } }) });
    const [kept] = await page.evaluate(() => window.dbRows('SELECT max(ST_XMax(geometry)) - min(ST_XMin(geometry)) AS width FROM drawn')) as Array<{ width: number }>;
    expect(kept.width).toBeCloseTo(100, 0);
    const [whole] = await lensesOf(page);
    around.forEach((edge, i) => expect(Math.abs(whole![i] - edge)).toBeLessThan(0.1));

    // Left out, and at a table no row of which has a shape: the map draws the rest, and the console says why.
    const said: string[] = [];
    page.on('console', (message) => said.push(message.text()));
    await runSpec(page, { workspaces: inMeters, data: sources, map: mapOf([gray, red], { lens: { dataRef: 'region', isSkip: true } }) });
    expect([await lensesOf(page), await colorsOf(page, [[0, 0]], 'left out')]).toEqual([[null], [GRAY]]);
    expect(said.filter((text) => text.includes('lens'))).toEqual([]);
    const nowhere: DataSourceSpec = { type: 'sql', outputTableName: 'nowhere', query: 'SELECT * FROM region WHERE false', layerType: 'polygons' };
    const names: DataSourceSpec = { type: 'json', outputTableName: 'names', jsonObject: [{ name: 'a row without a geometry column' }] };
    for (const table of ['nowhere', 'names']) {
        await runSpec(page, { workspaces: inMeters, data: [...sources, nowhere, names], map: mapOf([gray, red], { lens: { dataRef: table } }) });
        expect([await lensesOf(page), await colorsOf(page, [[0, 0]], table)]).toEqual([[null], [GRAY]]);
        expect(said).toContain(`Map 0: the map has no lens, since the table "${table}", where it starts, has no shape.`);
    }

    // The legend shows the scale of a layer the map draws: the one in the lens, and without the lens the one outside it, or none.
    const valued = (name: string) => scene(name, [[block(-500, 0, -500, 500), { v: 1 }], [block(0, 500, -500, 500), { v: 2 }]]);
    const outside: MapLayerSpec = { dataRef: 'outside', getFnv: 'v' }, inside: MapLayerSpec = { dataRef: 'inside', getFnv: 'v', isLens: true };
    for (const [layerRefs, isSkip, title] of [
        [[outside, inside], false, 'inside'], [[outside, inside], true, 'outside'], [[inside, outside], true, 'outside'],
        [[outside, { ...inside, legend: true }], true, 'outside'], [[{ ...outside, legend: true }, inside], false, 'outside'], [[gray, inside], true, null],
    ] as Array<[MapLayerSpec[], boolean, string | null]>) {
        await runSpec(page, { workspaces: inMeters, data: [...sources, valued('outside'), valued('inside')], map: { layerRefs, lens: { dataRef: 'region', isSkip } } });
        const legend = await page.evaluate(() => window.legend());
        expect(legend?.visible ? legend.title : null, JSON.stringify({ layerRefs, isSkip })).toBe(title);
    }

    const refuses = (map: MapSpec | MapSpec[], message: string, more: DataSourceSpec[] = []) =>
        expect(runSpec(page, { workspaces: inMeters, data: [...sources, ...more], map }), message).rejects.toThrow(message);
    await refuses(mapOf([gray, red]), 'Layer "red": isLens draws the layer in the lens of its map, which has none: give the map a lens.');
    await refuses(mapOf([gray, red], { lens: 'before' }), 'Map 0: lens "before" is not the id of another map of this specification.');
    await refuses(mapOf([gray, { dataRef: 'towers', isLens: true }], { lens: { dataRef: 'region' } }),
        'Layer "towers": the lens cuts what lies flat, and a layer of buildings stands up: take isLens out of it.', [scene('towers', [[block(0, 50, 0, 50), { height: 30 }]], 'buildings')]);
    await refuses(mapOf([gray, red], { lens: { dataRef: 'spot' } }), 'Map 0: the table "spot", where the lens starts, has no width or no height. A lens needs both.',
        [scene('spot', [[{ type: 'Point', coordinates: at(0, 0) }]])]);
});
