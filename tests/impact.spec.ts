import { test, expect, type Page } from '@playwright/test';
import type { Geometry, MultiPolygon } from 'geojson';
import type { ComputeSpec, CustomDataSourceSpec, DataSourceSpec, ImpactComputeSpec, RenderComputeSpec, ViewDirection } from '@urban-toolkit/the-urban-grammar';
import { serveExtensions, type ExtensionRequests } from './duckdb-extensions';
import { block, DESIGNS, eye, ground, inMeters, layerById, openTestPage, recordedImpact, runSpec, scene, type SceneRow } from './test-page';

// What render passes count when each row looks its own way, and by class, and what impact passes count of buildings, which
// needs an autk-compute that can do all three. npm has none yet, so only the `vendored` leg of the E2E workflow collects
// this file, which runs it with the autk-compute of tests/vendor (see tests/playwright.config.ts). With npm's, a run
// refuses them, which grammar.spec.ts shows. An impact pass by the types of its layers runs with both, so it is there.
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

test('draws every row its source gave of a layer, whole, in a pass by class, each row its own way or by building', async ({ page }) => {
    // The scene of grammar.spec.ts whose first table is a hut behind the eye, so autk-db drops the wall ahead of it and cuts
    // the ground to what the hut stands on. The wall hides the right half of the view, and of the 16 rows of ground half.
    const hut: SceneRow = [block(-5, 5, -60, -50), { height: 3, building_id: 'hut', kind: 'hut' }];
    const wall: SceneRow = [block(0, 100, 50, 60), { height: 1000, building_id: 'wall', kind: 'wall' }];
    const data = [
        scene('city', [hut], 'buildings'), scene('city_with_wall', [hut, wall], 'buildings'),
        scene('land', [[block(-1000, 1000, -1000, 1000), { kind: 'grass' }]]), scene('eyes', [[eye(0, 0, 500), { bearing: 0 }]]),
    ];
    const north = { dataRef: 'eyes', sampling: { azimuthOffsetDeg: 90 } };
    const [city, land] = [{ id: 'city', dataRef: 'city_with_wall', type: 'buildings' as const }, { id: 'land', dataRef: 'land', type: 'polygons' as const }];
    await runSpec(page, {
        workspaces: inMeters, data,
        compute: [
            pass('by_class', north, { layers: [{ ...city, classProperty: 'kind' }, { ...land, classProperty: 'kind' }], aggregation: { type: 'classes', by: 'class', ...sky } }),
            pass('own_way', { dataRef: 'eyes', direction: { bearing: 'bearing' } }, { layers: [city, land] }),
            { type: 'impact', outputTableName: 'counted', layers: [{ ...city, dataRef: 'city', afterRef: 'city_with_wall', objectIdProperty: 'building_id' }, land], viewpoints: north, aggregation: { type: 'objects' } },
        ],
    });
    expect((await computedOf(page, 'by_class')).map((row) => row.render.classes)).toEqual([{ hut: 0, wall: 0.5, grass: 0.125, sky: 0.375 }]);
    expect((await computedOf(page, 'own_way')).map((row) => row.render.classes)).toEqual([{ buildings: 0.5, polygons: 0.125, sky: 0.375 }]);
    expect((await computedOf(page, 'counted')).map((row) => [row.building_id, row.stands, row.after_looks, row.after_pixels])).toEqual([['hut', 'both', 0, 0], ['wall', 'after', 1, 0.5]]);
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

/** What the pass that wrote `table` says of each of its rows under `compute`, with the row's own building, in the rows' order. */
const computedOf = (page: Page, table: string): Promise<Array<Record<string, any>>> => page.evaluate(async (name) =>
    (await window.grammar.data[name]).features.map((row) => ({ building_id: row.properties!.building_id, ...row.properties!.compute })), table);

/** An impact pass over the buildings of `before` and `after`, by the column `building_id`, that counts them. */
const comparing = (outputTableName: string, before: string | null, after: string | null, more: Partial<ImpactComputeSpec> = {}): ImpactComputeSpec => ({
    type: 'impact', outputTableName, layers: [{ id: 'city', dataRef: before, afterRef: after, type: 'buildings', objectIdProperty: 'building_id' }],
    viewpoints: { dataRef: 'eyes', sampling: { directions: 4 } }, aggregation: { type: 'objects' }, ...more,
});

test('counts the pieces of a building as one, and a map raises each to its own height', async ({ page }) => {
    // An eye 30 m up, and a tower 20 m wide 40 m to its north, whose lower half is one row and whose upper half another. A
    // look at it shows 16 columns by 48 rows of 64, half of them in each piece. A shop stands right under the eye, below
    // every look.
    const lower = [block(-10, 10, 40, 60), { height: 30, building_id: 'tower', floors: 9 }] as const;
    const upper = [block(-10, 10, 40, 60), { height: 60, min_height: 30, building_id: 'tower' }] as const;
    const shop = [block(-5, 5, -5, 5), { height: 4, building_id: 7, name: 'shop' }] as const;
    const buildings = (name: string, ...rows: Array<readonly [Geometry, Record<string, unknown>]>) => scene(name, rows.map(([geometry, properties]) => [geometry, { ...properties }]), 'buildings');
    const apart = [[lower[0], { ...lower[1], building_id: 'lower' }], [upper[0], { ...upper[1], building_id: 'upper' }]] as const;
    await runSpec(page, {
        workspaces: inMeters, data: [ground, buildings('lot', shop), buildings('tower', lower, upper), buildings('pieces', ...apart), scene('eyes', [[eye(0, 0, 30)]])],
        compute: [
            comparing('built', 'lot', 'tower', { writeBack: true }), comparing('halves', null, 'pieces'),
            // A render pass that counts objects joins them too, where it stopped at the second row of an id.
            { type: 'render', outputTableName: 'looked', layers: [{ id: 'city', dataRef: 'tower', type: 'buildings', objectIdProperty: 'building_id' }], viewpoints: { dataRef: 'eyes', sampling: { directions: 4 } }, aggregation: { type: 'objects' } },
        ],
        map: { layerRefs: [{ dataRef: 'ground' }, { dataRef: 'built', getFnv: 'compute.change_pixels' }] },
    });
    const pixels = 16 * 48 / (4 * 64 * 64);
    expect(await computedOf(page, 'built')).toEqual([
        { building_id: 7, before_looks: 0, after_looks: 0, change_looks: 0, result_looks: 'same', before_pixels: 0, after_pixels: 0, change_pixels: 0, result_pixels: 'same', stands: 'before', layer: 'city' },
        { building_id: 'tower', before_looks: 0, after_looks: 0.25, change_looks: 25, result_looks: 'gain', before_pixels: 0, after_pixels: pixels, change_pixels: pixels * 100, result_pixels: 'gain', stands: 'after', layer: 'city' },
    ]);
    expect((await computedOf(page, 'halves')).map((row) => [row.building_id, row.after_looks, row.after_pixels])).toEqual([['lower', 0.25, pixels / 2], ['upper', 0.25, pixels / 2]]);
    expect(await page.evaluate(async () => (await window.grammar.data.looked).features[0].properties!.compute.render.objects)).toEqual({ 'city:tower': { visible: true, sampleRatio: 0.25 } });

    // The result is buildings, one row each, with the columns of the first piece and each piece's own height.
    const [, tower] = await page.evaluate(async () => (await window.grammar.data.built).features.map(({ id, geometry, properties }) => ({ id, type: geometry.type, floors: properties!.floors, parts: properties!.parts })));
    expect(tower).toEqual({ id: 'tower', type: 'GeometryCollection', floors: 9, parts: [{ geometryIndex: 0, height: 30 }, { geometryIndex: 1, height: 60, min_height: 30 }] });
    expect((await layerById(page)).built).toMatchObject({ type: 'buildings', isColorMap: true });
    const levels = await page.evaluate(() => window.meshCorners('map0', 'built').map((corners) => [...new Set(corners.map(([, , z]) => z))].sort((a, b) => a - b)));
    expect(levels).toEqual([[0, 4], [0, 30, 60]]);
    // autk-db holds both rows too, for the sources after compute.
    expect(await page.evaluate(() => window.dbRows("SELECT properties->>'building_id' AS id, properties->'compute'->>'stands' AS stands FROM built ORDER BY stands"))).toEqual([{ id: 'tower', stands: 'after' }, { id: '7', stands: 'before' }]);
});

test('finds the buildings a tower hides, and those a cleared lot shows, as another program recorded them', async ({ page }) => {
    const { data, objects, site } = recordedImpact();
    const recorded = { viewpoints: { dataRef: 'eyes', sampling: { directions: 36 } }, camera: { fov: 45, clip: { near: 1, far: 1500 } }, tileSize: 96 };
    await runSpec(page, {
        workspaces: inMeters, data, compute: DESIGNS.map((design) => comparing(`with_${design}`, 'city', design, recorded)),
        map: { camera: { center: [-74.0125, 40.7085], zoom: 16.2, pitch: 45, bearing: 135 }, layerRefs: [{ dataRef: 'with_slender', getFnv: 'compute.result_pixels', colorMapDomain: ['loss', 'same', 'gain'], colorMapCategoryColors: ['#d7301f', '#c9c9c9', '#2b8cbe'] }] },
    });
    // By the default limits, a point of all looks and a thousandth of one of all pixels, which are 27 of them.
    const marks: Record<string, Record<string, string[]>> = {
        wide: { result_looks: [`gain ${site}`], result_pixels: ['loss 278033628', `gain ${site}`] },
        slender: { result_looks: ['loss 278053473', `gain ${site}`], result_pixels: ['loss 278033628', 'loss 278053471', 'loss 213924948', `gain ${site}`] },
        cleared: { result_looks: [`loss ${site}`], result_pixels: ['gain 278033628', `loss ${site}`] },
    };
    for (const design of DESIGNS) {
        const rows = await computedOf(page, `with_${design}`);
        expect(rows).toHaveLength(120);
        for (const [measure, marked] of Object.entries(marks[design]))
            expect(rows.filter((row) => row[measure] !== 'same').map((row) => `${row[measure]} ${row.building_id}`).sort(), `${measure} with ${design}`).toEqual([...marked].sort());
        expect(rows.filter((row) => row.stands !== 'both').map((row) => [String(row.building_id), row.stands])).toEqual(design === 'cleared' ? [[site, 'before']] : []);
        // One look of 288 is 0.35 points, and five pixels are 0.0002. What the recording does not name did not change.
        for (const row of rows) {
            const { looks = [0, 0], pixels = [0, 0] } = objects[design][String(row.building_id)] ?? {};
            const label = `${row.building_id} with ${design}`;
            expect(Math.abs(row.change_looks - (looks[1] - looks[0])), `the looks of ${label}`).toBeLessThan(0.35);
            expect(Math.abs(row.change_pixels - (pixels[1] - pixels[0])), `the pixels of ${label}`).toBeLessThan(0.0002);
        }
        for (const [id, { looks }] of Object.entries(objects[design])) expect(Math.abs(rows.find((row) => String(row.building_id) === id)!.before_looks * 100 - looks[0]), `the looks of ${id} before`).toBeLessThan(0.35);
    }
    // A map of the result shows the city with the design: the tower is there, 168 m tall, on the lot of a house of 13 m.
    const lot = (await computedOf(page, 'with_slender')).findIndex((row) => String(row.building_id) === site);
    expect((await page.evaluate(() => window.buildingTops('map0', 'with_slender')))[lot]).toBe(168);
    await page.waitForTimeout(1500);
    const picture = await page.evaluate(() => window.readMap('map0'));
    await test.info().attach('the city with the slender tower.png', { body: Buffer.from(picture.slice(picture.indexOf(',') + 1), 'base64'), contentType: 'image/png' });
});

test('finds no change between two equal cities, in any row, whatever the order of their tables and however many the looks', async ({ page }) => {
    // At frames of 96 pixels a GPU renders 7,225 looks at a time, so 8,000 take two turns. The second city's table is the
    // first one's, back to front: of two buildings that share a wall, the one drawn first shows there. Counted by class,
    // each building is a class of its own.
    const { data } = recordedImpact();
    const city = data.find((source) => source.outputTableName === 'city')!;
    const turned: CustomDataSourceSpec = { ...city, outputTableName: 'turned', geojsonObject: { ...city.geojsonObject!, features: [...city.geojsonObject!.features].reverse() } };
    const lens = { camera: { fov: 45, clip: { near: 1, far: 1500 } }, tileSize: 96 };
    const byClass = {
        layers: [{ ...comparing('', 'city', 'turned').layers[0], classProperty: 'building_id' }, { id: 'ground', dataRef: 'ground', type: 'polygons' as const, classProperty: 'kind' }],
        aggregation: { type: 'classes', by: 'class', ...sky } as const,
    };
    await runSpec(page, {
        workspaces: inMeters, data: [...data, turned],
        compute: [
            comparing('by_building', 'city', 'turned', { ...lens, viewpoints: { dataRef: 'eyes', sampling: { directions: 1000 } }, limit: { looks: 0, pixels: 0 } }),
            comparing('by_class', 'city', 'turned', { ...lens, viewpoints: { dataRef: 'eyes', sampling: { directions: 1000, pitchDeg: -10 } }, ...byClass, limit: { classes: 0 } }),
        ],
    });
    const buildings = await computedOf(page, 'by_building');
    expect(buildings).toHaveLength(120);
    expect(buildings.filter((row) => row.before_pixels > 0).length, 'the eyes see many of them').toBeGreaterThan(60);
    expect(buildings.filter((row) => row.change_looks !== 0 || row.change_pixels !== 0 || row.result_looks !== 'same' || row.result_pixels !== 'same')).toEqual([]);
    const eyes = await computedOf(page, 'by_class');
    expect(eyes).toHaveLength(8);
    for (const row of eyes) {
        const columns = (name: string) => Object.entries(row).filter(([column]) => column.startsWith(name));
        expect(columns('change_'), 'the buildings, the ground and the sky').toHaveLength(122);
        expect(columns('before_').reduce((sum, [, share]) => sum + share, 0)).toBeCloseTo(1, 9);
        expect([...columns('change_').filter(([, change]) => change !== 0), ...columns('result_').filter(([, result]) => result !== 'same')]).toEqual([]);
    }
});

test('finds what each window loses by class, as two render passes from the same windows have it', async ({ page }) => {
    // The windows of the buildings around the lot, in rows of 3.5 m, each looking out along its normal and to both sides.
    const { data, site } = recordedImpact();
    const city = data.find((source) => source.outputTableName === 'city')!;
    const rows = city.geojsonObject!.features;
    const corner = (row: (typeof rows)[number]) => (row.geometry as MultiPolygon).coordinates[0][0][0];
    const [x, y] = corner(rows.find((row) => String(row.properties!.building_id) === site)!);
    const homes: CustomDataSourceSpec = {
        ...city, outputTableName: 'homes',
        geojsonObject: { type: 'FeatureCollection', features: rows.filter((row) => String(row.properties!.building_id) !== site && Math.hypot(corner(row)[0] - x, corner(row)[1] - y) < 60) },
    };
    const viewpoints = { dataRef: 'windows', direction: { vector: 'normal', turns: [-30, 0, 30] } };
    const layers = (dataRef: string) => [
        { id: 'city', dataRef, type: 'buildings' as const, classProperty: 'kind' }, { id: 'landmark', dataRef: 'landmark', type: 'buildings' as const, classProperty: 'kind' },
        { id: 'ground', dataRef: 'ground', type: 'polygons' as const, classProperty: 'kind' },
    ];
    const aggregation = { type: 'classes', by: 'class', ...sky } as const;
    const seen = (outputTableName: string, dataRef: string): ComputeSpec => ({ type: 'render', outputTableName, layers: layers(dataRef), viewpoints, aggregation });
    const [first, ...others] = layers('city');
    await runSpec(page, {
        workspaces: inMeters, data: [...data, homes],
        compute: [
            { type: 'windows', dataRef: 'homes', rowHeight: 3.5, columns: ['building_id'], indexColumnName: 'window', outputTableName: 'windows' },
            seen('before', 'city'), seen('after', 'slender'),
            { type: 'impact', outputTableName: 'lost', layers: [{ ...first, afterRef: 'slender' }, ...others], viewpoints, aggregation },
        ],
    });
    const [lost, before, after] = [await computedOf(page, 'lost'), await computedOf(page, 'before'), await computedOf(page, 'after')];
    expect(lost.length).toBeGreaterThan(1000);
    const classes = ['building', 'landmark', 'ground', 'sky'];
    const column = (name: string) => lost.map((row) => classes.map((kind) => row[`${name}_${kind}`]));
    expect(column('before')).toEqual(before.map((row) => classes.map((kind) => row.render.classes[kind])));
    expect(column('after')).toEqual(after.map((row) => classes.map((kind) => row.render.classes[kind])));
    lost.forEach((row) => expect(row.result_sky).toBe(row.change_sky < -1 ? 'loss' : row.change_sky > 1 ? 'gain' : 'same'));
    expect(lost.filter((row) => row.result_sky === 'loss').length, 'the tower takes sky from some windows').toBeGreaterThan(10);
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
    expect(await computedOf(page, 'seen')).toHaveLength(1);
});
