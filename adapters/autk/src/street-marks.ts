import type { MapLayerSpec, MarkSpec } from '@urban-toolkit/the-urban-grammar';
import type { LayerType } from '@urban-toolkit/autk-core';
import { shapeMarks } from '@urban-toolkit/autk-streets';
import type { Feature } from 'geojson';
import { unknownKeyRefusal } from './unknown-keys';

/**
 * A map layer with a `mark`: what a run refuses of it, and the marks that take the place of its table's rows, which
 * autk-streets shapes. Nothing here needs a page or a GPU, so the unit tests run it in Node.
 */

/** Whether a value is one that a key takes, which those are, in words that follow "must be", and the keys of one that is an object. */
type Takes = readonly [is: (given: unknown) => boolean, words: string, within?: (given: Record<string, unknown>) => Keys];
/** The keys of an object, and the one that it needs. */
type Keys = { takes: Readonly<Record<string, Takes>>; needs?: string };

const isObject = (given: unknown): given is Record<string, unknown> => typeof given === 'object' && given !== null && !Array.isArray(given);
const isName = (given: unknown) => typeof given === 'string' && given !== '';
const isPair = (given: unknown) => Array.isArray(given) && given.length === 2 && given.every(Number.isFinite);
const isListOf = (is: (given: unknown) => boolean) => (given: unknown) => Array.isArray(given) && given.length > 0 && given.every(is);

const oneOf = (...words: string[]): Takes => [(given) => words.includes(given as string), `one of ${words.join(', ')}`];
const meters: Takes = [Number.isFinite, 'a number of meters'];
const count: Takes = [(given) => Number.isInteger(given) && (given as number) > 0, 'a whole number above 0'];
const pair: Takes = [isPair, 'two numbers'];
const columns: Takes = [isListOf(isName), 'a list of columns'];

/** A column with a scale of its own. */
const scale = (more: Keys['takes']) => (): Keys => ({ takes: { column: [isName, 'the name of a column'], domain: pair, ...more }, needs: 'column' });
const size: Takes = [(given) => Number.isFinite(given) || isName(given) || isObject(given), 'a number of meters, a column or { column, domain, range }', scale({ range: pair })];

const CHARTS = ['ring', 'lines', 'dots'];
const RING: Keys = { takes: { type: oneOf(...CHARTS), columns, inner: meters, outer: meters, scale: oneOf('all', 'each') }, needs: 'columns' };
const SERIES: Keys = {
    takes: {
        type: oneOf(...CHARTS), series: [(given) => isObject(given) && Object.values(given).every(isListOf(isName)), 'a list of columns for the name of each series'],
        length: meters, height: meters, domain: pair, width: meters,
    },
    needs: 'series',
};

const MARK: Keys = {
    takes: {
        method: oneOf('line', 'rect', 'matrix'), orientation: oneOf('parallel', 'perpendicular', 'upright'), alignment: oneOf('left', 'center', 'right'),
        offset: meters, width: size, height: size,
        dash: [(given) => isName(given) || isObject(given), 'a column or { column, domain, patterns }', scale({ patterns: [isListOf(isPair), 'a list of pairs, a dash and its gap'] })],
        squiggle: [(given) => isName(given) || isObject(given), 'a column or { column, domain, lengths, reach }', scale({ lengths: [isListOf(Number.isFinite), 'a list of meters'], reach: meters })],
        cells: columns, rows: count, columns: count,
        chart: [(given) => isObject(given) && CHARTS.includes(given.type as string), `a chart whose type is one of ${CHARTS.join(', ')}`, ({ type }) => (type === 'ring' ? RING : SERIES)],
    },
};

/** Why `given` does not have the keys it takes, each with a value that it takes, or `undefined` when it does. */
function keysRefusal(where: string, given: Record<string, unknown>, { takes, needs }: Keys): string | undefined {
    const unknown = unknownKeyRefusal(where, given, Object.keys(takes));
    if (unknown) return unknown;
    for (const [key, [is, words, within]] of Object.entries(takes)) {
        const value = given[key];
        if (value === undefined ? key === needs : !is(value)) return `${where}.${key} must be ${words}, not ${JSON.stringify(value)}.`;
        const refused = within && isObject(value) ? keysRefusal(`${where}.${key}`, value, within(value)) : undefined;
        if (refused) return refused;
    }
    return undefined;
}

/** Why a run refuses the `mark` of a layer, by the layer's keys alone, or `undefined` when it takes it. */
export function markRefusal(layerRef: MapLayerSpec): string | undefined {
    const mark: unknown = layerRef.mark;
    if (mark === undefined) return undefined;
    if (!isObject(mark)) return `mark must say what the marks look like, as in { "method": "rect" }, not ${JSON.stringify(mark)}.`;
    const refused = keysRefusal('mark', mark, MARK);
    if (refused) return refused;
    const width = (['width', 'widthBy', 'widthScale'] as const).find((key) => layerRef[key] !== undefined);
    if (width) return `${width} is for the lines of a table, and the layer draws marks in their place: set mark.width instead.`;
    if (layerRef.layerType === 'windows') return 'layerType "windows" and mark each draw something in place of the table\'s rows: take one of them out.';
    if (mark.orientation === 'upright' && layerRef.isLens === true)
        return 'the lens cuts what lies flat, and an upright mark stands up: take isLens out of the layer, or give the mark another orientation.';
    return undefined;
}

const unmarked = (dataRef: string, why: string): string =>
    `marks are drawn along lines and at points, and "${dataRef}" ${why}: give the layer pieces of street, which a source of type "streets" makes, or their corners, which one of type "corners" does.`;

/** Why a map draws no marks of the table `dataRef`, which it would draw as `type`, or `undefined` when it does, or when the type is not known. */
export function markedTableRefusal(dataRef: string, type: LayerType | 'windows' | undefined): string | undefined {
    return type === undefined || ['polylines', 'roads', 'points'].includes(type) ? undefined : unmarked(dataRef, `is a ${type} table`);
}

/** The marks of a layer: the type autk-map draws them as, and for each the place of its row among those given. */
export type LayerMarks = { type: LayerType; features: Feature[]; rows: number[] };

/**
 * The marks of `features`, rows of the table `dataRef` with a corner each, in the CRS `crs`. Lines are drawn as roads, the one
 * type of which autk-map gives each line a width of its own, and upright marks as buildings, which it raises by `height`.
 */
export function marksOf(dataRef: string, mark: MarkSpec, features: Feature[], crs: string): LayerMarks {
    const kinds = [...new Set(features.map(({ geometry }) => geometry.type))];
    if (kinds.length > 1 || !['LineString', 'Point'].includes(kinds[0] ?? 'Point')) throw new Error(unmarked(dataRef, `has ${kinds.join(' and ')} rows`));
    const { features: marks, rows } = shapeMarks({ type: 'FeatureCollection', features }, mark, { crs });
    const type = mark.orientation === 'upright' ? 'buildings' : marks.some(({ geometry }) => geometry.type !== 'Polygon') ? 'roads' : 'polygons';
    return { type, features: marks, rows };
}
