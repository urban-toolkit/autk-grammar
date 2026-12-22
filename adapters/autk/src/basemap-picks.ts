import type { BasemapSpec } from '@urban-toolkit/the-urban-grammar';

/**
 * What a run refuses of selecting the tiles of a map's basemap, before the map is made. Nothing here needs a page, a GPU
 * or autk-map, so the unit tests run it in Node.
 */

/** The finest zoom whose tiles autk-map selects. */
const MAX_PICK_ZOOM = 26;

/** The finest zoom of a source that names no `maxZoom`, as autk-map takes it. */
const DEFAULT_MAX_ZOOM = 19;

/** The most tiles autk-map holds selected. Handed more, it warns in the console and changes nothing. */
const MAX_SELECTED_TILES = 1_048_576;

/** What the refusals read of the map a basemap is on. */
export interface BasemapMap {
    /** Whether the map has terrain. */
    terrain: boolean;
    /** The id of the last layer of the map that sets `isPick`. */
    pickingLayer?: string;
    /** The `maxZoom` of the basemap's source, which only `pickedComps` needs. */
    maxZoom?: number;
}

/**
 * Why a run refuses what a basemap says of selecting its tiles, or `undefined` when it takes it: `isPick` on a map with
 * terrain, where autk-map selects no tiles, a `pickZoom` it does not take, or `pickedComps` it cannot select.
 */
export function basemapPickRefusal(basemap: BasemapSpec, map: BasemapMap): string | undefined {
    if (basemap.isPick === true && map.terrain)
        return 'Tiles cannot be selected on a map with terrain. Take out terrain, or isPick from the basemap.';
    if (basemap.pickZoom !== undefined && !isPickZoom(basemap.pickZoom))
        return `the basemap's pickZoom must be a whole number from 0 to ${MAX_PICK_ZOOM}, not ${shown(basemap.pickZoom)}.`;
    return basemap.pickedComps === undefined ? undefined : pickedCompsRefusal(basemap, map);
}

/**
 * Why a run refuses a basemap's `pickedComps`: only the layer of a map that picks takes picks, so the basemap sets
 * `isPick` and no layer of the map does, and each entry is the number of a tile of the zoom people select.
 */
function pickedCompsRefusal(basemap: BasemapSpec, { pickingLayer, maxZoom = DEFAULT_MAX_ZOOM }: BasemapMap): string | undefined {
    const pickedComps: unknown = basemap.pickedComps;
    if (basemap.isPick !== true)
        return "the basemap's pickedComps draws tiles as selected, and only the layer that picks takes picks: set isPick: true on the basemap.";
    if (pickingLayer !== undefined)
        return `the basemap's pickedComps draws tiles as selected, but layer "${pickingLayer}" sets isPick too, and takes the picks from the basemap: autk-map lets one layer of a map pick.`;

    const numbers = "the basemap's pickedComps must list the numbers of tiles, whole numbers from 0";
    if (!Array.isArray(pickedComps)) return `${numbers}, not ${shown(pickedComps)}.`;
    if (pickedComps.length > MAX_SELECTED_TILES)
        return `the basemap's pickedComps lists ${pickedComps.length} tiles, and autk-map selects at most ${MAX_SELECTED_TILES}.`;
    const wrong = pickedComps.findIndex((tile) => !Number.isInteger(tile) || tile < 0);
    if (wrong >= 0) return `${numbers}, not ${shown(pickedComps[wrong])}.`;

    const zoom = basemap.pickZoom ?? Math.min(maxZoom, MAX_PICK_ZOOM);
    // autk-map refuses a source whose maxZoom is not a zoom as it loads the tiles, and says why.
    if (!isPickZoom(zoom)) return undefined;
    const outside: number | undefined = pickedComps.find((tile) => tile >= 4 ** zoom);
    if (outside === undefined) return undefined;
    const which = basemap.pickZoom === undefined ? "its source's finest, used without a pickZoom" : 'its pickZoom';
    return `the basemap's pickedComps names tile ${outside}, but the tiles of zoom ${zoom}, ${which}, are numbered from 0 to ${4 ** zoom - 1}.`;
}

/** Whether autk-map selects tiles of `zoom`. */
function isPickZoom(zoom: unknown): boolean {
    return Number.isInteger(zoom) && (zoom as number) >= 0 && (zoom as number) <= MAX_PICK_ZOOM;
}

/** A refused value as a message shows it. JSON writes NaN and the infinities as null, so a number is shown as it prints. */
function shown(value: unknown): string {
    return typeof value === 'number' ? String(value) : JSON.stringify(value);
}
