// Unit tests for the rows a table's source gave, which a layer of windows and a camera at a row read: where they are
// found, and how autk-db moves their points, with a stand-in for autk-db. Run with
//   npm run test:unit
import assert from 'node:assert/strict';
import type { FeatureCollection } from 'geojson';
import type { AutkDb } from '@urban-toolkit/autk-db';
import { givenRows, movePoints } from '../../adapters/autk/src/given-rows.ts';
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

// movePoints: each place once, a query for each 10,000 of them, and a point without a place there is undefined.
{
    const listed = (query: string) => [...query.matchAll(/unnest\(\[(.*?)\]::DOUBLE\[\]\)/g)].map((match) => match[1].split(', ').map(Number));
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

console.log('given-rows: all cases passed');
