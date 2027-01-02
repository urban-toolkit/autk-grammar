import { test, expect, type Page } from '@playwright/test';
import type { Geometry } from 'geojson';
import type { DataSourceSpec } from '@urban-toolkit/the-urban-grammar';
import { serveExtensions, type ExtensionRequests } from './duckdb-extensions';
import { at, inMeters, openTestPage, runSpec, scene } from './test-page';

// Pieces of street, what lies near them and their corners, which the package autk-streets works out. Its own tests hold what
// each of its options gives; these hold that a document gets it on a page, from each source of points, in a workspace and
// after a pass.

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
    expect(extensionRequests.missing, "DuckDB asked for extensions the tests' copy does not hold").toEqual([]);
});

const line = (...points: Array<[number, number]>): Geometry => ({ type: 'LineString', coordinates: points.map(([x, y]) => at(x, y)) });

/** Two streets of 200 m, and one of 100 m that joins them at their north ends. */
const roads = scene('roads', [
    [line([0, 0], [0, 200]), { name: 'West', lanes: 1 }],
    [line([100, 0], [100, 200]), { name: 'East', lanes: 2 }],
    [line([0, 200], [100, 200]), { name: 'North', lanes: 0 }],
]);
const pieces: DataSourceSpec = { type: 'streets', dataRef: 'roads', outputTableName: 'pieces', density: 2 };
const nearby: DataSourceSpec = { type: 'nearby', dataRef: 'pieces', joinDataRef: 'labels', distance: 70, sum: ['n'] };
const corners: DataSourceSpec = { type: 'corners', dataRef: 'pieces', outputTableName: 'corners', mean: ['n'] };

/** What was seen at three places, `[x, y, n]`: between the two long streets, 10 m past the last of them, and 60 m past it. */
const seen = [[40, 100, 1], [110, 100, 10], [160, 100, 100]];
const wkt = seen.map(([x, y, n]) => ({ place: `POINT(${at(x, y).join(' ')})`, n }));
const byWkt = { geometryColumns: { wktColumnName: 'place', coordinateFormat: 'EPSG:32618' } };
const labels: Record<'GeoJSON' | 'CSV' | 'JSON', DataSourceSpec> = {
    GeoJSON: scene('labels', seen.map(([x, y, n]) => [{ type: 'Point', coordinates: at(x, y) }, { n }])),
    CSV: { type: 'csv', outputTableName: 'labels', csvObject: [['place', 'n'], ...wkt.map(({ place, n }) => [place, n])], ...byWkt },
    JSON: { type: 'json', outputTableName: 'labels', jsonObject: wkt, ...byWkt },
};

/** Some columns of the row that each of a layer's shapes is of, in the order the map numbers them. */
const drawn = (page: Page, layer: string, columns: string[]): Promise<unknown[][]> =>
    page.evaluate(([id, names]) => window.drawnRows('map0', id).map((row) => names.map((name) => row?.[name])), [layer, columns] as const);

for (const [kind, points] of Object.entries(labels)) {
    test(`cuts streets, adds up the points of a ${kind} source near each piece, also one past the last street, and finds the corners`, async ({ page }) => {
        await runSpec(page, {
            workspaces: inMeters,
            data: [roads, points, pieces, nearby, corners],
            map: { layerRefs: [{ dataRef: 'pieces', getFnv: 'n' }, { dataRef: 'corners' }] },
            plot: { dataRef: 'pieces', mark: 'bar', axis: ['piece_id', 'n'] },
        });
        // autk-db has one of the three points, as it cuts a table to the first one, here the streets.
        expect(await page.evaluate(() => window.dbRows('SELECT count(*) AS kept FROM labels'))).toEqual([{ kept: 1 }]);
        expect(await drawn(page, 'pieces', ['name', 'n'])).toEqual([['West', 1], ['West', 1], ['East', 10], ['East', 10], ['North', 0]]);
        // The ends of the two long streets, and where the third meets each: how many pieces, and the mean of theirs.
        expect((await drawn(page, 'corners', ['pieces', 'n'])).sort()).toEqual([[1, 1], [1, 10], [2, 0.5], [2, 5]]);
        expect((await page.evaluate(() => window.plotMarks())).map(({ datum }) => datum?.n)).toEqual([1, 1, 10, 10, 0]);
    });
}

test('measures in meters on the ground, in a workspace of its own, by a column that a pass wrote back', async ({ page }) => {
    const later = { workspace: 'west', after: 'compute' } as const;
    await runSpec(page, {
        // World Mercator, autk-db's own system, in which a meter of this place is 1.32 units.
        data: [
            { ...roads, workspace: 'west' }, { ...labels.CSV, workspace: 'west' },
            { ...pieces, density: { column: 'compute.pieces', domain: [0, 4], range: [0, 4] }, ...later } as DataSourceSpec,
            { ...nearby, distance: 30, ...later } as DataSourceSpec, { ...corners, ...later },
        ],
        compute: [{ workspace: 'west', dataRef: 'roads', attributes: { lanes: 'lanes' }, outputColumnName: 'pieces', wgslFunction: 'return lanes * 2.0;', writeBack: true }],
        map: { workspace: 'west', layerRefs: [{ dataRef: 'pieces' }] },
    });
    // Two pieces for the street of one lane, four for that of two, and none for that of none. The point past the last street
    // is 27 m from the middles of two of them, and 35 units.
    expect((await drawn(page, 'pieces', ['name', 'length', 'n'])).map(([name, length, n]) => [name, Math.round(Number(length)), n])).toEqual([
        ['West', 100, 0], ['West', 100, 0], ['East', 50, 0], ['East', 50, 10], ['East', 50, 10], ['East', 50, 0],
    ]);
    // The two ends of each of the two streets, in the workspace of the pieces.
    expect(await page.evaluate(() => window.dbRows('SELECT count(*) AS ends FROM west.corners'))).toEqual([{ ends: 4 }]);
});
