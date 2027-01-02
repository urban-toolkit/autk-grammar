import type { Feature, FeatureCollection, Geometry, Point } from 'geojson';
import { TriangulatorPolygons, valueAtPath } from '@urban-toolkit/autk-core';
import type { LayerComponent, LayerGeometry } from '@urban-toolkit/autk-core';
import type { AutkDb } from '@urban-toolkit/autk-db';
import type { AutkMap, LayerRenderInfo } from '@urban-toolkit/autk-map';
import { movePoints } from './given-rows';
import type { GivenRows, PlanPoint } from './given-rows';
import { listOf, setValueAtPath } from './property-path';

/**
 * A map layer of a windows pass's table, `layerType: 'windows'`: each window drawn upright on its wall, at its size, and a
 * roof over the walls its windows fill. autk-map draws it as a mesh of its own (`loadMesh`), whose components are the
 * windows, in the order of the table's rows, then the roofs, so a window's position in the layer is its row's. What
 * builds the mesh needs neither a page nor a GPU, so the unit tests run it in Node.
 */

/** A window as its row gives it: its middle, the way along its wall (a unit vector), its size, and its wall's names. */
type PlacedWindow = {
    center: [number, number, number];
    along: PlanPoint;
    width: number;
    height: number;
    /** The building it is of, whose windows are moved to the map as one. */
    building: string;
    /** The polygon whose walls it stands on, and its ring and edge there, or `undefined` when its row does not say. */
    wall?: { polygon: string; ring: number; edge: number };
};

/** The first `count` numbers of the list a property holds, or `undefined` when it has fewer. */
function numbersOf(value: unknown, count: number): number[] | undefined {
    const numbers = listOf(value)?.slice(0, count);
    return numbers?.length === count && numbers.every(Number.isFinite) ? numbers as number[] : undefined;
}

/** The window of a row, or `undefined` for a row that is none: without a point, a middle, a direction or a size. */
function windowOf({ geometry, properties }: Feature<Geometry | null>): PlacedWindow | undefined {
    const { center, normal, width, height, sourceFeatureIndex, geometryIndex, polygonIndex, ringIndex, edgeIndex } = properties ?? {};
    const [middle, out] = [numbersOf(center, 3), numbersOf(normal, 2)];
    const length = out && Math.hypot(out[0], out[1]);
    if (geometry?.type !== 'Point' || !numbersOf(geometry.coordinates, 2) || !middle || !length) return undefined;
    if (!(Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0)) return undefined;
    const named = [sourceFeatureIndex, geometryIndex, polygonIndex, ringIndex, edgeIndex].every(Number.isInteger);
    return {
        center: middle as PlacedWindow['center'],
        // The way the wall faces, turned a quarter turn to the left.
        along: [-out[1] / length, out[0] / length],
        width, height, building: String(sourceFeatureIndex),
        ...(named && { wall: { polygon: `${sourceFeatureIndex}:${geometryIndex}:${polygonIndex}`, ring: ringIndex, edge: edgeIndex } }),
    };
}

/** The windows of a table's rows, in their order, or the number of rows that are none (see {@link windowOf}). */
export function windowsOf(rows: ReadonlyArray<Feature<Geometry | null>>): PlacedWindow[] | number {
    const windows = rows.map(windowOf);
    const none = windows.filter((window) => window === undefined).length;
    return none > 0 ? none : windows as PlacedWindow[];
}

/**
 * A move of the plane that keeps every shape: it takes `from` to `to`, and turns and stretches what lies around it by
 * `turn`, a complex number.
 */
type Move = { from: PlanPoint; to: PlanPoint; turn: PlanPoint };

/** Where `move` takes a point. */
function moved({ from, to, turn: [a, b] }: Move, [x, y]: PlanPoint): PlanPoint {
    const [dx, dy] = [x - from[0], y - from[1]];
    return [to[0] + a * dx - b * dy, to[1] + b * dx + a * dy];
}

/**
 * The move that takes the points `from` nearest to the points `to`, by least squares. Points all at one place tell no turn
 * and no stretch, and take those of `otherwise`.
 */
function moveBetween(from: readonly PlanPoint[], to: readonly PlanPoint[], otherwise: PlanPoint): Move {
    const middle = (points: readonly PlanPoint[]): PlanPoint =>
        [0, 1].map((axis) => points.reduce((sum, point) => sum + (point[axis] - points[0][axis]) / points.length, points[0][axis])) as PlanPoint;
    const [here, there] = [middle(from), middle(to)];
    let [spread, along, across] = [0, 0, 0];
    from.forEach((point, at) => {
        const [dx, dy, ex, ey] = [point[0] - here[0], point[1] - here[1], to[at][0] - there[0], to[at][1] - there[1]];
        spread += dx * dx + dy * dy;
        along += dx * ex + dy * ey;
        across += dx * ey - dy * ex;
    });
    // Two windows of a building stand meters apart, so points within a millimeter are one place, rounded.
    return { from: here, to: there, turn: spread > 1e-6 ? [along / spread, across / spread] : otherwise };
}

/** How far apart, in the units of the windows' middles, two walls' ends may lie and still meet at a corner. */
const CORNER_GAP = 0.05;

/**
 * The outline of a polygon's walls, ring by ring, from the windows `at` on them, or `undefined` when the windows do not
 * fill every wall from corner to corner, as when a table holds only some of them. Along each wall, the first window's
 * outer edge and the last one's are its two corners. Read in the order of the edges, one of the two ends of each wall
 * goes around the whole ring, whichever way it turns.
 */
function outlineOf(windows: readonly PlacedWindow[], at: readonly number[]): PlanPoint[][] | undefined {
    const rings = new Map<number, Map<number, { first: number; last: number; start: PlanPoint; end: PlanPoint }>>();
    for (const index of at) {
        const { center: [x, y], along: [u, v], width, wall } = windows[index];
        const place = x * u + y * v;
        const start: PlanPoint = [x - u * width / 2, y - v * width / 2];
        const end: PlanPoint = [x + u * width / 2, y + v * width / 2];
        if (!rings.has(wall!.ring)) rings.set(wall!.ring, new Map());
        const edges = rings.get(wall!.ring)!;
        const edge = edges.get(wall!.edge);
        if (!edge) edges.set(wall!.edge, { first: place, last: place, start, end });
        else {
            if (place < edge.first) Object.assign(edge, { first: place, start });
            if (place > edge.last) Object.assign(edge, { last: place, end });
        }
    }
    if (!rings.has(0)) return undefined;
    const outline: PlanPoint[][] = [];
    for (const [, edges] of [...rings].sort(([a], [b]) => a - b)) {
        const walls = [...edges].sort(([a], [b]) => a - b).map(([, edge]) => edge);
        const meet = (a: PlanPoint, b: PlanPoint) => Math.hypot(a[0] - b[0], a[1] - b[1]) < CORNER_GAP;
        const next = (index: number) => walls[(index + 1) % walls.length];
        const closed = walls.length >= 3
            && (walls.every((wall, index) => meet(wall.end, next(index).start)) || walls.every((wall, index) => meet(wall.start, next(index).end)));
        if (!closed) return undefined;
        outline.push(walls.map((wall) => wall.start));
    }
    return outline;
}

/** The positions of `names` that hold each name, in their order; a position without a name is in none. */
function positionsByName(names: ReadonlyArray<string | undefined>): Map<string, number[]> {
    const positions = new Map<string, number[]>();
    names.forEach((name, at) => {
        if (name === undefined) return;
        const known = positions.get(name);
        if (known) known.push(at);
        else positions.set(name, [at]);
    });
    return positions;
}

/** The mesh of a layer of windows: what autk-map's `loadMesh` takes, and the windows under each roof, by their positions. */
export type WindowsMesh = { geometry: LayerGeometry[]; components: LayerComponent[]; roofs: number[][] };

/**
 * The mesh of `windows`, whose rows' points lie at `points` in the map's CRS, around `origin`. A row's `center`, `normal`
 * and `width` stay in the system the windows were placed in, which a loaded table's points leave: so each building's
 * windows are moved as one, by the turn and the stretch between their middles and their points. Heights are meters in
 * every system. Each window is four corners, bottom to top, facing out of its wall, and each roof lies on the highest
 * window under it.
 */
export function windowsMesh(windows: readonly PlacedWindow[], points: readonly PlanPoint[], origin: readonly number[]): WindowsMesh {
    const position: number[] = [];
    const indices: number[] = [];
    const components: LayerComponent[] = [];
    const middles = windows.map(({ center }): PlanPoint => [center[0], center[1]]);
    const { turn } = moveBetween(middles, points, [1, 0]);
    const moves = new Map<string, Move>();
    for (const [building, at] of positionsByName(windows.map((window) => window.building)))
        moves.set(building, moveBetween(at.map((index) => middles[index]), at.map((index) => points[index]), turn));
    const onMap = (building: string, point: PlanPoint): PlanPoint => {
        const [x, y] = moved(moves.get(building)!, point);
        return [x - origin[0], y - origin[1]];
    };

    windows.forEach(({ center: [x, y, z], along: [u, v], width, height, building }, row) => {
        const left = onMap(building, [x - u * width / 2, y - v * width / 2]);
        const right = onMap(building, [x + u * width / 2, y + v * width / 2]);
        const first = position.length / 3;
        for (const [corner, up] of [[left, -1], [right, -1], [right, 1], [left, 1]] as const) position.push(corner[0], corner[1], z + up * height / 2);
        indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
        components.push({ nPoints: 4, nTriangles: 2, featureIndex: row });
    });

    const roofs: number[][] = [];
    for (const at of positionsByName(windows.map((window) => window.wall?.polygon)).values()) {
        const outline = outlineOf(windows, at);
        if (!outline) continue;
        const { building } = windows[at[0]];
        const top = at.reduce((highest, index) => Math.max(highest, windows[index].center[2] + windows[index].height / 2), -Infinity);
        const rings = outline.map((ring) => ring.map((corner) => onMap(building, corner)));
        const [[flat]] = TriangulatorPolygons.buildMesh({
            type: 'FeatureCollection',
            features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: rings.map((ring) => [...ring, ring[0]]) } }],
        }, [0, 0]);
        const first = position.length / 3;
        const corner = (index: number): PlanPoint => [flat.position[index * 2], flat.position[index * 2 + 1]];
        for (let index = 0; index < flat.position.length / 2; index++) position.push(...corner(index), top);
        const triangles = flat.indices ?? new Uint32Array();
        for (let index = 0; index < triangles.length; index += 3) {
            const [a, b, c] = triangles.subarray(index, index + 3);
            const [[ax, ay], [bx, by], [cx, cy]] = [corner(a), corner(b), corner(c)];
            // Counterclockwise from above, so that the roof faces up and is lit as a building's.
            const up = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) >= 0;
            indices.push(first + a, first + (up ? b : c), first + (up ? c : b));
        }
        components.push({ nPoints: flat.position.length / 2, nTriangles: triangles.length / 3, featureIndex: windows.length + roofs.length });
        roofs.push(at);
    }
    return { geometry: [{ position: new Float32Array(position), indices: new Uint32Array(indices) }], components, roofs };
}

/**
 * The rows autk-map colors a layer of windows by, one for each component of its mesh: each window's value at the path
 * `path` of its row in `collection`, then a row without one for each roof. autk-map would read a `null` and an empty
 * text as the number 0, so a window that has no value has none here, and is drawn in the map's `invalidValueColor`, as
 * the roofs are. So it goes for a layer of marks, which has no roofs.
 */
export function windowValues(collection: FeatureCollection<Geometry | null>, path: string, roofs: number): FeatureCollection {
    const row = (value: unknown) => ({ type: 'Feature', geometry: null, properties: value === null || value === '' ? {} : setValueAtPath({}, path, value) });
    const features = [...collection.features.map((feature) => row(valueAtPath(feature.properties, path))), ...Array.from({ length: roofs }, () => row(null))];
    return { type: 'FeatureCollection', features } as unknown as FeatureCollection;
}

/** What the grammar uses of autk-map's layer of a mesh, or of buildings. */
type MeshLayer = {
    components: LayerComponent[];
    layerRenderInfo: LayerRenderInfo;
    skippedIds: number[];
    setSelection(ids: number[]): void;
    toggleHighlightedIds(ids: number[]): void;
    setHoveredIds(ids: number[]): void;
    setSkipped(ids: number[]): void;
    updateLayerRenderInfo(info: Partial<LayerRenderInfo>): void;
};

function meshLayer(map: AutkMap, layerId: string): MeshLayer {
    return map.layerManager.searchByLayerId(layerId) as unknown as MeshLayer;
}

/**
 * Loads the layer of windows `layerId` on `map`, from every row of the table `dataRef`, and gives how many roofs it drew, or
 * `undefined` when the table has no row. It refuses rows that are no windows, such as one without a point, and one whose
 * point autk-db cannot put in the CRS of its workspace, the map's. Like autk-map, it puts the origin of a map without one
 * at the middle of what it loads.
 *
 * The roofs belong to the layer's mesh, after the windows, since autk-map finds what a click meets in the layer that picks
 * alone: apart from it, a click on a roof would pick a window of the far wall. But no row is a roof's. So a click on a
 * roof is a click on no window, which clears the picks, as one beside the building does, the pointer lights none there,
 * and a roof is hidden once every window under it is.
 */
export async function loadWindows(map: AutkMap, db: AutkDb, layerId: string, dataRef: string, { collection, crs }: GivenRows): Promise<number | undefined> {
    const rows = collection.features as Array<Feature<Geometry | null>>;
    if (rows.length === 0) return undefined;
    const refuse = (message: string) => new Error(`Layer "${layerId}": ${message}`);
    const counted = (count: number) => count.toLocaleString('en-US');
    const windows = windowsOf(rows);
    if (typeof windows === 'number')
        throw refuse(`${counted(windows)} of the ${counted(rows.length)} rows of "${dataRef}" are no windows: each needs a point, and the center, normal, width and height a windows pass gives it.`);
    const own = db.getWorkspaceConfiguration().crs;
    const points = await movePoints(db, rows.map((row) => (row.geometry as Point).coordinates.slice(0, 2) as PlanPoint), crs, own);
    const lost = points.filter((point) => point === undefined).length;
    if (lost > 0) throw refuse(`${counted(lost)} of the ${counted(rows.length)} rows of "${dataRef}" have no point in ${own}, the CRS of the map's workspace.`);
    if (!map.layerManager.hasOrigin) {
        const ends = (axis: 0 | 1) => (points as PlanPoint[]).reduce(([low, high], point) => [Math.min(low, point[axis]), Math.max(high, point[axis])], [Infinity, -Infinity]);
        const [[west, east], [south, north]] = [ends(0), ends(1)];
        map.layerManager.initializeOrigin({ type: 'FeatureCollection', features: [], bbox: [west, south, east, north] });
    }
    const { geometry, components, roofs } = windowsMesh(windows, points as PlanPoint[], map.layerManager.origin);
    map.loadMesh(layerId, { type: 'buildings', geometry, components });
    keepRoofsApart(meshLayer(map, layerId), windows.length, roofs);
    return roofs.length;
}

/** Keeps the roofs of a layer of windows, its components from `count` on, out of what people pick, and hides each with its windows. */
function keepRoofsApart(layer: MeshLayer, count: number, roofs: WindowsMesh['roofs']): void {
    const { toggleHighlightedIds, setHoveredIds, setSkipped } = layer;
    layer.toggleHighlightedIds = (ids) => {
        if (ids.some((id) => id >= count)) layer.setSelection([]);
        else toggleHighlightedIds.call(layer, ids);
    };
    layer.setHoveredIds = (ids) => setHoveredIds.call(layer, ids.filter((id) => id < count));
    layer.setSkipped = (ids) => {
        const hidden = new Set(ids.filter((id) => id < count));
        roofs.forEach((windows, roof) => { if (windows.every((window) => hidden.has(window))) hidden.add(count + roof); });
        setSkipped.call(layer, [...hidden]);
    };
}

/** A value as `replaces` compares it: as text, or `undefined` for a row without one, which stands for no building. */
function asText(value: unknown): string | undefined {
    return value === undefined || value === null ? undefined : String(value);
}

/** The values, as text, that the rows of `collection` hold at the path `column`. */
export function valuesHeld(collection: FeatureCollection, column: string): Set<string> {
    const values = new Set(collection.features.map((row) => asText(valueAtPath(row.properties, column))));
    values.delete(undefined);
    return values as Set<string>;
}

/** What hides the buildings of a layer: `under`, the buildings that each layer of windows on it stands for, and `hide`, which hides them and those a filter or a host hides. */
type Hiding = { under: Map<MeshLayer, readonly number[]>; hide(): void };

/** The hiding of each buildings layer that windows stand on, which all its layers of windows share. */
const hidings = new WeakMap<MeshLayer, Hiding>();

/** The hiding of the buildings layer `layer`. From the first call on, `setSkipped` sets what a filter or a host hides there, apart from the buildings under windows. */
function hidingOn(layer: MeshLayer): Hiding {
    const known = hidings.get(layer);
    if (known) return known;
    const { setSkipped } = layer;
    let others = new Set(layer.skippedIds);
    const under: Hiding['under'] = new Map();
    const covered = () => [...under].flatMap(([windows, buildings]) => (windows.layerRenderInfo.isSkip ? [] : buildings));
    const hide = () => setSkipped.call(layer, [...new Set([...others, ...covered()])]);
    layer.setSkipped = (ids) => {
        const given = new Set(ids);
        // A list that holds every building only windows hide was read from the layer, by a caller that adds to what it hides.
        const theirs = covered().filter((id) => !others.has(id));
        if (theirs.every((id) => given.has(id))) theirs.forEach((id) => given.delete(id));
        others = given;
        hide();
    };
    const hiding = { under, hide };
    hidings.set(layer, hiding);
    return hiding;
}

/**
 * Hides on `buildingsId`, a buildings layer of `map` that draws the rows of `collection`, each building whose value at the
 * path `column` is one of `values`, those of the windows of the layer `windowsId`, which stand in its place, and gives how
 * many. They stay hidden whatever else is hidden and shown beside them, by a filter or a host, and are shown again while no
 * layer of windows that stands for them is, as when the map's menu hides it.
 */
export function replaceBuildings(map: AutkMap, buildingsId: string, collection: FeatureCollection, windowsId: string, column: string, values: ReadonlySet<string>): number {
    const [buildings, windows] = [meshLayer(map, buildingsId), meshLayer(map, windowsId)];
    const replaced = buildings.components.flatMap(({ featureIndex }, position) => {
        const value = asText(valueAtPath(collection.features[featureIndex]?.properties, column));
        return value !== undefined && values.has(value) ? [position] : [];
    });
    if (replaced.length === 0) return 0;
    const { under, hide } = hidingOn(buildings);
    const { updateLayerRenderInfo } = windows;
    under.set(windows, replaced);
    windows.updateLayerRenderInfo = (info) => {
        updateLayerRenderInfo.call(windows, info);
        if (info.isSkip !== undefined) hide();
    };
    hide();
    return replaced.length;
}
