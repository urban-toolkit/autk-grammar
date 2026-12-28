import type { LayerType, ShadeComputeSpec, ShadeLayerSpec, ShadeMeasure, ShadeStrategySpec, SunStepsSpec } from '@urban-toolkit/the-urban-grammar';
import type { Feature, FeatureCollection, Geometry, Point, Position } from 'geojson';
import { movedRows } from './given-rows';
import type { PlanPoint, PointMover } from './given-rows';
import { joinedObjects } from './joined-objects';
import { setValueAtPath } from './property-path';
import { rowsByName, someRows } from './render-layers';
import { featureIds } from './rows';
import type { minutesCast, minutesInShade } from './shade-gpu';
import { addCells, addFaces, addLines, boxOf, counted, gridOver, linesOf, meansByRow, meshOf, MOST_POINTS, outlinesOf, Points, polygonsOf, raised } from './shade-receivers';
import type { Grid, Mesh, Piece } from './shade-receivers';
import { mergedDirections, northOf, sunGroups, sunSteps, towardSun } from './sun-directions';
import type { Direction, SunGroup } from './sun-directions';
import { unknownKeyRefusal } from './unknown-keys';
import { sightOf } from './view-directions';

/**
 * A shade pass: where buildings cast shade and for how long, or which of them cast it. The pictures and the rays of the
 * graphics card are handed in, so the unit tests run the rest in Node.
 */

const PASS_KEYS: ReadonlyArray<keyof ShadeComputeSpec> = ['type', 'workspace', 'outputTableName', 'layerType', 'writeBack', 'layers', 'sun', 'receivers', 'by', 'measures', 'aggregation', 'resolution'];
const LAYER_KEYS: ReadonlyArray<keyof ShadeLayerSpec> = ['id', 'dataRef', 'type', 'objectIdProperty', 'heightScale'];
const SUN_KEYS: ReadonlyArray<keyof SunStepsSpec> = ['dataRef', 'workspace', 'tolerance', 'azimuth', 'elevation', 'minutes', 'day'];
/** Each measure, from the minutes in shade a day, the longest unbroken shade, and the minutes a day the sun is up. */
const MEASURED: Record<ShadeMeasure, (shade: number, longest: number, up: number) => number> = {
    shade_minutes: (shade) => shade,
    longest_shade_minutes: (_shade, longest) => longest,
    sun_minutes: (shade, _longest, up) => Math.max(0, up - shade),
    shade_share: (shade, _longest, up) => Math.min(1, shade / up),
};
const MEASURES = Object.keys(MEASURED) as ShadeMeasure[];
type Strategy = ShadeStrategySpec['type'];

/** For each strategy: the shapes it measures, what it does with them, and what makes its points fewer. */
const STRATEGIES: Record<Strategy, { shapes: string; does: string; fewer: string }> = {
    cells: { shapes: 'areas', does: 'covers', fewer: 'take a larger spacing or a smaller area' },
    inside: { shapes: 'areas', does: 'measures', fewer: 'take a larger spacing or a smaller area' },
    along: { shapes: 'lines', does: 'follows', fewer: 'take a larger spacing or fewer lines' },
    points: { shapes: 'points', does: 'measures', fewer: 'hand it fewer rows' },
    surfaces: { shapes: 'buildings', does: 'measures', fewer: 'take a larger spacing, or hand it the buildings of the area alone' },
};

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null && !Array.isArray(value);
const isName = (value: unknown): value is string => typeof value === 'string' && value !== '';
const above0 = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0;
const isCount = (value: unknown, least: number, most: number) => Number.isInteger(value) && (value as number) >= least && (value as number) <= most;

/** Why one of the `keys` of `given` that is set names no column, or `undefined` when each that is set names one. */
function columnRefusal(where: string, given: object, keys: readonly string[]): string | undefined {
    const wrong = keys.find((key) => { const value = (given as Record<string, unknown>)[key]; return value !== undefined && !isName(value); });
    return wrong && `${where}${wrong} must name a column, not ${JSON.stringify((given as Record<string, unknown>)[wrong])}.`;
}

/** Why a shade pass refuses its buildings or its sun, or `undefined` when it takes them. */
function cityRefusal({ layers, sun }: ShadeComputeSpec): string | undefined {
    if (!Array.isArray(layers) || layers.length === 0) return 'layers must list the buildings that cast shade.';
    for (const layer of layers) {
        const where = `layer "${layer.id}"`;
        const refused = unknownKeyRefusal(where, layer, LAYER_KEYS) ?? columnRefusal(`${where}: `, layer, ['objectIdProperty']);
        if (refused) return refused;
        if ((layer.type as string) !== 'buildings') return `${where} has the type "${layer.type}", and only buildings cast shade.`;
        if (!isName(layer.dataRef)) return `${where}: dataRef must name a table, not ${JSON.stringify(layer.dataRef)}.`;
        if (layer.heightScale !== undefined && !above0(layer.heightScale)) return `${where}: heightScale must be a number above 0, not ${JSON.stringify(layer.heightScale)}.`;
    }
    if (!isObject(sun)) return `sun must name the table of the sun's steps, not ${JSON.stringify(sun)}.`;
    const refused = unknownKeyRefusal('sun', sun, SUN_KEYS) ?? columnRefusal('sun.', sun, ['azimuth', 'elevation', 'minutes', 'day']);
    if (refused) return refused;
    if (!isName(sun.dataRef)) return `sun.dataRef must name a table, not ${JSON.stringify(sun.dataRef)}.`;
    const { tolerance = 0 } = sun;
    return typeof tolerance === 'number' && tolerance >= 0 ? undefined : `sun.tolerance must be a number of degrees, 0 or more, not ${JSON.stringify(tolerance)}.`;
}

/** Why a shade pass refuses the way it counts who casts the shade, or `undefined` when it takes it. */
function castersRefusal({ layers, receivers: { strategy }, by, aggregation, ...others }: ShadeComputeSpec): string | undefined {
    if (!isObject(aggregation) || (aggregation.type as string) !== 'casters') return `aggregation.type must be "casters", not ${JSON.stringify((aggregation as { type?: unknown } | null)?.type)}.`;
    const unknown = unknownKeyRefusal('aggregation', aggregation, ['type', 'rule', 'points']);
    if (unknown) return unknown;
    const { rule = 'overlap', points = 1 } = aggregation;
    if (rule !== 'overlap' && rule !== 'nearest') return `aggregation.rule must be "overlap" or "nearest", not ${JSON.stringify(rule)}.`;
    if (!isCount(points, 1, Infinity)) return `aggregation.points must be a whole number of points, 1 or more, not ${JSON.stringify(points)}.`;
    if (strategy.type !== 'inside') return 'aggregation "casters" counts ground: set strategy to "inside".';
    if (by !== undefined) return 'aggregation "casters" counts all steps together: take out by.';
    if (layers.some((layer) => layer.objectIdProperty === undefined)) return 'aggregation "casters" gives a row for each building: set objectIdProperty.';
    const read = PASS_KEYS.filter((key) => key !== 'by' && key !== 'measures' && key !== 'resolution');
    return unknownKeyRefusal('a pass of casters', { ...others, layers, aggregation }, read);
}

/** Why a shade pass is refused by its keys alone, before a table is read, or `undefined` when it takes them. */
export function shadeRefusal(spec: ShadeComputeSpec): string | undefined {
    const { outputTableName, layerType, writeBack, receivers, measures, aggregation, resolution } = spec;
    const unknown = unknownKeyRefusal('the pass', spec, PASS_KEYS);
    if (unknown) return unknown;
    if (!isName(outputTableName)) return `outputTableName must name the new table, not ${JSON.stringify(outputTableName)}.`;
    const city = cityRefusal(spec);
    if (city) return city;
    if (!isObject(receivers) || !isName(receivers.dataRef)) return `receivers.dataRef must name a table, not ${JSON.stringify((receivers as { dataRef?: unknown } | undefined)?.dataRef)}.`;
    const { strategy } = receivers;
    const refused = unknownKeyRefusal('receivers', receivers, ['dataRef', 'objectIdProperty', 'strategy']) ?? columnRefusal('receivers.', receivers, ['objectIdProperty']);
    if (refused) return refused;
    if (!isObject(strategy) || !Object.keys(STRATEGIES).includes(strategy.type))
        return `receivers.strategy.type must be one of ${Object.keys(STRATEGIES).join(', ')}, not ${JSON.stringify((strategy as { type?: unknown } | undefined)?.type)}.`;
    const { type, spacing } = strategy;
    const unread = unknownKeyRefusal(`strategy "${type}"`, strategy, type === 'points' ? ['type', 'spacing', 'normal'] : ['type', 'spacing']) ?? columnRefusal('receivers.strategy.', strategy, ['normal']);
    if (unread) return unread;
    // One document can take any strategy, so points let a spacing be.
    if (type !== 'points' && !above0(spacing) && !(type === 'surfaces' && spacing === undefined)) return `strategy "${type}" needs a spacing in meters, above 0.`;
    if (type === 'surfaces' && receivers.objectIdProperty === undefined) return 'strategy "surfaces" gives a row for each building: set objectIdProperty.';
    const unnamed = type === 'surfaces' ? spec.layers.find((layer) => layer.heightScale !== undefined && layer.objectIdProperty === undefined) : undefined;
    if (unnamed) return `layer "${unnamed.id}" has a heightScale, and strategy "surfaces" finds the buildings it raises by their ids: set the layer's objectIdProperty.`;
    if (type === 'cells' && layerType !== undefined && layerType !== 'raster') return `strategy "cells" gives a raster, which no map draws as ${layerType}: take out layerType.`;
    if (type === 'cells' && writeBack) return 'strategy "cells" gives a raster, and writeBack keeps tables of features: take it out.';
    const column = columnRefusal('', spec, ['by']);
    if (column) return column;
    if (aggregation !== undefined) return castersRefusal(spec);
    if (measures !== undefined && !(Array.isArray(measures) && measures.length > 0 && new Set(measures).size === measures.length && measures.every((name) => MEASURES.includes(name))))
        return `measures must list some of ${MEASURES.join(', ')}, each once, not ${JSON.stringify(measures)}.`;
    if (resolution !== undefined && !isCount(resolution, 8, 8192)) return `resolution must be a whole number of pixels from 8 to 8192, not ${JSON.stringify(resolution)}.`;
    return undefined;
}

/** How a map draws the result of a shade pass: a raster, buildings, or, `undefined`, as the receivers' own table. */
export function shadeType({ receivers: { strategy }, aggregation }: ShadeComputeSpec): LayerType | undefined {
    if (strategy.type === 'cells') return 'raster';
    return strategy.type === 'surfaces' || aggregation !== undefined ? 'buildings' : undefined;
}

// Meters -------------------------------------------------------------------------------------------------------------

/** How far a unit of a CRS may be from a meter on the ground for a pass to measure in it, as a part of one. */
const NEAR_A_METER = 0.01;

/**
 * The CRS a pass measures in around `middle`, a point of the CRS `own`, and that place in degrees: `own` itself where its
 * unit is a meter on the ground there, and else, for degrees, feet or a Mercator, the UTM zone of the place.
 */
export async function metricAt(own: string, middle: PlanPoint, move: PointMover): Promise<{ crs: string; place: PlanPoint }> {
    const step = 0.001;
    let place: PlanPoint;
    let ends: PlanPoint[];
    try {
        [place] = await move([middle], own, 'EPSG:4326');
        ends = await move([place, [place[0] + step, place[1]], [place[0], place[1] + step]], 'EPSG:4326', own);
    } catch {
        throw new Error(`cannot tell a meter in ${own}, the workspace's system: set its coordinateFormat to one autk-core knows, such as a UTM zone's.`);
    }
    const [lon, lat] = place;
    // A thousandth of a degree east and north, in meters on the WGS 84 ellipsoid and in the units of the CRS.
    const [radians, squash] = [Math.PI / 180, 0.00669437999014];
    const bend = Math.sqrt(1 - squash * Math.sin(lat * radians) ** 2);
    const meters = [6378137 * Math.cos(lat * radians) / bend, 6378137 * (1 - squash) / bend ** 3].map((radius) => radius * step * radians);
    const [[x, y], ...sides] = ends;
    if (sides.every((end, way) => Math.abs(Math.hypot(end[0] - x, end[1] - y) / meters[way] - 1) < NEAR_A_METER)) return { crs: own, place };
    const zone = Math.min(60, Math.max(1, Math.floor((lon + 180) / 6) + 1));
    return { crs: `EPSG:${lat < 0 ? 327 : 326}${String(zone).padStart(2, '0')}`, place };
}

// The result ---------------------------------------------------------------------------------------------------------

/** The bands a raster holds of one measure, one for each value of the pass's `by`. */
const MOST_BANDS = 31;

/**
 * The raster of a pass over cells, as autk-db gives one: its rows from the south, in the CRS it was measured in, which it
 * names, with a band for each measure and each group. A cell outside the areas, or under a building, has no value.
 */
function rasterOf(
    { grid: { west, south, size, cols, rows }, points }: Measured, { shade, longest }: { shade: Float32Array; longest: Float32Array },
    groups: readonly SunGroup[], measures: readonly ShadeMeasure[], crs: string, tolerance: number,
): FeatureCollection {
    const bands: Array<{ id: string; label: string }> = [];
    const values: Record<string, Float32Array> = {};
    for (const measure of measures) {
        groups.forEach(({ value, up }, group) => {
            const id = `band_${bands.length + 1}`;
            // A layer's getFnv finds a band by its label with an underscore for each dot.
            bands.push({ id, label: (groups.length > 1 ? `${measure}_${String(value)}` : measure).replace(/\./g, '_') });
            const band = values[id] = new Float32Array(cols * rows).fill(NaN);
            points.row.forEach((cell, point) => {
                const at = point * groups.length + group;
                if (points.weight[point] > 0) band[cell] = MEASURED[measure](shade[at], longest[at], up);
            });
        });
    }
    return {
        type: 'FeatureCollection', bbox: [west, south, west + cols * size, south + rows * size], crs: { type: 'name', properties: { name: crs } },
        features: [{
            type: 'Feature', geometry: null,
            properties: { rasterResX: cols, rasterResY: rows, originalRasterResX: cols, originalRasterResY: rows, sun_tolerance: tolerance, bands, ...values },
        }],
    } as unknown as FeatureCollection;
}

/** `row` with `columns` under `compute`, beside what earlier passes left there. What nothing measured is `null`. */
function withColumns(row: Feature, columns: Record<string, unknown>): Feature {
    const known = Object.fromEntries(Object.entries(columns).map(([name, value]) => [name, typeof value === 'number' && !Number.isFinite(value) ? null : value]));
    return { ...row, properties: { ...row.properties, compute: { ...row.properties?.compute, ...known } } };
}

// The pass -----------------------------------------------------------------------------------------------------------

/** What a shade pass runs on: the CRS of its workspace, what moves points out of it, how it reads its tables, and what the graphics card does for it. */
export type ShadeTools = {
    crs: string;
    move: PointMover;
    layer(dataRef: string): Promise<FeatureCollection>;
    receivers(dataRef: string): Promise<FeatureCollection>;
    sun(spec: SunStepsSpec): Promise<FeatureCollection>;
    minutes: typeof minutesInShade;
    casters: typeof minutesCast;
};

/** The shapes of a row that a strategy measures, as lists of positions. */
function shapesOf(type: Strategy, shape: Geometry | null): Position[][] {
    if (type === 'points') return shape?.type === 'Point' && shape.coordinates.slice(0, 2).filter(Number.isFinite).length === 2 ? [[shape.coordinates]] : [];
    return type === 'along' ? linesOf(shape) : (type === 'surfaces' ? outlinesOf(shape) : polygonsOf(shape)).flat();
}

/** What a pass measures in: the CRS, the way to true north there, and how rows and directions of the workspace's come to it. */
type Meters = { crs: string; north: number; move(rows: Feature[]): Promise<Feature[]>; turn(direction: Direction): Direction };

/**
 * The meters a pass measures the rows of `table` in, around the middle of what `type` measures of them. It refuses a table
 * without such shapes, and a row without its area or its point. A row of another table can be without: a road that autk-db
 * cut down to a point has no line, and holds null.
 */
async function metersFor(type: Strategy, { features }: FeatureCollection, dataRef: string, { crs: own, move }: ShadeTools): Promise<Meters> {
    const { shapes, does } = STRATEGIES[type];
    const places = features.map(({ geometry }) => shapesOf(type, geometry));
    const without = places.filter((shape) => shape.length === 0).length;
    if (without === places.length) throw new Error(`"${dataRef}" holds no ${shapes}, which strategy "${type}" ${does}.`);
    if (without > 0 && (shapes === 'areas' || shapes === 'points')) throw new Error(`${someRows(without, places.length, dataRef)} no ${shapes.slice(0, -1)} to measure.`);
    const [west, south, east, north] = boxOf(places.flat());
    const { crs, place } = await metricAt(own, [(west + east) / 2, (south + north) / 2], move);
    const toNorth = await northOf(crs, place, move);
    const angle = toNorth - await northOf(own, place, move);
    return {
        crs, north: toNorth,
        move: async (rows) => (crs === own ? rows : movedRows(rows, own, crs, move)),
        turn: ([x, y, z]) => [x * Math.cos(angle) + y * Math.sin(angle), y * Math.cos(angle) - x * Math.sin(angle), z],
    };
}

/** The column a table without ids is joined by, each row a building of its own. It never leaves the pass. */
const ROW = 'autk-grammar:row';

/**
 * The buildings of a table in autk-core's model, each with its id: the rows of an id as one, or each row by itself without a
 * column of ids. It refuses rows without an id, and says what to do about them, or `otherwise`.
 */
function buildingsOf(table: FeatureCollection, dataRef: string, property: string | undefined, otherwise = ''): Array<[id: string, building: Feature]> {
    if (property === undefined) {
        const features = table.features.map((row, at) => ({ ...row, properties: { ...row.properties, [ROW]: at } }));
        return [...joinedObjects({ ...table, features }, ROW, 'buildings')];
    }
    const { unnamed } = rowsByName(table.features, (row) => row.properties?.[property]);
    if (unnamed > 0) throw new Error(`${someRows(unnamed, table.features.length, dataRef)} no "${property}": give each building an id${otherwise}.`);
    return [...joinedObjects(table, property, 'buildings')];
}

/** A building that casts shade: its layer, its id there when the layer names them, its joined row, and how many times as tall it stands. */
type CityBuilding = { layer: string; id?: string; row: Feature; scale: number };

async function cityOf({ layers, aggregation }: ShadeComputeSpec, read: ShadeTools['layer']): Promise<CityBuilding[]> {
    const otherwise = aggregation ? '' : ', or take out objectIdProperty to count each row as a building';
    const city: CityBuilding[] = [];
    for (const { id: layer, dataRef, objectIdProperty, heightScale: scale = 1 } of layers) {
        for (const [id, row] of buildingsOf(await read(dataRef), dataRef, objectIdProperty, otherwise))
            city.push({ layer, ...(objectIdProperty !== undefined && { id }), row, scale });
    }
    return city;
}

/** The points of a pass on the rows of its result, and the place they are counted from. */
type Measured = { rows: Feature[]; points: Points; grid: Grid; origin: number[] };

/** Puts the points of a pass's strategy on the rows of `table`, among `standing`, the pieces of the city around them. */
async function measuredOn({ receivers: { dataRef, objectIdProperty, strategy: { type, spacing, normal } }, aggregation }: ShadeComputeSpec, table: FeatureCollection, city: readonly CityBuilding[], standing: readonly Piece[], meters: Meters): Promise<Measured> {
    const buildings = type === 'surfaces' ? buildingsOf(table, dataRef, objectIdProperty) : [];
    const rows = type === 'surfaces' ? buildings.map(([id, row]) => ({ ...row, id })) : table.features;
    const moved = await meters.move(rows);
    const box = boxOf(moved.flatMap(({ geometry }) => shapesOf(type, geometry)));
    const origin = box.slice(0, 2);
    const grid = gridOver(box, spacing ?? 1);
    const points = new Points(STRATEGIES[type].fewer);
    if (type === 'cells' || type === 'inside') {
        if (type === 'cells' && grid.cols * grid.rows > MOST_POINTS)
            throw new Error(`${counted(grid.cols * grid.rows)} cells over the box of "${dataRef}", and a pass takes ${counted(MOST_POINTS)}: ${STRATEGIES[type].fewer}.`);
        const areas = moved.map(({ geometry }) => polygonsOf(geometry));
        // A raster has a cell once, and so has the ground that casters shade, though two areas hold it.
        const together = type === 'cells' || aggregation !== undefined;
        addCells(points, grid, together ? [areas.flat()] : areas, standing, origin, (area, cell) => (together ? cell : area));
    } else if (type === 'along') {
        addLines(points, moved.map(({ geometry }) => linesOf(geometry)), spacing!, origin);
    } else if (type === 'points') {
        const sights = rows.map((row): Direction | string => (normal === undefined ? [0, 0, 1] : sightOf(row, { vector: normal })));
        const lacks = sights.filter((sight) => typeof sight === 'string');
        if (lacks.length > 0) throw new Error(`${someRows(lacks.length, rows.length, dataRef)} ${lacks[0]}.`);
        moved.forEach(({ geometry }, at) => {
            const [x, y, z] = (geometry as Point).coordinates;
            points.add(x - origin[0], y - origin[1], z || 0, meters.turn(sights[at] as Direction), at, 1);
        });
    } else {
        // A building stands as high as in the layer that has it.
        const scales = new Map(city.map(({ id, scale }) => [id, scale]));
        const own = moved.map((row, at) => raised(row, scales.get(buildings[at][0])));
        addFaces(points, meshOf(own.map(({ row }) => row), origin), own.map(({ pieces }) => pieces), spacing === undefined ? Infinity : 2 * spacing, origin);
    }
    points.expect(points.count, true);
    if (points.count === 0) throw new Error(type === 'surfaces' ? `no building of "${dataRef}" has a height, so none has a wall or a roof to measure.` : `strategy "${type}" finds no point to measure on "${dataRef}": take a smaller spacing.`);
    return { rows, points, grid, origin };
}

/** The pixels a side of the sun's pictures: 4,096, or the fewest that keep a pixel at 25 cm or less across the points. */
function pixelsFor(xyz: readonly number[]): number {
    const [low, high] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
    xyz.forEach((value, at) => { low[at % 3] = Math.min(low[at % 3], value); high[at % 3] = Math.max(high[at % 3], value); });
    const across = Math.hypot(...high.map((value, axis) => value - low[axis]));
    return [512, 1024, 2048].find((side) => across / side <= 0.25) ?? 4096;
}

/** A row for each building that shades the open ground among `points`, the one that shades it most first. `minutes` is how long the sun stands in each of `directions`. */
async function castersOf({ layers, receivers: { dataRef }, aggregation, sun }: ShadeComputeSpec, city: readonly CityBuilding[], mesh: Mesh, points: Points, directions: readonly Direction[], minutes: ArrayLike<number>, { days, up }: SunGroup, cast: ShadeTools['casters']): Promise<FeatureCollection> {
    const { rule = 'overlap', points: most = 2000 } = aggregation!;
    const open = points.weight.flatMap((weight, point) => (weight > 0 ? [point] : []));
    if (open.length === 0) throw new Error(`buildings stand on all the ground of "${dataRef}".`);
    const every = Math.ceil(open.length / most);
    const asked = open.filter((_, at) => at % every === 0);
    const { by, all } = await cast(mesh, city.length, Float32Array.from(asked.flatMap((point) => points.xyz.slice(point * 3, point * 3 + 3))), directions, minutes, rule);
    const ground = open.reduce((sum, point) => sum + points.weight[point], 0);
    const shading = city.flatMap(({ layer, id, row }, at) => (by[at] > 0 ? [{ name: layers.length > 1 ? `${layer}:${id}` : id!, row, minutes: by[at] / days / asked.length, share: by[at] / all }] : []));
    shading.sort((a, b) => b.minutes - a.minutes || (a.name < b.name ? -1 : 1));
    return {
        type: 'FeatureCollection',
        features: shading.map(({ name, row, minutes: shade, share }, at) =>
            withColumns({ ...row, id: name }, { shade_area: ground * shade / up, shade_minutes: shade, share, rank: at + 1, sun_tolerance: sun.tolerance ?? 0 })),
    };
}

/** The rows of a pass, one for each group of the sun's steps, with what was measured on their points. */
function rowsOf({ sun, receivers: { strategy }, by, measures = MEASURES }: ShadeComputeSpec, { rows, points }: Measured, groups: readonly SunGroup[], minutes: { shade: Float32Array; longest: Float32Array }): FeatureCollection {
    const [shade, longest] = [minutes.shade, minutes.longest].map((values) => meansByRow(points, values, groups.length, rows.length));
    const sizes = new Float64Array(rows.length);
    points.row.forEach((row, point) => { sizes[row] += points.weight[point]; });
    const size = strategy.type === 'inside' ? 'open_ground' : strategy.type === 'surfaces' ? 'faces' : undefined;
    const ids = featureIds(rows);
    const features = rows.flatMap((row, at) => groups.map(({ value, up, columns }, group) => {
        const own: Feature = by === undefined ? row : { ...row, properties: setValueAtPath({ ...columns, ...row.properties }, by, value) };
        // The rows of several values would lie over one another on a map.
        const apart = groups.length === 1 ? own : { ...own, id: `${ids[at]}:${String(value)}`, geometry: null } as unknown as Feature;
        const held = at * groups.length + group;
        const known = Object.fromEntries(measures.map((name) => [name, MEASURED[name](shade[held], longest[held], up)]));
        return withColumns(apart, { ...known, ...(size && { [size]: sizes[at] }), sun_tolerance: sun.tolerance ?? 0 });
    }));
    return { type: 'FeatureCollection', features };
}

/**
 * The result of a shade pass whose keys {@link shadeRefusal} takes. It throws, before anything is drawn, when a table has no
 * shape its strategy measures, when rows lack an area, a point, an id, a number or a direction, when the sun's steps are out
 * of order or it is never up, and when there is more to measure than a pass takes.
 */
export async function shadeOf(spec: ShadeComputeSpec, tools: ShadeTools): Promise<FeatureCollection> {
    const { sun, receivers: { dataRef, strategy: { type } }, by, aggregation, measures = MEASURES.slice(0, 2), writeBack } = spec;
    const steps = sunSteps(await tools.sun(sun), sun);
    const table = await tools.receivers(dataRef);
    const meters = await metersFor(type, table, dataRef, tools);
    const { directions, of } = mergedDirections(steps.map((step) => towardSun(step, meters.north)), sun.tolerance ?? 0);
    const groups = sunGroups(steps, of, sun.dataRef, by);
    if (type === 'cells' && groups.length > MOST_BANDS)
        throw new Error(`by "${by}" gives ${counted(groups.length)} values, and a raster holds bands for ${MOST_BANDS}: use strategy "inside", or a column with fewer.`);
    if (writeBack && groups.length > 1)
        throw new Error(`by "${by}" gives ${counted(groups.length)} values, whose rows have no shape, and autk-db keeps no row without one: take out writeBack.`);

    const city = await cityOf(spec, tools.layer);
    const standing = (await meters.move(city.map(({ row }) => row))).map((row, at) => raised(row, city[at].scale));
    const measured = await measuredOn(spec, table, city, standing.flatMap(({ pieces }) => pieces), meters);
    const mesh = meshOf(standing.map(({ row }) => row), measured.origin);
    if (aggregation) {
        const minutes = new Float64Array(directions.length);
        of.forEach((direction, step) => { if (direction >= 0) minutes[direction] += steps[step].minutes; });
        return castersOf(spec, city, mesh, measured.points, directions, minutes, groups[0], tools.casters);
    }
    const minutes = await tools.minutes(mesh, measured.points, directions, groups, spec.resolution ?? pixelsFor(measured.points.xyz));
    return type === 'cells' ? rasterOf(measured, minutes, groups, measures, meters.crs, sun.tolerance ?? 0) : rowsOf(spec, measured, groups, minutes);
}
