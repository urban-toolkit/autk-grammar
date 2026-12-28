import { valueAtPath } from '@urban-toolkit/autk-core';
import type { Feature } from 'geojson';
import { listOf } from './property-path';
import { unknownKeyRefusal } from './unknown-keys';

/**
 * The way each row of a table looks, by the columns a `direction` names: a compass bearing and a tilt, or a vector. North
 * is the y axis of the workspace, and up is z. Nothing here needs a page or a GPU, so the unit tests run it in Node.
 */

/** The columns a `direction` names, for a camera that stands at a row and for a render pass's viewpoints alike. */
export type DirectionColumns = { bearing?: string; pitch?: string; vector?: string };

/** A direction as a unit vector along east, north and up. */
export type Sight = [number, number, number];

/**
 * Why the `direction` of `where` is refused, or `undefined` when it names its columns: a key it does not take, `bearing`
 * beside `vector` or neither, and `pitch` without `bearing`. `keys` are those it takes beside the columns.
 */
export function directionRefusal(where: string, direction: unknown, keys: readonly string[] = []): string | undefined {
    const columns = ['bearing', 'pitch', 'vector'] as const;
    if (direction === null || typeof direction !== 'object' || Array.isArray(direction))
        return `${where} must name the columns of the way each row looks, not ${JSON.stringify(direction)}.`;
    const unknown = unknownKeyRefusal(where, direction, [...columns, ...keys]);
    if (unknown) return unknown;
    const named = direction as Record<string, unknown>;
    const wrong = columns.find((column) => named[column] !== undefined && (typeof named[column] !== 'string' || named[column] === ''));
    if (wrong) return `${where}.${wrong} must name a column, not ${JSON.stringify(named[wrong])}.`;
    if ((named.bearing === undefined) === (named.vector === undefined)) return `${where} takes bearing or vector, one of the two.`;
    if (named.pitch !== undefined && named.bearing === undefined) return `${where}.pitch goes with bearing: vector gives the whole direction.`;
    return undefined;
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** The three numbers of the direction a property holds, or `undefined` for anything else, no length among it. */
function vectorOf(value: unknown): number[] | undefined {
    const list = listOf(value);
    return list?.length === 3 && list.every(isNumber) && Math.hypot(...list) > 0 ? list : undefined;
}

/**
 * The way a row looks, or what its columns lack, as the end of a sentence about it, such as `no number in "bearing"`. The
 * heading runs clockwise from north, and the tilt up from the horizon.
 */
export function sightOf(row: Feature<Feature['geometry'] | null>, { bearing, pitch, vector }: DirectionColumns): Sight | string {
    if (vector !== undefined) {
        const given = vectorOf(valueAtPath(row.properties, vector));
        if (!given) return `no direction [x, y, z] in "${vector}"`;
        const length = Math.hypot(...given);
        return given.map((value) => value / length) as Sight;
    }
    const heading = valueAtPath(row.properties, bearing!);
    if (!isNumber(heading)) return `no number in "${bearing}"`;
    const tilt = pitch === undefined ? 0 : valueAtPath(row.properties, pitch);
    if (!isNumber(tilt)) return `no number in "${pitch}"`;
    if (Math.abs(tilt) > 90) return `no angle from -90 to 90 degrees in "${pitch}"`;
    const [turn, rise] = [heading * Math.PI / 180, tilt * Math.PI / 180];
    return [Math.sin(turn) * Math.cos(rise), Math.cos(turn) * Math.cos(rise), Math.sin(rise)];
}
