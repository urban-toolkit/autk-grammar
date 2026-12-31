import type { RenderLayerSpec } from '@urban-toolkit/the-urban-grammar';
import type { Feature, FeatureCollection, Geometry } from 'geojson';
import { PART_TAG_GROUPS, partProperties } from './building-parts';
import { rowsByName } from './render-layers';

/**
 * The rows of one object joined, for a pass that counts by object: a building can lie in a table as several rows of one
 * id, its pieces, and autk-compute refuses the second row of an id. Nothing here needs a page or a GPU, so the unit tests
 * run it in Node.
 */

/** The tags that raise a part of a building, and those that lift its base, in the order autk-core looks for them. */
const [HEIGHT_TAGS, BASE_TAGS] = PART_TAG_GROUPS;

/** The tags autk-core shapes a part's roof by (`extractRoofInfo` in autk-core/src/triangulator-roofs.ts). */
const ROOF_TAGS = ['roof:shape', 'roof:height', 'roof:angle', 'roof:direction'];

/** The tags among `keys` that a piece has a value of. */
function tagsAmong(properties: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
    return Object.fromEntries(keys.filter((key) => properties[key] !== undefined && properties[key] !== null).map((key) => [key, properties[key]]));
}

/**
 * The height tags or the base tags of a piece, `keys`, for autk-core to raise it as it raises the piece apart: by the first
 * tag that is there, whether it holds a number or not (`computeBuildingHeights` in its triangulator-buildings.ts). It reads
 * a number at the start of a text too, such as `12 m`, and takes a tag without one, such as an empty `height`, for 0,
 * whatever `building:levels` says. That 0 is written out here.
 */
function levelTags(properties: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
    const first = keys.find((key) => key in properties);
    const isNumber = first === undefined || Number.isFinite(Number.parseFloat(String(properties[first])));
    return { ...tagsAmong(properties, keys), ...(isNumber ? {} : { [keys[0]]: 0 }) };
}

/** The shapes of a row, those of a collection inside another too, each with the properties autk-core raises it by. */
function piecesOf({ geometry, properties }: Feature<Geometry | null>): Array<{ geometry: Geometry; properties: Record<string, unknown> }> {
    const { parts, ...shared } = (properties ?? {}) as Record<string, unknown>;
    const flat = (shape: Geometry | null): Geometry[] => (!shape ? [] : shape.type === 'GeometryCollection' ? shape.geometries.flatMap(flat) : [shape]);
    if (geometry?.type !== 'GeometryCollection') return flat(geometry).map((shape) => ({ geometry: shape, properties: shared }));
    const partAt = new Map((Array.isArray(parts) ? parts : []).map((part: Record<string, unknown>) => [part?.geometryIndex, part]));
    return geometry.geometries.flatMap((member, index) => {
        const part = partAt.get(index);
        return flat(member).map((shape) => ({ geometry: shape, properties: part ? partProperties(shared, part) : shared }));
    });
}

/**
 * The rows of one building as one, in autk-core's building model: a GeometryCollection of their shapes, and in
 * `properties.parts` each one's own height, base and roof, by its place there. The columns are the first row's, but for
 * these, which are the parts' alone. autk-core raises each part as it raises the row apart, so a count by building sees what
 * a count by class and a map do. A part without a height has 0, which raises nothing.
 */
function joinBuilding(rows: readonly Feature[]): Feature {
    const pieces = rows.flatMap(piecesOf);
    const properties = { ...rows[0].properties } as Record<string, unknown>;
    for (const key of [...HEIGHT_TAGS, ...BASE_TAGS, ...ROOF_TAGS]) delete properties[key];
    properties.parts = pieces.map((piece, geometryIndex) => {
        const heights = levelTags(piece.properties, HEIGHT_TAGS);
        return {
            geometryIndex, ...(Object.keys(heights).length > 0 ? heights : { height: 0 }),
            ...levelTags(piece.properties, BASE_TAGS), ...tagsAmong(piece.properties, ROOF_TAGS),
        };
    });
    return { ...rows[0], geometry: { type: 'GeometryCollection', geometries: pieces.map((piece) => piece.geometry) }, properties };
}

/** The rows of one object as one: a building in autk-core's model, and of any other layer the row as it is, or a collection of the shapes of several. */
function joinRows(rows: readonly Feature[], type: RenderLayerSpec['type']): Feature {
    if (type === 'buildings') return joinBuilding(rows);
    return rows.length === 1 ? rows[0] : { ...rows[0], geometry: { type: 'GeometryCollection', geometries: rows.flatMap(piecesOf).map((piece) => piece.geometry) } };
}

/** The objects of a table by their ids, as text, in the order they first appear, each with its rows joined. A row without an id is none. */
export function joinedObjects({ features }: FeatureCollection, property: string, type: RenderLayerSpec['type']): Map<string, Feature> {
    const { rows } = rowsByName(features, (feature) => feature.properties?.[property]);
    return new Map([...rows].map(([id, pieces]) => [id, joinRows(pieces, type)]));
}

/**
 * `collection` with the rows of each object joined, for a render pass that counts objects, or as it is when no id
 * repeats. An object takes the place of its first row, and a row without an id stays an object of its own.
 */
export function withObjectsJoined(collection: FeatureCollection, property: string, type: RenderLayerSpec['type']): FeatureCollection {
    const { rows, unnamed } = rowsByName(collection.features, (feature) => feature.properties?.[property]);
    if (rows.size + unnamed === collection.features.length) return collection;
    const joined = new Map([...rows.values()].map((pieces) => [pieces[0], pieces.length > 1 ? joinRows(pieces, type) : pieces[0]]));
    const named = new Set([...rows.values()].flat());
    return { ...collection, features: collection.features.flatMap((feature) => joined.get(feature) ?? (named.has(feature) ? [] : [feature])) };
}
