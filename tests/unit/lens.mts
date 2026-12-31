// Unit tests for a map's lens: what a run refuses of it, the maps that share one, where a box in degrees and a table's rows lie
// in a map's CRS, with a stand-in for autk-db that moves each point as the test says, and the wires between maps, with
// stand-ins for autk-map that say of each lens set elsewhere, as autk-map does. Run with
//   npm run test:unit
import assert from 'node:assert/strict';
import { reprojectBounds } from '@urban-toolkit/autk-core';
import type { AutkDb } from '@urban-toolkit/autk-db';
import type { MapSpec } from '@urban-toolkit/the-urban-grammar';
import type { GivenRows } from '../../adapters/autk/src/given-rows.ts';
import { boxInWorkspace, extentOfRows, lensRefusal, placedLenses, shareLenses, type Box, type LensMap } from '../../adapters/autk/src/lens.ts';

const boston: Box = [-71.09, 42.34, -71.06, 42.36];

// What a run refuses of a lens, before the map is made.
{
    for (const lens of [undefined, { bbox: boston }, { bbox: [-180, -90, 180, 90] }, { dataRef: 'region' }, { dataRef: 'region', isSkip: true }, { bbox: boston, isSkip: false }, { bbox: boston, dataRef: undefined }])
        assert.equal(lensRefusal(lens), undefined, JSON.stringify(lens));

    const place = 'lens must say where it starts, { bbox } or { dataRef }, or name the map whose lens it is, not';
    const box = 'lens.bbox must be [west, south, east, north] in degrees, with west less than east and south less than north, not';
    const refused: Array<[unknown, string]> = [
        [null, `${place} null.`], [true, `${place} true.`], [boston, `${place} ${JSON.stringify(boston)}.`],
        ['before', 'lens "before" names another map, and this map was given alone.'],
        [{}, 'lens needs a place to start: set bbox or dataRef.'], [{ isSkip: true }, 'lens needs a place to start: set bbox or dataRef.'],
        [{ bbox: boston, dataRef: 'region' }, 'lens starts at one place: set bbox or dataRef, not both.'],
        [{ bounds: boston }, 'lens has no key "bounds": it takes bbox, dataRef and isSkip.'],
        [{ bbox: 'Boston' }, `${box} "Boston".`], [{ bbox: [-71.09, 42.34, -71.06] }, `${box} [-71.09,42.34,-71.06].`],
        // The corners the other way around, a box of no height, and one in meters.
        [{ bbox: [-71.06, 42.34, -71.09, 42.36] }, `${box} [-71.06,42.34,-71.09,42.36].`],
        [{ bbox: [-71.09, 42.34, -71.06, 42.34] }, `${box} [-71.09,42.34,-71.06,42.34].`],
        [{ bbox: [-7913716, 5211017, -7910376, 5214028] }, `${box} [-7913716,5211017,-7910376,5214028].`],
        [{ bbox: ['-71.09', 42.34, -71.06, 42.36] }, `${box} ["-71.09",42.34,-71.06,42.36].`],
        [{ dataRef: '' }, 'lens.dataRef must name a table, not "".'], [{ dataRef: ['region'] }, 'lens.dataRef must name a table, not ["region"].'],
        [{ dataRef: 'region', isSkip: 'no' }, 'lens.isSkip must be true or false, not "no".'],
    ];
    for (const [lens, message] of refused) assert.equal(lensRefusal(lens), message, JSON.stringify(lens));
}

// A map that names another gets the place that map's lens starts at, wherever it comes in the list.
const map = (fields: Partial<MapSpec>): MapSpec => ({ layerRefs: [], ...fields });
{
    const region = { dataRef: 'region' };
    const maps = [map({ id: 'after', lens: 'before' }), map({ id: 'before', lens: region }), map({}), map({ lens: 'before' }), map({ lens: { bbox: boston } })];
    const { maps: placed, shared } = placedLenses(maps);
    assert.deepEqual(placed.map(({ lens }) => lens), [region, region, undefined, region, { bbox: boston }]);
    assert.deepEqual(shared, [[0, 1], [3, 1]]);
    // The specification itself stays as it was given, and one that shares no lens comes back as it is.
    assert.equal(maps[0].lens, 'before');
    assert.deepEqual(placedLenses([maps[1], maps[2]]), { maps: [maps[1], maps[2]], shared: [] });
    // The default workspace has a name, which means the same.
    assert.deepEqual(placedLenses([map({ id: 'a', lens: region, workspace: 'autk' }), map({ lens: 'a' })]).shared, [[1, 0]]);

    const refused: Array<[MapSpec[], string]> = [
        [[map({ id: 'a', lens: 'b' })], 'Map 0: lens "b" is not the id of another map of this specification.'],
        [[map({ id: 'a', lens: 'a' })], 'Map 0: lens "a" is not the id of another map of this specification.'],
        [[map({ id: 'a' }), map({ lens: 'a' })], 'Map 1: lens "a" names a map that has no lens.'],
        [[map({ id: 'a', lens: region }), map({ id: 'b', lens: 'a' }), map({ lens: 'b' })], 'Map 2: lens "b" names a map whose lens is that of "a": name that one.'],
        [[map({ id: 'a', lens: 'b' }), map({ id: 'b', lens: 'a' })], 'Map 0: lens "b" names a map whose lens is that of "a": name that one.'],
        [[map({ id: 'a', lens: region }), map({ lens: 'a', workspace: 'boston' })], 'Map 1: lens "a" names a map of another workspace, and maps that share a lens read one.'],
    ];
    for (const [list, message] of refused) assert.throws(() => placedLenses(list), { message });
}

// A box in degrees is the box around its outline in the map's CRS, where a side can bend past its ends.
{
    /** A stand-in for autk-db in a CRS whose parallels rise by `bend` in their middle and slant by a tenth, and which has no place past x = 170. */
    const db = (crs: string, bend: number) => ({
        getWorkspaceConfiguration: () => ({ crs, precisionGrid: 0.01 }),
        async rawQuery({ query }: { query: string }) {
            const [xs, ys] = [...query.matchAll(/unnest\(\[(.*?)\]::DOUBLE\[\]\)/g)].map((match) => match[1].split(', ').map(Number));
            return xs.map((x, i) => ({ i, x: x > 170 ? null : x * 100, y: ys[i] * 100 + x * 10 + bend * (1 - ((x - 5) / 5) ** 2) }));
        },
    }) as unknown as AutkDb;
    const near = (actual: Box, expected: Box) => actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-6, `[${actual}] is not [${expected}]`));
    near(await boxInWorkspace(db('EPSG:32618', 0), [0, 0, 10, 20]), [0, 0, 1000, 2100]);
    // The north side is highest at its middle, 400 above the line between its ends, which no corner of the box shows.
    near(await boxInWorkspace(db('EPSG:32618', 400), [0, 0, 10, 20]), [0, 0, 1000, 2450]);
    // In a map of degrees the box stays as it is, and no database is asked.
    const unasked = { ...db('EPSG:4326', 0), rawQuery: () => assert.fail('asked for a transform') } as unknown as AutkDb;
    near(await boxInWorkspace(unasked, boston), boston);
    await assert.rejects(boxInWorkspace(db('EPSG:32618', 0), [160, 0, 175, 20]),
        { message: "lens.bbox [160,0,175,20] does not lie whole in EPSG:32618, the CRS of the map's workspace." });

    // A table's rows are measured in the map's CRS, from the one their source gave them in, and a row without a shape counts for nothing.
    const [west, south, east, north] = boston;
    const row = (geometry: unknown) => ({ type: 'Feature', properties: {}, geometry });
    const rows = (crs: string, ...shapes: unknown[]) => ({ crs, collection: { type: 'FeatureCollection', bbox: [0, 0, 1, 1], features: shapes.map(row) } }) as unknown as GivenRows;
    const region = [{ type: 'LineString', coordinates: [[west, south], [east, south]] }, null, { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [west, north, 12] }] }];
    near((await extentOfRows(unasked, rows('EPSG:4326', ...region)))!, boston);
    const mercator = { ...unasked, getWorkspaceConfiguration: () => ({ crs: 'EPSG:3395', precisionGrid: 0.01 }) } as unknown as AutkDb;
    near((await extentOfRows(mercator, rows('EPSG:4326', ...region)))!, reprojectBounds(boston, 'EPSG:4326', 'EPSG:3395') as Box);
    // autk-core does not know a CRS in feet, so autk-db moves its rows.
    near((await extentOfRows(db('EPSG:2263', 0), rows('EPSG:4326', { type: 'MultiPoint', coordinates: [[0, 0], [10, 20]] })))!, [0, 0, 1000, 2100]);
    assert.equal(await extentOfRows(mercator, rows('EPSG:4326', null, null)), undefined);
}

// Maps that share a lens show it in one place, whichever of them it is moved on, until the wires are taken off.
{
    /** A stand-in for an autk-map, which tells of a lens set where it was not. */
    const standIn = () => {
        const listeners = new Set<(event: { bounds: Box | null }) => void>();
        const seen: Array<Box | null> = [];
        let lens: Box | null = null;
        return {
            seen,
            get lens() { return lens; },
            setLens(bounds: Box | null) {
                if (JSON.stringify(bounds) === JSON.stringify(lens)) return;
                lens = bounds;
                seen.push(bounds);
                for (const listener of listeners) listener({ bounds });
            },
            events: { on: (_: string, listener: never) => { listeners.add(listener); }, off: (_: string, listener: never) => { listeners.delete(listener); } },
        } satisfies LensMap & { seen: unknown };
    };
    const maps = [standIn(), standIn(), standIn(), standIn()];
    const [first, second, third, alone] = maps;
    const taken = shareLenses(maps, [[0, 1], [2, 1]]);
    const lenses = () => maps.map(({ lens }) => lens);

    // Moved on a map that names another, on the one named, and taken away: the others follow, each told once.
    first.setLens([0, 0, 1, 1]);
    assert.deepEqual(lenses(), [[0, 0, 1, 1], [0, 0, 1, 1], [0, 0, 1, 1], null]);
    second.setLens([5, 5, 6, 6]);
    assert.deepEqual(lenses(), [[5, 5, 6, 6], [5, 5, 6, 6], [5, 5, 6, 6], null]);
    third.setLens(null);
    assert.deepEqual(lenses(), [null, null, null, null]);
    for (const { seen } of [first, second, third]) assert.equal(seen.length, 3);
    assert.deepEqual(alone.seen, []);

    for (const off of taken) off();
    third.setLens([0, 0, 1, 1]);
    assert.deepEqual(lenses(), [null, null, [0, 0, 1, 1], null]);
    // A run with no elements to draw in makes no maps, and wires none.
    assert.deepEqual(shareLenses([], [[0, 1]]), []);
}

console.log('lens: all cases passed');
