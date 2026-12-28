import { test, expect, type Page } from '@playwright/test';
import type { ComputeSpec, DataSourceSpec, RenderComputeSpec, ViewDirection } from '@urban-toolkit/the-urban-grammar';
import { serveExtensions, type ExtensionRequests } from './duckdb-extensions';
import { block, eye, ground, inMeters, openTestPage, runSpec, scene, type SceneRow } from './test-page';

// What render passes count when each row looks its own way, and by class, which needs an autk-compute that can do both. npm
// has none yet, so only the `vendored` leg of the E2E workflow collects this file, which runs it with the autk-compute of
// tests/vendor (see tests/playwright.config.ts). With npm's, a run refuses them, which grammar.spec.ts shows.
//
// The scenes are worked out by hand, pixel by pixel, at frames of 64 pixels and a lens of 90 degrees: a column of the frame
// is 1/32 of the way from its middle to its side, where a look 45 degrees aside falls.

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

type Classes = Record<string, number>;

/** Runs `passes` over the sources `data` in a workspace of meters, and gives the class shares of each render pass's rows, by its table. */
async function sharesOf(page: Page, data: DataSourceSpec[], passes: ComputeSpec[]): Promise<Record<string, Classes[]>> {
    await runSpec(page, { workspaces: inMeters, data: [ground, ...data], compute: passes });
    return page.evaluate(async (names) => Object.fromEntries(await Promise.all(names.map(async (name) =>
        [name, (await window.grammar.data[name]).features.map((row) => row.properties!.compute.render.classes)] as const))),
    passes.filter((entry) => entry.type === 'render').map((entry) => entry.outputTableName!));
}

const sky = { includeBackground: true, backgroundLayerType: 'sky' } as const;

/** A pass over the layer `wall`, or over `layers`, that counts the sky too. */
const pass = (outputTableName: string, viewpoints: Partial<RenderComputeSpec['viewpoints']>, more: Partial<RenderComputeSpec> = {}): RenderComputeSpec => ({
    type: 'render', outputTableName, layers: [{ id: 'wall', dataRef: 'wall', type: 'buildings' }],
    viewpoints: { dataRef: 'views', ...viewpoints }, aggregation: { type: 'classes', ...sky }, ...more,
});

test("looks the way each row's columns say, and to either side of it", async ({ page }) => {
    // An eye 500 m up, and a wall 1,000 m tall 50 m to its north, from straight ahead to 100 m east.
    const wall = scene('wall', [[block(0, 100, 50, 60), { height: 1000 }]], 'buildings');
    const views = scene('views', [0, 90, 180, 270].map((bearing) =>
        [eye(0, 0, 500), { bearing, pitch: 0, along: [0, 2, 0], turned: `[${Math.sin(bearing * Math.PI / 180)}, ${Math.cos(bearing * Math.PI / 180)}, 0]` }]));
    const direction = (turns?: number[]): { direction: ViewDirection } => ({ direction: { bearing: 'bearing', pitch: 'pitch', ...(turns && { turns }) } });
    const shares = await sharesOf(page, [wall, views], [
        pass('own_way', direction()), pass('left', direction([-30])), pass('right', direction([30])), pass('three', direction([-30, 0, 30])),
        pass('vector', { direction: { vector: 'turned' } }), pass('north', { direction: { vector: 'along' } }), pass('sampled', { sampling: { azimuthOffsetDeg: 90 } }),
    ]);
    const walls = (table: string) => shares[table].map((classes) => classes.buildings);
    // The wall fills the right half of the look north. To the east it is seen from 50 to 100 m away, on the left: a quarter.
    // It is behind the looks south and west.
    expect(walls('own_way')).toEqual([0.5, 0.25, 0, 0]);
    expect(shares.own_way.map((classes) => classes.sky)).toEqual([0.5, 0.75, 1, 1]);
    // 30 degrees to the left of north the wall starts at column 50 of 64, and to the right it covers columns 14 to 52.
    expect(walls('left')[0]).toBe(14 / 64);
    expect(walls('right')[0]).toBe(39 / 64);
    expect(walls('three')[0]).toBeCloseTo((14 + 32 + 39) / (3 * 64), 9);
    // The way as a vector, of any length, and as the text of one.
    expect(walls('vector')).toEqual([0.5, 0.25, 0, 0]);
    expect(walls('north')).toEqual([0.5, 0.5, 0.5, 0.5]);
    expect(walls('sampled')).toEqual([0.5, 0.5, 0.5, 0.5]);
});

test("gives each row's own look what sampling gives a pass that looks that way", async ({ page }) => {
    // Blocks of many heights around the eyes, and looks to every side, up and down.
    const wall = scene('wall', Array.from({ length: 24 }, (_, i) => {
        const [x, y] = [Math.cos(i * 1.3) * (30 + 7 * i), Math.sin(i * 1.3) * (30 + 7 * i)];
        return [block(x - 6, x + 6, y - 9, y + 9), { height: 8 + (i * 37) % 90 }];
    }), 'buildings');
    const ways = [[0, 0], [90, 20], [200, -10], [311, 35], [45, 90]];
    const views = scene('views', ways.map(([bearing, pitch], i) => [eye(3 * i, -2 * i, 2 + 11 * i), { bearing, pitch }]));
    const shares = await sharesOf(page, [wall, views], [
        pass('own_way', { direction: { bearing: 'bearing', pitch: 'pitch' } }),
        ...ways.map(([bearing, pitch], i) => pass(`sampled_${i}`, { sampling: { azimuthOffsetDeg: 90 - bearing, pitchDeg: pitch } })),
    ]);
    ways.forEach((_, i) => expect(shares.own_way[i].buildings, `row ${i}`).toBe(shares[`sampled_${i}`][i].buildings));
    expect(new Set(shares.own_way.map((classes) => classes.buildings)).size, 'the rows see different shares').toBe(ways.length);
});

test('looks out of the windows of a windows pass along their normal and to either side, as the building-windows strategy does', async ({ page }) => {
    const wall = scene('wall', [
        [block(0, 30, 0, 12), { height: 20 }], [block(-20, 12, 30, 45), { height: 32 }], [block(40, 55, -10, 25), { height: 11 }], [block(-40, -22, -30, 8), { height: 50 }],
    ], 'buildings');
    const shares = await sharesOf(page, [wall], [
        { type: 'windows', dataRef: 'wall', floors: 3, outputTableName: 'windows' },
        // The strategy looks to the right first.
        pass('own_way', { dataRef: 'windows', direction: { vector: 'normal', turns: [30, 0, -30] } }),
        pass('strategy', { dataRef: 'wall', strategy: { type: 'building-windows', floors: 3 } }),
    ]);
    expect(shares.own_way.length).toBeGreaterThan(100);
    expect(shares.own_way).toEqual(shares.strategy);
});

test('looks from every row its source gave, though autk-db cut them all from its own copy', async ({ page }) => {
    // The wall is the workspace's first table, so autk-db keeps no point of the street before it. The points come in
    // degrees, and are moved to the workspace's meters.
    const wall = scene('wall', [[block(-100, 100, 50, 60), { height: 1000 }]], 'buildings');
    const views: DataSourceSpec = {
        type: 'geojson', outputTableName: 'views',
        geojsonObject: { type: 'FeatureCollection', features: [500, 10].map((z, i) => ({ type: 'Feature', properties: { view: `v${i}`, bearing: 180 * i }, geometry: { type: 'Point', coordinates: [-74.0134515834214, 40.712764850600436, z] } })) },
    };
    await runSpec(page, { workspaces: inMeters, data: [wall, views], compute: [pass('seen', { direction: { bearing: 'bearing' } })] });
    expect(await page.evaluate(() => window.dbRows('SELECT count(*) AS n FROM views'))).toEqual([{ n: 0 }]);
    const seen = await page.evaluate(async () => (await window.grammar.data.seen).features.map(({ geometry, properties }) =>
        ({ point: (geometry as { coordinates: number[] }).coordinates, view: properties!.view, wall: properties!.compute.render.classes.buildings })));
    expect(seen.map(({ view, wall: share }) => [view, share])).toEqual([['v0', 1], ['v1', 0]]);
    [583330, 4507340, 500].forEach((value, axis) => expect(seen[0].point[axis]).toBeCloseTo(value, 1));
});

test('draws every row its source gave of a layer, whole, in a pass by class or each row its own way', async ({ page }) => {
    // An eye 500 m up looks north, at a wall 1,000 m tall over the right half of its view. Below the horizon it sees the
    // ground from 500 m to 1,000 m away, 16 of the 64 rows of its frame, half of them behind the wall. The workspace's first
    // table is a hut behind the eye, so autk-db drops the wall and cuts the ground to what the hut stands on.
    const hut: SceneRow = [block(-5, 5, -60, -50), { height: 3, kind: 'hut' }];
    const wall: SceneRow = [block(0, 100, 50, 60), { height: 1000, kind: 'wall' }];
    const layers = [{ id: 'city', dataRef: 'city', type: 'buildings' as const }, { id: 'land', dataRef: 'land', type: 'polygons' as const }];
    await runSpec(page, {
        workspaces: inMeters,
        data: [
            scene('hut', [hut], 'buildings'), scene('city', [hut, wall], 'buildings'),
            scene('land', [[block(-1000, 1000, -1000, 1000), { kind: 'grass' }]]), scene('views', [[eye(0, 0, 500), { bearing: 0 }]]),
        ],
        compute: [
            pass('by_class', { sampling: { azimuthOffsetDeg: 90 } }, { layers: layers.map((layer) => ({ ...layer, classProperty: 'kind' })), aggregation: { type: 'classes', by: 'class', ...sky } }),
            pass('own_way', { direction: { bearing: 'bearing' } }, { layers }),
        ],
    });
    const seen = await page.evaluate(async () => Promise.all(['by_class', 'own_way'].map(async (table) => (await window.grammar.data[table]).features.map((row) => row.properties!.compute.render.classes))));
    expect(seen).toEqual([[{ hut: 0, wall: 0.5, grass: 0.125, sky: 0.375 }], [{ buildings: 0.5, polygons: 0.125, sky: 0.375 }]]);
});

test("counts by the class of each row, by a layer's id without a class column, and by type as before", async ({ page }) => {
    // Ahead of an eye 500 m up: a building over the left half of the view, and a crown up to the eye's height over the right.
    const home = scene('home', [[block(-100, 0, 50, 60), { height: 1000, kind: 'building', group: 'solid' }]], 'buildings');
    const oak = scene('oak', [[block(0, 100, 50, 60), { height: 500, kind: 'tree', group: 'solid' }]], 'buildings');
    const both = scene('both', [[block(0, 100, 50, 60), { height: 500, of: { kind: 'tree' } }], [block(-100, 0, 50, 60), { height: 1000, of: { kind: 'building' } }]], 'buildings');
    const views = scene('views', [[eye(0, 0, 500)]]);
    const north = { sampling: { azimuthOffsetDeg: 90 } };
    const layers = (classProperty?: string) => ['home', 'oak'].map((id) => ({ id, dataRef: id, type: 'buildings' as const, ...(classProperty && { classProperty }) }));
    const aggregation = { type: 'classes', by: 'class', ...sky } as const;
    const shares = await sharesOf(page, [home, oak, both, views], [
        pass('by_class', north, { layers: layers('kind'), aggregation }),
        pass('shared', north, { layers: layers('group'), aggregation }),
        pass('one_table', north, { layers: [{ id: 'both', dataRef: 'both', type: 'buildings', classProperty: 'of.kind' }], aggregation }),
        pass('by_id', north, { layers: layers(), aggregation }),
        pass('no_sky', north, { layers: layers('kind'), aggregation: { type: 'classes', by: 'class' } }),
        pass('by_type', north, { layers: layers() }),
        pass('by_type_said', north, { layers: layers(), aggregation: { type: 'classes', by: 'type', ...sky } }),
    ]);
    expect(shares.by_class).toEqual([{ building: 0.5, tree: 0.25, sky: 0.25 }]);
    expect(Object.keys(shares.by_class[0])).toEqual(['building', 'tree', 'sky']);
    expect(shares.shared).toEqual([{ solid: 0.75, sky: 0.25 }]);
    expect(shares.one_table).toEqual([{ tree: 0.25, building: 0.5, sky: 0.25 }]);
    expect(shares.by_id).toEqual([{ home: 0.5, oak: 0.25, sky: 0.25 }]);
    expect(shares.no_sky).toEqual([{ building: 0.5, tree: 0.25 }]);
    expect(shares.by_type).toEqual([{ buildings: 0.75, sky: 0.25 }]);
    expect(shares.by_type_said).toEqual(shares.by_type);
});

test('refuses rows without a direction, a place or a class, saying how many and in which pass', async ({ page }) => {
    const wall = scene('wall', [[block(0, 9, 50, 60), { height: 9, kind: 'sky' }], [block(20, 29, 50, 60), { height: 9 }]], 'buildings');
    const views = scene('views', [[eye(0, 0, 5), { bearing: 0 }], [eye(1, 0, 5), { bearing: null }], [eye(2, 0, 5), { bearing: 'north' }]]);
    const refused = (refusing: RenderComputeSpec, message: string) => expect(sharesOf(page, [wall, views], [refusing])).rejects.toThrow(message);
    await refused(pass('seen', { direction: { bearing: 'bearing' } }), 'Render pass "seen": 2 of the 3 rows of "views" have no number in "bearing".');
    const counting = (classProperty: string, dataRef = 'wall') =>
        pass('seen', {}, { layers: [{ id: 'walls', dataRef, type: 'buildings', classProperty }], aggregation: { type: 'classes', by: 'class', ...sky } });
    await refused(counting('kind'), 'Render pass "seen": 1 of the 2 rows of "wall" has no value in "kind".');
    const named = scene('named', [[block(0, 9, 50, 60), { height: 9, kind: 'sky' }]], 'buildings');
    await expect(sharesOf(page, [named, views], [counting('kind', 'named')])).rejects.toThrow('Render pass "seen": "sky" is a class of layer "walls" and the name of the background: rename one.');
    // A row without a place would count as one that sees nothing, the sky among it.
    const lost = scene('views', [[eye(0, 0, 5), { bearing: 0 }], [{ type: 'Point', coordinates: [] }, { bearing: 0 }]]);
    for (const looking of [pass('seen', { direction: { bearing: 'bearing' } }), pass('seen', {}, { aggregation: { type: 'classes', by: 'class', ...sky } })])
        await expect(sharesOf(page, [wall, lost], [looking])).rejects.toThrow('Render pass "seen": 1 of the 2 rows of "views" has no place to look from.');
});

test("refuses a workspace that is not in meters for looks of each row's own and for a count by class, and runs a pass without them there as before", async ({ page }) => {
    const wall = scene('wall', [[block(-60, 60, 40, 52), { height: 60, kind: 'wall' }]], 'buildings');
    const views = scene('views', [[eye(0, 0, 2), { bearing: 0 }]]);
    const inFeet = (compute: ComputeSpec) => runSpec(page, { workspaces: [{ coordinateFormat: 'EPSG:2263', precisionGrid: 0.01 }], data: [ground, wall, views], compute: [compute] });
    const byClass = pass('seen', {}, { layers: [{ id: 'wall', dataRef: 'wall', type: 'buildings', classProperty: 'kind' }], aggregation: { type: 'classes', by: 'class', ...sky } });
    for (const asking of [pass('seen', { direction: { bearing: 'bearing' } }), byClass])
        await expect(inFeet(asking)).rejects.toThrow('Render pass "seen": heights are in meters, and the workspace is in EPSG:2263, whose unit is a foot, 0.304 m on the ground: set its coordinateFormat in workspaces to a CRS in meters, such as EPSG:32618, the UTM zone of the place.');
    await inFeet(pass('seen', {}));
    expect(await page.evaluate(async () => (await window.grammar.data.seen).features.length)).toBe(1);
});
