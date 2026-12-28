// Unit tests for the compute passes that run on the CPU through autk-core, as the compute adapter runs them. Run with
//   npm run test:unit
import assert from 'node:assert/strict';
import type { Feature, FeatureCollection, Point, Polygon } from 'geojson';
import { TriangulatorBuildingWithWindows } from '@urban-toolkit/autk-core';
import type { WindowsComputeSpec } from '@urban-toolkit/the-urban-grammar';
import { clustersTable, windowKeysRefusal, windowsByRowHeight, windowsTable, withWindowColumns } from '../../adapters/autk/src/compute-tables.ts';

const rect = (x: number, y: number, width: number, height: number): Polygon => ({
    type: 'Polygon',
    coordinates: [[[x, y], [x + width, y], [x + width, y + height], [x, y + height], [x, y]]],
});

// windows: one point a window, as autk-core places a render pass's building-windows viewpoints.
{
    // A building 30 by 12 units and 10 high, and one 12 by 12 with no height, which autk-core takes as 20 high.
    const buildings: FeatureCollection = {
        type: 'FeatureCollection',
        features: [
            { type: 'Feature', properties: { height: 10 }, geometry: rect(0, 0, 30, 12) },
            { type: 'Feature', properties: {}, geometry: rect(100, 0, 12, 12) },
        ],
    };
    const windows = windowsTable(buildings, 2);
    assert.deepEqual(windows, TriangulatorBuildingWithWindows.buildWindowLayout(buildings, 2).collection);
    // About 6 units apart along each facade: 5 on a 30-unit side and 2 on a 12-unit one, 14 a floor on the first building
    // and 8 on the second, on each of 2 floors.
    const of = (building: number) => windows.features.filter((feature) => feature.properties?.sourceFeatureIndex === building);
    assert.equal(of(0).length, 28);
    assert.equal(of(1).length, 16);
    // At the middle of each floor's height: 2.5 and 7.5 on the 10-unit building, 5 and 15 on the 20-unit one.
    const heights = (features: Feature[]) =>
        [...new Set(features.map((feature) => (feature.geometry as Point).coordinates[2]))].sort((a, b) => a - b);
    assert.deepEqual(heights(of(0)), [2.5, 7.5]);
    assert.deepEqual(heights(of(1)), [5, 15]);
    assert.deepEqual([...new Set(of(0).map((feature) => feature.properties?.floorIndex))], [0, 1]);
    // Each a point, its id the window's, no two alike.
    const ids = windows.features.map((feature) => feature.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(windows.features.every((feature) => feature.geometry.type === 'Point' && feature.id === feature.properties?.windowId));
    // floors is rounded down, and at least one row is placed.
    assert.equal(windowsTable(buildings, 2.7).features.length, 44);
    assert.equal(windowsTable(buildings, 0).features.length, 22);
    // A table of points has no facades: autk-core refuses it, and the adapter names the pass with its reason.
    const points: FeatureCollection = {
        type: 'FeatureCollection',
        features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [0, 0] } }],
    };
    assert.throws(() => windowsTable(points, 1), /unsupported part geometry Point/);
}

// rowHeight: each wall has the whole number of equal rows nearest to its height over the row's, at least one.
{
    const building = (properties: Record<string, unknown>, x = 0): Feature => ({ type: 'Feature', properties, geometry: rect(x, 0, 30, 12) });
    const of = (...features: Feature[]): FeatureCollection => ({ type: 'FeatureCollection', features });
    // A house 10 m high in rows of 3.5 m: 3 rows of 3.33 m, 14 windows each, the very windows 3 floors place.
    const house = of(building({ height: 10 }));
    const rows = windowsByRowHeight(house, 3.5);
    assert.equal(rows.features.length, 42);
    assert.deepEqual(rows, windowsTable(house, 3));
    assert.equal(rows.features[0].properties?.height, 10 / 3);
    // Each building has its own number of rows, where floors gives all of them one: 1, 2, 3 and 29.
    const heights = [1, 8, 10, 100];
    const street = of(...heights.map((height, i) => building({ height }, 100 * i)));
    const perBuilding = (table: FeatureCollection) => heights.map((_, i) =>
        new Set(table.features.filter((feature) => feature.properties?.sourceFeatureIndex === i).map((feature) => feature.properties?.floorIndex)).size);
    assert.deepEqual(perBuilding(windowsByRowHeight(street, 3.5)), [1, 2, 3, 29]);
    assert.deepEqual(perBuilding(windowsTable(street, 8)), [8, 8, 8, 8]);
    // A block that stands on another is cut from its own base up, and the parts of one building each by their own height.
    const blocks = of({
        type: 'Feature', geometry: { type: 'GeometryCollection', geometries: [rect(0, 0, 30, 12), rect(6, 3, 12, 6)] },
        properties: { parts: [{ geometryIndex: 0, height: 7 }, { geometryIndex: 1, min_height: 7, height: 21 }] },
    });
    const stacked = windowsByRowHeight(blocks, 3.5).features.map((feature) => ({ part: feature.properties?.geometryIndex, z: (feature.geometry as Point).coordinates[2] }));
    const levels = (part: number) => [...new Set(stacked.filter((window) => window.part === part).map((window) => window.z))];
    assert.deepEqual([levels(0), levels(1)], [[1.75, 5.25], [8.75, 12.25, 15.75, 19.25]]);
    assert.deepEqual(windowsByRowHeight(of(...blocks.features, building({ height: 1 }, 100)), 1000), windowsTable(of(...blocks.features, building({ height: 1 }, 100)), 1));
}

// indexColumnName and columns: what each window carries beside its own columns, only when asked for.
{
    const buildings: FeatureCollection = {
        type: 'FeatureCollection',
        features: [
            { type: 'Feature', properties: { building_id: 'way/7', height: 3, tags: { name: 'Mill' } }, geometry: rect(0, 0, 6, 6) },
            { type: 'Feature', properties: { building_id: 8, height: 3 }, geometry: rect(50, 0, 6, 6) },
        ],
    };
    const windows = windowsTable(buildings, 1);
    assert.equal(withWindowColumns(windows, buildings, { dataRef: 'b' }), windows);
    const before = JSON.stringify(windows);
    const table = withWindowColumns(windows, buildings, { dataRef: 'b', indexColumnName: 'window', columns: ['building_id', 'tags.name'] });
    assert.deepEqual(table.features.map((feature) => feature.properties?.window), [0, 1, 2, 3, 4, 5, 6, 7]);
    // A value stays what it is on the building, at its own path, and is null for a building without one.
    assert.deepEqual(table.features.map((feature) => feature.properties?.building_id), ['way/7', 'way/7', 'way/7', 'way/7', 8, 8, 8, 8]);
    assert.deepEqual([table.features[0].properties?.tags, table.features[4].properties?.tags], [{ name: 'Mill' }, { name: null }]);
    // The window keeps all of its own, its height among them, and the table handed in stays as it was.
    assert.equal(table.features[0].properties?.height, 3);
    assert.equal(table.features[0].properties?.windowId, windows.features[0].id);
    assert.equal(JSON.stringify(windows), before);
    assert.throws(() => withWindowColumns(windows, buildings, { dataRef: 'b', columns: ['building_id', 'osm_id'] }), { message: 'no building of "b" has the column "osm_id".' });
}

// What a windows pass refuses of its keys, before it reads a table.
{
    const refusal = (keys: Record<string, unknown>) => windowKeysRefusal({ type: 'windows', dataRef: 'b', outputTableName: 'w', ...keys } as WindowsComputeSpec);
    for (const keys of [{ floors: 3 }, { floors: 2.7 }, { rowHeight: 3.5 }, { rowHeight: 0.1, indexColumnName: 'n', columns: ['building_id', 'tags.name'] }, { floors: 1, columns: [] }])
        assert.equal(refusal(keys), undefined);
    assert.equal(refusal({}), 'floors must be a number of rows of windows, not undefined.');
    assert.equal(refusal({ floors: '3' }), 'floors must be a number of rows of windows, not "3".');
    assert.equal(refusal({ floors: 3, rowHeight: 3.5 }), 'set floors or rowHeight, not both: rowHeight finds how many rows each facade has room for.');
    for (const rowHeight of [0, -1, NaN, '3.5', null])
        assert.equal(refusal({ rowHeight }), `rowHeight must be a number of meters above 0, not ${JSON.stringify(rowHeight)}.`);
    assert.equal(refusal({ floors: 1, columns: 'building_id' }), 'columns must list columns of the buildings by their names, not "building_id".');
    assert.equal(refusal({ floors: 1, columns: ['building_id', ''] }), 'columns must list columns of the buildings by their names, not ["building_id",""].');
    assert.equal(refusal({ floors: 1, columns: ['building_id', 'height'] }), 'a window has a "height" of its own: take "height" out of columns.');
    assert.equal(refusal({ floors: 1, columns: ['center.x'] }), 'a window has a "center" of its own: take "center.x" out of columns.');
    assert.equal(refusal({ floors: 1, indexColumnName: '' }), "indexColumnName must name the column of the windows' numbers, not \"\".");
    for (const [indexColumnName, columns] of [['windowIndex', []], ['building_id', ['building_id']], ['tags', ['tags.name']]] as const)
        assert.equal(refusal({ floors: 1, indexColumnName, columns }), `indexColumnName "${indexColumnName}" is a column the windows have already: give their numbers another name.`);
}

// clusters: the cluster of touching geometries, through autk-core's computeIntersectingClusterIds.
{
    const square = (x: number, y: number) => rect(x, y, 10, 10);
    const table: FeatureCollection = {
        type: 'FeatureCollection',
        features: [
            { type: 'Feature', id: 7, properties: { name: 'a', compute: { height: 3 } }, geometry: square(0, 0) },
            // Shares a's east edge, and a's feature id, which must not join them a second way or part them.
            { type: 'Feature', id: 7, properties: { name: 'b' }, geometry: square(10, 0) },
            { type: 'Feature', properties: { name: 'none' }, geometry: null as unknown as Polygon },
            { type: 'Feature', properties: { name: 'c' }, geometry: square(100, 0) },
            // Touches c at a corner only.
            { type: 'Feature', properties: { name: 'd' }, geometry: square(110, 10) },
            // Empty, as a GeoJSON source's row without a geometry is loaded.
            { type: 'Feature', properties: { name: 'empty' }, geometry: { type: 'GeometryCollection', geometries: [] } },
            // A line apart from all, and a point inside a.
            { type: 'Feature', properties: { name: 'e' }, geometry: { type: 'LineString', coordinates: [[50, 5], [60, 5]] } },
            { type: 'Feature', properties: { name: 'f' }, geometry: { type: 'Point', coordinates: [5, 5] } },
        ],
    };
    const before = JSON.stringify(table);
    const result = clustersTable(table, 'cluster');
    // The first row's cluster is 0, and each next cluster takes the next number in the order of its first row; the rows
    // without a geometry, or with an empty one, are in none. autk-core alone would give the empty row a cluster of its own.
    assert.deepEqual(result.features.map((feature) => feature.properties?.compute?.cluster), [0, 0, null, 1, 1, null, 2, 0]);
    // The other properties and compute columns stay, and so do the ids; the table handed in is left as it was.
    assert.deepEqual(result.features[0].properties, { name: 'a', compute: { height: 3, cluster: 0 } });
    assert.deepEqual(result.features.map((feature) => feature.id), table.features.map((feature) => feature.id));
    assert.equal(JSON.stringify(table), before);
    // A second pass writes its own column beside the first.
    const again = clustersTable(result, 'group');
    assert.deepEqual(again.features[3].properties?.compute, { cluster: 1, group: 1 });
}

console.log('compute-tables: all cases passed');
