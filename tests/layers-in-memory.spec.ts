import { test, expect, type Page } from '@playwright/test';
import { PNG } from 'pngjs';
import type { Feature, Geometry, Position } from 'geojson';
import type { CustomDataSourceSpec, MapLayerSpec, MapSpec, UrbanSpec } from '@urban-toolkit/the-urban-grammar';
import { middleOf } from './app/streets';
import { serveExtensions, type ExtensionRequests } from './duckdb-extensions';
import { openTestPage, pickMiddle, runSpec } from './test-page';

// A document that only draws GeoJSON layers draws them from memory, and starts no autk-db. These tests hold that it draws
// what autk-db would hand it, on whichever Autark is installed, and that a layer autk-db changes still goes through it.

let pageErrors: string[] = [];
let extensionRequests: ExtensionRequests = { served: [], missing: [] };

test.beforeEach(async ({ page }) => {
    pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    // autk-db's DuckDB asks for its `spatial` extension as each database starts, so one that was served says one started.
    extensionRequests = await serveExtensions(page);
    await openTestPage(page);
});

test.afterEach(() => {
    expect(pageErrors, 'uncaught errors in the page').toEqual([]);
    expect(extensionRequests.missing, "DuckDB asked for extensions the tests' copy does not hold").toEqual([]);
});

/** A place so many meters east and north of one in Chicago, about. */
const at = (east: number, north: number): Position => [-87.64 + east / 82800, 41.88 + north / 111100];
const line = (...corners: Array<[number, number]>): Geometry => ({ type: 'LineString', coordinates: corners.map(([x, y]) => at(x, y)) });
const point = (x: number, y: number): Geometry => ({ type: 'Point', coordinates: at(x, y) });
const block = (x: number, y: number, width: number, height = width): Geometry =>
    ({ type: 'Polygon', coordinates: [[at(x, y), at(x + width, y), at(x + width, y + height), at(x, y + height), at(x, y)]] });
const source = (outputTableName: string, shapes: Geometry[], more: Partial<CustomDataSourceSpec> = {}): CustomDataSourceSpec => ({
    type: 'geojson', outputTableName, ...more,
    geojsonObject: { type: 'FeatureCollection', features: shapes.map((geometry, row): Feature => ({ type: 'Feature', geometry, properties: { row, height: 20 + 10 * (row % 4) } })) },
});
const drawing = (data: CustomDataSourceSpec[], layers: Array<Partial<MapLayerSpec>> = [], map: Partial<MapSpec> = {}): UrbanSpec =>
    ({ data, map: { ...map, layerRefs: data.map(({ outputTableName }, at) => ({ dataRef: outputTableName, ...layers[at] })) } });

/** The message a document's run is refused with, or '' when it runs. */
const refusal = (page: Page, spec: UrbanSpec): Promise<string> => runSpec(page, spec).then(() => '', (error: Error) => error.message);

/** What the map on #map0 shows, attached to the test as `<name>.png`. */
async function picture(page: Page, name: string): Promise<PNG> {
    await page.waitForTimeout(1500);
    const url = await page.evaluate(() => window.readMap('map0'));
    const body = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
    await test.info().attach(`${name}.png`, { body, contentType: 'image/png' });
    return PNG.sync.read(body);
}

/** How many pixels of `one` differ by more than 8 in some channel from the same pixel of `other`, else from the color most of its own have, the background's. */
function unlike(one: PNG, other?: PNG): number {
    const counts = new Map<number, number>();
    for (let i = 0; i < one.data.length; i += 4) counts.set(one.data.readUInt32LE(i), (counts.get(one.data.readUInt32LE(i)) ?? 0) + 1);
    const background = Buffer.alloc(4);
    background.writeUInt32LE([...counts].reduce((most, entry) => (entry[1] > most[1] ? entry : most))[0]);
    let pixels = 0;
    for (let i = 0; i < one.data.length; i += 4) {
        if ([0, 1, 2].some((channel) => Math.abs(one.data[i + channel] - (other ? other.data[i + channel] : background[channel])) > 8)) pixels++;
    }
    return pixels;
}

for (const kind of ['lines', 'points', 'areas', 'buildings'] as const) {
    test(`a layer of ${kind} comes out of memory as autk-db gives it back`, async ({ page }) => {
        const report = await page.evaluate((each) => window.bothWays(each), kind);
        expect(Object.keys(report).length, 'layers compared').toBeGreaterThanOrEqual(10);
        for (const [name, { rows, differences, farthest }] of Object.entries(report)) {
            expect(rows, `${name}: rows compared`).toBeGreaterThan(0);
            expect(differences, name).toEqual([]);
            // autk-db puts each corner on a grid of a centimeter.
            expect(farthest, `${name}: meters from a corner to where autk-db puts it`).toBeLessThanOrEqual(0.01);
        }
    });
}

test('autk-db cuts the layers after the first as the choice between it and memory takes it to', async ({ page }) => {
    // Each later layer has a row outside the first one (0), one inside (1) and, of areas and of lines, one across its edge
    // (2). Over areas, the row outside goes, and lines and areas are cut to the outline, but no building is. Over lines,
    // whose box counts, the row outside goes and no row is cut. And over areas, lines and areas come back in another order.
    expect(await page.evaluate(() => window.cutToTheFirst())).toEqual({
        widths: {
            areas: { polygons: { 1: 8, 2: 5 }, polylines: { 1: 10, 2: 10 }, points: { 1: 0 }, buildings: { 1: 8, 2: 10 } },
            lines: { polygons: { 1: 8, 2: 10 }, polylines: { 1: 10, 2: 20 }, points: { 1: 0 }, buildings: { 1: 8, 2: 10 } },
        },
        inOrder: { polygons: false, polylines: false, points: true, buildings: true },
    });
});

const streets = source('streets', [line([0, 0], [400, 300]), line([0, 300], [200, 140], [400, 0])]);
const trees = source('trees', [point(60, 150), point(200, 40), point(340, 150)]);

test('starts autk-db for the first layer that needs it alone, and fetches each file once', async ({ page }) => {
    // A tree 5 km away, which autk-db drops from the layer as it cuts it to the streets, the first layer.
    const far = source('far', [point(60, 150), point(5000, 5000)]);
    const files: Record<string, CustomDataSourceSpec> = { streets, trees, far };
    const fetched: string[] = [];
    await page.route('**/in-memory/*.geojson', async (route) => {
        const [name] = new URL(route.request().url()).pathname.split('/').at(-1)!.split('.');
        fetched.push(name);
        await route.fulfill({ json: files[name].geojsonObject });
    });
    const byUrl = (name: string): CustomDataSourceSpec => ({ type: 'geojson', outputTableName: name, geojsonFileUrl: `/in-memory/${name}.geojson` });
    const drawn = () => page.evaluate(() => ['streets', 'trees', 'far'].map((layer) => window.drawnCount('map0', layer)));

    await runSpec(page, drawing([byUrl('streets'), byUrl('trees')]));
    expect(await drawn()).toEqual([2, 3, undefined]);
    expect(extensionRequests.served, 'extensions of a DuckDB the run started').toEqual([]);
    expect(fetched.splice(0)).toEqual(['streets', 'trees']);

    await runSpec(page, drawing([byUrl('streets'), byUrl('far'), byUrl('trees')]));
    expect(await drawn()).toEqual([2, 3, 1]);
    expect(extensionRequests.served).toContain('spatial');
    expect(fetched).toEqual(['streets', 'far', 'trees']);
});

test('draws lines, areas, buildings and points from memory as it draws them from autk-db', async ({ page }) => {
    const spec = drawing(
        [streets, source('parks', [block(20, 180, 90), block(290, 170, 80)]), source('towers', [block(150, 60, 40), block(230, 190, 50)], { layerType: 'buildings' }), trees],
        [{ width: 12, color: '#1f77b4' }, { color: '#2ca02c' }, { getFnv: 'height' }, { color: '#d62728', pointSize: 12 }],
        { camera: { zoom: 17, pitch: 40, bearing: 20 } },
    );
    await runSpec(page, spec);
    expect(extensionRequests.served, 'extensions of a DuckDB the run started').toEqual([]);
    const fromMemory = await picture(page, 'from memory');
    // A grammar whose host wraps its data adapter runs on autk-db, here on a database of the page's.
    expect(await page.evaluate((s) => window.runWrapped(s), spec)).toMatchObject({ onHostDb: true, databases: 1 });
    const fromAutkDb = await picture(page, 'from autk-db');
    expect(unlike(fromMemory), 'pixels the map draws').toBeGreaterThan(5000);
    // Corners up to 0.71 cm apart move the edges of a few shapes by a shade.
    expect(unlike(fromMemory, fromAutkDb), 'pixels that differ, of 480,000').toBeLessThan(480);
});

for (const how of ['inline', 'url'] as const) {
    test(`draws 300,000 streets given ${how === 'url' ? 'by a URL' : 'inline'}, and a click finds the row of one`, async ({ page }) => {
        const street = 123_456;
        const { ms, fetched } = await page.evaluate(
            ([center, given]) => window.runStreets(300_000, given, { center, zoom: 19 }), [middleOf(street), how] as const);
        console.log(`[time] from memory, 300,000 streets ${how}: ${ms} ms`);
        expect(fetched, 'times the file was fetched').toBe(how === 'url' ? 1 : 0);
        expect(extensionRequests.served, 'extensions of a DuckDB the run started').toEqual([]);
        expect(await page.evaluate(() => window.drawnCount('map0', 'streets'))).toBe(300_000);
        const { layerId, selection } = await pickMiddle(page);
        expect([layerId, selection.length]).toEqual(['streets', 1]);
        expect(await page.evaluate((position) => window.drawnRows('map0', 'streets')[position]?.street_id, selection[0])).toBe(street);
        // Farther out, where the map shows some 15,000 of them.
        await page.evaluate(() => window.turnCamera('map0', { zoom: 14 }));
        expect(unlike(await picture(page, `streets ${how}`)), 'pixels the map draws').toBeGreaterThan(5000);
    });
}

/** An area around every street of tests/app/streets.ts, over which autk-db cuts them, so a run that loads it first needs autk-db. */
const around = source('around', [block(-30_000, -40_000, 80_000)]);

test('a small map is ready sooner from memory than from autk-db', async ({ page }) => {
    // The page's first run of each way starts its graphics card, or DuckDB, so the second is the one compared.
    const second: Record<string, number> = {};
    for (const round of [1, 2]) {
        for (const [way, first] of [['memory', undefined], ['autk-db', around]] as const) {
            const { ms } = await page.evaluate(([center, area]) => window.runStreets(1000, 'inline', { center, zoom: 14 }, area), [middleOf(300), first] as const);
            console.log(`[time] from ${way}, 1,000 streets, run ${round} of the page: ${ms} ms`);
            second[way] = ms;
        }
    }
    expect(extensionRequests.served).toContain('spatial');
    expect(second.memory, 'milliseconds from memory').toBeLessThan(second['autk-db']);
});

test('says that a layer is too large for a map, or for autk-db and why the run needs it, where the map was left empty', async ({ page }) => {
    // One line of more corners than the graphics card holds in a buffer of a layer of lines.
    const pastTheMap = await page.evaluate(async () => {
        const { maxBufferSize } = (await (await navigator.gpu.requestAdapter())!.requestDevice()).limits;
        const corners = Math.floor(maxBufferSize / 80) + 1;
        const coordinates = Array.from({ length: corners }, (_, i) => [-87.64 + (i % 2000) * 1e-4, 41.88 + Math.floor(i / 2000) * 1e-4]);
        const spec = { data: [{ type: 'geojson', outputTableName: 'walk', geojsonObject: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } }] } }], map: { layerRefs: [{ dataRef: 'walk' }] } };
        const message = await window.runSpec(spec as Parameters<typeof window.runSpec>[0]).then(() => '', (error: Error) => error.message);
        return { message, corners: corners.toLocaleString('en-US'), most: (corners - 1).toLocaleString('en-US') };
    });
    expect(pastTheMap.message).toBe(`Layer "walk" is too large for a map: its rows have ${pastTheMap.corners} corners, and a map draws at most ${pastTheMap.most} in a layer of polylines. Give it fewer rows, or draw them as several layers.`);

    const pastTheDatabase = await page.evaluate((first) => window.runStreets(300_000, 'inline', undefined, first).then(() => '', (error: Error) => error.message), around);
    expect(pastTheDatabase).toMatch(/^Failed to load GeoJSON layer "streets": its 300,000 rows are 1[0-9]{2} MB of GeoJSON, and autk-db takes 100 MB a layer\. The run needs autk-db, since autk-db cuts "streets" to "around", the first layer it loads\. Give it fewer rows, or fewer properties in each\.$/);
});

test('draws every row of a layer autk-db refuses for the shape of one', async ({ page }) => {
    // On its grid of a centimeter, a line of a millimeter is no line, and an area across itself is no area.
    const across: Geometry = { type: 'Polygon', coordinates: [[at(0, 0), at(30, 30), at(30, 0), at(0, 30), at(0, 0)]] };
    for (const layer of [
        source('lines', [line([0, 0], [50, 30]), line([10, 10], [10.001, 10])]),
        source('areas', [across, block(40, 0, 30)]),
        source('towers', [block(0, 0, 30, 0.004), block(40, 0, 30)], { layerType: 'buildings' }),
    ]) {
        expect(await refusal(page, drawing([layer])), layer.outputTableName).toBe('');
        expect(await page.evaluate((name) => window.drawnCount('map0', name), layer.outputTableName), layer.outputTableName).toBe(2);
    }
});

test('a corner takes no more of the graphics card than a layer that is too large is counted by', async ({ page }) => {
    const many = (shape: (x: number, y: number) => Geometry) => Array.from({ length: 20_000 }, (_, i) => shape((i % 200) * 20, Math.floor(i / 200) * 20));
    const layers: Array<[source: CustomDataSourceSpec, corners: number, bytes: number]> = [
        [source('lines', many((x, y) => line([x, y], [x + 8, y + 3], [x + 15, y]))), 60_000, 80],
        [source('buildings', many((x, y) => block(x, y, 12)), { layerType: 'buildings' }), 100_000, 80],
        [source('points', many(point)), 20_000, 12],
        [source('areas', many((x, y) => block(x, y, 12))), 100_000, 12],
    ];
    for (const [layer, corners, bytes] of layers) {
        const largest = await page.evaluate((spec) => window.largestBuffer(spec), drawing([layer], [{ isPick: true }]));
        expect(largest, `${layer.outputTableName}: bytes of the largest buffer`).toBeGreaterThan(0);
        expect(largest / corners, `${layer.outputTableName}: bytes a corner takes, which adapters/autk/src/layer-size.ts counts it by`).toBeLessThanOrEqual(bytes);
    }
});
