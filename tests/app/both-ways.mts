import type { Feature, FeatureCollection, Geometry, Position } from 'geojson';
import { AutkDb } from '@urban-toolkit/autk-db';
import { reprojectFeatureCollection } from '@urban-toolkit/autk-core';
import { AutkGrammar, createDataAdapter } from '@urban-toolkit/autk-grammar';
import type { CustomDataSourceSpec } from '@urban-toolkit/the-urban-grammar';

/**
 * Layers as a run that only draws them hands them to its maps, from memory, beside the same layers as autk-db gives them
 * back, and what autk-db does to the layers after the first, which decides which run stays in memory. The browser tests run
 * it on whichever Autark is installed, so a release that changes either says so. It needs no map and no GPU.
 */

export const KINDS = ['lines', 'points', 'areas', 'buildings'] as const;
export type Kind = (typeof KINDS)[number];

/** What differs between a layer from memory and the one autk-db gives, how many rows were compared, and how far apart, in meters, their corners lie at most. */
export type Compared = { rows: number; differences: string[]; farthest: number };

/** A place in Chicago so many meters east and north of one, about. */
const at = (east: number, north: number, ...up: number[]): Position => [-87.64 + east / 82800, 41.88 + north / 111100, ...up];
const line = (...coordinates: Position[]): Geometry => ({ type: 'LineString', coordinates });
const point = (...coordinates: Position): Geometry => ({ type: 'Point', coordinates });
const area = (...coordinates: Position[][]): Geometry => ({ type: 'Polygon', coordinates });
const parts = (...geometries: Geometry[]): Geometry => ({ type: 'GeometryCollection', geometries });
const box = (x: number, y: number, w: number, h: number): Position[] => [at(x, y), at(x + w, y), at(x + w, y + h), at(x, y + h), at(x, y)];
/** Rows of these shapes, each marked with its place, with a value of each kind. */
const rows = (...shapes: Array<Geometry | null>): Feature[] => shapes.map((geometry, row) => ({
    type: 'Feature', geometry: geometry as Geometry,
    properties: { row, name: `Straße "${row}"`, share: row * 1.1, none: null, yes: row % 2 === 0, list: [1, { a: null }], tiny: -1e-9, text: '', height: 10 + row },
}));

const areas: Record<string, Feature[]> = {
    plain: rows(area(box(0, 0, 8, 8)), area(box(10, 0, 8, 8)), area(box(20, 0, 8, 8))),
    'rows with no shape': rows(null, area(box(0, 0, 8, 8)), parts(), area(box(10, 0, 8, 8)), area()),
    'heights of their own': rows(area(box(0, 0, 8, 8).map((corner) => [...corner, 7]))),
    'several areas in one row, one with a hole': rows({ type: 'MultiPolygon', coordinates: [[box(0, 0, 8, 8), box(2, 2, 3, 3).reverse()], [box(20, 0, 8, 8)]] }, parts(area(box(0, 20, 8, 8)), area(box(20, 20, 8, 8)))),
    'one over the other, and one the other way round': rows(area(box(0, 0, 8, 8).reverse()), area(box(4, 4, 8, 8))),
};
const CASES: Record<Kind, Record<string, Feature[]>> = {
    lines: {
        plain: rows(line(at(0, 0), at(5, 30), at(0, 60)), line(at(10, 0), at(15, 30)), line(at(20, 0), at(25, 30))),
        'rows with no shape': rows(null, line(at(0, 0), at(9, 9)), parts(), line(at(5, 0), at(9, 2))),
        'heights of their own': rows(line(at(0, 0, 12.5), at(9, 9, 14)), line(at(20, 0, 1), at(9, 30, -4))),
        'several lines in one row': rows({ type: 'MultiLineString', coordinates: [[at(0, 0), at(4, 4)], [at(10, 0), at(14, 4), at(18, 0)]] }, parts(line(at(0, 20), at(4, 24)), line(at(8, 20), at(12, 24)))),
        'a ring, and a line across itself': rows(line(...box(10, 0, 5, 5)), line(at(0, 0), at(10, 10), at(10, 0), at(0, 10))),
    },
    points: {
        plain: rows(point(...at(0, 0)), point(...at(10, 1)), point(...at(20, 2))),
        'rows with no shape': rows(null, point(...at(0, 0)), parts(), point(...at(5, 5))),
        'heights of their own': rows(point(...at(0, 0, 12.5)), point(...at(9, 9, 3))),
        'several points in one row, and two in one place': rows({ type: 'MultiPoint', coordinates: [at(0, 0), at(4, 4)] }, point(...at(9, 9)), point(...at(9, 9))),
        'values JSON does not have, and rows without any': [
            { type: 'Feature', geometry: point(...at(0, 0)), properties: { row: 0, a: NaN, b: undefined, c: new Date(0), d: Infinity, e: { f: undefined, g: [NaN] } } },
            { type: 'Feature', geometry: point(...at(1, 0)), properties: null },
            { type: 'Feature', geometry: point(...at(2, 0)) } as Feature,
        ],
        'ids of their own, a box and other members': [7, '7', undefined, 'autk-feature-2'].map((id, row) => ({ type: 'Feature', id, bbox: [0, 0, 1, 1], extra: row, geometry: point(...at(row, 0)), properties: { row } }) as Feature),
    },
    areas,
    buildings: areas,
};

/** A layer of the gallery of each kind: its file, its CRS, and how its shapes are read. */
const GALLERY: Record<Kind, { file: string; crs?: string }> = {
    lines: { file: 'mnt_roads.geojson' },
    points: { file: 'mnt_pois_proj.geojson', crs: 'EPSG:3395' },
    areas: { file: 'mnt_neighs.geojson' },
    buildings: { file: 'mnt_neighs_proj.geojson', crs: 'EPSG:3395' },
};

/** `features`, given in degrees, as a source in the CRS `crs`. */
function source(outputTableName: string, features: Feature[], layerType?: string, crs = 'EPSG:4326'): CustomDataSourceSpec {
    const geojsonObject = reprojectFeatureCollection({ type: 'FeatureCollection', features }, 'EPSG:4326', crs) as FeatureCollection;
    return { type: 'geojson', outputTableName, coordinateFormat: crs, ...(layerType && { layerType: layerType as CustomDataSourceSpec['layerType'] }), geojsonObject };
}

/** Each layer of `sources` as autk-db gives it back, from a workspace of their own. */
async function fromDatabase(db: AutkDb, sources: CustomDataSourceSpec[], workspace: string): Promise<FeatureCollection[]> {
    const adapter = createDataAdapter();
    for (const each of sources) await adapter.resolveSource(db, { ...each, workspace });
    await db.setWorkspace(workspace);
    return Promise.all(sources.map(async ({ outputTableName }) => await db.getLayer(outputTableName) as FeatureCollection));
}

/** Each layer of `sources` as a run that draws them has it, and how many databases the run opened: none, from memory. */
async function fromRun(sources: CustomDataSourceSpec[]): Promise<{ layers: FeatureCollection[]; opened: number }> {
    const { init } = AutkDb.prototype;
    let opened = 0;
    AutkDb.prototype.init = function (this: AutkDb, ...args) { opened += 1; return init.apply(this, args); };
    try {
        const grammar = new AutkGrammar();
        await grammar.run({ data: sources, map: { layerRefs: sources.map(({ outputTableName }) => ({ dataRef: outputTableName })) } });
        return { layers: await Promise.all(sources.map(({ outputTableName }) => grammar.data[outputTableName])), opened };
    } finally {
        AutkDb.prototype.init = init;
    }
}

/** The corners of a shape, and its lines, rings or points. */
function piecesOf(shape: Geometry): Position[][] {
    if (shape.type === 'GeometryCollection') return shape.geometries.flatMap(piecesOf);
    if (shape.type === 'Point') return shape.coordinates.length > 0 ? [[shape.coordinates]] : [];
    const lists = (held: unknown[]): Position[][] => (typeof (held[0] as unknown[] | undefined)?.[0] === 'number' ? [held as Position[]] : (held as unknown[][]).flatMap(lists));
    return shape.type === 'MultiPoint' ? shape.coordinates.map((corner) => [corner]) : lists(shape.coordinates);
}

/** Whether two values are one, down to the order of their keys, a number that is not finite and an undefined value too, which JSON would write alike. */
function same(one: unknown, other: unknown): boolean {
    if (Object.is(one, other)) return true;
    if (typeof one !== 'object' || typeof other !== 'object' || !one || !other || one.constructor !== other.constructor) return false;
    const [mine, theirs] = [Object.entries(one), Object.entries(other)];
    return mine.length === theirs.length && mine.every(([key, value], index) => key === theirs[index][0] && same(value, theirs[index][1]));
}

/** How far the farthest corner of `from` lies from the nearest one of `to`. */
const farthest = (from: Position[], to: Position[]) => Math.max(0, ...from.map(([x, y]) => Math.min(...to.map(([u, v]) => Math.hypot(x - u, y - v)))));

/** What `mine`, from memory, does not have as `theirs`, from autk-db, does. A polygon's rings may start at another corner, and go the other way. */
function compared(theirs: FeatureCollection, mine: FeatureCollection): Compared {
    const facts = ({ features, bbox, ...others }: FeatureCollection) => ({
        ...others, rows: features.length, sidesOfTheBox: bbox?.length,
        ids: features.map(({ id }) => id), members: features.map((feature) => Object.keys(feature)), properties: features.map(({ properties }) => properties),
        pieces: features.map(({ geometry }) => piecesOf(geometry).length),
        heights: features.map(({ geometry }) => [...new Set(piecesOf(geometry).flat().map(([, , up]) => up ?? null))].sort()),
    });
    const [database, memory] = [facts(theirs), facts(mine)] as [Record<string, unknown>, Record<string, unknown>];
    const text = (value: unknown) => JSON.stringify(value) ?? 'nothing';
    const differences = [...new Set([...Object.keys(database), ...Object.keys(memory)])].flatMap((fact) => {
        const [one, other] = [database[fact], memory[fact]];
        if (!Array.isArray(one) || !Array.isArray(other)) return same(one, other) ? [] : [`${fact}: ${text(one)} in autk-db, ${text(other)} in memory`];
        const row = one.findIndex((value, index) => !same(value, other[index]));
        return row === -1 ? [] : [`${fact} of row ${row}: ${text(one[row])} in autk-db, ${text(other[row])} in memory`];
    });
    const corners = (feature: Feature | undefined) => (feature ? piecesOf(feature.geometry).flat() : []);
    let apart = Math.max(...theirs.bbox!.map((side, index) => Math.abs(side - (mine.bbox?.[index] ?? NaN))));
    theirs.features.forEach((feature, row) => {
        const [one, other] = [corners(feature), corners(mine.features[row])];
        apart = Math.max(apart, farthest(one, other), farthest(other, one));
    });
    return { rows: theirs.features.length, differences, farthest: apart };
}

/** Loads the layers of a kind both ways, and compares each: made-up ones, in four CRSs, over a first layer, and one of the gallery, which `read` gives. */
export async function bothWays(kind: Kind, read: (file: string) => Promise<FeatureCollection>): Promise<Record<string, Compared>> {
    const layerType = kind === 'buildings' ? kind : undefined;
    const { plain, 'rows with no shape': bare } = CASES[kind];
    const { file, crs } = GALLERY[kind];
    const sources: Record<string, CustomDataSourceSpec[]> = {
        ...Object.fromEntries(Object.entries(CASES[kind]).map(([name, features]) => [name, [source('layer', features, layerType)]])),
        ...Object.fromEntries(['EPSG:3857', 'EPSG:4269', 'EPSG:32616'].map((each) => [`plain, in ${each}`, [source('layer', plain, layerType, each)]])),
        'over a first layer of lines': [source('first', rows(line(at(-50, -50), at(50, 90)))), source('layer', bare, layerType)],
        // Over areas, autk-db cuts lines and areas, so a run draws those from autk-db.
        ...(['points', 'buildings'].includes(kind) && { 'over a first layer of areas': [source('first', rows(area(box(-50, -50, 100, 140)))), source('layer', bare, layerType)] }),
        'a layer of the gallery': [{ type: 'geojson', outputTableName: 'layer', geojsonObject: await read(file), ...(crs && { coordinateFormat: crs }), ...(layerType && { layerType }) } as CustomDataSourceSpec],
    };
    const db = new AutkDb();
    await db.init();
    const report: Record<string, Compared> = {};
    for (const [name, each] of Object.entries(sources)) {
        const theirs = await fromDatabase(db, each, name);
        const { layers, opened } = await fromRun(each);
        const last = compared(theirs[each.length - 1], layers[each.length - 1]);
        report[name] = opened === 0 ? last : { ...last, differences: ['the run opened autk-db', ...last.differences] };
    }
    await db.destroy();
    return report;
}

/**
 * What autk-db does to the layers after a first one of areas, and of lines: for each type of layer, how wide each of its rows
 * still is, in meters, of one outside the first layer (0), one inside (1) and, of areas and of lines, one across its edge
 * (2). And whether forty rows inside one area come back in their order.
 */
export async function cutToTheFirst(): Promise<{ widths: Record<string, Record<string, Record<string, number>>>; inOrder: Record<string, boolean> }> {
    const inside = [area(box(10, 10, 8, 8)), line(at(10, 10), at(20, 20)), point(...at(15, 15))];
    const outside = [area(box(200, 0, 8, 8)), line(at(200, 0), at(220, 5)), point(...at(200, 10))];
    const across = [area(box(95, 10, 10, 8)), line(at(90, 30), at(110, 30))];
    const later: Array<[layerType: string, shape: number]> = [['polygons', 0], ['polylines', 1], ['points', 2], ['buildings', 0]];
    const db = new AutkDb();
    await db.init();
    const widthOf = ({ geometry }: Feature) => {
        const xs = piecesOf(geometry).flat().map(([x]) => x);
        return Math.round((Math.max(...xs) - Math.min(...xs)) * Math.cos((41.88 * Math.PI) / 180));
    };
    const widths: Record<string, Record<string, Record<string, number>>> = {};
    for (const [first, shape] of [['areas', area(box(0, 0, 100, 100))], ['lines', line(at(0, 0), at(100, 100))]] as Array<[string, Geometry]>) {
        const sources = [source('first', rows(shape)), ...later.map(([layerType, kind]) => source(layerType, rows(outside[kind], inside[kind], ...(across[kind] ? [across[kind]] : [])), layerType))];
        const [, ...layers] = await fromDatabase(db, sources, first);
        widths[first] = Object.fromEntries(later.map(([layerType], i) => [layerType, Object.fromEntries(layers[i].features.map((row) => [row.properties!.row, widthOf(row)]))]));
    }
    const spots = Array.from({ length: 40 }, (_, i) => [((i * 37) % 90) + 1, ((i * 53) % 90) + 1]);
    const small = [([x, y]: number[]) => area(box(x, y, 3, 3)), ([x, y]: number[]) => line(at(x, y), at(x + 4, y + 8)), ([x, y]: number[]) => point(...at(x, y))];
    const [, ...layers] = await fromDatabase(db, [source('first', rows(area(box(0, 0, 100, 100)))), ...later.map(([layerType, kind]) => source(layerType, rows(...spots.map(small[kind])), layerType))], 'many');
    const inOrder = Object.fromEntries(later.map(([layerType], i) => [layerType, layers[i].features.length === spots.length && layers[i].features.every((row, index) => row.properties!.row === index)]));
    await db.destroy();
    return { widths, inOrder };
}
