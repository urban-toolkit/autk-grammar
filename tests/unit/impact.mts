// Unit tests for impact passes: what is refused, what the two cities are handed to autk-compute as, the rows of the
// result, and the rows of one building joined, with a stand-in for autk-compute. Run with
//   npm run test:unit
import assert from 'node:assert/strict';
import type { Feature, FeatureCollection, Geometry, GeometryCollection } from 'geojson';
import { TriangulatorBuildings } from '@urban-toolkit/autk-core';
import type { ImpactComputeSpec, ImpactLayerSpec } from '@urban-toolkit/the-urban-grammar';
import { comparingKeyRefusal, impactNeeds, impactOf, impactRefusal, impactType } from '../../adapters/autk/src/impact.ts';
import { joinedObjects, withObjectsJoined } from '../../adapters/autk/src/joined-objects.ts';
import type { PassParams, RenderRunner } from '../../adapters/autk/src/render-looks.ts';

const table = (...rows: Array<[Geometry | null, Record<string, unknown>?, (string | number)?]>): FeatureCollection =>
    ({ type: 'FeatureCollection', features: rows.map(([geometry, properties = {}, id]) => ({ type: 'Feature', ...(id !== undefined && { id }), geometry, properties })) }) as FeatureCollection;
const square = (x: number, y = 0, size = 4): Geometry => ({ type: 'Polygon', coordinates: [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]] });
const eye = (x: number, y = 0): Geometry => ({ type: 'Point', coordinates: [x, y, 2] });

/**
 * A stand-in for autk-compute: each row of a layer covers the share of every frame its `seen` says, by the viewpoint's
 * row for a list. It keeps what each pass was handed.
 */
function stage() {
    const handed: PassParams[] = [];
    const render: RenderRunner = async (params) => {
        handed.push(params);
        const { aggregation, layers, viewpoints: { collection, samples } } = params;
        const shown = (row: Feature, at: number): number => { const seen = row.properties?.seen ?? 0; return Array.isArray(seen) ? seen[at] : seen; };
        const features = collection.features.map((viewer, at) => {
            const sampleCount = samples ? samples.filter((look) => look.collectionIndex === at).length : viewer.geometry ? 1 : 0;
            const render: Record<string, unknown> = { sampleCount };
            if (aggregation.type === 'classes') {
                const classes: Record<string, number> = {};
                for (const { type, countAs = type, collection: rows } of layers) classes[countAs] = (classes[countAs] ?? 0) + (sampleCount && rows.features.reduce((sum, row) => sum + shown(row, at), 0));
                if (aggregation.includeBackground) classes[aggregation.backgroundLayerType ?? 'background'] = sampleCount && 1 - Object.values(classes).reduce((sum, share) => sum + share, 0);
                render.classes = classes;
            } else {
                render.objects = Object.fromEntries(layers.flatMap(({ id, objectIdProperty, collection: rows }) => rows.features.flatMap((row, index) => (shown(row, at) > 0
                    ? [[`${encodeURIComponent(id)}:${encodeURIComponent(String(objectIdProperty === undefined ? index : row.properties![objectIdProperty]))}`, { visible: true, sampleRatio: shown(row, at) * 2, coverage: { fraction: shown(row, at) } }]] : []))));
            }
            return { ...viewer, properties: { ...viewer.properties, compute: { ...viewer.properties?.compute, render } } };
        });
        return { type: 'FeatureCollection', features } as FeatureCollection;
    };
    return { handed, render };
}

const spec = (fields: Partial<ImpactComputeSpec> = {}): ImpactComputeSpec => ({
    type: 'impact', outputTableName: 'change', layers: [{ id: 'city', dataRef: 'before', afterRef: 'after', type: 'buildings' }], viewpoints: { dataRef: 'views' },
    aggregation: { type: 'classes', includeBackground: true, backgroundLayerType: 'sky' }, ...fields,
});
const run = async (fields: Partial<ImpactComputeSpec>, tables: Record<string, FeatureCollection>) => {
    const { handed, render } = stage();
    const read = async (name: string) => { reads.push(name); if (!tables[name]) throw new Error(`no table ${name}`); return tables[name]; };
    const reads: string[] = [];
    const result = await impactOf(spec(fields), { layer: read, views: read, render });
    return { handed, reads, result, rows: result.features.map((row) => row.properties!.compute as Record<string, unknown>) };
};
const views = table([eye(0), { view: 'a', compute: { earlier: 7, render: { kept: 1 } } }, 'v0'], [eye(9), { view: 'b' }, 'v1']);

// Classes: one row a viewpoint, and four columns for each class of either city, the background last.
{
    const { handed, reads, result, rows } = await run({}, { views, before: table([square(0), { seen: [0.5, 0.25] }]), after: table([square(0), { seen: [0.25, 0.25] }], [square(9), { seen: [0.375, 0.005] }]) });
    assert.deepEqual(result.features.map(({ id, geometry, properties }) => [id, geometry, properties?.view]), [['v0', views.features[0].geometry, 'a'], ['v1', views.features[1].geometry, 'b']]);
    assert.deepEqual(rows[0], {
        earlier: 7, render: { kept: 1 },
        before_buildings: 0.5, after_buildings: 0.625, change_buildings: 12.5, result_buildings: 'gain', before_sky: 0.5, after_sky: 0.375, change_sky: -12.5, result_sky: 'loss',
    });
    // Half a point is no change, by the limit of one point.
    assert.deepEqual([rows[1].result_buildings, rows[1].result_sky], ['same', 'same']);
    assert.ok(Math.abs(rows[1].change_buildings as number - 0.5) < 1e-9);
    assert.deepEqual(reads.sort(), ['after', 'before', 'views']);
    // Both cities get the viewpoints and the lens alike, and the pass is what npm's autk-compute takes.
    assert.equal(handed.length, 2);
    assert.deepEqual({ ...handed[0], layers: 0 }, { ...handed[1], layers: 0 });
    assert.deepEqual(handed[0].viewpoints, { collection: views, strategy: undefined, sampling: undefined });
    assert.deepEqual(handed[0].layers.map((layer) => Object.keys(layer)), [['id', 'type', 'collection']]);
}

// The limit: a change of the limit itself is no change, though its shares are not round in binary, and any limit can be set.
{
    const tables = { views: table([eye(0)]), before: table([square(0), { seen: 0.5 }]), after: table([square(0), { seen: 0.49 }]) };
    const resultAt = async (limit?: ImpactComputeSpec['limit']) => (await run({ limit }, tables)).rows[0].result_buildings;
    assert.deepEqual([await resultAt(), await resultAt({}), await resultAt({ classes: 1 }), await resultAt({ classes: 0.99 }), await resultAt({ classes: 0 })], ['same', 'same', 'same', 'loss', 'loss']);
    const equal = await run({ limit: { classes: 0 } }, { ...tables, after: tables.before });
    assert.deepEqual(equal.rows[0], { before_buildings: 0.5, after_buildings: 0.5, change_buildings: 0, result_buildings: 'same', before_sky: 0.5, after_sky: 0.5, change_sky: 0, result_sky: 'same' });
}

// By class: the classes of both cities, the first's first, and a layer of one city alone. A city without a layer is all
// background and needs no pass.
{
    const before = table([square(0), { seen: 0.25, use: 'home' }], [square(9), { seen: 0.125, use: 'work' }]);
    const after = table([square(9), { seen: 0.25, use: 'glass' }], [square(0), { seen: 0.125, use: 'work' }]);
    const aggregation = { type: 'classes', by: 'class', includeBackground: true, backgroundLayerType: 'sky' } as const;
    const { rows, handed } = await run({ aggregation, layers: [{ id: 'city', dataRef: 'before', afterRef: 'after', type: 'buildings', classProperty: 'use' }, { id: 'hill', dataRef: 'hill', type: 'polygons' }] },
        { views: table([eye(0)]), before, after, hill: table([square(0), { seen: 0.0625 }]) });
    assert.deepEqual(Object.keys(rows[0]).filter((name) => name.startsWith('change_')), ['change_home', 'change_work', 'change_hill', 'change_glass', 'change_sky']);
    assert.deepEqual([rows[0].before_home, rows[0].after_home, rows[0].before_glass, rows[0].after_glass, rows[0].change_work, rows[0].change_hill], [0.25, 0, 0, 0.25, 0, 0]);
    // The second city draws the classes it shares with the first in the first's order.
    assert.deepEqual(handed.map((pass) => pass.layers.map((layer) => layer.countAs)), [['home', 'work', 'hill'], ['work', 'glass', 'hill']]);

    const tower = await run({ layers: [{ id: 'tower', dataRef: null, afterRef: 'after', type: 'buildings' }] }, { views: table([eye(0)], [eye(9)]), after });
    assert.equal(tower.handed.length, 1);
    assert.deepEqual(tower.rows.map((row) => [row.before_sky, row.after_sky, row.result_sky, row.before_buildings]), [[1, 0.625, 'loss', 0], [1, 0.625, 'loss', 0]]);
    const razed = await run({ layers: [{ id: 'tower', dataRef: 'after', afterRef: null, type: 'buildings' }] }, { views: table([eye(0)]), after });
    assert.deepEqual(razed.rows.map((row) => [row.after_sky, row.result_sky, row.after_buildings]), [[1, 'gain', 0]]);
}

// The second city is drawn in the first one's order, by the ids, its pieces in theirs, then what it has alone.
{
    const before = table([square(0), { id: 7, piece: 1 }], [square(5), { id: 'b' }], [square(9), { id: 7, piece: 2 }], [square(20), { id: 'gone' }]);
    const after = table([square(30), { id: 'new' }], [square(5), { id: 'b' }], [square(0), { id: '7', piece: 1 }], [square(9), { id: '7', piece: 2 }]);
    const { handed } = await run({ layers: [{ id: 'city', dataRef: 'before', afterRef: 'after', type: 'buildings', objectIdProperty: 'id' }] }, { views, before, after });
    assert.deepEqual(handed[1].layers[0].collection.features.map(({ properties }) => [properties!.id, properties!.piece]), [['7', 1], ['b', undefined], ['7', 2], ['new', undefined]]);
    assert.equal(handed[0].layers[0].collection, before);
}

// The windows of a building-windows strategy are rows autk-compute makes, and come without its metrics.
{
    const { result } = await run({ viewpoints: { dataRef: 'views', strategy: { type: 'building-windows', floors: 1 } } }, { views, before: table([square(0), { seen: 0.5 }]), after: table([square(0), { seen: 0.5 }]) });
    assert.equal((result.features[0].properties!.compute as Record<string, unknown>).render, undefined);
    assert.equal((result.features[0].properties!.compute as Record<string, unknown>).change_sky, 0);
}

const objects = { type: 'objects' } as const;
const counted: ImpactLayerSpec = { id: 'city', dataRef: 'before', afterRef: 'after', type: 'buildings', objectIdProperty: 'building_id' };

// Objects: a row a building, those of the first city and then those of the second alone, over the looks of all viewpoints.
// A row has the second city's shape, pieces and columns, or the first's for a building that is gone.
{
    const before = table([square(0), { building_id: 'x', seen: 0.25, height: 30, name: 'old x' }, 4], [square(9), { building_id: 'gone', seen: 0.125, height: 9, name: 'gone' }, 5], [square(20), { building_id: 'hidden', height: 3 }, 6]);
    const after = table(
        [square(40), { building_id: 'new', seen: 0.125, height: 50 }, 4], [square(20), { building_id: 'hidden', height: 3 }, 5],
        [square(0, 0, 4), { building_id: 'x', seen: 0.25, height: 12, floors: 9 }, 6], [square(4, 0, 2), { building_id: 'x', min_height: '12 m', height: '60', floors: 9 }, 7],
    );
    const { handed, result, rows } = await run({ aggregation: objects, layers: [counted, { id: 'ground', dataRef: 'ground', afterRef: 'ground_after', type: 'polygons' }], viewpoints: { dataRef: 'views', sampling: { directions: 3 } } },
        { views, before, after, ground: table([square(0)]), ground_after: table([square(0)], [square(1)], [square(2)]) });
    assert.deepEqual(result.features.map((row) => row.id), ['x', 'gone', 'hidden', 'new']);
    assert.deepEqual(rows.map((row) => [row.stands, row.layer, row.result_looks, row.result_pixels]), [['both', 'city', 'same', 'same'], ['before', 'city', 'loss', 'loss'], ['both', 'city', 'same', 'same'], ['after', 'city', 'gain', 'gain']]);
    assert.deepEqual(rows[1], { before_looks: 0.25, after_looks: 0, change_looks: -25, result_looks: 'loss', before_pixels: 0.125, after_pixels: 0, change_pixels: -12.5, result_pixels: 'loss', stands: 'before', layer: 'city' });
    // What nothing sees is 0, never empty.
    assert.deepEqual([rows[2].before_looks, rows[2].after_looks, rows[2].change_pixels], [0, 0, 0]);
    // One block before and two after, under one id: the two, each with its own height, and a column the second city alone has.
    const { geometry, properties } = result.features[0];
    assert.deepEqual((geometry as GeometryCollection).geometries, [square(0, 0, 4), square(4, 0, 2)]);
    assert.deepEqual(properties!.parts, [{ geometryIndex: 0, height: 12 }, { geometryIndex: 1, height: '60', min_height: '12 m' }]);
    assert.deepEqual([properties!.floors, properties!.name, 'height' in properties!], [9, undefined, false]);
    assert.deepEqual([result.features[1].properties!.name, (result.features[1].geometry as GeometryCollection).geometries], ['gone', [square(9)]]);

    // Every look of every viewpoint belongs to one row, which stands nowhere, and both cities get the same around one origin.
    assert.equal(handed.length, 2);
    const [first, second] = handed;
    assert.deepEqual(first.viewpoints.samples?.map(({ collectionIndex, eye: at }) => [collectionIndex, at[0]]), [[0, 0], [0, 0], [0, 0], [0, 9], [0, 9], [0, 9]]);
    assert.equal(first.viewpoints.samples, second.viewpoints.samples);
    assert.deepEqual([first.coordinateOrigin, second.coordinateOrigin], [[4.5, 0], [4.5, 0]]);
    assert.deepEqual([first.viewpoints.collection.features.length, first.aggregation], [1, { type: 'objects', coverage: 'tile-pixels' }]);
    // Both hold as many objects, in one order, so autk-compute renders as many looks at a time in each. What does not stand
    // in a city draws nothing there.
    const names = (pass: PassParams) => pass.layers.map(({ collection }) => collection.features.map((row) => row.properties!.building_id));
    assert.deepEqual(names(first), [['x', 'gone', 'hidden', 'new'], [undefined, undefined, undefined]]);
    assert.deepEqual(names(second), names(first));
    const shapes = (pass: PassParams) => pass.layers.map(({ collection }) => collection.features.map((row) => (row.geometry.type === 'GeometryCollection' ? row.geometry.geometries.length : 1)));
    assert.deepEqual([shapes(first), shapes(second)], [[[1, 1, 1, 0], [1, 0, 0]], [[2, 0, 1, 1], [1, 1, 1]]]);
}

// The limits of looks and pixels: a point, and a thousandth of one, unless set.
{
    const seen = (share: number) => table([square(0), { building_id: 'x', seen: share }]);
    const resultsAt = async (after: number, limit?: ImpactComputeSpec['limit']) => {
        const { rows: [row] } = await run({ aggregation: objects, layers: [counted], limit }, { views, before: seen(0.25), after: seen(after) });
        return [row.result_looks, row.result_pixels];
    };
    assert.deepEqual(await resultsAt(0.25 + 0.000009), ['same', 'same']);
    assert.deepEqual(await resultsAt(0.25 + 0.000011), ['same', 'gain']);
    assert.deepEqual(await resultsAt(0.25 - 0.004), ['same', 'loss']);
    assert.deepEqual(await resultsAt(0.25 - 0.006), ['loss', 'loss']);
    assert.deepEqual(await resultsAt(0.25 - 0.006, { looks: 2, pixels: 1 }), ['same', 'same']);
    assert.deepEqual(await resultsAt(0.25 + 1e-7, { pixels: 0 }), ['same', 'gain']);
}

// Buildings of two layers, whose ids can be alike, keep apart. A layer of one city alone, and a table both cities share.
{
    const city = table([square(0), { building_id: 1, seen: 0.5 }]);
    const { result, rows, handed, reads } = await run({ aggregation: objects, layers: [{ ...counted, afterRef: undefined }, { ...counted, id: 'tower', dataRef: null }] }, { views, before: city, after: table([square(9), { building_id: '1', seen: 0.25 }]) });
    assert.deepEqual(result.features.map((row) => row.id), ['city:1', 'tower:1']);
    assert.deepEqual(rows.map((row) => [row.layer, row.stands, row.before_pixels, row.after_pixels]), [['city', 'both', 0.5, 0.5], ['tower', 'after', 0, 0.25]]);
    assert.deepEqual(reads, ['before', 'after', 'views']);
    assert.deepEqual(handed.map((pass) => pass.layers.map((layer) => layer.collection.features.length)), [[1, 1], [1, 1]]);
    // A first city with nothing in it needs no pass.
    assert.equal((await run({ aggregation: objects, layers: [{ ...counted, dataRef: null }] }, { views, after: city })).handed.length, 1);
}

// The looks of buildings' windows and of each row's own way, as those of all viewpoints.
{
    const tables = { views: table([square(0, 0, 12), { height: 10 }]), before: table([square(0), { building_id: 'x' }]), after: table([square(0), { building_id: 'x' }]) };
    const { handed } = await run({ aggregation: objects, layers: [counted], viewpoints: { dataRef: 'views', strategy: { type: 'building-windows', floors: 2 } } }, tables);
    // Two windows on each of four walls, two rows, three looks each.
    assert.equal(handed[0].viewpoints.samples?.length, 2 * 4 * 2 * 3);
    const own = await run({ aggregation: objects, layers: [counted], viewpoints: { dataRef: 'views', direction: { bearing: 'b', turns: [0, 90] } } }, { ...tables, views: table([eye(0), { b: 90 }], [eye(5), { b: 0 }]) });
    assert.deepEqual(own.handed[0].viewpoints.samples?.map(({ eye: at, lookAt }) => lookAt.map((value, axis) => Math.round(value - at[axis]))), [[1, 0, 0], [0, -1, 0], [0, 1, 0], [1, 0, 0]]);
}

// Refused on the tables' rows.
{
    const some = table([square(0), { building_id: 'x' }], [square(5), {}], [square(9), { building_id: null }]);
    await assert.rejects(run({ aggregation: objects, layers: [counted] }, { views, before: some, after: some }), { message: '2 of the 3 rows of "before" have no "building_id", so they cannot be found in the other city.' });
    await assert.rejects(run({ layers: [counted] }, { views, before: table([square(0), { building_id: 1 }]), after: table([square(0), { building_id: 1 }], [square(5)]) }), { message: '1 of the 2 rows of "after" has no "building_id", so it cannot be found in the other city.' });
    // A viewpoint without a place would get a number that reads as an answer, whatever is counted.
    for (const fields of [{}, { aggregation: objects, layers: [counted] }]) {
        const [city, nowhere]: [FeatureCollection, Geometry] = [table([square(0), { building_id: 'x' }]), { type: 'Point', coordinates: [] }];
        await assert.rejects(run(fields, { views: table([eye(0)], [null], [nowhere], [eye(9)]), before: city, after: city }), { message: '2 of the 4 rows of "views" have no place to look from.' });
        await assert.rejects(run(fields, { views: table(), before: city, after: city }), { message: '"views" has no row to look from.' });
    }
    await assert.rejects(run({ viewpoints: { dataRef: 'views', direction: { bearing: 'b' } } }, { views, before: some, after: some }), { message: '2 of the 2 rows of "views" have no number in "b".' });
    await assert.rejects(run({ aggregation: { type: 'classes', by: 'class' }, layers: [{ ...counted, objectIdProperty: undefined, classProperty: 'use' }] }, { views, before: some, after: some }), { message: '3 of the 3 rows of "before" have no value in "use".' });
}

// Refused by the keys alone.
{
    const refusal = (fields: Record<string, unknown>) => impactRefusal(spec(fields as Partial<ImpactComputeSpec>));
    const withLayer = (fields: Record<string, unknown>, more: Record<string, unknown> = {}) => refusal({ layers: [{ id: 'tower', dataRef: 'before', afterRef: 'after', type: 'buildings', ...fields }], ...more });
    assert.equal(refusal({}), undefined);
    assert.equal(refusal({ limit: { classes: 0 }, camera: { fov: 45 }, tileSize: 96, workspace: 'west', layerType: 'points', writeBack: true }), undefined);
    assert.equal(refusal({ limits: { classes: 1 } }), 'the pass has no key "limits": it takes type, workspace, outputTableName, layerType, writeBack, layers, viewpoints, aggregation, limit, camera and tileSize.');
    assert.equal(refusal({ outputTableName: undefined }), 'outputTableName must name the new table, not undefined.');
    assert.equal(refusal({ layers: undefined }), 'layers must list the layers to draw, each an object, not undefined.');
    assert.equal(refusal({ layers: [] }), 'no layer has an afterRef, so both cities are the same.');
    assert.equal(refusal({ viewpoints: undefined }), 'viewpoints must be an object that names the table to look from, { dataRef }, not undefined.');
    assert.equal(refusal({ viewpoints: { sampling: { directions: 4 } } }), 'viewpoints.dataRef must name the table to look from, not undefined.');
    assert.equal(refusal({ aggregation: undefined }), 'aggregation must be an object that says what to count, { type }, not undefined.');
    assert.equal(withLayer({ after: 'after' }), 'layer "tower" has no key "after": it takes id, dataRef, afterRef, type, objectIdProperty and classProperty.');
    assert.equal(withLayer({ afterRef: undefined }), 'no layer has an afterRef, so both cities are the same.');
    assert.equal(withLayer({ dataRef: null, afterRef: null }), 'layer "tower" stands in neither city.');
    assert.equal(withLayer({ dataRef: null, afterRef: undefined }), 'layer "tower" stands in neither city.');
    assert.equal(withLayer({ dataRef: undefined }), 'layer "tower": dataRef must name a table, or be null for a city without the layer, not undefined.');
    assert.equal(withLayer({ afterRef: '' }), 'layer "tower": afterRef must name a table, or be null for a city without the layer, not "".');
    assert.equal(withLayer({ dataRef: null }), undefined);
    assert.equal(withLayer({ afterRef: null }), undefined);
    assert.equal(refusal({ aggregation: { type: 'sum' } }), 'aggregation.type must be "classes" or "objects", not "sum".');
    assert.equal(refusal({ aggregation: objects }), 'aggregation objects gives a row for each building, and no layer names the column of their ids: set objectIdProperty.');
    assert.equal(withLayer({ classProperty: 'use' }), 'layer "tower" names a classProperty, and the pass counts by type: set aggregation.by to "class".');
    assert.equal(refusal({ viewpoints: { dataRef: 'views', directions: 4 } }), 'viewpoints has no key "directions": it takes dataRef, strategy, sampling and direction.');
    assert.equal(refusal({ aggregation: { type: 'classes', background: 'sky' } }), 'aggregation of a pass that counts classes has no key "background": it takes type, by, includeBackground and backgroundLayerType.');
    assert.equal(withLayer({ objectIdProperty: 'id' }, { aggregation: { type: 'objects', includeBackground: true } }), 'aggregation of a pass that counts objects has no key "includeBackground": it takes type.');
    assert.equal(refusal({ camera: { fovy: 45 } }), 'camera has no key "fovy": it takes fov and clip.');
    // Nor is a key inside another left unread: a misspelled one, or one that has no part in what stands beside it.
    assert.equal(refusal({ camera: { clip: { fra: 1500 } } }), 'camera.clip has no key "fra": it takes near and far.');
    assert.equal(refusal({ viewpoints: { dataRef: 'views', sampling: { direction: 36 } } }), 'viewpoints.sampling has no key "direction": it takes directions, azimuthOffsetDeg and pitchDeg.');
    const strategy = { type: 'building-windows', floors: 3 };
    assert.equal(refusal({ viewpoints: { dataRef: 'views', strategy } }), undefined);
    assert.equal(refusal({ viewpoints: { dataRef: 'views', strategy: { ...strategy, rows: 3 } } }), 'viewpoints.strategy has no key "rows": it takes type and floors.');
    assert.equal(refusal({ viewpoints: { dataRef: 'views', strategy: { type: 'centroid', floors: 3 } } }), 'viewpoints.strategy has no key "floors": it takes type.');
    assert.equal(refusal({ viewpoints: { dataRef: 'views', strategy: { type: 'windows' } } }), 'viewpoints.strategy.type must be "centroid" or "building-windows", not "windows".');
    assert.equal(refusal({ viewpoints: { dataRef: 'views', strategy, sampling: { directions: 4 } } }), 'the windows of a building-windows strategy look out of their walls: take out viewpoints.sampling.');
    assert.equal(refusal({ aggregation: { type: 'classes', backgroundLayerType: 'sky' } }), 'aggregation.backgroundLayerType names the background, and the pass does not count it: set aggregation.includeBackground.');
    assert.equal(refusal({ limit: { looks: 1 } }), 'limit of a pass that counts classes has no key "looks": it takes classes.');
    assert.equal(withLayer({ objectIdProperty: 'id' }, { aggregation: objects, limit: { classes: 1 } }), 'limit of a pass that counts objects has no key "classes": it takes looks and pixels.');
    assert.equal(withLayer({ objectIdProperty: 'id' }, { aggregation: objects, limit: { looks: 1, pixels: 0 } }), undefined);
    for (const classes of [-1, '1', null]) assert.equal(refusal({ limit: { classes } }), `limit.classes must be a number of percentage points, 0 or more, not ${JSON.stringify(classes)}.`);
    assert.equal(refusal({ limit: 1 }), 'limit must be an object of percentage points, not 1.');

    // A render pass would ignore what only an impact pass reads.
    const render = (fields: Record<string, unknown>, layer: Record<string, unknown> = {}) => comparingKeyRefusal({ type: 'render', layers: [{ id: 'city', ...layer }], ...fields } as never);
    assert.equal(render({}), undefined);
    assert.equal(render({ limit: undefined }, { afterRef: undefined }), undefined);
    assert.equal(render({}, { afterRef: null }), 'the afterRef of layer "city" is for two cities, which a render pass does not compare: set its type to "impact".');
    assert.equal(render({ limit: {} }), 'limit is for two cities, which a render pass does not compare: set its type to "impact".');

    // Only a building's pixels, a look of a row's own and a count by class ask more of autk-compute than npm's can do.
    assert.deepEqual(impactNeeds(spec()), []);
    assert.deepEqual(impactNeeds(spec({ aggregation: { type: 'classes', by: 'class' }, viewpoints: { dataRef: 'v', direction: { bearing: 'b' } } })), ['looks', 'classes']);
    assert.deepEqual(impactNeeds(spec({ aggregation: objects })), ['pixels']);
    // A map draws buildings as their layer, windows as points, and other viewpoints as their table.
    assert.deepEqual([impactType(spec({ aggregation: objects, layers: [{ ...counted, id: 'g', type: 'polygons', objectIdProperty: undefined }, counted] })), impactType(spec()),
        impactType(spec({ viewpoints: { dataRef: 'b', strategy: { type: 'building-windows', floors: 2 } } }))], ['buildings', undefined, 'points']);
}

// The rows of a building joined are drawn as they are apart: each piece with its own height, base and roof. autk-core reads
// the first of a piece's height tags that is there, a number or not, so an empty one hides its levels, and the first of its
// base tags so too, but for a min_level below 0.
{
    const rows = table(
        [square(0), { id: 'way/1', name: 'first', height: 12, 'roof:shape': 'pyramidal', 'roof:height': 3 }],
        [square(10), { id: 'way/1', height: '', 'building:levels': '4', min_height: null }],
        [{ type: 'MultiPolygon', coordinates: [(square(20) as { coordinates: number[][][] }).coordinates] }, { id: 'way/1', 'building:height': '30 m', 'building:min_level': 2 }],
        [square(30), { id: 'way/1' }],
        [{ type: 'GeometryCollection', geometries: [square(40), { type: 'GeometryCollection', geometries: [square(50)] }] }, { id: 'way/1', height: 5, parts: [{ geometryIndex: 1, levels: 3 }] }],
        [square(60), { id: 'way/1', height: 60, levels: null, min_height: null, 'building:min_level': 10 }],
        [square(70), { id: 'way/1', levels: 5, min_level: -1, 'building:min_level': 1 }],
        [square(80), { id: 'way/1', 'building:height': null, levels: 9 }],
    );
    const joined = joinedObjects(rows, 'id', 'buildings');
    assert.deepEqual([...joined.keys()], ['way/1']);
    const building = joined.get('way/1')!;
    assert.deepEqual((building.geometry as GeometryCollection).geometries.map(({ type }) => type), ['Polygon', 'Polygon', 'MultiPolygon', 'Polygon', 'Polygon', 'Polygon', 'Polygon', 'Polygon', 'Polygon']);
    assert.deepEqual(building.properties, {
        id: 'way/1', name: 'first',
        parts: [
            { geometryIndex: 0, height: 12, 'roof:shape': 'pyramidal', 'roof:height': 3 }, { geometryIndex: 1, height: 0, 'building:levels': '4', min_height: 0 },
            { geometryIndex: 2, 'building:height': '30 m', 'building:min_level': 2 }, { geometryIndex: 3, height: 0 }, { geometryIndex: 4, height: 5 }, { geometryIndex: 5, levels: 3 },
            { geometryIndex: 6, height: 60, min_height: 0, 'building:min_level': 10 }, { geometryIndex: 7, levels: 5, min_level: -1, 'building:min_level': 1 }, { geometryIndex: 8, height: 0, levels: 9 },
        ],
    });
    // autk-core's mesh of the joined building is that of its rows, but for a collection in a collection, which it does not take.
    const apart = rows.features.map((row, at) => (at === 4 ? { ...row, geometry: { type: 'GeometryCollection', geometries: [square(40), square(50)] } } : row)) as Feature[];
    const corners = (features: Feature[]) => TriangulatorBuildings.buildMesh({ type: 'FeatureCollection', features }, [0, 0])[0].flatMap(({ position }) => [...position]);
    assert.deepEqual(corners([building]), corners(apart));
    assert.ok(corners([building]).length > 300);
}

// A render pass that counts objects joins the rows of an id it would refuse, and hands on every other table as it is.
{
    const whole = table([square(0), { id: 1, height: 3 }], [square(5), { id: 2, height: 4 }], [square(9), { height: 5 }], [square(12), { height: 6 }]);
    assert.equal(withObjectsJoined(whole, 'id', 'buildings'), whole);
    const pieces = table([square(0), { id: 1, height: 3 }], [square(5), { id: 2, height: 4 }], [square(9), {}], [square(12), { id: '1', height: 6 }]);
    const joined = withObjectsJoined(pieces, 'id', 'buildings').features;
    assert.deepEqual(joined.map((row) => row.properties!.id), [1, 2, undefined]);
    assert.deepEqual(joined[0].properties!.parts, [{ geometryIndex: 0, height: 3 }, { geometryIndex: 1, height: 6 }]);
    assert.deepEqual([joined[1], joined[2]], [pieces.features[1], pieces.features[2]]);
    // Of any other layer, a collection of the shapes.
    const flat = withObjectsJoined(table([square(0), { id: 'p' }], [square(5), { id: 'p' }]), 'id', 'polygons').features;
    assert.deepEqual(flat.map(({ geometry }) => geometry), [{ type: 'GeometryCollection', geometries: [square(0), square(5)] }]);
}

console.log('impact: all cases passed');
