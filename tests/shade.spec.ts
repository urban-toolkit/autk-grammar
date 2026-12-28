import { test, expect, type Page } from '@playwright/test';
import type { Point, Position } from 'geojson';
import type { DataSourceSpec, ShadeComputeSpec, ShadeStrategySpec, UrbanSpec } from '@urban-toolkit/the-urban-grammar';
import { serveExtensions, type ExtensionRequests } from './duckdb-extensions';
import { at, block, colorsAt, eye, ground, inMeters, layerById, openTestPage, recordedShade, runSpec, scene, type SceneRow } from './test-page';

// What shade passes measure, by pictures of a city from the sun and by rays toward it. No autk-compute on npm takes them yet,
// so only the `vendored` leg of the E2E workflow collects this file, which runs it with the autk-compute of tests/vendor (see
// tests/playwright.config.ts). With npm's, a run refuses the pass, which grammar.spec.ts shows.
//
// Most scenes are worked out by hand: under a sun 45 degrees up, a tower shades as many meters behind it as it is tall.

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

/** What true north lies counterclockwise from the grid's at the scenes' place, in degrees, so a bearing from it is as much larger. */
const FROM_GRID = 0.6435;

/** A step of the sun: its bearing from the grid's north, its angle above the horizon, its minutes, its day and more columns. */
type SunStep = [bearing: number, elevation: number, minutes?: number, day?: string, more?: Record<string, unknown>];
const sunOf = (steps: SunStep[], outputTableName = 'sun'): DataSourceSpec => ({
    type: 'json', outputTableName, jsonObject: steps.map(([bearing, elevation, minutes = 60, day = 'monday', more]) => ({ azimuth: bearing + FROM_GRID, elevation, minutes, day, ...more })),
});

const layers: ShadeComputeSpec['layers'] = [{ id: 'city', dataRef: 'city', type: 'buildings', objectIdProperty: 'building_id' }];

/** A pass over the buildings of `city` and the sun of `sun` that measures on the rows of `dataRef`. */
const pass = (outputTableName: string, dataRef: string, strategy: ShadeStrategySpec, more: Partial<ShadeComputeSpec> = {}): ShadeComputeSpec => ({
    type: 'shade', outputTableName, layers, sun: { dataRef: 'sun' },
    receivers: { dataRef, strategy, ...(strategy.type === 'surfaces' && { objectIdProperty: 'building_id' }) }, ...more,
});

type Measures = Record<string, number | null>;
/** What the pass that wrote `table` measured of each of its rows, in the rows' order. */
const measuresOf = (page: Page, table: string): Promise<Measures[]> =>
    page.evaluate(async (name) => (await window.grammar.data[name]).features.map((row) => row.properties!.compute), table);
/** One measure of each row of `table`, rounded to thousandths, or null. */
const measureOf = async (page: Page, table: string, measure: string): Promise<Array<number | null>> =>
    (await measuresOf(page, table)).map(({ [measure]: value }) => (value === null ? null : Number(value.toFixed(3))));

/** The raster a pass wrote as `table`: its box, its system, its size, and the cells of each band by its label, row by row from the south, null for none. */
const rasterOf = (page: Page, table: string) => page.evaluate(async (name) => {
    const { bbox, crs, features } = await window.grammar.data[name] as unknown as { bbox: number[]; crs: { properties: { name: string } }; features: Array<{ properties: Record<string, unknown> }> };
    const { rasterResX, rasterResY, bands, ...values } = features[0].properties as { rasterResX: number; rasterResY: number; bands: Array<{ id: string; label: string }> } & Record<string, unknown>;
    const cells = (id: string) => Array.from(values[id] as Float32Array, (value) => (Number.isNaN(value) ? null : value));
    return { bbox, crs: crs.properties.name, size: [rasterResX, rasterResY], tolerance: values.sun_tolerance, bands: bands.map(({ id, label }) => ({ label, cells: cells(id) })) };
}, table);

test('gives the minutes another program recorded on every cell, wall and roof, over a day, a winter, a changed city and a southern one', async ({ page }) => {
    // Its pictures were fitted to the ground, the walls and the roofs together, so they are one table of points here.
    const { cells, periods } = recordedShade();
    for (const { name, step, crs, data, shade, longest, buildings, faces } of periods) {
        await runSpec(page, {
            workspaces: [{ coordinateFormat: crs, precisionGrid: 1e-6 }], data,
            compute: [pass('on_points', 'points', { type: 'points', normal: 'normal' }, { resolution: 4096 }), pass('on_cells', 'ground', { type: 'cells', spacing: 2 }, { resolution: 4096 })],
        });
        const [points, raster] = [await measuresOf(page, 'on_points'), await rasterOf(page, 'on_cells')];
        // The cells under a building, which have no value, are the ones the record leaves out.
        const open = raster.bands[0].cells.flatMap((minutes, cell) => (minutes === null ? [] : [cell]));
        expect([raster.crs, raster.size, open.length], name).toEqual([crs, [120, 120], 13537]);
        // Where a wall's edge crosses the very pixel a cell is looked up in, a city moved by 0.0001 m puts the cell on the other side
        // of it, and so does another card's rounding. So a few of the cells may fall another way, for one step of the sun.
        const others = (measure: string, recorded: number[]) => open.filter((cell) => Math.abs(points[cell][measure]! - recorded[cell]) > 1e-3);
        const otherMinutes = others('shade_minutes', shade), otherLongest = others('longest_shade_minutes', longest);
        expect(otherMinutes.length, `${name}: cells with other minutes, ${otherMinutes}`).toBeLessThan(5);
        expect(otherMinutes.filter((cell) => Math.abs(points[cell].shade_minutes! - shade[cell]) > step + 1e-3), `${name}: cells more than a step apart`).toEqual([]);
        expect(otherLongest.length, `${name}: cells with another longest shade, ${otherLongest}`).toBeLessThan(5);
        for (const [id, recorded] of Object.entries(buildings)) {
            const own = faces.flatMap(({ building, size }, i) => (building === id ? [{ size, ...points[cells + i] } as Record<string, number>] : []));
            const mean = (measure: string) => own.reduce((sum, face) => sum + face[measure] * face.size, 0) / own.reduce((sum, face) => sum + face.size, 0);
            ['shade_minutes', 'longest_shade_minutes'].forEach((measure, i) => expect(Math.abs(mean(measure) - recorded[i]), `${name}: ${measure} of the ${id}`).toBeLessThan(2e-3));
        }
        // The ground alone gets pictures of its own, in which a few cells at an edge fall another way.
        const apart = open.map((cell) => Math.abs(raster.bands[0].cells[cell]! - shade[cell]));
        expect(apart.filter((minutes) => minutes > 1e-3).length, `${name}: cells of the ground alone with other minutes`).toBeLessThan(100);
        expect(Math.abs(open.reduce((sum, cell) => sum + raster.bands[0].cells[cell]! - shade[cell], 0) / open.length), `${name}: the mean of the ground alone`).toBeLessThan(0.05);
    }
});

test('names the buildings that shade the recorded ground, by every building on the way to the sun and by the nearest', async ({ page }) => {
    const { casters: { data, square } } = recordedShade();
    const names = Object.keys(square);
    await runSpec(page, {
        workspaces: [{ ...inMeters[0], precisionGrid: 1e-6 }], data,
        compute: names.map((name) => {
            const [sun, rule] = name.split(' ');
            return pass(name.replace(' ', '_'), 'area', { type: 'inside', spacing: 2 }, { sun: { dataRef: sun }, aggregation: { type: 'casters', rule: rule as 'overlap' | 'nearest' } });
        }),
    });
    for (const name of names) {
        const { all, by } = square[name];
        const rows = await page.evaluate(async (table) => (await window.grammar.data[table]).features.map(({ id, properties }) => ({ id: String(id), ...properties!.compute })), name.replace(' ', '_')) as Array<{ id: string } & Record<string, number>>;
        expect(rows.map(({ id, rank }) => [id, rank]), name).toEqual(Object.entries(by).sort(([, a], [, b]) => b - a).map(([id], i) => [id, i + 1]));
        for (const { id, shade_area, share } of rows) {
            expect(Math.abs(shade_area - by[id]), `${name}: the square meters of the ${id}`).toBeLessThan(0.01);
            expect(Math.abs(share - by[id] / all), `${name}: the share of the ${id}`).toBeLessThan(1e-5);
        }
    }
});

test('gives a raster a band for each of the twelve recorded days', async ({ page }) => {
    const { months: { data, shade } } = recordedShade();
    await runSpec(page, {
        workspaces: [{ ...inMeters[0], precisionGrid: 1e-6 }], data,
        compute: [pass('months', 'ground', { type: 'cells', spacing: 4 }, { by: 'month', measures: ['shade_minutes'], resolution: 4096 })],
    });
    const { size, bands } = await rasterOf(page, 'months');
    expect([size, bands.map(({ label }) => label)]).toEqual([[60, 60], shade.map((_, month) => `shade_minutes_${month + 1}`)]);
    bands.forEach(({ label, cells }, month) => expect(cells.flatMap((minutes, cell) => (minutes !== null && Math.abs(minutes - shade[month][cell]) > 1e-3 ? [cell] : [])), `cells of ${label} with other minutes`).toEqual([]));
});

/** The ground, a wall or a roof, as the ends of its box along east, north and up, of which one is flat, the way it faces, and the part of it in shade by hand. */
type Face = [label: string, east: number[], north: number[], up: number[], normal: number[], share: number];
type Case = { name: string; sun: [bearing: number, elevation: number]; city: SceneRow[]; faces: Face[]; turned?: boolean };

const [SOUTH, EAST, NORTH, WEST, UP] = [[0, -1, 0], [1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, 0, 1]];
/** A building of a case, from `west` to `east` and from `south` to `north`, up to `height`. */
const built = (building_id: string, [west, east, south, north]: number[], height: number, min_height = 0): SceneRow => [block(west, east, south, north), { building_id, height, min_height }];
const tower = built('tower', [-20, 20, -20, 0], 100);
const box: Face[] = [['south wall', [0, 20], [0], [0, 30], SOUTH, 0], ['east wall', [20], [0, 20], [0, 30], EAST, 1], ['north wall', [0, 20], [20], [0, 30], NORTH, 1], ['west wall', [0], [0, 20], [0, 30], WEST, 0], ['roof', [0, 20], [0, 20], [30], UP, 0]];
const cases: Case[] = [
    { name: 'the ground behind a tower', sun: [180, 45], city: [tower], faces: [['ground', [-10, 10], [0, 200], [0], UP, 0.5]] },
    // At 70 m the shadow is 30 m high, at 50 m 50 and at 85 m 15.
    { name: 'a wall 70 m behind', sun: [180, 45], city: [tower, built('wall', [-10, 10, 70, 90], 60)], faces: [['south wall', [-10, 10], [70], [0, 60], SOUTH, 0.5], ['roof', [-10, 10], [70, 90], [60], UP, 0], ['north wall', [-10, 10], [90], [0, 60], NORTH, 1]] },
    { name: 'a wall 50 m behind', sun: [180, 45], city: [tower, built('wall', [-10, 10, 50, 66], 60)], faces: [['south wall', [-10, 10], [50], [0, 60], SOUTH, 50 / 60]] },
    { name: 'a wall 85 m behind', sun: [180, 45], city: [tower, built('wall', [-10, 10, 85, 100], 60)], faces: [['south wall', [-10, 10], [85], [0, 60], SOUTH, 15 / 60]] },
    { name: 'a roof 30 m up', sun: [180, 45], city: [tower, built('low', [-10, 10, 60, 80], 30)], faces: [['roof', [-10, 10], [60, 80], [30], UP, 0.5]] },
    { name: 'a box alone', sun: [225, 45], city: [built('box', [0, 20, 0, 20], 30)], faces: box },
    { name: 'the box, turned by 30 degrees and moved', sun: [225, 45], city: [built('box', [0, 20, 0, 20], 30)], faces: box, turned: true },
    { name: 'a tower on its own podium', sun: [180, 45], city: [built('one', [-20, 20, 0, 10], 40), built('one', [-20, 20, 10, 40], 20)], faces: [['podium roof', [-10, 10], [10, 40], [20], UP, 20 / 30]] },
    { name: 'a slab held 30 m up', sun: [180, 45], city: [built('slab', [-20, 20, 0, 10], 40, 30)], faces: [['ground before its shadow', [-10, 10], [0, 30], [0], UP, 0], ['ground in it', [-10, 10], [30, 50], [0], UP, 1], ['ground past it', [-10, 10], [50, 80], [0], UP, 0]] },
    { name: 'a tower next to a lower house', sun: [180, 45], city: [built('tall', [-20, 20, 0, 10], 60), built('low', [-20, 20, 10, 40], 20)], faces: [['roof beside it', [-10, 10], [10, 40], [20], UP, 1], ['ground behind both', [-10, 10], [40, 80], [0], UP, 0.75]] },
];

test('gives each face of ten scenes the shade it has by hand', async ({ page }) => {
    // Each square meter of a face is a point in its middle that faces the face's way. A turned scene turns by 30 degrees
    // around the middle of its box, and moves by a meter.
    const turn = ([x, y]: Position): Position => { const [e, n, c, s] = [x - 10, y - 10, Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)]; return [11 + e * c - n * s, 11 + e * s + n * c]; };
    const middles = ([low, high = low]: number[]) => (low === high ? [low] : Array.from({ length: high - low }, (_, i) => low + i + 0.5));
    const [x0, y0] = at(0, 0);
    await runSpec(page, {
        workspaces: [{ ...inMeters[0], precisionGrid: 1e-6 }],
        data: cases.flatMap(({ sun, city, faces, turned }, i) => {
            const place = (position: Position): Position => { const [x, y] = turned ? turn([position[0] - x0, position[1] - y0]) : [position[0] - x0, position[1] - y0]; return [x0 + x, y0 + y, ...position.slice(2)]; };
            const moved = city.map(([geometry, properties]): SceneRow => [{ ...geometry, coordinates: (geometry as { coordinates: Position[][] }).coordinates.map((ring) => ring.map(place)) } as SceneRow[0], properties]);
            const points = faces.flatMap(([face, east, north, up, normal]) => middles(east).flatMap((x) => middles(north).flatMap((y) => middles(up).map((z): SceneRow => {
                const [e, n] = turned ? turn([10 + normal[0], 10 + normal[1]]).map((value) => value - 11) : normal;
                return [{ type: 'Point', coordinates: place((eye(x, y, z) as Point).coordinates) }, { face, normal: [e, n, normal[2]] }];
            }))));
            return [scene(`city_${i}`, moved, 'buildings'), scene(`faces_${i}`, points), sunOf([sun], `sun_${i}`)];
        }),
        compute: cases.map((_, i) => pass(`shade_${i}`, `faces_${i}`, { type: 'points', normal: 'normal' }, { layers: [{ ...layers[0], dataRef: `city_${i}` }], sun: { dataRef: `sun_${i}` }, measures: ['shade_share'] })),
    });
    let checked = 0;
    for (const [i, { name, faces }] of cases.entries()) {
        const points = await page.evaluate(async (table) => (await window.grammar.data[table]).features.map(({ properties }) => [properties!.face, properties!.compute.shade_share]), `shade_${i}`) as Array<[string, number]>;
        for (const [label, , , , , share] of faces) {
            const own = points.filter(([face]) => face === label);
            expect(Math.abs(own.reduce((sum, [, part]) => sum + part, 0) / own.length - share), `${name}: ${label}`).toBeLessThan(0.02);
            checked++;
        }
    }
    expect(checked).toBe(23);
});

/** A tower 60 m tall, 20 m deep, in the middle of a scene. */
const tall = built('tower', [-20, 20, -10, 10], 60);

test('measures every row its source gave, whole, over steps of any length, by day, by night and by a column', async ({ page }) => {
    // The city is the workspace's first table, so autk-db keeps none of the other rows: they lie in no building. The sun is up
    // for 10, 15, 20 and 4 minutes of one day, with a night between, and for 7 and 3 of another.
    const sun = sunOf([[180, 45, 10], [180, 45, 15], [180, -5, 30], [180, 45, 20], [0, 45, 4], [180, 45, 7, 'tuesday'], [0, 45, 3, 'tuesday']]);
    const rows = {
        yard: scene('yard', [[block(-20, 20, 12, 102), { name: 'yard' }]]), street: scene('street', [[{ type: 'LineString', coordinates: [at(0, 12), at(0, 128)] }, { name: 'street' }]], 'roads'),
        eyes: scene('eyes', [[eye(0, 40, 0), { name: 'behind' }], [eye(0, 40, 35), { name: 'above' }], [eye(0, 90, 0), { name: 'past' }]]),
    };
    await runSpec(page, {
        workspaces: inMeters, data: [scene('city', [tall], 'buildings'), ...Object.values(rows), sun],
        compute: [
            pass('eyes_shade', 'eyes', { type: 'points' }), pass('yard_shade', 'yard', { type: 'inside', spacing: 2 }), pass('street_shade', 'street', { type: 'along', spacing: 2 }),
            pass('by_day', 'eyes', { type: 'points' }, { by: 'day', measures: ['shade_minutes', 'longest_shade_minutes'] }), pass('yard_cells', 'yard', { type: 'cells', spacing: 10 }),
        ],
    });
    expect(await page.evaluate(() => window.dbRows('SELECT (SELECT count(*) FROM yard) + (SELECT count(*) FROM street) + (SELECT count(*) FROM eyes) AS n'))).toEqual([{ n: 0 }]);
    // Shade for 52 minutes on two days and sun for 7, and 25 minutes of it at a stretch, on the first.
    const behind = { shade_minutes: 26, longest_shade_minutes: 25, sun_minutes: 3.5, sun_tolerance: 0 };
    const [first, ...others] = await measuresOf(page, 'eyes_shade');
    expect(first).toMatchObject(behind);
    expect(first.shade_share).toBeCloseTo(52 / 59, 5);
    for (const other of others) expect(other).toEqual({ shade_minutes: 0, longest_shade_minutes: 0, sun_minutes: 29.5, shade_share: 0, sun_tolerance: 0 });
    // The shadow ends 58 m into the yard, which is 90 m long, and into the street, which is 116.
    const [yard] = await measuresOf(page, 'yard_shade');
    [26 * 58 / 90, 25 * 58 / 90, 3600].forEach((value, i) => expect([yard.shade_minutes, yard.longest_shade_minutes, yard.open_ground][i]).toBeCloseTo(value, 3));
    expect(await measureOf(page, 'street_shade', 'shade_minutes')).toEqual([13]);
    const { size, bands } = await rasterOf(page, 'yard_cells');
    expect([size, bands.map(({ label }) => label)]).toEqual([[4, 9], ['shade_minutes', 'longest_shade_minutes']]);
    expect(bands[0].cells).toEqual(Array.from({ length: 36 }, (_, cell) => (cell < 24 ? 26 : 0)));
    // By a column, a row for each value, without a shape, since the two would lie over one another.
    const byDay = await page.evaluate(async () => (await window.grammar.data.by_day).features.map(({ id, geometry, properties }) => [id, geometry, properties!.name, properties!.day, properties!.compute.shade_minutes, properties!.compute.longest_shade_minutes]));
    expect(byDay.slice(0, 2)).toEqual([['autk-feature-0:monday', null, 'behind', 'monday', 45, 25], ['autk-feature-0:tuesday', null, 'behind', 'tuesday', 7, 7]]);
    expect(byDay).toHaveLength(6);
});

test('gives buildings their walls and roofs less what they cover themselves, and names those that shade the ground, for a map to draw', async ({ page }) => {
    // A deck from 20 to 24 m up shades 22 m of ground under a sun whose slope is 2: 20 behind the edge of its underside, and 2
    // more by its height. The ground under it counts. A home is a plinth with a tower on it.
    const city = scene('city', [built('deck', [-20, 20, -10, 10], 24, 20), built('home', [100, 140, 0, 40], 10), built('home', [110, 130, 10, 30], 50, 10)], 'buildings');
    const casting = (rule: 'overlap' | 'nearest'): Partial<ShadeComputeSpec> => ({ aggregation: { type: 'casters', rule } });
    await runSpec(page, {
        workspaces: inMeters, data: [ground, city, scene('area', [[block(-20, 20, -10, 30)]]), sunOf([[180, Math.atan(2) * 180 / Math.PI]])],
        compute: [
            pass('faces', 'city', { type: 'surfaces', spacing: 2 }), pass('under', 'area', { type: 'inside', spacing: 1 }), pass('who', 'area', { type: 'inside', spacing: 1 }, casting('overlap')),
            pass('nearest', 'area', { type: 'inside', spacing: 1 }, casting('nearest')), pass('twice', 'city', { type: 'surfaces' }, { layers: [{ ...layers[0], heightScale: 2 }] }),
        ],
        map: { showUi: false, layerRefs: [{ dataRef: 'ground' }, { dataRef: 'who', getFnv: 'compute.shade_minutes' }, { dataRef: 'faces', getFnv: 'compute.shade_share' }] },
    });
    // The deck's roof and four walls, and not its underside. The home's walls, and its roofs less the 400 m2 under the tower.
    expect(await measureOf(page, 'faces', 'faces')).toEqual([800 + 480, 1600 + 3200 + 1200 + 400]);
    expect((await measureOf(page, 'twice', 'faces'))[0], 'the deck twice as tall, from 20 to 48 m').toBe(800 + 120 * 28);
    expect(await measureOf(page, 'under', 'shade_share')).toEqual([22 / 40]);
    for (const table of ['who', 'nearest']) {
        const [deck, ...rest] = await measuresOf(page, table);
        expect(rest, table).toEqual([]);
        expect([Math.round(deck.shade_area!), Math.round(deck.shade_minutes!), deck.share, deck.rank], table).toEqual([880, 33, 1, 1]);
    }
    // Each row is a building, its pieces joined, which the map raises.
    expect(await page.evaluate(async () => (await window.grammar.data.faces).features.map(({ id, geometry, properties }) => [id, geometry.type, properties!.parts.length]))).toEqual([['deck', 'GeometryCollection', 1], ['home', 'GeometryCollection', 2]]);
    const drawn = await layerById(page);
    expect([drawn.who.type, drawn.faces.type]).toEqual(['buildings', 'buildings']);
    expect(await page.evaluate(() => [window.buildingTops('map0', 'who'), window.buildingTops('map0', 'faces')])).toEqual([[24], [24, 50]]);
});

test('measures the windows of a windows pass, each facing out of its wall', async ({ page }) => {
    // At a house 31 m behind the tower, its shadow is 29 m high. The windows to the north never see the sun, and no wall
    // shades its own.
    const house = built('house', [-10, 10, 41, 53], 36);
    await runSpec(page, {
        workspaces: inMeters, data: [ground, scene('city', [tall, house], 'buildings'), scene('house', [house], 'buildings'), sunOf([[180, 45]])],
        compute: [{ type: 'windows', dataRef: 'house', rowHeight: 4, outputTableName: 'windows' }, pass('windows_shade', 'windows', { type: 'points', normal: 'normal' })],
        map: { showUi: false, layerRefs: [{ dataRef: 'house' }, { dataRef: 'windows_shade', getFnv: 'compute.shade_minutes' }] },
    });
    const windows = await page.evaluate(async () => (await window.grammar.data.windows_shade).features.map(({ geometry, properties }) =>
        ({ up: (geometry as Point).coordinates[2], north: Math.round(properties!.normal[1]), minutes: properties!.compute.shade_minutes as number })));
    const seen = (north: number) => [...new Map(windows.filter((window) => window.north === north).map(({ up, minutes }) => [Math.round(up), minutes])).entries()].sort(([a], [b]) => a - b);
    const rows = [2, 6, 10, 14, 18, 22, 26, 30, 34];
    expect(seen(-1)).toEqual(rows.map((up) => [up, up < 29 ? 60 : 0]));
    expect(seen(1)).toEqual(rows.map((up) => [up, 60]));
    expect((await layerById(page)).windows_shade.type).toBe('points');
});

test('gives a scene the same minutes in a workspace in meters, in degrees, in World Mercator and in feet', async ({ page }) => {
    // The sources are in UTM zone 18N, and autk-db puts them in each workspace. The pass measures its own copies in that zone,
    // and hands on the rows as the workspace has them. A sun lies 90 degrees, less or more a tenth, from the way two eyes face,
    // each said from its workspace's own north, so that one just sees it and the other just does not.
    const sun = sunOf(Array.from({ length: 24 }, (_, i): SunStep => [100 + i * 7, 12 + 40 * Math.sin((i / 23) * Math.PI), 10 + (i % 3)]));
    const city = scene('city', [built('b', [-20, 0, -10, 10], 60), built('b', [0, 20, -10, 10], 40, 8), built('c', [40, 60, 30, 70], 33)], 'buildings');
    const measured: Record<string, { rows: Array<Array<number | null>>; walls: Array<number | null>; crs: string; point: number[] }> = {};
    // The angle from each grid's north to true north there, clockwise. New York's state plane in feet has its middle at 74 W.
    for (const [coordinateFormat, precisionGrid, toNorth] of [['EPSG:32618', 0.001, -FROM_GRID], ['EPSG:4326', 1e-9, 0], ['EPSG:3395', 0.001, 0], ['EPSG:2263', 0.001, 0.00886]] as const) {
        const eyes = [273.9, 274.1, 86.9, 87.1].map((bearing): SceneRow => { const way = (bearing + FROM_GRID + toNorth) * Math.PI / 180; return [eye(200, 0, 12), { normal: [Math.sin(way), Math.cos(way), 0] }]; });
        await runSpec(page, {
            workspaces: [{ coordinateFormat, precisionGrid }],
            data: [ground, city, scene('area', [[block(-60, 60, 12, 100)], [block(100, 120, -90, -50)]]), scene('street', [[{ type: 'LineString', coordinates: [at(-90, 25), at(0, 45), at(95, 20)] }]], 'roads'), scene('eyes', eyes), sun],
            compute: [
                pass('area_shade', 'area', { type: 'inside', spacing: 1 }), pass('street_shade', 'street', { type: 'along', spacing: 2 }), pass('eyes_shade', 'eyes', { type: 'points', normal: 'normal' }),
                pass('walls', 'city', { type: 'surfaces', spacing: 2 }), pass('cells', 'area', { type: 'cells', spacing: 4 }),
            ],
        });
        measured[coordinateFormat] = {
            rows: await Promise.all(['area_shade', 'street_shade', 'eyes_shade'].map((table) => measureOf(page, table, 'shade_minutes'))), walls: await measureOf(page, 'walls', 'shade_minutes'),
            crs: (await rasterOf(page, 'cells')).crs, point: await page.evaluate(async () => ((await window.grammar.data.eyes_shade).features[0].geometry as Point).coordinates),
        };
    }
    const { 'EPSG:32618': meters, ...others } = measured;
    const eyes = meters.rows[2] as number[];
    expect(new Set([eyes[1] - eyes[0], eyes[2] - eyes[3]]), 'the sun at 184 and the one at 177, of 10 and 12 minutes').toEqual(new Set([10, 12]));
    for (const [system, { rows, walls, crs }] of Object.entries(others)) {
        expect(crs, `${system}: the raster's cells are square in the system it was measured in`).toBe('EPSG:32618');
        rows.flat().forEach((minutes, i) => expect(Math.abs(minutes! - meters.rows.flat()[i]!), `${system}: row ${i}`).toBeLessThan(0.5));
        walls.forEach((minutes, i) => expect(Math.abs(minutes! - meters.walls[i]!), `${system}: the walls of building ${i}`).toBeLessThan(1));
    }
    // 200 m east of the scenes' middle, in degrees and in US survey feet.
    [-74.01108365, 40.7127450].forEach((value, axis) => expect(others['EPSG:4326'].point[axis]).toBeCloseTo(value, 5));
    expect(others['EPSG:2263'].point[0]).toBeGreaterThan(980_000);
});

test('draws its raster where it was measured, by band, under the buildings, and refuses to draw it elsewhere', async ({ page }) => {
    // A sun 45 degrees up in one month, and one whose slope is 2 in the other: the shadow reaches 70 and 40 m to the north.
    const data = [scene('area', [[block(-100, 100, -50, 150)]]), scene('city', [tall], 'buildings'), sunOf([[180, 45, 60, 'a', { month: 1 }], [180, Math.atan(2) * 180 / Math.PI, 60, 'b', { month: 2 }]])];
    const drawing = (getFnv: string, more: Partial<UrbanSpec> = {}, by?: string): UrbanSpec => ({
        workspaces: inMeters, data, compute: [pass('shade', 'area', { type: 'cells', spacing: 2 }, { ...(by && { by }), measures: ['shade_minutes', 'shade_share'] })],
        map: { camera: { center: [-74.0134516, 40.71321], zoom: 17, pitch: 0 }, showUi: false, layerRefs: [{ dataRef: 'shade', getFnv, colorMapInterpolator: 'interpolateGreys' as never, transferFunction: { opacityMin: 1, opacityMax: 1 } }, { dataRef: 'city' }] }, ...more,
    });
    const places: Record<string, number[]> = { both: [0, 25], long: [0, 55], past: [0, 90], beside: [60, 25], before: [0, -30], edge: [17, 25], outside: [23, 25], end: [0, 67], after: [0, 73] };
    const colors = async (name: string) => Object.fromEntries((await colorsAt(page, Object.values(places).map(([x, y]) => [...at(x, y), 0]), name)).map((color, i) => [Object.keys(places)[i], color.join()]));
    await runSpec(page, drawing('shade_minutes'));
    expect((await layerById(page)).shade.type).toBe('raster');
    // Each cell is as dark as it is long in shade: in both months, in one, and in none. Its edges lie within a cell and a half.
    const all = await colors('the shade of two months');
    expect(new Set([all.both, all.long, all.past]).size).toBe(3);
    expect([all.edge, all.outside, all.end, all.after, all.beside, all.before]).toEqual([all.both, all.past, all.long, all.past, all.past, all.past]);
    await runSpec(page, drawing('shade_share_2', {}, 'month'));
    const second = await colors('the shade of the second month');
    expect(second.both).not.toBe(second.past);
    expect([second.edge, second.long, second.end, second.outside]).toEqual([second.both, second.past, second.past, second.past]);
    // autk-map draws a raster by its box, so in another system it would lie far off.
    await expect(runSpec(page, drawing('shade_minutes', { workspaces: undefined }))).rejects.toThrow('Layer "shade": its raster was measured in EPSG:32618, and the map\'s workspace is in EPSG:3395, where its cells have no place. Set that workspace\'s coordinateFormat to "EPSG:32618" in workspaces.');
});

test('keeps its rows in autk-db for the sources after compute, and reads the sun of another workspace', async ({ page }) => {
    await runSpec(page, {
        workspaces: [...inMeters, { name: 'skies', coordinateFormat: 'EPSG:4326', precisionGrid: 1e-6 }],
        data: [
            ground, scene('city', [tall], 'buildings'), scene('yards', [[block(-20, 20, 10, 70), { yard: 'near' }], [block(-20, 20, 70, 100), { yard: 'far' }]]), { ...sunOf([[180, 45]]), workspace: 'skies' },
            { type: 'sql', outputTableName: 'shaded', after: 'compute', query: "SELECT properties->>'yard' AS yard, (properties->'compute'->>'shade_minutes')::DOUBLE AS minutes FROM yards_shade ORDER BY yard" },
        ],
        compute: [pass('yards_shade', 'yards', { type: 'inside', spacing: 2 }, { sun: { dataRef: 'sun', workspace: 'skies' }, writeBack: true })],
    });
    expect(await page.evaluate(() => window.dbRows('SELECT yard, minutes FROM shaded ORDER BY yard'))).toEqual([{ yard: 'far', minutes: 0 }, { yard: 'near', minutes: 60 }]);
});

test('refuses, in the name of the pass and before anything is drawn, what it cannot measure', async ({ page }) => {
    const sun = sunOf([[180, 45, 60, 'a'], [180, 45, 60, 'b']]);
    const refused = (refusing: ShadeComputeSpec, message: string, more: DataSourceSpec[] = []) => expect(runSpec(page, {
        workspaces: inMeters, compute: [refusing],
        data: [ground, scene('city', [tall, [block(30, 40, 0, 10), { height: 5 }]], 'buildings'), scene('homes', [tall], 'buildings'), scene('eyes', [[eye(0, 40, 0)], [{ type: 'Point', coordinates: [] }], [eye(0, 50, 0)]]), scene('area', [[block(0, 20, 20, 40)]]), sun, ...more],
    })).rejects.toThrow(`Shade pass "x": ${message}`);
    const homes = { layers: [{ ...layers[0], dataRef: 'homes' }] };
    await refused(pass('x', 'eyes', { type: 'points' }, homes), '1 of the 3 rows of "eyes" has no point to measure.');
    await refused(pass('x', 'area', { type: 'inside', spacing: 2 }), '1 of the 2 rows of "city" has no "building_id": give each building an id, or take out objectIdProperty to count each row as a building.');
    await refused(pass('x', 'area', { type: 'inside', spacing: 2 }, { ...homes, by: 'month' }), 'by "month": "sun" has no such column.');
    await refused(pass('x', 'area', { type: 'inside', spacing: 2 }, { ...homes, by: 'day', writeBack: true }), 'by "day" gives 2 values, whose rows have no shape, and autk-db keeps no row without one: take out writeBack.');
    await refused(pass('x', 'area', { type: 'cells', spacing: 0.005 }, homes), '16,000,000 cells over the box of "area", and a pass takes 4,194,240: take a larger spacing or a smaller area.');
    await refused(pass('x', 'area', { type: 'inside', spacing: 2 }, { ...homes, sun: { dataRef: 'turned' } }), 'the rows of "turned" are not in the order of time: "a" comes back after "b".', [sunOf([[180, 45, 60, 'a'], [180, 45, 60, 'b'], [180, 45, 60, 'a']], 'turned')]);
    await refused(pass('x', 'area', { type: 'inside', spacing: 2 }, { layers: [{ ...homes.layers[0], type: 'roads' as 'buildings' }] }), 'layer "city" has the type "roads", and only buildings cast shade.');
});
