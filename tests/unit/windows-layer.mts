// Unit tests for a map's layer of windows: the mesh it draws, the roofs, how it follows its points into another CRS, the
// rows that are no windows, and what it does to autk-map's layers, with stand-ins for autk-map and autk-db. Run with
//   npm run test:unit
import assert from 'node:assert/strict';
import type { Feature, FeatureCollection, Point, Polygon } from 'geojson';
import type { AutkDb } from '@urban-toolkit/autk-db';
import type { AutkMap } from '@urban-toolkit/autk-map';
import { windowsByRowHeight, withWindowColumns } from '../../adapters/autk/src/compute-tables.ts';
import { loadWindows, replaceBuildings, valuesHeld, windowValues, windowsMesh, windowsOf } from '../../adapters/autk/src/windows-layer.ts';

type Plan = [number, number];
const outline = (...points: Plan[]): Polygon['coordinates'][0] => [...points, points[0]];
const rect = (x: number, y: number, width: number, depth: number) => outline([x, y], [x + width, y], [x + width, y + depth], [x, y + depth]);
const buildings = (...features: Array<[Polygon['coordinates'], Record<string, unknown>]>): FeatureCollection => ({
    type: 'FeatureCollection', features: features.map(([coordinates, properties]) => ({ type: 'Feature', properties, geometry: { type: 'Polygon', coordinates } })),
});
/** The windows of buildings in rows of 3.5 m, each with its building's id and a number. */
const facades = (table: FeatureCollection) =>
    withWindowColumns(windowsByRowHeight(table, 3.5), table, { dataRef: 'b', columns: ['id'], indexColumnName: 'window' });
const pointOf = (row: Feature) => (row.geometry as Point).coordinates.slice(0, 2) as Plan;

/** The mesh of a table of windows whose points lie where `move` puts them, around `origin`, read back piece by piece. */
function drawn(table: FeatureCollection, move: (point: Plan) => Plan = (point) => point, origin: Plan = [0, 0]) {
    const windows = windowsOf(table.features);
    if (typeof windows === 'number') throw new Error(`${windows} rows are no windows`);
    const { geometry: [{ position, indices }], components, roofs } = windowsMesh(windows, table.features.map((row) => move(pointOf(row))), origin);
    let [vertex, triangle] = [0, 0];
    const pieces = components.map(({ nPoints, nTriangles }) => {
        const corners = Array.from({ length: nPoints }, (_, i) => Array.from(position.subarray((vertex + i) * 3, (vertex + i) * 3 + 3)));
        const triangles = Array.from({ length: nTriangles }, (_, i) => Array.from(indices!.subarray((triangle + i) * 3, (triangle + i) * 3 + 3), (index) => position.subarray(index * 3, index * 3 + 3)));
        vertex += nPoints;
        triangle += nTriangles;
        // Twice each triangle's area along each axis, which is the way it faces.
        const faces = triangles.map(([a, b, c]) => {
            const [u, v] = [[b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]];
            return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        });
        return { corners, faces, area: faces.reduce((sum, face) => sum + Math.hypot(...face) / 2, 0) };
    });
    assert.equal(vertex * 3, position.length);
    assert.equal(triangle * 3, indices!.length);
    return { pieces, roofs, components, windows: pieces.slice(0, table.features.length), covers: pieces.slice(table.features.length) };
}
const close = (a: number, b: number, within = 1e-3) => assert.ok(Math.abs(a - b) <= within, `${a} is not ${b}`);

const house = buildings([[rect(0, 0, 30, 12)], { height: 10, id: 'h1' }]);

// A house of 30 by 12 m, 10 m high: 42 windows and a roof, which fill its walls and cover it.
{
    const table = facades(house);
    const { windows, covers, roofs, components } = drawn(table);
    assert.equal(windows.length, 42);
    assert.equal(covers.length, 1);
    // The first window, at the west end of the south wall: 6 m wide and a third of the wall high, facing south.
    assert.deepEqual(windows[0].corners.map((corner) => corner.map((value) => Math.round(value * 1000) / 1000)), [[0, 0, 0], [6, 0, 0], [6, 0, 3.333], [0, 0, 3.333]]);
    windows.forEach(({ faces }, row) => {
        const normal = table.features[row].properties?.normal as number[];
        for (const face of faces) assert.ok(face[0] * normal[0] + face[1] * normal[1] > 0 && Math.abs(face[2]) < 1e-6, `window ${row} faces out of its wall`);
    });
    close(windows.reduce((sum, window) => sum + window.area, 0), 2 * (30 + 12) * 10);
    // The roof lies on the walls, over the whole house, and faces up.
    close(covers[0].area, 30 * 12);
    assert.ok(covers[0].corners.every((corner) => Math.abs(corner[2] - 10) < 1e-5) && covers[0].faces.every((face) => face[2] > 0));
    assert.deepEqual(roofs, [table.features.map((_, row) => row)]);
    // A window's position in the layer is its row's, and the roof comes after them all.
    assert.deepEqual(components.map((component) => component.featureIndex), Array.from({ length: 43 }, (_, i) => i));
}

// The points of a loaded table lie in the map's CRS, while the rows' own middles, directions and widths do not. Each
// building's windows are turned and stretched as its points are, and no window grows taller.
{
    const [stretch, turn] = [1.3178, -0.0112];
    const [a, b] = [stretch * Math.cos(turn), stretch * Math.sin(turn)];
    const move = ([x, y]: Plan): Plan => [-8239000 + a * x - b * y, 4941000 + b * x + a * y];
    const [origin, corner] = [move([15, 6]), move([30, 0])];
    const { windows, covers } = drawn(facades(house), move, origin);
    close(windows.reduce((sum, window) => sum + window.area, 0), 2 * (30 + 12) * stretch * 10, 0.01);
    close(covers[0].area, 30 * 12 * stretch * stretch, 0.01);
    const last = windows[4].corners;
    [[last[1], 0], [last[2], 10 / 3]].forEach(([[x, y, z], height]) => { close(x as number, corner[0] - origin[0]); close(y as number, corner[1] - origin[1]); close(z as number, height as number); });
    // Points on a centimeter's grid, as autk-db keeps them, move no corner by more than a few centimeters.
    const snapped = drawn(facades(house), (point) => move(point).map((value) => Math.round(value * 100) / 100) as Plan, origin);
    snapped.pieces.forEach((piece, at) => piece.corners.forEach((corner, i) => corner.forEach((value, axis) => close(value, [...windows, ...covers][at].corners[i][axis], 0.03))));
    // A wall of one column of windows tells no stretch by itself, so it takes the whole table's.
    const kiosk = buildings([[rect(0, 0, 30, 12)], { height: 10, id: 'h1' }], [[rect(100, 0, 6, 6)], { height: 3, id: 'k' }]);
    const one = facades(kiosk);
    const alone = { ...one, features: one.features.filter((row) => row.properties?.id === 'h1' || row.properties?.edgeIndex === 0) };
    const [left, right] = drawn(alone, move, move([103, 0])).windows[42].corners;
    close(Math.hypot(right[0] - left[0], right[1] - left[1]), 6 * stretch, 0.01);
    close(Math.atan2(right[1] - left[1], right[0] - left[0]), turn);
}

// Roofs: one for each polygon whose walls the windows fill, a courtyard left open, whichever way the rings are drawn.
{
    const court = rect(10, 4, 8, 4);
    for (const rings of [[rect(0, 0, 30, 12), court], [[...rect(0, 0, 30, 12)].reverse(), [...court].reverse()], [rect(0, 0, 30, 12), [...court].reverse()]]) {
        const { covers } = drawn(facades(buildings([rings, { height: 7, id: 'c' }])));
        assert.equal(covers.length, 1);
        close(covers[0].area, 30 * 12 - 8 * 4);
        assert.ok(covers[0].faces.every((face) => face[2] > 0));
    }
    // An L, whose roof is no rectangle, beside a house: a roof each, over its own windows.
    const el = outline([0, 0], [20, 0], [20, 8], [8, 8], [8, 20], [0, 20]);
    const two = drawn(facades(buildings([[el], { height: 7, id: 'l' }], [[rect(50, 0, 30, 12)], { height: 10, id: 'h' }])));
    assert.deepEqual(two.covers.map((cover) => Math.round(cover.area)), [20 * 8 + 8 * 12, 360]);
    assert.equal(two.roofs[0].length + two.roofs[1].length, two.windows.length);
    // Without the windows of one wall, or of a corner, there is no roof. Without the top row, it lies on the row below.
    const table = facades(house);
    const kept = (keep: (properties: Record<string, number>) => boolean) => drawn({ ...table, features: table.features.filter((row) => keep(row.properties as Record<string, number>)) });
    assert.equal(kept((row) => row.edgeIndex !== 2).covers.length, 0);
    assert.equal(kept((row) => row.edgeIndex !== 0 || row.windowIndex !== 0).covers.length, 0);
    close(kept((row) => row.floorIndex < 2).covers[0].corners[0][2], 20 / 3);
    // Nor for windows whose rows do not say which wall they are on.
    const unnamed = { ...table, features: table.features.map((row) => ({ ...row, properties: { ...row.properties, edgeIndex: undefined } })) };
    assert.deepEqual([drawn(unnamed).windows.length, drawn(unnamed).covers.length], [42, 0]);
}

// A row needs its point, middle, direction and size, whose lists can have come as text. Any other is counted.
{
    const { features } = facades(house);
    const text = features.map((row) => ({ ...row, properties: { ...row.properties, center: JSON.stringify(row.properties?.center), normal: JSON.stringify(row.properties?.normal) } }));
    // As text, since JSON writes the -0 of a wall's direction as 0.
    assert.equal(JSON.stringify(windowsOf(text)), JSON.stringify(windowsOf(features)));
    const without = (key: string, value?: unknown) => ({ ...features[0], properties: { ...features[0].properties, [key]: value } });
    for (const row of [without('normal'), without('normal', [0, 0, 0]), without('normal', 'south'), without('width', 0), without('width', '6'), without('height', null), without('center', [1, 2]),
        { ...features[0], properties: null }, { ...features[0], geometry: { type: 'Polygon', coordinates: [rect(0, 0, 1, 1)] } }] as Feature[])
        assert.equal(windowsOf([features[1], row, row]), 2, JSON.stringify(row.properties));
}

// The value of each window, and none for the roofs: null and an empty text are no value, and 0 is one.
{
    const table = { type: 'FeatureCollection', features: [0, null, '', 'oak', undefined].map((v) => ({ type: 'Feature', geometry: null, properties: { compute: { v }, w: 1 } })) } as unknown as FeatureCollection;
    const valued = windowValues(table, 'compute.v', 2);
    assert.deepEqual(valued.features.map((row) => row.properties?.compute?.v), [0, undefined, undefined, 'oak', undefined, undefined, undefined]);
}

/** A stand-in for autk-map's layer of a mesh, which keeps what it is told, as autk-map's own does. */
function fakeLayer(components: unknown[] = [], typeLayer = 'buildings') {
    return {
        components, layerInfo: { typeLayer }, layerRenderInfo: { isSkip: false }, picked: [] as number[], hovered: [] as number[], skippedIds: [] as number[],
        setSelection(ids: number[]) { this.picked = [...ids]; },
        toggleHighlightedIds(ids: number[]) { for (const id of ids) this.picked = this.picked.includes(id) ? this.picked.filter((other) => other !== id) : [...this.picked, id]; },
        setHoveredIds(ids: number[]) { this.hovered = [...ids]; },
        setSkipped(ids: number[]) { this.skippedIds = [...ids].sort((a, b) => a - b); },
        updateLayerRenderInfo(info: { isSkip?: boolean }) { Object.assign(this.layerRenderInfo, info); },
    };
}

/** A stand-in for autk-map's map, around `origin` or with none yet, and for autk-db in `crs`, which moves each point by `by`. */
function fakes(origin?: Plan, crs = 'EPSG:32618', by: Plan = [0, 0]) {
    const layers = new Map<string, ReturnType<typeof fakeLayer>>();
    const manager = {
        hasOrigin: origin !== undefined, origin: origin as number[] | undefined,
        searchByLayerId: (id: string) => layers.get(id) ?? null,
        initializeOrigin({ bbox }: { bbox: number[] }) { this.origin = [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2]; this.hasOrigin = true; },
    };
    const map = { layerManager: manager, loadMesh: (id: string, mesh: { components: unknown[] }) => { layers.set(id, fakeLayer(mesh.components)); } } as unknown as AutkMap;
    const queries: string[] = [];
    const db = {
        getWorkspaceConfiguration: () => ({ crs, precisionGrid: 0.01 }),
        async rawQuery({ query }: { query: string }) {
            queries.push(query);
            const [xs, ys] = [...query.matchAll(/unnest\(\[(.*?)\]::DOUBLE\[\]\)/g)].map((match) => match[1].split(', ').map(Number));
            // DuckDB gives rows in no order it promises, so each names its point.
            return xs.map((x, i) => ({ i: BigInt(i), x: x + by[0], y: x === 666 ? Infinity : ys[i] + by[1] })).reverse();
        },
    } as unknown as AutkDb;
    return { map, layers, manager, db, queries };
}
const rowsOf = (collection: FeatureCollection, crs = 'EPSG:32618') => ({ collection, crs });

// Loading: the points go to the map's CRS through autk-db, each place once, and a map without an origin takes their middle.
{
    const table = facades(house);
    const { map, layers, manager, db, queries } = fakes(undefined, 'EPSG:3395', [1000, 2000]);
    assert.equal(await loadWindows(map, db, 'Facades', 'facades', rowsOf(table)), 1);
    assert.deepEqual(manager.origin, [1015, 2006]);
    assert.equal(layers.get('Facades')?.components.length, 43);
    assert.equal(queries.length, 1);
    assert.match(queries[0], /ST_Transform\(ST_Point\(x, y\), 'EPSG:32618', 'EPSG:3395', always_xy := true\)/);
    assert.match(queries[0], /unnest\(range\(14\)\)/, '42 windows stand at 14 places');
    // Rows in the map's own CRS, as a pass leaves them, need no query, and a map with an origin keeps it.
    const own = fakes([5, 5], 'EPSG:32618');
    assert.equal(await loadWindows(own.map, own.db, 'Facades', 'facades', rowsOf(table, 'epsg:32618')), 1);
    assert.deepEqual([own.queries.length, own.manager.origin], [0, [5, 5]]);
    // A table with no row draws no layer.
    assert.equal(await loadWindows(own.map, own.db, 'Empty', 'facades', rowsOf({ type: 'FeatureCollection', features: [] })), undefined);
    assert.equal(own.layers.has('Empty'), false);

    const plain = (properties: Record<string, unknown>): Feature => ({ type: 'Feature', properties, geometry: { type: 'Point', coordinates: [0, 0] } });
    const mixed = { ...table, features: [...table.features, ...Array.from({ length: 1200 }, () => plain({ width: 6 }))] };
    await assert.rejects(loadWindows(own.map, own.db, 'Facades 2', 'facades', rowsOf(mixed)),
        { message: 'Layer "Facades 2": 1,200 of the 1,242 rows of "facades" are no windows: each needs a point, and the center, normal, width and height a windows pass gives it.' });
    const [first] = table.features;
    const nowhere = { ...table, features: [first, { ...first, geometry: { type: 'Point' as const, coordinates: [666, 0] } }] };
    await assert.rejects(loadWindows(fakes(undefined, 'EPSG:3395').map, db, 'Facades', 'facades', rowsOf(nowhere)),
        { message: 'Layer "Facades": 1 of the 2 rows of "facades" have no point in EPSG:3395, the CRS of the map\'s workspace.' });
}

// The roof is a part of the layer that no row is: a click there picks nothing, the pointer lights nothing there, and it
// goes once every window under it is hidden, and comes back with one.
{
    const { map, layers, db } = fakes([0, 0]);
    await loadWindows(map, db, 'Facades', 'facades', rowsOf(facades(house)));
    const layer = layers.get('Facades')!;
    layer.toggleHighlightedIds([3]);
    layer.toggleHighlightedIds([7]);
    assert.deepEqual(layer.picked, [3, 7]);
    layer.toggleHighlightedIds([42]);
    assert.deepEqual(layer.picked, []);
    layer.setHoveredIds([42]);
    assert.deepEqual(layer.hovered, []);
    layer.setHoveredIds([41]);
    assert.deepEqual(layer.hovered, [41]);
    const all = Array.from({ length: 42 }, (_, i) => i);
    layer.setSkipped(all.slice(1));
    assert.deepEqual(layer.skippedIds, all.slice(1));
    layer.setSkipped(all);
    assert.deepEqual(layer.skippedIds, [...all, 42]);
    // The hidden parts handed back, as a caller that adds to them does, name the roof only while it should go.
    layer.setSkipped([...layer.skippedIds].slice(1));
    assert.deepEqual(layer.skippedIds, all.slice(1));
}

// replaces: the buildings with a value of one of the windows are hidden, by text, whatever else is hidden beside them.
{
    const { map, layers } = fakes([0, 0]);
    const city = buildings([[rect(0, 0, 1, 1)], { id: 7 }], [[rect(2, 0, 1, 1)], { id: 'way/8' }], [[rect(4, 0, 1, 1)], { id: null }], [[rect(6, 0, 1, 1)], { id: '9' }], [[rect(8, 0, 1, 1)], {}]);
    // autk-map drew no part of the second row, so its positions are not the table's.
    layers.set('city', fakeLayer([0, 2, 3, 4].map((featureIndex) => ({ featureIndex }))));
    layers.set('Facades', fakeLayer());
    const buildingsLayer = layers.get('city')!;
    buildingsLayer.setSkipped([1]);
    const values = valuesHeld({ type: 'FeatureCollection', features: ['7', 9, null, undefined].map((id) => ({ type: 'Feature', geometry: null, properties: { id } })) } as unknown as FeatureCollection, 'id');
    assert.deepEqual([...values], ['7', '9']);
    assert.equal(replaceBuildings(map, 'city', city, 'Facades', 'id', values), 2);
    assert.deepEqual(buildingsLayer.skippedIds, [0, 1, 2]);
    // A filter, or a host, sets what else is hidden, and the buildings under the windows stay so.
    buildingsLayer.setSkipped([]);
    assert.deepEqual(buildingsLayer.skippedIds, [0, 2]);
    buildingsLayer.setSkipped([3]);
    assert.deepEqual(buildingsLayer.skippedIds, [0, 2, 3]);
    // The map's menu hides the windows: the buildings they stand for are shown again, and go again with them.
    layers.get('Facades')!.updateLayerRenderInfo({ isSkip: true });
    assert.deepEqual(buildingsLayer.skippedIds, [3]);
    layers.get('Facades')!.updateLayerRenderInfo({ isSkip: false });
    assert.deepEqual(buildingsLayer.skippedIds, [0, 2, 3]);
    // A caller that reads what the layer hides and hands it back with one more leaves the buildings to the windows.
    buildingsLayer.setSkipped([...buildingsLayer.skippedIds, 1]);
    assert.deepEqual(buildingsLayer.skippedIds, [0, 1, 2, 3]);
    layers.get('Facades')!.updateLayerRenderInfo({ isSkip: true });
    assert.deepEqual(buildingsLayer.skippedIds, [1, 3]);
    // Windows with the value of no building hide none.
    assert.equal(replaceBuildings(map, 'city', city, 'Facades', 'id', new Set(['8'])), 0);
}

// Two layers of windows on one buildings layer: each gives its buildings back while it is hidden, but for one that the other
// stands for too, and what a filter or a host hides stays hidden throughout.
{
    const { map, layers } = fakes([0, 0]);
    const city = buildings(...['a', 'b', 'c', 'd'].map((id, i): [Polygon['coordinates'], Record<string, unknown>] => [[rect(2 * i, 0, 1, 1)], { id }]));
    layers.set('city', fakeLayer([0, 1, 2, 3].map((featureIndex) => ({ featureIndex }))));
    for (const name of ['West', 'East']) layers.set(name, fakeLayer());
    replaceBuildings(map, 'city', city, 'West', 'id', new Set(['a', 'b']));
    replaceBuildings(map, 'city', city, 'East', 'id', new Set(['b', 'c']));
    const hidden = (west: boolean, east: boolean) => {
        layers.get('West')!.updateLayerRenderInfo({ isSkip: west });
        layers.get('East')!.updateLayerRenderInfo({ isSkip: east });
        return layers.get('city')!.skippedIds;
    };
    assert.deepEqual([hidden(false, false), hidden(true, false), hidden(false, true), hidden(true, true)], [[0, 1, 2], [1, 2], [0, 1], []]);
    layers.get('city')!.setSkipped([3]);
    assert.deepEqual([hidden(false, false), hidden(true, false), hidden(false, true), hidden(true, true)], [[0, 1, 2, 3], [1, 2, 3], [0, 1, 3], [3]]);
}

console.log('windows-layer: all cases passed');
