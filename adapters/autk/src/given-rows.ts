import type { AutkDb } from '@urban-toolkit/autk-db';
import type { FeatureCollection } from 'geojson';
import { exportKey, exportOf } from './drawn';
import type { LayerExports } from './drawn';
import type { ComputeCache, GeoJsonCache } from './types';
import { layerOf, notedSourceCrs, tableKey } from './workspace';

/**
 * A table's rows as its source gave them, for a view that needs every row at its own place: a layer of windows, and a
 * camera that stands at a row. autk-db cuts each table it loads to the first one, and a point stays only where it touches
 * one of the first table's polygons. A window's point lies on its wall, so once it is moved to the workspace's CRS and
 * put on its grid, it can lie a hair outside its own building, and autk-db drops the row.
 */

/** A table's rows, and the CRS of their coordinates. */
export type GivenRows = { collection: FeatureCollection; crs: string };

/** The caches of a run, in which its tables' rows are read before autk-db's. */
export type RowCaches = { computed?: ComputeCache; sources?: GeoJsonCache; exports?: LayerExports };

/**
 * The rows of the table `name` of the workspace `workspace`, which `db` works in, read where a plot reads them: a compute
 * pass's result, else the collection a GeoJSON source gave, in the source's own CRS and with every row, else autk-db's
 * table, the only copy of a table any other kind of source loaded.
 */
export async function givenRows(db: AutkDb, name: string, workspace: string | undefined, { computed, sources, exports }: RowCaches): Promise<GivenRows> {
    const key = tableKey(workspace, name);
    const { crs } = db.getWorkspaceConfiguration();
    const result = computed?.get(key);
    if (result) return { collection: result, crs };
    const given = sources?.get(key);
    // A join or an update put autk-db's own copy in the cache, in the workspace's CRS, with no note of another.
    if (given) return { collection: given, crs: notedSourceCrs(given) ?? crs };
    return { collection: await exportOf(exports, exportKey(key), () => layerOf(db, name)), crs };
}

/** A position's `x` and `y`. */
export type PlanPoint = [number, number];

/** The most points one query moves, which keeps its text short of what DuckDB is slow to read. */
const POINTS_A_QUERY = 10_000;

/**
 * `points` of the CRS `from`, put in the CRS `to` with autk-db's own transform, through DuckDB, as autk-db puts a source's
 * coordinates in a workspace: x first in both, the longitude in a CRS of degrees. Each comes in the place of its own, and
 * `undefined` for one the transform gives no point. Points of one place are moved once, and none when the two CRS are one.
 */
export async function movePoints(db: AutkDb, points: readonly PlanPoint[], from: string, to: string): Promise<Array<PlanPoint | undefined>> {
    if (from.toUpperCase() === to.toUpperCase()) return [...points];
    const places = [...new Map(points.map((point) => [point.join(), point])).values()];
    const quoted = (crs: string) => `'${crs.replace(/'/g, "''")}'`;
    const moved = new Map<string, PlanPoint>();
    for (let first = 0; first < places.length; first += POINTS_A_QUERY) {
        const some = places.slice(first, first + POINTS_A_QUERY);
        const list = (axis: 0 | 1) => `unnest([${some.map((place) => place[axis]).join(', ')}]::DOUBLE[])`;
        const rows: unknown = await db.rawQuery({
            query: `SELECT i, ST_X(p) AS x, ST_Y(p) AS y FROM (SELECT i, ST_Transform(ST_Point(x, y), ${quoted(from)}, ${quoted(to)}, always_xy := true) AS p `
                + `FROM (SELECT unnest(range(${some.length})) AS i, ${list(0)} AS x, ${list(1)} AS y))`,
            output: { type: 'RETURN_OBJECT' },
        });
        for (const row of Array.isArray(rows) ? rows as Array<{ i: unknown; x: unknown; y: unknown }> : []) {
            // A transform PROJ cannot make comes back as an infinite or NULL coordinate, so only two finite numbers are a point.
            if (typeof row.x === 'number' && typeof row.y === 'number' && Number.isFinite(row.x) && Number.isFinite(row.y))
                moved.set(some[Number(row.i)].join(), [row.x, row.y]);
        }
    }
    return points.map((point) => moved.get(point.join()));
}
