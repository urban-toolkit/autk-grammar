import type { FeatureCollection } from 'geojson';
import type { prepareRoute } from './route';
import type { CameraMotionStep, CameraSpec, CameraStand } from '@urban-toolkit/the-urban-grammar';
import type { AutkDb } from '@urban-toolkit/autk-db';
import type { AutkMap } from '@urban-toolkit/autk-map';
import { CameraMotion, valueAtPath } from '@urban-toolkit/autk-core';
import type { Camera } from '@urban-toolkit/autk-core';
import { movePoints } from './given-rows';
import type { GivenRows, PlanPoint } from './given-rows';
import { unknownKeyRefusal } from './unknown-keys';
import { directionRefusal, sightOf } from './view-directions';
import type { Sight } from './view-directions';
import { unitRefusal } from './workspace-unit';

/** AutkMap.setView's clipping planes, also used on tour frames so a zoom cannot clip the ground. */
export function resetZoomView(camera: Camera, up: number[], target: number[], eye: number[]): void {
    const distance = Math.hypot(eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]);
    camera.resetCamera(up, target, eye, Math.max(500000, distance * 2), Math.min(1, distance / 1000));
}

/**
 * The point each map's `camera.center` names, in the CRS of the map's workspace, as `resolveCameraCenter` put it there.
 * It is kept with the map, so `applyCamera` looks at it each time it turns the map, a host's later turns included.
 */
const centers = new WeakMap<AutkMap, { center: [number, number]; point: [number, number] }>();

/** Why a run refuses `camera.center`, or `undefined` when it is absent or `[longitude, latitude]` in degrees. */
export function centerRefusal(center: unknown): string | undefined {
    if (center === undefined) return undefined;
    const valid = Array.isArray(center) && center.length === 2
        && center.every((value) => typeof value === 'number' && Number.isFinite(value))
        && Math.abs(center[0]) <= 180 && Math.abs(center[1]) <= 90;
    return valid ? undefined
        : `camera.center must be [longitude, latitude] in degrees, the longitude from -180 to 180 and the latitude from -90 to 90, not ${JSON.stringify(center)}.`;
}

/**
 * Puts `center`, `[longitude, latitude]` in degrees, in the CRS of the workspace `db` works in, with autk-db's own
 * transform, as autk-db puts a source's coordinates there, and keeps it with `map`, so that `applyCamera(map, camera)`
 * looks at it. The map adapter calls it once a map's layers are loaded, with the map's workspace current; a host that
 * builds its own map from a spec's `map` entry calls it at the same point, after `enterWorkspace(db, map.workspace)`.
 * It refuses a center autk-db's transform gives no point for: an error, or a coordinate that is not a finite number.
 * PROJ gives Mercator a finite point even at a pole, about 242,000 km from the equator.
 */
export async function resolveCameraCenter(db: AutkDb, map: AutkMap, center: [number, number]): Promise<void> {
    const refused = centerRefusal(center);
    if (refused) throw new Error(refused);
    const [lon, lat] = center;
    const crs = db.getWorkspaceConfiguration().crs;
    const noPoint = `camera.center [${lon}, ${lat}] has no point in ${crs}, the CRS of the map's workspace`;
    let point: PlanPoint | undefined;
    try {
        [point] = await movePoints(db, [[lon, lat]], 'EPSG:4326', crs);
    } catch (error) {
        throw new Error(`${noPoint}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!point) throw new Error(`${noPoint}.`);
    centers.set(map, { center: [lon, lat], point });
}

/**
 * Where `center` lies in `map`'s world, the space its camera stands in: the point `resolveCameraCenter` kept for the
 * map, less the map's origin, since autk-map draws every layer relative to the middle of the first one it loaded. It
 * refuses a center no `resolveCameraCenter` call kept for the map.
 */
export function centerOnMap(map: AutkMap, center: [number, number]): [number, number] {
    const kept = centers.get(map);
    if (!kept || kept.center[0] !== center[0] || kept.center[1] !== center[1])
        throw new Error(`camera.center [${center.join(', ')}] has no point on this map yet: resolveCameraCenter(db, map, center) puts it in the CRS of the map's workspace, as the grammar does for the maps it draws.`);
    const [ox, oy] = map.layerManager.hasOrigin ? map.layerManager.origin : [0, 0];
    return [kept.point[0] - ox, kept.point[1] - oy];
}

/** A place a map is seen from: the eye, in the CRS of the map's workspace, and the way it looks. */
export type StandingView = { eye: [number, number, number]; sight: Sight };

/** The place each map's `camera.standAt` names, as {@link keepStand} kept it with the map, for `applyCamera` to stand at. */
const stands = new WeakMap<AutkMap, { stand: string; view: StandingView }>();

/** Why a run refuses a `camera` with `standAt`, or `undefined` when it takes it: another camera field beside it, or a place of another shape. */
export function standRefusal(camera: CameraSpec): string | undefined {
    const { standAt, ...others } = camera;
    if (Object.values(others).some((value) => value !== undefined))
        return 'camera.standAt defines the entire view and cannot be combined with other camera fields.';
    const where = 'camera.standAt';
    if (standAt === null || typeof standAt !== 'object' || Array.isArray(standAt)) return `${where} must be a place { dataRef, direction }, not ${shown(standAt)}.`;
    const unknown = unknownKeyRefusal(where, standAt, ['dataRef', 'key', 'picked', 'direction', 'fov']);
    if (unknown) return unknown;
    const { dataRef, key, picked, direction, fov }: { [K in keyof CameraStand]: unknown } = standAt;
    if (typeof dataRef !== 'string' || dataRef === '') return `${where}.dataRef must name the table of places, not ${shown(dataRef)}.`;
    if (key !== undefined && (typeof key !== 'string' || key === '')) return `${where}.key must name a column, not ${shown(key)}.`;
    const named = (value: unknown) => typeof value === 'string' || isNumber(value);
    if (picked !== undefined && !(Array.isArray(picked) ? picked.every(named) : named(picked)))
        return `${where}.picked must be the value of a row in key, or a list of them, not ${shown(picked)}.`;
    if (picked !== undefined && key === undefined) return `${where}.picked finds a row by its value in a column: name the column in key.`;
    if (fov !== undefined && !(isNumber(fov) && fov > 0 && fov < 180)) return `${where}.fov must be an angle above 0 and less than 180 degrees, not ${shown(fov)}.`;
    return directionRefusal(`${where}.direction`, direction);
}

/**
 * The place `stand` names among `rows`, the rows of its table as {@link givenRows} gives them: the row whose value in
 * `key` is the first `picked`, by text, else the first row. Its point goes to the CRS of the workspace `db` works in with
 * autk-db's own transform, and its third coordinate is the height of the eye, in every CRS. It refuses a value no row
 * has, a row without a point or a height, one whose columns give no direction, and a workspace that is not in meters (see
 * {@link unitRefusal}).
 */
export async function standingView(db: AutkDb, stand: CameraStand, { collection, crs }: GivenRows): Promise<StandingView> {
    const refuse = (message: string) => new Error(`camera.standAt: ${message}`);
    const { dataRef, key, direction } = stand;
    const [picked] = Array.isArray(stand.picked) ? stand.picked : [stand.picked];
    const row = picked === undefined ? collection.features[0]
        : collection.features.find((feature) => {
            const value = valueAtPath(feature.properties, key!);
            return value !== undefined && value !== null && String(value) === String(picked);
        });
    if (!row) throw refuse(picked === undefined ? `"${dataRef}" has no row to stand at.` : `"${dataRef}" has no row whose ${key} is ${JSON.stringify(String(picked))}.`);
    const name = picked === undefined ? 'the first row' : `row ${JSON.stringify(String(picked))}`;
    if (row.geometry?.type !== 'Point' || !row.geometry.coordinates.slice(0, 2).every(isNumber) || row.geometry.coordinates.length < 2)
        throw refuse(`${name} of "${dataRef}" has no point to stand at.`);
    const [x, y, z] = row.geometry.coordinates;
    if (!isNumber(z)) throw refuse(`the point of ${name} of "${dataRef}" has no height: its third coordinate is the eye's.`);
    const sight = sightOf(row, direction);
    if (typeof sight === 'string') throw refuse(`${name} of "${dataRef}" has ${sight}.`);
    const own = db.getWorkspaceConfiguration().crs;
    const [point] = await movePoints(db, [[x, y]], crs, own);
    if (!point) throw refuse(`the point of ${name} of "${dataRef}" has no place in ${own}, the CRS of the map's workspace.`);
    const unit = await unitRefusal(db, point);
    if (unit) throw refuse(unit);
    return { eye: [...point, z], sight };
}

/** Keeps the place `stand` names with `map`, so that `applyCamera` stands there each time it turns the map, a host's later turns included. */
export function keepStand(map: AutkMap, stand: CameraStand, view: StandingView): void {
    stands.set(map, { stand: JSON.stringify(stand), view });
}

/**
 * Finds the place `stand` names among the rows of its table, `rows`, whose coordinates are in the CRS `crs`, else in that of
 * the workspace `db` works in, and keeps it with `map`, so that `applyCamera(map, { standAt: stand })` stands there. The
 * map adapter does so for the maps it draws; a host that builds its own map from a spec's `map` entry calls this once the
 * map's layers are loaded, after `enterWorkspace(db, map.workspace)`, with the rows as the table's source gave them.
 */
export async function resolveCameraStand(db: AutkDb, map: AutkMap, stand: CameraStand, rows: FeatureCollection, crs?: string): Promise<void> {
    const refused = standRefusal({ standAt: stand });
    if (refused) throw new Error(refused);
    keepStand(map, stand, await standingView(db, stand, { collection: rows, crs: crs ?? db.getWorkspaceConfiguration().crs }));
}

/** How far ahead of the eye a standing camera looks at a point, in workspace units. Only the way there counts. */
const LOOK_AHEAD = 100;

/**
 * Puts the camera of `map` where {@link keepStand} kept the place `stand` names, looking its way, through a lens whose
 * angle over the map's height is `fov`. The view's up direction lies across the line of sight, as autk-map's pan and tilt
 * take it to. A look straight up or down has north at the top, as a render pass's frame has.
 */
export function standCamera(map: AutkMap, stand: CameraStand): void {
    const kept = stands.get(map);
    if (kept?.stand !== JSON.stringify(stand))
        throw new Error('camera.standAt has no place on this map yet: resolveCameraStand(db, map, standAt, rows) finds it among the rows of its table, as the grammar does for the maps it draws.');
    const { eye: [x, y, z], sight: [east, north, rise] } = kept.view;
    const [ox, oy] = map.layerManager.hasOrigin ? map.layerManager.origin : [0, 0];
    const eye = [x - ox, y - oy, z];
    const level = Math.hypot(east, north);
    const up = level < 1e-6 ? [0, 1, 0] : [-rise * east / level, -rise * north / level, level];
    const { camera } = map;
    camera.resetCamera(up, [east, north, rise].map((along, axis) => eye[axis] + LOOK_AHEAD * along), eye);
    // resetCamera sets autk-map's own lens, and a saved view takes another.
    if (stand.fov !== undefined) lenses.set(map, setLens(camera, stand.fov));
}

/** The lens each map got from the last place it stood at that gives one, as {@link setLens} gives it. */
const lenses = new WeakMap<AutkMap, number>();

/** Sets the lens of `camera` by the angle the map's height spans, in degrees, and gives that angle in radians. */
function setLens(camera: Camera, fov: number): number {
    const fovyRadians = fov * Math.PI / 180;
    camera.restoreState({ ...camera.saveState(), fovyRadians });
    return fovyRadians;
}

/**
 * Puts autk-map's own lens, of 45 degrees, back on a map that has one from a place it stood at, for a camera that stands at
 * none: a zoom, and the view that fits the layers, are measured through the lens the map has, and seen through autk-map's
 * own. A lens a host set itself stays.
 */
export function leaveStand(map: AutkMap): void {
    if (map.camera.getFovyRadians() === lenses.get(map)) setLens(map.camera, 45);
}

/**
 * The ground of a map's terrain as autk-map raises it from a raster band without its validation, as the map adapter
 * asks (autk-core's `heightfieldFromRaster`): the band's own heights on a grid of `width` by `height` points from the
 * raster's south-west corner, in the map's world, `cellSizeX` and `cellSizeY` apart, a height that is not a finite number
 * lying at 0. `lowest` is the lowest of them.
 */
type Ground = {
    values: ArrayLike<number>; width: number; height: number; originX: number; originY: number; cellSizeX: number; cellSizeY: number;
    lowest: number;
};

/** The ground of each map whose terrain the grammar raised, which its camera and its tours are measured from. */
const grounds = new WeakMap<AutkMap, Ground>();

/**
 * Keeps the ground of the terrain autk-map raised on `map` from the band `band` of `raster`, so that `applyCamera` and the
 * tours `playCameraMotion` plays on the map measure the camera from it. The map adapter calls it once autk-map's
 * `loadTerrain` took the raster.
 */
export function keepTerrainGround(map: AutkMap, raster: FeatureCollection, band: string): void {
    const props = raster.features?.[0]?.properties as Record<string, unknown> | null | undefined;
    const values = props?.[band];
    const bbox = raster.bbox;
    if (!bbox || !map.layerManager.hasOrigin || !(Array.isArray(values) || (ArrayBuffer.isView(values) && !(values instanceof DataView)))) return;
    const [ox, oy] = map.layerManager.origin;
    const [minX, minY, maxX, maxY] = [0, 1, 2, 3].map((i) => Number(bbox[i]));
    const [width, height] = [Number(props?.rasterResX), Number(props?.rasterResY)];
    const [cellSizeX, cellSizeY] = [(maxX - minX) / (width - 1), (maxY - minY) / (height - 1)];
    if (!(width >= 2 && height >= 2 && cellSizeX > 0 && cellSizeY > 0 && Number.isFinite(minX - ox) && Number.isFinite(minY - oy))) return;
    const heights = values as ArrayLike<number>;
    let lowest = Infinity;
    for (let i = 0; i < width * height; i++) {
        const value = Number(heights[i]);
        lowest = Math.min(lowest, Number.isFinite(value) ? value : 0);
    }
    grounds.set(map, { values: heights, width, height, originX: minX - ox, originY: minY - oy, cellSizeX, cellSizeY, lowest });
}

/**
 * The height of `ground` at `[x, y]` of its map's world, as autk-map's terrain draws it (`terrainHeight` in its
 * height-lookup.wgsl, whose twin on the CPU is `heightAt` in its height-source.ts): a raster's heights are one level of
 * them, read between the four points of the grid around it, the point held within the grid up to its last cell but one.
 */
function heightOn(ground: Ground, x: number, y: number): number {
    const { values, width, height } = ground;
    const at = (column: number, row: number) => {
        const value = Number(values[row * width + column]);
        return Number.isFinite(value) ? value : 0;
    };
    const within = (value: number, high: number) => Math.min(Math.max(value, 0), high);
    const u = within((x - ground.originX) / ground.cellSizeX, width - 2);
    const v = within((y - ground.originY) / ground.cellSizeY, height - 2);
    const [column, row] = [Math.floor(u), Math.floor(v)];
    const [s, t] = [u - column, v - row];
    const south = at(column, row) * (1 - s) + at(column + 1, row) * s;
    const north = at(column, row + 1) * (1 - s) + at(column + 1, row + 1) * s;
    return south * (1 - t) + north * t;
}

/**
 * The terrain autk-map streams from tiles on a map, read through the terrain render path autk-map keeps
 * (`_terrainRenderPath`), since autk-map 5.0.0 gives no public height: `sampleHeight` is its CPU twin of the terrain
 * shader, 0 where no tile has loaded yet, and `raycast` meets those heights along a ray.
 */
type TileGround = {
    sampleHeight(x: number, y: number): number;
    raycast(origin: readonly [number, number, number], direction: readonly [number, number, number], maxDistance: number): ArrayLike<number> | null;
};

/**
 * The terrain autk-map streams from tiles on `map`, or `undefined` on a map whose terrain does not stream from tiles,
 * as autk-map's public `getTerrainTileStats` tells, or whose autk-map keeps no terrain path with those heights: its
 * camera is measured as before.
 */
function tileGround(map: AutkMap): TileGround | undefined {
    if (!map.getTerrainTileStats?.()) return undefined;
    const path = (map as unknown as { _terrainRenderPath?: Partial<TileGround> | null })._terrainRenderPath;
    return typeof path?.sampleHeight === 'function' && typeof path.raycast === 'function' ? path as TileGround : undefined;
}

/**
 * The height of the ground at `[x, y]` of `map`'s world: the terrain's there, on a map whose terrain the grammar raised
 * from a raster or autk-map streams from tiles, else 0, the height autk-map draws a map's flat layers at. Tiles give 0
 * until the tiles there load (see `followTileGround`).
 */
export function groundHeight(map: AutkMap, x: number, y: number): number {
    const ground = grounds.get(map);
    if (ground) return heightOn(ground, x, y);
    const height = tileGround(map)?.sampleHeight(x, y);
    return typeof height === 'number' && Number.isFinite(height) ? height : 0;
}

/** The most points of the line of sight `groundAhead` reads before it halves the step where the line meets the ground. */
const SIGHT_STEPS = 1 << 16;

/**
 * How far from `eye` along `sight`, a unit vector, the line first meets `ground` ahead of the eye, or `undefined` when it
 * meets none, as from an eye under the ground that never comes out above it. It reads the line every half cell of the
 * ground, down to the ground's lowest height, under which the line meets no more ground, then halves the step between the
 * last point above the ground and the first one on or under it. An eye under the ground meets the ground where the line
 * comes back down to it.
 */
function groundAhead(ground: Ground, eye: number[], sight: number[]): number | undefined {
    if (!(sight[2] < 0)) return undefined;
    const reach = (eye[2] - ground.lowest) / -sight[2];
    if (!(reach > 0)) return undefined;
    const above = (t: number) => eye[2] + sight[2] * t > heightOn(ground, eye[0] + sight[0] * t, eye[1] + sight[1] * t);
    const across = Math.hypot(sight[0], sight[1]);
    const step = across > 0 ? (0.5 * Math.min(ground.cellSizeX, ground.cellSizeY)) / across : reach;
    const count = Math.min(Math.max(Math.ceil(reach / step), 1), SIGHT_STEPS);
    let lastAbove = above(0) ? 0 : undefined;
    for (let i = 1; i <= count; i++) {
        const t = (reach * i) / count;
        if (above(t)) {
            lastAbove = t;
            continue;
        }
        if (lastAbove === undefined) continue;
        let [low, high] = [lastAbove, t];
        for (let round = 0; round < 64 && high - low > 1e-9 * reach; round++) {
            const middle = (low + high) / 2;
            if (above(middle)) low = middle;
            else high = middle;
        }
        return (low + high) / 2;
    }
    return undefined;
}

/** The eye of the view matrix `m`, as autk-core's CameraMotion reads it. */
function eyeOf(m: ArrayLike<number>): [number, number, number] {
    return [
        -(m[0] * m[12] + m[1] * m[13] + m[2] * m[14]),
        -(m[4] * m[12] + m[5] * m[13] + m[6] * m[14]),
        -(m[8] * m[12] + m[9] * m[13] + m[10] * m[14]),
    ];
}

/**
 * The height of a point ahead of the eye for a step to turn the view around: where the line of sight of the view matrix
 * `m` first meets the ground ahead of the eye, else `lookAt`'s, the point the camera looks at. The eye and the line of
 * sight are read from the matrix as autk-core's CameraMotion reads them.
 */
function sightGround(ground: Ground, m: ArrayLike<number>, lookAt: ArrayLike<number>): number {
    const eye = eyeOf(m);
    const sight = [-m[2], -m[6], -m[10]];
    const t = groundAhead(ground, eye, sight);
    return t === undefined ? Number(lookAt[2]) : eye[2] + sight[2] * t;
}

/**
 * What gives the height a step of a tour on `map` turns the view around, as `sightGround` does, from the view matrix `m`
 * as the step starts and the point `lookAt` the camera looks at: on a terrain the grammar raised from a raster, from the
 * raster's heights; on one autk-map streams from tiles, from the heights of the tiles loaded then, an eye under them
 * meeting no ground ahead. `undefined` on a flat map.
 */
function sightGroundOf(map: AutkMap): ((m: ArrayLike<number>, lookAt: ArrayLike<number>) => number) | undefined {
    const ground = grounds.get(map);
    if (ground) return (m, lookAt) => sightGround(ground, m, lookAt);
    if (!tileGround(map)) return undefined;
    return (m, lookAt) => {
        // The terrain is read again as each step starts: tiles keep loading, and a map can lose its terrain.
        const tiles = tileGround(map);
        const eye = eyeOf(m);
        // autk-map's raycast gives an eye under the ground as the point the ray meets.
        const hit = tiles && eye[2] > tiles.sampleHeight(eye[0], eye[1])
            ? tiles.raycast(eye, [-m[2], -m[6], -m[10]], map.camera.getFar())
            : null;
        return hit && Number.isFinite(hit[2]) ? hit[2] : Number(lookAt[2]);
    };
}

/** The view matrix `m` of a world lowered by `lift`: what stands at height `lift` stands at 0 in it. */
function lowered(m: ArrayLike<number>, lift: number): Float32Array {
    const matrix = Float32Array.from(m);
    matrix[12] += lift * m[8];
    matrix[13] += lift * m[9];
    matrix[14] += lift * m[10];
    return matrix;
}

/** The tilt of a view from straight down and its bank, in degrees, as the steps of a tour change them. */
export type ViewAngles = { tilt: number; bank: number };

/** A camera tour playing on a map: `done` settles once its last step ends, or at once when the tour is stopped. */
export type CameraTour = { readonly done: Promise<void>; stop(): void; replay?(): CameraTour };

const STEP_TYPES: ReadonlyArray<CameraMotionStep['type']> = ['zoom', 'pitch', 'bearing', 'roll'];

/** How far an angle read from a camera's float32 matrix, in degrees, may lie from another and still be the same. */
const ANGLE_TOLERANCE = 1e-3;

const shown = (value: unknown): string => (typeof value === 'number' ? String(value) : JSON.stringify(value) ?? String(value));
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
/** An angle in degrees as a message shows it: to a thousandth, which a camera's float32 matrix holds. */
const rounded = (angle: number): string => String(Number(angle.toFixed(3)));
const degrees = (radians: number): number => (radians * 180) / Math.PI;
const dot = (a: number[], b: number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: number[], b: number[]): number[] => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: number[]): number[] => a.map((value) => value / Math.hypot(a[0], a[1], a[2]));

/** Whether an angle in degrees is a whole number of turns. */
function noTurn(angle: number): boolean {
    const rest = ((angle % 360) + 360) % 360;
    return rest < ANGLE_TOLERANCE || 360 - rest < ANGLE_TOLERANCE;
}

/**
 * Why a run refuses `camera.motion`, or `undefined` when it takes it, for a tour that starts from a view of the tilt and
 * bank `start` gives. Each step needs a known `type`, a number `amount` and `seconds` greater than 0, by which
 * autk-core divides, and only a `pitch` step takes a `pan`.
 *
 * The tilt the `pitch` steps add up to, from the start's, stays at least 0 and less than 90 degrees, as `camera.pitch`
 * does: at 90 the line of sight would meet the ground nowhere, and the next step would have no point to turn around. A
 * `roll` of a tilted view banks it, and a `pitch` step turns the view around its side, so a `pitch` step of a banked
 * view would also turn its heading: it is refused until rolls undo the bank. A `roll` of a view that looks straight down
 * turns its heading and leaves no bank.
 */
export function motionRefusal(motion: unknown, start: ViewAngles): string | undefined {
    if (motion === undefined) return undefined;
    if (!Array.isArray(motion)) return `camera.motion must be a list of steps, not ${shown(motion)}.`;
    let { tilt, bank } = start;
    for (let i = 0; i < motion.length; i++) {
        const step: unknown = motion[i];
        const at = `camera.motion[${i}]`;
        if (step === null || typeof step !== 'object' || Array.isArray(step))
            return `${at} must be a step { type, amount, seconds }, not ${shown(step)}.`;
        const { type, amount, seconds, pan } = step as Record<string, unknown>;
        if (!(STEP_TYPES as readonly unknown[]).includes(type))
            return `${at}: type must be zoom, pitch, bearing or roll, not ${shown(type)}.`;
        if (!isNumber(amount)) return `${at}: amount must be a number, not ${shown(amount)}.`;
        if (!isNumber(seconds) || seconds <= 0)
            return `${at}: seconds must be a number greater than 0, not ${shown(seconds)}.`;
        if (pan !== undefined && type !== 'pitch')
            return `${at}: pan moves the point a pitch step turns the view around, and a ${type} step takes none.`;
        if (pan !== undefined && !isNumber(pan)) return `${at}: pan must be a number of workspace units, not ${shown(pan)}.`;
        if (type === 'roll' && tilt > ANGLE_TOLERANCE) bank += amount;
        if (type !== 'pitch') continue;
        if (!noTurn(bank))
            return `${at}: the rolls before this pitch step bank the tilted view ${rounded(bank)} degrees, and a pitch step of a banked view would also turn its heading. Roll the view back before it, or roll after the last pitch step.`;
        tilt += amount;
        if (tilt < -ANGLE_TOLERANCE || tilt >= 90)
            return `${at}: this pitch step would tilt the view ${rounded(tilt)} degrees from straight down. The camera's pitch and the tour's pitch steps add up to a tilt that stays at least 0 and less than 90 degrees, as camera.pitch does: at 90 the line of sight would meet the ground nowhere.`;
    }
    return undefined;
}

/**
 * The tilt and bank of `camera`'s view, the start of a tour played on it, read from its view matrix as autk-core's
 * CameraMotion reads it; or why no tour starts from it: a line of sight at or above the horizon meets no ground ahead,
 * so a step would have no point to turn the view around.
 */
export function viewAngles(camera: Pick<Camera, 'update' | 'getModelViewMatrix'>): ViewAngles | string {
    camera.update();
    const m = camera.getModelViewMatrix();
    const side = [m[0], m[4], m[8]];
    const sight = [-m[2], -m[6], -m[10]];
    if (!(sight[2] < 0)) return 'the view looks at or above the horizon, so a tour would have no point of the ground to turn it around.';
    const tilt = degrees(Math.acos(Math.min(1, -sight[2])));
    // Unbanked, the view's side is level: across the line of sight and the vertical.
    const level = cross(sight, [0, 0, 1]);
    if (tilt <= ANGLE_TOLERANCE || Math.hypot(level[0], level[1], level[2]) === 0) return { tilt, bank: 0 };
    const flat = unit(level);
    return { tilt, bank: degrees(Math.atan2(dot(sight, cross(flat, side)), dot(flat, side))) };
}

/** The tour each map plays or last played: a map plays one at a time. */
const tours = new WeakMap<AutkMap, CameraTour>();

/** Frame the route before the first draw. Replay reuses the projected path and original overview. */
export function playRoute(map: AutkMap, { place, duration }: ReturnType<typeof prepareRoute>): CameraTour {
    function play(): CameraTour {
        tours.get(map)?.stop();
        let frame: number;
        let start: number | undefined;
        let settled = false;
        let finish!: () => void;
        const done = new Promise<void>(resolve => { finish = resolve; });
        const unlisten = onUserInput((map as { canvas?: HTMLCanvasElement }).canvas, stop);
        function stop() {
            if (settled) return;
            settled = true;
            cancelAnimationFrame(frame);
            unlisten();
            finish();
        }
        function advance(time: number) {
            if (settled) return;
            start ??= time;
            const elapsed = (time - start) / 1000;
            place(elapsed);
            map.requestRender();
            if (elapsed >= duration) stop();
            else frame = requestAnimationFrame(advance);
        }
        place(0);
        frame = requestAnimationFrame(advance);
        const tour = { done, stop, replay: () => {
            if (!tours.has(map)) throw new Error('Cannot replay a route after the map was destroyed.');
            return play();
        } };
        tours.set(map, tour);
        return tour;
    }
    return play();
}

/** Release the tour and invalidate replay handles when a map is destroyed, and stop following its ground. */
export function releaseTour(map: AutkMap): void {
    followers.get(map)?.();
    tours.get(map)?.stop();
    tours.delete(map);
}

/** The tour `map` plays, or last played, if any. */
export function tourOf(map: AutkMap): CameraTour | undefined {
    return tours.get(map);
}

/**
 * Calls `stop` when the user drags, scrolls or presses a key on `canvas`, and returns what stops listening. autk-map
 * hears a drag on the page, before the canvas, and stops the pointer event there, so the drag is heard on the page too.
 */
function onUserInput(canvas: HTMLCanvasElement | undefined, stop: () => void): () => void {
    if (!canvas || typeof document === 'undefined') return () => {};
    const heard = (event: Event) => {
        if (event.target === canvas) stop();
    };
    const onPage = { capture: true };
    document.addEventListener('pointerdown', heard, onPage);
    document.addEventListener('wheel', heard, onPage);
    canvas.addEventListener('keyup', heard);
    return () => {
        document.removeEventListener('pointerdown', heard, onPage);
        document.removeEventListener('wheel', heard, onPage);
        canvas.removeEventListener('keyup', heard);
    };
}

/** Queues `step` on autk-core's CameraMotion, whose amounts and pans have signs of their own. */
function queueStep(motion: CameraMotion, step: CameraMotionStep): void {
    switch (step.type) {
        case 'zoom':
            // A zoom level halves the eye's distance: autk-core's zoomIn divides the distance by its factor, and its
            // zoomOut multiplies it.
            if (step.amount >= 0) motion.zoomIn(2 ** step.amount, step.seconds);
            else motion.zoomOut(2 ** -step.amount, step.seconds);
            break;
        case 'pitch':
            // autk-core tilts away from straight down for a negative angle, and moves the point it turns the view around
            // toward the bottom of the view for a positive pan.
            motion.pitch(-step.amount, step.seconds, -(step.pan ?? 0));
            break;
        case 'bearing':
            // autk-core's yaw turns the heading counterclockwise for a positive angle.
            motion.yaw(-step.amount, step.seconds);
            break;
        case 'roll':
            motion.roll(step.amount, step.seconds);
            break;
    }
}

/**
 * Plays `motion`, a camera tour, on `map` through autk-core's `CameraMotion`, from the view its camera has now, and
 * returns the tour without waiting for it. Each step takes its own `seconds`, easing in and out, and sets the camera at
 * every animation frame, so the map draws each one. The tour stops when the user drags, scrolls or presses a key on the
 * map, which hands the camera to the map's own pan, tilt and zoom, and when another tour is played on the map. A stopped
 * tour lets go of the map at once and asks for no more frames. It refuses a tour `motionRefusal` refuses from the map's
 * view. On a map whose terrain the grammar raised, or autk-map streams from tiles, each step turns the view around the
 * ground its line of sight meets ahead of the eye as the step starts, or, when it meets none, as with the eye under the
 * ground, around the point the camera looks at. On tiles, a tour that plays as the tiles under the view it started from
 * load plays again from that view, raised to their ground, and its `done` waits for that play (see `followTileGround`).
 *
 * The map adapter calls it once a map is drawn, when its `camera` has a `motion`. A host that frames a map itself and
 * then turns it with `applyCamera` calls it after that turn, so the tour starts from the host's view.
 */
export function playCameraMotion(map: AutkMap, motion: CameraMotionStep[]): CameraTour {
    const angles = viewAngles(map.camera);
    if (typeof angles === 'string') throw new Error(`camera.motion: ${angles}`);
    const refused = motionRefusal(motion, angles);
    if (refused) throw new Error(refused);

    tours.get(map)?.stop();
    const { camera } = map;
    const start: StartView = { up: [...camera.getUp()], lookAt: [...camera.getLookAt()], eye: [...camera.getEye()] };
    let settle = (): void => {};
    let fail: (error: unknown) => void = () => {};
    const done = new Promise<void>((resolve, reject) => {
        settle = resolve;
        fail = reject;
    });
    let ended = false;
    let letGo = (): void => {};
    let unlisten = (): void => {};
    // A tour ends once its steps end, or fail, or once it is stopped: it lets go of the camera, and of the map, at once.
    const end = (error?: unknown): void => {
        if (ended) return;
        ended = true;
        letGo();
        unlisten();
        if (playing.get(map)?.tour === tour) playing.delete(map);
        if (error === undefined) settle();
        else fail(error);
    };
    const tour: CameraTour = { done, stop: () => end() };
    letGo = playSteps(map, motion, end);
    unlisten = onUserInput((map as { canvas?: HTMLCanvasElement }).canvas, () => end());
    playing.set(map, {
        tour,
        start,
        replay: (lift) => {
            if (ended) return;
            letGo();
            start.lookAt[2] += lift;
            start.eye[2] += lift;
            resetZoomView(camera, start.up, start.lookAt, start.eye);
            letGo = playSteps(map, motion, end);
        },
    });
    tours.set(map, tour);
    return tour;
}

/** The view a tour starts from: its up direction, the point it looks at and its eye. */
type StartView = { up: number[]; lookAt: number[]; eye: number[] };

/**
 * The tour each map plays, while it plays, with the view it started from and what plays its steps again from that view
 * raised by `lift`, on the same tour.
 */
const playing = new WeakMap<AutkMap, { tour: CameraTour; start: StartView; replay(lift: number): void }>();

/**
 * Plays the steps of `motion` once on `map`'s camera, from the view it has now, and calls `ended` once the last step
 * ends, with the error when a step fails. It returns what lets the camera go without calling `ended`: the step playing
 * ends at its next frame, and asks for no more.
 */
function playSteps(map: AutkMap, motion: CameraMotionStep[], ended: (error?: unknown) => void): () => void {
    // CameraMotion turns the view around the point where its line of sight meets z = 0, which on a terrain lies under the
    // ground. So as each step starts, it reads the view of a world lowered by the height of the point `sightGroundOf`
    // gives (`lift`), and the views it sets are raised back by as much: the step turns the view around that point, ahead
    // of the eye.
    let ground = sightGroundOf(map);
    let lift = 0;
    // CameraMotion cannot be stopped, so it turns a stand-in of the map's camera, which reaches the camera only while the
    // steps play (`view`): steps let go reach neither the camera nor the map from then on.
    let view: Camera | undefined = map.camera;
    const steps = new CameraMotion();
    for (const step of motion) queueStep(steps, step);
    // autk-core's CameraMotion asks for another frame at each frame of a step while the step's progress, its time so
    // far over its `durationMs`, which it reads at each frame, is below 1. Steps let go give each step a `durationMs` of
    // NaN, so the frame the playing step already asked for ends it, and the next step, which finds no camera as it starts,
    // ends the play: steps let go ask for no more frames.
    const queued = (steps as unknown as { steps?: unknown }).steps;
    const letGo = (): void => {
        view = undefined;
        ground = undefined;
        if (Array.isArray(queued)) {
            for (const step of queued) {
                if (step !== null && typeof step === 'object') (step as { durationMs?: number }).durationMs = NaN;
            }
        }
    };
    const standIn = new Proxy({} as Camera, {
        get(_, key) {
            const camera = view;
            if (!camera) {
                if (key === 'getModelViewMatrix') return () => { throw new Error('The camera tour was stopped.'); };
                return () => {};
            }
            const terrain = ground;
            if (terrain && key === 'getModelViewMatrix') {
                return () => {
                    const matrix = camera.getModelViewMatrix();
                    lift = terrain(matrix, camera.getLookAt());
                    return lowered(matrix, lift);
                };
            }
            if (key === 'resetCamera') {
                return (up: number[], lookAt: number[], eye: number[]) => {
                    // CameraMotion aims just one unit ahead during a roll. At distant zooms rounding that
                    // point to float32 shifts the view by meters. Extend the same ray to the step's ground.
                    const [x, y, z] = eye;
                    let [tx, ty, tz] = lookAt;
                    if (tz !== 0 && z > 0 && z > tz && camera.getProjection() === 'perspective') {
                        const t = z / (z - tz);
                        tx = x + (tx - x) * t;
                        ty = y + (ty - y) * t;
                        tz = 0;
                    }
                    resetZoomView(camera, up, [tx, ty, tz + lift], [x, y, z + lift]);
                };
            }
            const value: unknown = Reflect.get(camera, key);
            return typeof value === 'function' ? value.bind(camera) : value;
        },
    });
    // Steps that ended let go of the camera too. Steps let go end, or fail as their next step finds no camera, unheard.
    const end = (error?: unknown): void => {
        if (!view) return;
        letGo();
        ended(error);
    };
    steps.play(standIn).then(() => end(), end);
    return letGo;
}

/** The most milliseconds `followTileGround` follows the ground for, should the tiles never stop loading. */
const FOLLOW_MS = 60_000;

/** The frames in a row the tiles stay loaded and the ground stays, after which `followTileGround` stops. */
const STILL_FRAMES = 5;

/** What stops each map's camera following the ground of its tiles (see `followTileGround`). */
const followers = new WeakMap<AutkMap, () => void>();

/** Moves `camera`'s eye and the point it looks at up by `lift`, its direction and distance kept. */
function raise(camera: Camera, lift: number): void {
    const [eye, lookAt] = [camera.getEye(), camera.getLookAt()];
    resetZoomView(camera, [...camera.getUp()], [lookAt[0], lookAt[1], lookAt[2] + lift], [eye[0], eye[1], eye[2] + lift]);
}

/**
 * Keeps the camera of `map`, whose terrain autk-map streams from tiles, measured from the ground as the tiles load. They
 * load after the camera is set, and the ground they raise, kilometers above z = 0 in a high city, can rise over the eye.
 * At each frame it reads the ground under the point the camera looks at. Once that differs from the point's height, it
 * moves the camera up or down by as much, as `applyCamera` would have set it from that ground; while a tour plays, it
 * plays the tour again from the view the tour started from, so moved, and the tour's `done` settles once that play ends.
 * It stops when the user drags, scrolls or presses a key on the map, when it is called again for the map, as
 * `applyCamera` does, when the map is destroyed or loses its terrain, once the tiles have stopped loading and the ground
 * has stayed for a few frames, and after a minute at most. It leaves a map whose terrain does not stream from tiles.
 */
export function followTileGround(map: AutkMap): void {
    followers.get(map)?.();
    if (!tileGround(map) || typeof requestAnimationFrame !== 'function') return;
    const started = performance.now();
    let stopped = false;
    let still = 0;
    let unlisten = (): void => {};
    const stop = (): void => {
        stopped = true;
        unlisten();
        if (followers.get(map) === stop) followers.delete(map);
    };
    const follow = (): void => {
        if (stopped) return;
        const stats = map.getTerrainTileStats?.();
        const tiles = tileGround(map);
        if (!stats || !tiles || performance.now() - started > FOLLOW_MS) return stop();
        const tour = playing.get(map);
        const [x, y, z] = tour ? tour.start.lookAt : map.camera.getLookAt();
        const eye = tour ? tour.start.eye : map.camera.getEye();
        const lift = tiles.sampleHeight(x, y) - z;
        // A change under a thousandth of the eye's distance moves the view by too little to replay a tour for.
        if (Number.isFinite(lift) && Math.abs(lift) > Math.max(1e-3 * Math.hypot(eye[0] - x, eye[1] - y, eye[2] - z), 1e-2)) {
            still = 0;
            if (tour) tour.replay(lift);
            else raise(map.camera, lift);
        } else if (stats.wantedTiles > 0 && stats.idle) {
            if (++still >= STILL_FRAMES) return stop();
        } else {
            still = 0;
        }
        requestAnimationFrame(follow);
    };
    unlisten = onUserInput((map as { canvas?: HTMLCanvasElement }).canvas, stop);
    followers.set(map, stop);
    requestAnimationFrame(follow);
}
