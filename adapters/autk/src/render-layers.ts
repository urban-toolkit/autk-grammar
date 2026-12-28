import { valueAtPath } from '@urban-toolkit/autk-core';
import type { RenderLayer } from '@urban-toolkit/autk-compute';
import type { RenderAggregationSpec, RenderLayerSpec } from '@urban-toolkit/the-urban-grammar';
import type { Feature, FeatureCollection } from 'geojson';

/**
 * What a pass that counts by class hands autk-compute of its layers: each table cut into one layer for each class of its
 * rows, since autk-compute counts a layer's pixels under one name. Nothing here needs a page or a GPU, so the unit tests
 * run it in Node.
 */

/** A layer of a pass, with the rows of its table. */
export type PassLayer = { layer: Pick<RenderLayerSpec, 'id' | 'type' | 'classProperty' | 'objectIdProperty'>; dataRef: string; collection: FeatureCollection };

/** A layer as autk-compute draws it, with the name its pixels count under, which npm's 5.0.0 does not know and ignores. */
export type CountedLayer = RenderLayer & { countAs?: string };

/** `3 of the 120 rows of "views" have`, or `1 of the 120 rows of "views" has`: the start of a sentence about some rows. */
export function someRows(count: number, total: number, dataRef: string): string {
    return `${count.toLocaleString('en-US')} of the ${total.toLocaleString('en-US')} rows of "${dataRef}" ${count === 1 ? 'has' : 'have'}`;
}

/** The rows of a table by the text `name` gives each, in the order the texts first appear, and how many have none. */
export function rowsByName(features: readonly Feature[], name: (feature: Feature) => unknown): { rows: Map<string, Feature[]>; unnamed: number } {
    const rows = new Map<string, Feature[]>();
    let unnamed = 0;
    for (const feature of features) {
        const value = name(feature);
        if (value === undefined || value === null || value === '') {
            unnamed++;
            continue;
        }
        const same = rows.get(String(value));
        if (same) same.push(feature);
        else rows.set(String(value), [feature]);
    }
    return { rows, unnamed };
}

/**
 * A layer cut into one for each class of its rows, by the column its `classProperty` names, in the order the classes first
 * appear, or whole, under its `id`, without one. It throws when a row has no class.
 */
export function cutByClass({ layer: { id, type, classProperty }, dataRef, collection }: PassLayer): CountedLayer[] {
    if (classProperty === undefined) return [{ id, type, collection, countAs: id }];
    const { rows, unnamed } = rowsByName(collection.features, (feature) => valueAtPath(feature.properties, classProperty));
    if (unnamed > 0) throw new Error(`${someRows(unnamed, collection.features.length, dataRef)} no value in "${classProperty}".`);
    return [...rows].map(([countAs, features]) => ({ id, type, collection: { ...collection, features }, countAs }));
}

/** The most classes a pass counts: autk-compute keeps a pixel's class in one byte, and the background can be one more. */
const MOST_CLASSES = 254;

/** The name the pixels no layer covers count under, or `undefined` for a pass that does not count them. */
export function backgroundOf(aggregation: RenderAggregationSpec): string | undefined {
    return aggregation.type === 'classes' && aggregation.includeBackground ? aggregation.backgroundLayerType ?? 'background' : undefined;
}

/**
 * The classes `layers` count under, in the order they first appear, without the `background`. It throws when one of them
 * has the background's name, naming its layer, and when there are more than autk-compute can tell apart.
 */
export function classesOf(layers: readonly CountedLayer[], background?: string): string[] {
    const named = new Map<string, string>();
    for (const { id, type, countAs = type } of layers) if (!named.has(countAs)) named.set(countAs, id);
    if (background !== undefined && named.has(background))
        throw new Error(`"${background}" is a class of layer "${named.get(background)}" and the name of the background: rename one.`);
    if (named.size > MOST_CLASSES)
        throw new Error(`the layers hold ${named.size.toLocaleString('en-US')} classes, and a pass counts at most ${MOST_CLASSES}.`);
    return [...named.keys()];
}
