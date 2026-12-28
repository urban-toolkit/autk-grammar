// Unit tests for the rows a table's source gave, which a layer of windows, a camera at a row, and a pass's layers and looks
// read: where they are found, and how autk-db moves their shapes, with a stand-in for autk-db. Run with
//   npm run test:unit
import assert from 'node:assert/strict';
import type { FeatureCollection } from 'geojson';
import type { AutkDb } from '@urban-toolkit/autk-db';
import { givenRows, givenShapes, movePoints } from '../../adapters/autk/src/given-rows.ts';
import { noteSourceCrs } from '../../adapters/autk/src/workspace.ts';

const table = (name: string): FeatureCollection => ({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name }, geometry: { type: 'Point', coordinates: [0, 0] } }] });

/** A stand-in for autk-db in EPSG:3395: its own copy of each table, and the answers `answer` gives its queries. */
function database(answer: (query: string) => unknown = () => []) {
    const asked: string[] = [];
    const db = {
        getWorkspaceConfiguration: () => ({ crs: 'EPSG:3395', precisionGrid: 0.01 }),
        getLayer: async (name: string) => { asked.push(name); return table(`autk-db's ${name}`); },
        rawQuery: async ({ query }: { query: string }) => { asked.push(query); return answer(query); },
    };
    return { db: db as unknown as AutkDb, asked };
}

// The order a plot reads a table in: a pass's result, else what a GeoJSON source gave, in its CRS, else autk-db's copy.
{
    const { db, asked } = database();
    const [result, given, joined] = [table('result'), table('given'), table('joined')];
    noteSourceCrs(given, 'EPSG:32618');
    const caches = {
        computed: new Map([['a', result], ['west/a', table('west')]]),
        sources: new Map([['a', given], ['b', given], ['c', joined]]),
        exports: new Map(),
    };
    const read = async (name: string, workspace?: string) => {
        const { collection, crs } = await givenRows(db, name, workspace, caches);
        return [collection.features[0].properties?.name, crs];
    };
    assert.deepEqual(await read('a'), ['result', 'EPSG:3395']);
    assert.deepEqual(await read('b'), ['given', 'EPSG:32618']);
    // A join leaves autk-db's own copy in the cache, in the workspace's CRS.
    assert.deepEqual(await read('c'), ['joined', 'EPSG:3395']);
    assert.deepEqual(asked, []);
    // autk-db's copy is taken once a run, as the maps and the plots share it.
    assert.deepEqual([await read('d'), await read('d')], [["autk-db's d", 'EPSG:3395'], ["autk-db's d", 'EPSG:3395']]);
    assert.deepEqual(asked, ['d']);
    // A table is found in its own workspace.
    assert.deepEqual(await read('a', 'west'), ['west', 'EPSG:3395']);
    assert.deepEqual(await read('b', 'west'), ["autk-db's b", 'EPSG:3395']);
    // Without caches, as a host that keeps none calls it, every table is autk-db's.
    assert.equal((await givenRows(db, 'a', undefined, {})).collection.features[0].properties?.name, "autk-db's a");
}

/** The coordinates a query moves: every x, then every y. */
const listed = (query: string) => [...query.matchAll(/unnest\(\[(.*?)\]::DOUBLE\[\]\)/g)].map((match) => match[1].split(', ').map(Number));

// movePoints: each place once, a query for each 10,000 of them, and a point without a place there is undefined.
{
    const { db, asked } = database((query) => {
        const [xs, ys] = listed(query);
        return xs.map((x, i) => ({ i, x: x < 0 ? null : x + 1, y: ys[i] * 2 }));
    });
    assert.deepEqual(await movePoints(db, [[1, 2], [3, 4.5], [1, 2], [-1, 0]], 'EPSG:4326', 'EPSG:3395'), [[2, 4], [4, 9], [2, 4], undefined]);
    assert.deepEqual(listed(asked[0]), [[1, 3, -1], [2, 4.5, 0]]);
    assert.deepEqual(await movePoints(db, [[1, 2]], 'EPSG:3395', 'epsg:3395'), [[1, 2]]);
    assert.equal(asked.length, 1, 'one CRS needs no query');
    const many = Array.from({ length: 25_000 }, (_, i): [number, number] => [i, i]);
    assert.deepEqual(await movePoints(db, many, 'EPSG:4326', 'EPSG:3395'), many.map(([x, y]) => [x + 1, y * 2]));
    assert.equal(asked.length, 4);
    // A quote in a CRS stays inside its string.
    await movePoints(db, [[1, 2]], "EPSG:4326'; SELECT 1 --", 'EPSG:3395');
    assert.match(asked[4], /'EPSG:4326''; SELECT 1 --'/);
}

// givenShapes: every row of a source, whole, each of its positions in the workspace's CRS and on its grid, at its own height.
{
    const { db, asked } = database((query) => (query.includes('range(2)') ? [{ i: 1, x: null, y: 1 }, { i: 0, x: 583304.6912, y: -200.456 }] : []));
    const row = (geometry: unknown, view: string) => ({ type: 'Feature', id: view, properties: { view }, geometry });
    const collect = (...features: unknown[]) => ({ type: 'FeatureCollection', features }) as FeatureCollection;
    const eyes = collect(row({ type: 'Point', coordinates: [1, 2, 50.123] }, 'a'), row(null, 'b'), row({ type: 'Point', coordinates: [3, 4] }, 'c'));
    const own = collect(row({ type: 'Point', coordinates: [1.2345, 2] }, 'a'));
    noteSourceCrs(eyes, 'EPSG:32618');
    const caches = { computed: new Map([['made', eyes]]), sources: new Map([['eyes', eyes], ['own', own], ['made', own]]) };
    const read = async (name: string) => (await givenShapes(db, name, undefined, caches)).features;
    assert.deepEqual((await read('eyes')).map(({ id, geometry, properties }) => [id, geometry, properties?.view]),
        [['a', { type: 'Point', coordinates: [583304.69, -200.46, 50.123] }, 'a'], ['b', null, 'b'], ['c', null, 'c']]);
    assert.equal(asked.length, 1);
    assert.deepEqual((await read('own')).map(({ geometry }) => geometry), [{ type: 'Point', coordinates: [1.23, 2] }]);
    assert.equal(await read('made'), eyes.features, "an earlier pass's result comes as it is");
    assert.equal((await read('loaded'))[0].properties?.name, "autk-db's loaded", 'a table of any other source has no other copy');

    // Shapes of every kind, a hole and a collection in a collection among them. A shape that loses a position there is no shape,
    // and nor is one with a position of no two numbers, such as an empty point, which no query is asked about.
    const ring = (x: number, size: number) => [[x, 0], [x + size, 0], [x + size, size], [x, 0]];
    const shapes = collect(
        row({ type: 'Polygon', coordinates: [ring(1, 9), ring(2, 3)] }, 'court'), row({ type: 'Point', coordinates: [] }, 'nowhere'), row({ type: 'Point', coordinates: [null, null] }, 'nulls'),
        row({ type: 'LineString', coordinates: [[7, 7], [8, NaN], [null, 8], [9, 9]] }, 'broken'), row({ type: 'MultiPolygon', coordinates: [[ring(1, 9)], [ring(20, 5)]] }, 'two'),
        row({ type: 'LineString', coordinates: [[1, 0, 7], [2, 5]] }, 'road'), row({ type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [1, 0] }, { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [2, 0] }] }] }, 'parts'),
        row({ type: 'LineString', coordinates: [[1, 0], [-1, 0]] }, 'lost'), row({ type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [-1, 0] }] }, 'gone'), row({ type: 'Polygon', coordinates: [] }, 'empty'),
    );
    noteSourceCrs(shapes, 'EPSG:4326');
    const moving = database((query) => {
        const [xs, ys] = listed(query);
        return xs.map((x, i) => ({ i, x: x < 0 ? null : x + 1000.004, y: ys[i] * 2 + 0.006 }));
    });
    const there = (x: number, y: number) => [x + 1000, y * 2 + 0.01];
    const ringThere = (x: number, size: number) => ring(x, size).map(([a, b]) => there(a, b));
    // What the source says of its box and its CRS is not true of the moved rows.
    Object.assign(shapes, { bbox: [-1, 0, 25, 9], crs: { type: 'name', properties: { name: 'EPSG:4326' } } });
    const moved = await givenShapes(moving.db, 'shapes', undefined, { sources: new Map([['shapes', shapes]]) });
    assert.deepEqual(Object.keys(moved), ['type', 'features']);
    assert.deepEqual(moved.features.map(({ id, geometry }) => [id, geometry]), [
        ['court', { type: 'Polygon', coordinates: [ringThere(1, 9), ringThere(2, 3)] }], ['nowhere', null], ['nulls', null], ['broken', null],
        ['two', { type: 'MultiPolygon', coordinates: [[ringThere(1, 9)], [ringThere(20, 5)]] }],
        ['road', { type: 'LineString', coordinates: [[...there(1, 0), 7], there(2, 5)] }],
        ['parts', { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: there(1, 0) }, { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: there(2, 0) }] }] }],
        ['lost', null], ['gone', null], ['empty', { type: 'Polygon', coordinates: [] }],
    ]);
    assert.equal(moving.asked.length, 1, 'one query moves the positions of all rows');
    assert.ok(listed(moving.asked[0]).flat().every(Number.isFinite), 'and is asked about numbers alone');
    assert.deepEqual(shapes.features[5].geometry, { type: 'LineString', coordinates: [[1, 0, 7], [2, 5]] }, 'the source keeps its own shapes');
}

console.log('given-rows: all cases passed');
