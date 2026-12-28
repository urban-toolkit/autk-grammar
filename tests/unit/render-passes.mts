// Unit tests for a render pass's own looks and classes: the looks each row's columns give, a table cut by the class of its
// rows, what is refused before anything is measured, and what the installed autk-compute answers. Run with
//   npm run test:unit
import assert from 'node:assert/strict';
import type { Feature, FeatureCollection, Geometry } from 'geojson';
import { AutkComputeEngine, expandCameraSamples, generateViewOrigins } from '@urban-toolkit/autk-compute';
import type { CameraSample } from '@urban-toolkit/autk-compute';
import { backgroundOf, classesOf, cutByClass, someRows } from '../../adapters/autk/src/render-layers.ts';
import type { PassLayer } from '../../adapters/autk/src/render-layers.ts';
import { abilityRefusal, looksOf, partsRefusal, passKeysRefusal } from '../../adapters/autk/src/render-looks.ts';
import type { PassParams, RenderRunner } from '../../adapters/autk/src/render-looks.ts';

const table = (...rows: Array<[Geometry | null, Record<string, unknown>?]>): FeatureCollection =>
    ({ type: 'FeatureCollection', features: rows.map(([geometry, properties = {}]) => ({ type: 'Feature', geometry, properties })) }) as FeatureCollection;
const eye = (x: number, y: number, z?: number): Geometry => ({ type: 'Point', coordinates: z === undefined ? [x, y] : [x, y, z] });
const wayOf = ({ eye: from, lookAt }: CameraSample) => lookAt.map((value, axis) => value - from[axis]);
function near(actual: readonly number[], expected: readonly number[], what: string) {
    assert.equal(actual.length, expected.length, what);
    actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-9, `${what}: ${actual} is not ${expected}`));
}

// Each row looks its own way: a compass bearing, and an angle above the horizon. The eye keeps its height.
{
    const views = table([eye(10, 20, 50), { b: 0, p: 0 }], [eye(1, 2, 3), { b: 90, p: 30 }], [eye(5, 5), { b: 225, p: -90 }]);
    const looks = looksOf(views, 'views', { bearing: 'b', pitch: 'p' });
    assert.deepEqual(looks.map((look) => look.collectionIndex), [0, 1, 2]);
    assert.deepEqual(looks.map((look) => look.eye), [[10, 20, 50], [1, 2, 3], [5, 5, 0]]);
    near(wayOf(looks[0]), [0, 1, 0], 'north');
    near(wayOf(looks[1]), [Math.cos(Math.PI / 6), 0, 0.5], 'east and 30 degrees up');
    near(wayOf(looks[2]), [0, 0, -1], 'straight down');
    // Without a pitch, level.
    near(wayOf(looksOf(views, 'views', { bearing: 'b' })[1]), [1, 0, 0], 'east and level');
    // A column by its path, and a direction as a vector, a list or the text of one.
    const nested = table([eye(0, 0, 0), { of: { b: 180 } }], [eye(0, 0, 0), { of: { b: 270 }, n: [0, -4, 3], t: '[0,-4,3]' }]);
    near(wayOf(looksOf(nested, 'views', { bearing: 'of.b' })[1]), [-1, 0, 0], 'west');
    const last = table([nested.features[1].geometry, nested.features[1].properties!]);
    for (const vector of ['n', 't']) near(wayOf(looksOf(last, 'views', { vector })[0]), [0, -0.8, 0.6], `along ${vector}`);
}

// turns: the looks of a row, clockwise from its own way, all of a row's together, and the tilt kept.
{
    const views = table([eye(0, 0, 0), { b: 0, p: 30 }], [eye(9, 9, 0), { b: 45, p: 30 }]);
    const looks = looksOf(views, 'views', { bearing: 'b', pitch: 'p', turns: [0, 90, -30] });
    assert.deepEqual(looks.map((look) => look.collectionIndex), [0, 0, 0, 1, 1, 1]);
    const level = Math.cos(Math.PI / 6);
    near(wayOf(looks[1]), [level, 0, 0.5], 'a quarter turn from north is east');
    near(wayOf(looks[2]), [-level * 0.5, level * Math.cos(Math.PI / 6), 0.5], '30 degrees to the left of north');
    near(wayOf(looks[4]), [level * Math.SQRT1_2, -level * Math.SQRT1_2, 0.5], 'a quarter turn from northeast is southeast');
    // Four quarter turns to the left are the four directions of a sampling that starts at north.
    const ring = looksOf(views, 'views', { bearing: 'b', pitch: 'p', turns: [0, -90, -180, -270] }).slice(0, 4);
    expandCameraSamples(generateViewOrigins(views), { directions: 4, azimuthOffsetDeg: 90, pitchDeg: 30 }).slice(0, 4)
        .forEach((sample, i) => near(ring[i].lookAt, sample.lookAt, `direction ${i}`));
}

// Rows without a direction, or a place, are counted in the refusal. Nothing is left out in silence.
{
    const rows = Array.from({ length: 1200 }, (_, i): [Geometry | null, Record<string, unknown>] => [eye(i, 0, 0), { b: i < 3 ? null : i, p: i === 7 ? 95 : 0, n: i === 0 ? [0, 0, 0] : [1, 0, 0] }]);
    const refused = (direction: Parameters<typeof looksOf>[2], message: string, views = table(...rows)) => assert.throws(() => looksOf(views, 'views', direction), { message });
    refused({ bearing: 'b' }, '3 of the 1,200 rows of "views" have no number in "b".');
    refused({ bearing: 'p', pitch: 'p' }, '1 of the 1,200 rows of "views" has no angle from -90 to 90 degrees in "p".');
    refused({ vector: 'n' }, '1 of the 1,200 rows of "views" has no direction [x, y, z] in "n".');
    refused({ bearing: 'p' }, '2 of the 3 rows of "views" have no place to look from.', table([eye(0, 0, 0), { p: 0 }], [null, { p: 0 }], [null, { p: 0 }]));
    // An empty point is no place, and nor is a shape without a middle or a point whose height is no number.
    const nowhere: Geometry[] = [{ type: 'Point', coordinates: [] }, { type: 'Polygon', coordinates: [] }, { type: 'Point', coordinates: [1, 2, NaN] }];
    refused({ bearing: 'p' }, '3 of the 4 rows of "views" have no place to look from.', table(...[eye(0, 0, 0), ...nowhere].map((geometry): [Geometry, Record<string, unknown>] => [geometry, { p: 0 }])));
}

const layerOf = (collection: FeatureCollection, layer: Partial<PassLayer['layer']> = {}): PassLayer => ({ layer: { id: 'city', type: 'buildings', ...layer }, dataRef: 'city_table', collection });

// A table by class: a layer for each class of its rows, in the order the classes first appear.
{
    const city = table([eye(0, 0), { use: 'home', at: { use: 1 } }], [eye(1, 0), { use: 'work', at: { use: '1' } }], [eye(2, 0), { use: 'home', at: { use: 0 } }]);
    const cut = cutByClass(layerOf(city, { classProperty: 'use' }));
    assert.deepEqual(cut.map(({ id, type, countAs }) => [id, type, countAs]), [['city', 'buildings', 'home'], ['city', 'buildings', 'work']]);
    assert.deepEqual(cut.map(({ collection }) => collection.features), [[city.features[0], city.features[2]], [city.features[1]]]);
    // A class is text, so 1 and '1' are one, and 0 is a class.
    assert.deepEqual(cutByClass(layerOf(city, { classProperty: 'at.use' })).map(({ countAs, collection }) => [countAs, collection.features.length]), [['1', 2], ['0', 1]]);
    // Without a column, a layer is one class, its id.
    assert.deepEqual(cutByClass(layerOf(city)).map(({ countAs, collection }) => [countAs, collection]), [['city', city]]);
    const some = table(...Array.from({ length: 40 }, (_, i): [Geometry, Record<string, unknown>] => [eye(i, 0), { use: ['home', '', null][Math.min(i, 2)] }]));
    assert.throws(() => cutByClass(layerOf(some, { classProperty: 'use' })), { message: '39 of the 40 rows of "city_table" have no value in "use".' });
    assert.equal(someRows(1, 5094, 'b'), '1 of the 5,094 rows of "b" has');

    // Layers that share a class count once, and none of them is the background.
    const layers = [...cut, ...cutByClass(layerOf(city, { id: 'ground', type: 'polygons' })), ...cutByClass(layerOf(city, { id: 'more', classProperty: 'use' }))];
    assert.deepEqual(classesOf(layers, 'sky'), ['home', 'work', 'ground']);
    assert.throws(() => classesOf(layers, 'work'), { message: '"work" is a class of layer "city" and the name of the background: rename one.' });
    // A layer that is not counted by class counts as its type.
    assert.deepEqual(classesOf([{ id: 'a', type: 'buildings', collection: city }, { id: 'b', type: 'roads', collection: city }]), ['buildings', 'roads']);
    const many = (count: number) => Array.from({ length: count }, (_, i) => ({ ...cut[0], countAs: `class ${i}` }));
    assert.equal(classesOf(many(254)).length, 254);
    assert.throws(() => classesOf(many(1255)), { message: 'the layers hold 1,255 classes, and a pass counts at most 254.' });
    assert.equal(backgroundOf({ type: 'classes' }), undefined);
    assert.equal(backgroundOf({ type: 'classes', includeBackground: true }), 'background');
    assert.equal(backgroundOf({ type: 'classes', includeBackground: true, backgroundLayerType: 'sky' }), 'sky');
}

// A pass that lacks a part, or gives it in another shape, which only a spec no schema checked does, is refused in words of its own.
{
    const whole = { layers: [{ id: 'city', dataRef: 'city', type: 'buildings' }], viewpoints: { dataRef: 'views' }, aggregation: { type: 'classes' } };
    const refusal = (fields: Record<string, unknown>) => partsRefusal({ ...whole, ...fields });
    assert.deepEqual([refusal({}), refusal({ layers: [] })], [undefined, undefined]);
    for (const layers of [undefined, null, whole.layers[0], [null], ['city']]) assert.equal(refusal({ layers }), `layers must list the layers to draw, each an object, not ${JSON.stringify(layers)}.`);
    for (const viewpoints of [undefined, null, 'views', []]) assert.equal(refusal({ viewpoints }), `viewpoints must be an object that names the table to look from, { dataRef }, not ${JSON.stringify(viewpoints)}.`);
    for (const dataRef of [undefined, null, '', 3]) assert.equal(refusal({ viewpoints: { dataRef } }), `viewpoints.dataRef must name the table to look from, not ${JSON.stringify(dataRef)}.`);
    for (const aggregation of [undefined, null, 'classes']) assert.equal(refusal({ aggregation }), `aggregation must be an object that says what to count, { type }, not ${JSON.stringify(aggregation)}.`);
}

// The new keys, refused before a table is read.
{
    type Pass = Parameters<typeof passKeysRefusal>[0];
    const refusal = (fields: Record<string, unknown>) =>
        passKeysRefusal({ layers: [{ id: 'city', dataRef: 'city', type: 'buildings' }], viewpoints: { dataRef: 'views' }, aggregation: { type: 'classes' }, ...fields } as unknown as Pass);
    const looking = (direction: unknown, more: Record<string, unknown> = {}) => refusal({ viewpoints: { dataRef: 'views', direction, ...more } });
    assert.equal(refusal({}), undefined);
    assert.equal(looking({ vector: 'normal', turns: [-30, 0, 30] }, { strategy: { type: 'centroid' } }), undefined);
    assert.equal(looking({ bearing: 'b' }, { sampling: { directions: 4 } }), 'viewpoints.direction gives each row its own looks: take out viewpoints.sampling.');
    assert.equal(looking({ bearing: 'b' }, { strategy: { type: 'building-windows', floors: 3 } }), 'viewpoints.direction gives each row its own looks: take out viewpoints.strategy.');
    assert.equal(looking({ bearing: 'b', vector: 'n' }), 'viewpoints.direction takes bearing or vector, one of the two.');
    assert.equal(looking({ bearing: 'b', turn: [0] }), 'viewpoints.direction has no key "turn": it takes bearing, pitch, vector and turns.');
    for (const turns of [[], 30, ['30'], [null]]) assert.equal(looking({ bearing: 'b', turns }), `viewpoints.direction.turns must list angles in degrees, not ${JSON.stringify(turns)}.`);
    const counting = (aggregation: unknown, classProperty?: unknown) => refusal({ layers: [{ id: 'trees', dataRef: 'trees', type: 'buildings', classProperty }], aggregation });
    assert.equal(counting({ type: 'classes', by: 'class' }, 'use'), undefined);
    assert.equal(counting({ type: 'classes', by: 'class' }), undefined);
    assert.equal(counting({ type: 'classes', by: 'type' }), undefined);
    assert.equal(counting({ type: 'classes' }, 'use'), 'layer "trees" names a classProperty, and the pass counts by type: set aggregation.by to "class".');
    assert.equal(counting({ type: 'objects' }, 'use'), 'layer "trees" names a classProperty, and the pass counts objects: take it out.');
    assert.equal(counting({ type: 'classes', by: 'class' }, ''), 'layer "trees": classProperty must name a column, not "".');
    assert.equal(counting({ type: 'classes', by: 'layer' }), 'aggregation.by must be "type" or "class", not "layer".');
    assert.equal(counting({ type: 'objects', by: 'class' }), 'aggregation.by says what a count of classes goes by, and the pass counts objects: take it out.');
}

// Autark 5.0.0's autk-compute knows none of the new keys and ignores them without a word, so a run asks it first. It
// answers in Node, since it renders nothing for that.
{
    const installed: RenderRunner = (params) => new AutkComputeEngine().renderPipeline(params);
    const or = 'or install an Autark release that can.';
    assert.equal(await abilityRefusal(installed, ['looks']), `the installed autk-compute cannot look its own way from each row. Take viewpoints.direction out, ${or}`);
    assert.equal(await abilityRefusal(installed, ['classes']), `the installed autk-compute cannot count by class. Take aggregation.by and each classProperty out, ${or}`);
    assert.equal(await abilityRefusal(installed, ['pixels', 'looks']), `the installed autk-compute cannot count each building's pixels over all looks. Count classes, ${or}`);

    // One that can do it all is asked once for each kind of count, and a pass that needs nothing new asks nothing.
    const asked: PassParams[] = [];
    let broken = true;
    const able: RenderRunner = async (params) => {
        asked.push(params);
        if (broken) throw new Error('the GPU is lost');
        const [{ countAs = '' }] = params.layers;
        const seen = params.aggregation.type === 'classes' ? { classes: { [countAs]: 0.25 } } : { objects: { 'hut:0': { sampleRatio: 1, coverage: { fraction: 0.25 } } } };
        return { type: 'FeatureCollection', features: params.viewpoints.collection.features.map((row: Feature) => ({ ...row, properties: { compute: { render: { sampleCount: params.viewpoints.samples?.length, ...seen } } } })) };
    };
    assert.equal(await abilityRefusal(able, []), undefined);
    assert.equal(asked.length, 0);
    await assert.rejects(abilityRefusal(able, ['looks']), { message: 'the GPU is lost' });
    broken = false;
    for (const needed of [['looks'], ['looks', 'classes'], ['classes'], ['pixels'], ['pixels', 'looks']] as const) assert.equal(await abilityRefusal(able, needed), undefined);
    assert.deepEqual(asked.map((params) => params.aggregation.type), ['classes', 'classes', 'objects']);
    // The question has a building with a height, since another autk-compute stops at a layer that draws nothing.
    assert.equal(asked[1].layers[0].collection.features[0].properties?.height, 1);
}

console.log('render-passes: all cases passed');
