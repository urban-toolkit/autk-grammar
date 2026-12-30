import { createCoordinateTransform, isSupportedCrs } from '@urban-toolkit/autk-core';
import type { AutkDb } from '@urban-toolkit/autk-db';
import type { Feature, FeatureCollection, Geometry, Position } from 'geojson';
import { isInMemory } from './adapters/data';
import { exportKey, exportOf } from './drawn';
import type { LayerExports } from './drawn';
import type { ComputeCache, GeoJsonCache } from './types';
import { layerOf, notedSourceCrs, tableKey } from './workspace';

/**
 * A table's rows as its source gave them, where every row is needed, whole and at its own place: for a layer of windows, a
 * camera that stands at a row, and the layers and viewpoints of a pass that looks each row's own way, counts by class or
 * compares two cities. autk-db cuts each table it loads to the first one: a building or a point stays only where it
 * touches one of the first table's polygons, and any other shape keeps what lies in them. With a city loaded first, a tower
 * on an empty lot of the second city is gone, and so is an eye in the street, and all that is left of the ground is what
 * the buildings stand on. A window's point lies on its wall, so once it is moved to the workspace's CRS and put on its
 * grid, it can lie a hair outside its own building, and autk-db drops the row.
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

/**
 * The rows of the table `name` as a pass draws them or looks from them: every one its GeoJSON source gave, whole, in the
 * CRS of the workspace `db` works in and on its precision grid, as autk-db keeps what it does not cut, so a look falls
 * where one of autk-db's own does. Heights stay as they are. A row without a shape there keeps none. An earlier pass's
 * result comes as it is, and so does autk-db's table of another source, the only copy there is.
 */
export async function givenShapes(db: AutkDb, name: string, workspace: string | undefined, { computed, sources }: RowCaches): Promise<FeatureCollection> {
    const key = tableKey(workspace, name);
    const given = computed?.has(key) ? undefined : sources?.get(key);
    if (!given) return (await givenRows(db, name, workspace, { computed })).collection;
    const { crs, precisionGrid } = db.getWorkspaceConfiguration();
    const from = notedSourceCrs(given) ?? crs;
    const rows = given.features as Array<Feature<Geometry | null>>;
    const places: PlanPoint[] = [];
    for (const { geometry } of rows) movedShape(geometry, (position) => { places.push([position[0], position[1]]); return position; });
    const points = await movePoints(db, places, from, crs);
    const steps = precisionGrid ? 1 / precisionGrid : undefined;
    let next = 0;
    const move = (position: Position): Position | undefined => {
        const point = points[next++];
        return point && [...point.map((value) => (steps ? Math.round(value * steps) / steps : value)), ...position.slice(2)];
    };
    const moved: FeatureCollection & { crs?: unknown } = { ...given, features: rows.map((row) => (row.geometry ? { ...row, geometry: movedShape(row.geometry, move) } : row)) as Feature[] };
    if (from !== crs) {
        // What the source says of its box and its CRS is not true of the rows it was moved to.
        delete moved.bbox;
        delete moved.crs;
    }
    return moved;
}

/** How many lists deep the positions of each kind of shape lie in its coordinates, so that a list of none is told from a position without numbers. */
const POSITIONS_AT = { Point: 0, MultiPoint: 1, LineString: 1, MultiLineString: 2, Polygon: 2, MultiPolygon: 3 } as const;

/**
 * `shape` with each of its positions, in their order, where `move` puts it, or `null` when one of them has no place there. A
 * position without two numbers, as the one of an empty point, has none in any CRS, and `move` is not asked for it.
 */
export function movedShape(shape: Geometry | null, move: (position: Position) => Position | undefined): Geometry | null {
    if (!shape) return null;
    if (shape.type === 'GeometryCollection') {
        const members = shape.geometries.map((member) => movedShape(member, move));
        return members.includes(null) ? null : { ...shape, geometries: members as Geometry[] };
    }
    let whole = true;
    const moved = (coordinates: unknown[], depth: number): unknown[] => {
        if (depth > 0) return (coordinates as unknown[][]).map((member) => moved(member, depth - 1));
        const [x, y] = coordinates ?? [];
        const position = Number.isFinite(x) && Number.isFinite(y) ? move(coordinates as Position) : undefined;
        whole &&= position !== undefined;
        return position ?? [];
    };
    const coordinates = moved(shape.coordinates, POSITIONS_AT[shape.type]);
    return whole ? { ...shape, coordinates } as Geometry : null;
}

/** A position's `x` and `y`. */
export type PlanPoint = [number, number];

/** The most points one query moves, which keeps its text short of what DuckDB is slow to read. */
const POINTS_A_QUERY = 10_000;

/**
 * `points` of the CRS `from`, put in the CRS `to` with autk-db's own transform, through DuckDB, as autk-db puts a source's
 * coordinates in a workspace: x first in both, the longitude in a CRS of degrees. Each comes in the place of its own, and
 * `undefined` for one the transform gives no point. Points of one place are moved once, and none when the two CRS are one.
 * A run whose layers are in memory moves them itself.
 */
export async function movePoints(db: AutkDb, points: readonly PlanPoint[], from: string, to: string): Promise<Array<PlanPoint | undefined>> {
    if (from.toUpperCase() === to.toUpperCase()) return [...points];
    if (isInMemory(db)) return db.movePoints(points, from, to);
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

/** What puts points of the CRS `from` in the CRS `to`, each in the place of its own. It throws for one with no place there. */
export type PointMover = (points: readonly PlanPoint[], from: string, to: string) => Promise<PlanPoint[]>;

/**
 * What moves points as autk-core does, which needs no database, and as {@link movePoints} does, in `db`, only where
 * autk-core does not know one of the two CRS (`isSupportedCrs`), such as EPSG:2263, in feet.
 */
export const pointMover = (db: AutkDb): PointMover => async (points, from, to) => {
    if (isSupportedCrs(from) && isSupportedCrs(to)) {
        const transform = createCoordinateTransform(from, to);
        return points.map((point) => transform(point) as PlanPoint);
    }
    const moved = await movePoints(db, points, from, to);
    if (moved.includes(undefined)) throw new Error(`a point in ${from} has no place in ${to}.`);
    return moved as PlanPoint[];
};

/** `rows` of the CRS `from` with their shapes in the CRS `to`, where `move` puts them. Heights stay as they are. */
export async function movedRows(rows: readonly Feature[], from: string, to: string, move: PointMover): Promise<Feature[]> {
    const places: PlanPoint[] = [];
    for (const { geometry } of rows) movedShape(geometry, (position) => { places.push([position[0], position[1]]); return position; });
    const points = await move(places, from, to);
    let next = 0;
    return rows.map((row) => ({ ...row, geometry: movedShape(row.geometry, ([, , ...heights]) => [...points[next++], ...heights]) })) as Feature[];
}
