import type { Feature, FeatureCollection, Geometry, Point } from 'geojson';
import { TriangulatorBuildingWithWindows, computeIntersectingClusterIds, valueAtPath } from '@urban-toolkit/autk-core';
import type { BuildingWindowLayoutEntry } from '@urban-toolkit/autk-core';
import type { WindowsComputeSpec } from '@urban-toolkit/the-urban-grammar';
import { setValueAtPath } from './property-path';

/**
 * The windows of the buildings of `buildings`, one point a window, as autk-core places a render pass's
 * `building-windows` viewpoints (`TriangulatorBuildingWithWindows.buildWindowLayout`): `floors` rows on each facade,
 * spread evenly up the building's height, about 6 workspace units apart along it. Each point is a feature whose id is
 * the window's, at the middle of the window, with the window's building, facade, floor and size in its properties.
 * autk-core rounds `floors` down and places at least one row; a building without a height is taken as 20 units high.
 */
export function windowsTable(buildings: FeatureCollection, floors: number): FeatureCollection {
    return TriangulatorBuildingWithWindows.buildWindowLayout(buildings, floors).collection;
}

/**
 * The windows of the buildings of `buildings` as {@link windowsTable} places them, but with the rows each facade has room
 * for: the whole number nearest to its height divided by `rowHeight`, at least one. autk-core gives every facade one
 * number of rows, so it is asked for one, and each facade's row is cut here into its own number of equal ones, in
 * autk-core's order: facade by facade, and on each the rows from the bottom up.
 */
export function windowsByRowHeight(buildings: FeatureCollection, rowHeight: number): FeatureCollection {
    const walls = new Map<string, BuildingWindowLayoutEntry[]>();
    for (const { properties } of windowsTable(buildings, 1).features) {
        const window = properties as BuildingWindowLayoutEntry;
        const wall = [window.sourceFeatureIndex, window.geometryIndex, window.polygonIndex, window.ringIndex, window.edgeIndex].join(':');
        const row = walls.get(wall);
        if (row) row.push(window);
        else walls.set(wall, [window]);
    }
    const features: Array<Feature<Point>> = [];
    for (const [wall, row] of walls) {
        const { height: wallHeight, buildingHeight } = row[0];
        const count = Math.max(1, Math.round(wallHeight / rowHeight));
        const height = wallHeight / count;
        for (let floorIndex = 0; floorIndex < count; floorIndex++) {
            for (const window of row) {
                const center: [number, number, number] = [window.center[0], window.center[1], buildingHeight - wallHeight + (floorIndex + 0.5) * height];
                const windowId = `${wall}:${floorIndex}:${window.windowIndex}`;
                features.push({ type: 'Feature', id: windowId, geometry: { type: 'Point', coordinates: center }, properties: { ...window, windowId, floorIndex, center, height } });
            }
        }
    }
    return { type: 'FeatureCollection', features };
}

/** What a window has of its own, as autk-core gives it, which no column of its building may take the place of. */
const WINDOW_COLUMNS: ReadonlyArray<keyof BuildingWindowLayoutEntry> = [
    'windowId', 'sourceFeatureIndex', 'geometryIndex', 'polygonIndex', 'ringIndex', 'edgeIndex', 'floorIndex', 'windowIndex',
    'center', 'normal', 'width', 'height', 'buildingHeight',
];

/** Why a windows pass refuses its rows of windows or the columns it writes beside them, or `undefined` when it takes them. */
export function windowKeysRefusal({ floors, rowHeight, indexColumnName, columns }: WindowsComputeSpec): string | undefined {
    if (rowHeight === undefined) {
        if (typeof floors !== 'number' || !Number.isFinite(floors))
            return `floors must be a number of rows of windows, not ${JSON.stringify(floors)}.`;
    } else {
        if (floors !== undefined) return 'set floors or rowHeight, not both: rowHeight finds how many rows each facade has room for.';
        if (typeof rowHeight !== 'number' || !Number.isFinite(rowHeight) || rowHeight <= 0)
            return `rowHeight must be a number of meters above 0, not ${JSON.stringify(rowHeight)}.`;
    }
    const named = (name: unknown): name is string => typeof name === 'string' && name !== '';
    if (columns !== undefined && !(Array.isArray(columns) && columns.every(named)))
        return `columns must list columns of the buildings by their names, not ${JSON.stringify(columns)}.`;
    if (indexColumnName !== undefined && !named(indexColumnName))
        return `indexColumnName must name the column of the windows' numbers, not ${JSON.stringify(indexColumnName)}.`;
    // A path such as center.x would write into the window's own center.
    const roots = (columns ?? []).map((column) => column.split('.')[0]);
    const own = (name: string) => (WINDOW_COLUMNS as readonly string[]).includes(name);
    const taken = roots.findIndex(own);
    if (taken >= 0) return `a window has a "${roots[taken]}" of its own: take "${columns![taken]}" out of columns.`;
    if (indexColumnName !== undefined && (own(indexColumnName) || roots.includes(indexColumnName)))
        return `indexColumnName "${indexColumnName}" is a column the windows have already: give their numbers another name.`;
    return undefined;
}

/**
 * `windows`, the windows of `buildings`, with the columns a windows pass adds: each of `columns` as the window's building
 * holds it, `null` when it does not, and the window's own number, from 0 in the table's order, as `indexColumnName`. Both
 * absent, `windows` as they are. It throws when no building of the table `dataRef` holds one of `columns`.
 */
export function withWindowColumns(
    windows: FeatureCollection, buildings: FeatureCollection,
    { dataRef, indexColumnName, columns = [] }: Pick<WindowsComputeSpec, 'dataRef' | 'indexColumnName' | 'columns'>,
): FeatureCollection {
    if (indexColumnName === undefined && columns.length === 0) return windows;
    const held = (building: Feature | undefined, column: string): unknown => valueAtPath(building?.properties, column) ?? null;
    const missing = columns.find((column) => buildings.features.every((building) => held(building, column) === null));
    if (missing !== undefined) throw new Error(`no building of "${dataRef}" has the column "${missing}".`);
    return {
        ...windows,
        features: windows.features.map((window, index) => {
            let properties = { ...window.properties } as Record<string, unknown>;
            const building = buildings.features[properties.sourceFeatureIndex as number];
            for (const column of columns) properties = setValueAtPath(properties, column, held(building, column));
            if (indexColumnName !== undefined) properties[indexColumnName] = index;
            return { ...window, properties };
        }),
    };
}

/** Whether a coordinate array holds at least one position. */
function hasPosition(coordinates: unknown): boolean {
    return Array.isArray(coordinates) && (typeof coordinates[0] === 'number' || coordinates.some(hasPosition));
}

/** Whether a geometry has any position: a null one has none, and nor does an empty one, which a map draws as nothing. */
export function hasShape(geometry: Geometry | null | undefined): boolean {
    if (!geometry) return false;
    if (geometry.type === 'GeometryCollection') return geometry.geometries.some(hasShape);
    return hasPosition(geometry.coordinates);
}

/**
 * `table` with each row's cluster id written to `properties.compute.<column>`, through autk-core's
 * `computeIntersectingClusterIds`: rows whose geometries intersect or touch, directly or through other rows, share a
 * cluster. The ids are whole numbers from 0, the first row's cluster being 0 and each other cluster taking the next
 * number in the order of its first row. A row without a geometry, or with an empty one, as a GeoJSON source's row
 * without a geometry is loaded, is in no cluster: its id is `null`. The rows are copies; `table` is left as it is.
 */
export function clustersTable(table: FeatureCollection, column: string): FeatureCollection {
    // Each row is named by its position, so rows that share a feature id stay apart. autk-core would put an empty
    // geometry in a cluster of its own, so only a geometry with a position is handed over.
    const clusters = computeIntersectingClusterIds(
        table.features.map((feature, row) => ({ id: row, geometry: hasShape(feature.geometry) ? feature.geometry : null })),
    );
    return {
        ...table,
        features: table.features.map((feature, row) => {
            const properties: Record<string, unknown> = { ...(feature.properties ?? {}) };
            properties.compute = { ...(properties.compute as Record<string, unknown> | undefined), [column]: clusters.get(String(row)) ?? null };
            return { ...feature, properties };
        }),
    };
}
