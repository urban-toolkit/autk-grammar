import type { Feature, FeatureCollection, Geometry, Position } from 'geojson';

/**
 * What a run says of a layer that is too large: for the map that draws it, whose graphics card refuses the layer's buffers
 * without a word to the page, which ends as an empty map, or for autk-db, which says only that its transaction was
 * aborted. Nothing here needs autk-core, so `./data` can use it too.
 */

/** Whether `asked` says yes to a corner of `shape`, each asked in turn until one does. */
export function anyCorner(shape: Geometry | null | undefined, asked: (corner: Position) => boolean): boolean {
    if (shape?.type === 'GeometryCollection') return shape.geometries.some((member) => anyCorner(member, asked));
    const within = (held: unknown): boolean => Array.isArray(held) && (typeof held[0] === 'number' ? asked(held as Position) : held.some(within));
    return within(shape?.coordinates);
}

/** How many corners the shapes of `rows` have. */
export function cornersOf(rows: ReadonlyArray<Pick<Feature<Geometry | null>, 'geometry'>>): number {
    let corners = 0;
    for (const { geometry } of rows) anyCorner(geometry, () => { corners += 1; return false; });
    return corners;
}

const counted = (count: number): string => count.toLocaleString('en-US');

/** The most bytes a buffer of a graphics device holds when nobody asked for more, as autk-map does not: WebGPU's default. */
const BUFFER_BYTES = 256 * 2 ** 20;

/**
 * The bytes a corner takes in the largest buffer autk-map makes of its layer, by the type it draws it as. A corner of a line
 * is five vertices of 16 bytes, and one of a building up to six of 12, for its walls, roof and floor, with a little room.
 * A dome or a round roof takes more, so a layer of many can still be past the buffer. A point, or a corner of an area, is one
 * vertex of 12.
 */
const cornerBytes = (type: string): number => (['polylines', 'roads', 'buildings'].includes(type) ? 80 : 12);

/**
 * Why a map cannot draw `rows` as a layer of `type`, or `undefined` when it can: they have more corners than a buffer of
 * its graphics device, of `bufferBytes`, holds.
 */
export function pastTheMap(rows: ReadonlyArray<Pick<Feature<Geometry | null>, 'geometry'>>, type: string, bufferBytes = BUFFER_BYTES): string | undefined {
    const most = Math.floor(bufferBytes / cornerBytes(type));
    const corners = cornersOf(rows);
    return corners <= most ? undefined
        : `its rows have ${counted(corners)} corners, and a map draws at most ${counted(most)} in a layer of ${type}. Give it fewer rows, or draw them as several layers.`;
}

/** The most GeoJSON autk-db takes for one layer (`maximum_object_size` in its query), in MB of 2^20 bytes. */
const DATABASE_MB = 100;

/** `collection` as the text autk-db reads, in MB of 2^20 bytes: `Infinity` past the longest text JavaScript makes, and 0 for one it makes none of. */
function megabytesOf(collection: FeatureCollection): number {
    try {
        return new Blob([JSON.stringify(collection)]).size / 2 ** 20;
    } catch (error) {
        return error instanceof RangeError ? Infinity : 0;
    }
}

/**
 * Why autk-db could not load `collection`, when it is more GeoJSON than autk-db takes for a layer, else `undefined`. `why`
 * is why the run needs autk-db, in words that follow "since", when the run knows.
 */
export function pastTheDatabase(collection: FeatureCollection | undefined, why?: string): string | undefined {
    const size = collection ? megabytesOf(collection) : 0;
    if (size <= DATABASE_MB) return undefined;
    return `its ${counted(collection!.features.length)} rows are ${size === Infinity ? 'over 500' : counted(Math.ceil(size))} MB of GeoJSON, and autk-db takes ${DATABASE_MB} MB a layer. `
        + `${why ? `The run needs autk-db, since ${why}. ` : ''}Give it fewer rows, or fewer properties in each.`;
}
