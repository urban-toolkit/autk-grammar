import type { LensSpec, MapSpec } from '@urban-toolkit/the-urban-grammar';
import type { AutkDb } from '@urban-toolkit/autk-db';
import { extentOf } from './adapters/data';
import { movePoints, movedRows, pointMover } from './given-rows';
import type { GivenRows, PlanPoint } from './given-rows';
import { unknownKeyRefusal } from './unknown-keys';
import { tableKey } from './workspace';

/**
 * A map's lens: what a run refuses of it before it makes the map, which maps share one, where it starts, and the wires that
 * keep a shared one in one place. autk-map draws the lens, cuts the layers in it and takes the drags. Nothing here needs a
 * page, a GPU or autk-map, so the unit tests run it in Node.
 */

/** A rectangle in a CRS, `[minX, minY, maxX, maxY]`. */
export type Box = [minX: number, minY: number, maxX: number, maxY: number];

/** What an autk-map with a lens has, and the types of 5.0.0 do not name. */
export interface LensMap {
    readonly lens: Box | null;
    setLens(bounds: Box | null): void;
    events: { on(event: typeof LENS_MOVED, listener: LensListener): void; off(event: typeof LENS_MOVED, listener: LensListener): void };
}

/** autk-map's `MapEvent.LENS`: a drag of the lens, or a `setLens` that changed it. */
const LENS_MOVED = 'lens';
type LensListener = (event: { bounds: Box | null }) => void;

const shown = (value: unknown): string => (typeof value === 'number' ? String(value) : JSON.stringify(value) ?? String(value));

/** Whether `value` is `[west, south, east, north]` in degrees, with west less than east and south less than north. */
function isDegreeBox(value: unknown): value is Box {
    if (!Array.isArray(value) || value.length !== 4 || !value.every((edge) => typeof edge === 'number' && Number.isFinite(edge))) return false;
    const [west, south, east, north] = value as Box;
    return west < east && south < north && west >= -180 && east <= 180 && south >= -90 && north <= 90;
}

/**
 * Why a run refuses a map's `lens`, or `undefined` when it takes it, or when the map has none. A lens that names another map
 * is one of a whole specification, in which {@link placedLenses} puts that map's place, so one that still names it is refused.
 */
export function lensRefusal(lens: unknown): string | undefined {
    if (lens === undefined) return undefined;
    if (typeof lens === 'string') return `lens ${shown(lens)} names another map, and this map was given alone.`;
    if (typeof lens !== 'object' || lens === null || Array.isArray(lens))
        return `lens must say where it starts, { bbox } or { dataRef }, or name the map whose lens it is, not ${shown(lens)}.`;
    const unknown = unknownKeyRefusal('lens', lens, ['bbox', 'dataRef', 'isSkip']);
    if (unknown) return unknown;
    const { bbox, dataRef, isSkip }: { [K in keyof LensSpec]: unknown } = lens;
    if (bbox !== undefined && dataRef !== undefined) return 'lens starts at one place: set bbox or dataRef, not both.';
    if (bbox === undefined && dataRef === undefined) return 'lens needs a place to start: set bbox or dataRef.';
    if (bbox !== undefined && !isDegreeBox(bbox))
        return `lens.bbox must be [west, south, east, north] in degrees, with west less than east and south less than north, not ${shown(bbox)}.`;
    if (dataRef !== undefined && (typeof dataRef !== 'string' || dataRef === '')) return `lens.dataRef must name a table, not ${shown(dataRef)}.`;
    if (isSkip !== undefined && typeof isSkip !== 'boolean') return `lens.isSkip must be true or false, not ${shown(isSkip)}.`;
    return undefined;
}

/** Two maps of a specification that show one lens, by their places in its list: the one that names the other, and that one. */
export type SharedLens = readonly [map: number, owner: number];

/**
 * The maps of a specification, each with a place for its lens: one whose `lens` is the `id` of another map gets that map's,
 * which starts where that map's does, since the two read one workspace. `shared` lists the pairs, for {@link shareLenses}. It
 * throws for a name that is no other map's, and for a map without a lens of its own or of another workspace.
 */
export function placedLenses(maps: readonly MapSpec[]): { maps: MapSpec[]; shared: SharedLens[] } {
    const shared: SharedLens[] = [];
    const placed = maps.map((spec, index) => {
        const { lens: name } = spec;
        if (typeof name !== 'string') return spec;
        const refuse = (why: string) => new Error(`Map ${index}: lens ${shown(name)} ${why}`);
        const owner = maps.findIndex((other, at) => at !== index && other.id === name);
        if (owner < 0) throw refuse('is not the id of another map of this specification.');
        const { lens, workspace } = maps[owner];
        if (lens === undefined) throw refuse('names a map that has no lens.');
        if (typeof lens === 'string') throw refuse(`names a map whose lens is that of ${shown(lens)}: name that one.`);
        if (tableKey(workspace, '') !== tableKey(spec.workspace, '')) throw refuse('names a map of another workspace, and maps that share a lens read one.');
        shared.push([index, owner]);
        return { ...spec, lens };
    });
    return { maps: placed, shared };
}

/** How many parts each side of a box in degrees is split in, to find the box around it in a CRS where its sides bend. */
const PARTS_OF_A_SIDE = 8;

/**
 * The box around `bbox`, `[west, south, east, north]` in degrees, in the CRS of the workspace `db` works in, by autk-db's own
 * transform. It throws when a point of its outline has no place there.
 */
export async function boxInWorkspace(db: AutkDb, bbox: Box): Promise<Box> {
    const [west, south, east, north] = bbox;
    const { crs } = db.getWorkspaceConfiguration();
    const outline = Array.from({ length: PARTS_OF_A_SIDE + 1 }, (_, i) => i / PARTS_OF_A_SIDE).flatMap((along): PlanPoint[] => {
        const [x, y] = [west + (east - west) * along, south + (north - south) * along];
        return [[x, south], [x, north], [west, y], [east, y]];
    });
    const points = await movePoints(db, outline, 'EPSG:4326', crs);
    const placed = points.filter((point) => point !== undefined);
    if (placed.length < points.length) throw new Error(`lens.bbox ${shown(bbox)} does not lie whole in ${crs}, the CRS of the map's workspace.`);
    const [xs, ys] = [placed.map(([x]) => x), placed.map(([, y]) => y)];
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The box around the shapes of a table's rows, in the CRS of the workspace `db` works in, or `undefined` when none has one. */
export async function extentOfRows(db: AutkDb, { collection, crs }: GivenRows): Promise<Box | undefined> {
    const { crs: own } = db.getWorkspaceConfiguration();
    return extentOf(crs === own ? collection : { ...collection, features: await movedRows(collection.features, crs, own, pointMover(db)) });
}

/**
 * Keeps each lens that two maps share in one place: a change on either, by a drag or by a call, is made on the other.
 * autk-map says nothing of a lens set where it is, so a change goes once around the maps that share it, and ends. Returns
 * what takes each wire off. A run that made no maps has none.
 */
export function shareLenses(maps: ReadonlyArray<LensMap | undefined>, shared: readonly SharedLens[]): Array<() => void> {
    const wires = shared.flatMap(([map, owner]) => [[maps[owner], maps[map]], [maps[map], maps[owner]]]);
    return wires.flatMap(([moved, follower]) => {
        if (!moved || !follower) return [];
        const follow: LensListener = ({ bounds }) => follower.setLens(bounds);
        moved.events.on(LENS_MOVED, follow);
        return [() => moved.events.off(LENS_MOVED, follow)];
    });
}
