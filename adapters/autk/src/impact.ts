import { expandCameraSamples, generateViewOrigins } from '@urban-toolkit/autk-compute';
import type { CameraSample } from '@urban-toolkit/autk-compute';
import { computeOrigin } from '@urban-toolkit/autk-core';
import type { ImpactComputeSpec, ImpactLayerSpec, LayerType, RenderComputeSpec, RenderViewpointsSpec } from '@urban-toolkit/the-urban-grammar';
import type { Feature, FeatureCollection } from 'geojson';
import { windowsTable } from './compute-tables';
import { joinedObjects } from './joined-objects';
import { backgroundOf, classesOf, cutByClass, rowsByName, someRows } from './render-layers';
import type { CountedLayer } from './render-layers';
import { abilitiesNeeded, eyesOf, looksOf, metricsOf, partsRefusal, passKeysRefusal, viewpointsOf } from './render-looks';
import type { Ability, RenderRunner } from './render-looks';
import { unknownKeyRefusal } from './unknown-keys';

/**
 * An impact pass: two cities rendered from the same looks, and what changes between them. Each pixel is decided by the
 * graphics card, and at an edge by where in the frame's texture a look falls, so both cities get the same looks in the
 * same order, around the same origin, and draw what they share in the same order: two equal cities give 0 in every row.
 * The passes themselves are handed in, so the unit tests run the rest in Node.
 */

const LAYER_KEYS: ReadonlyArray<keyof ImpactLayerSpec> = ['id', 'dataRef', 'afterRef', 'type', 'objectIdProperty', 'classProperty'];
const PASS_KEYS: ReadonlyArray<keyof ImpactComputeSpec> = ['type', 'workspace', 'outputTableName', 'layerType', 'writeBack', 'layers', 'viewpoints', 'aggregation', 'limit', 'camera', 'tileSize'];

/** Why an impact pass is refused for a key inside `viewpoints`, `aggregation` or `camera` that nothing would read, or `undefined` when each is read. */
function unreadKeyRefusal({ viewpoints, aggregation, camera }: ImpactComputeSpec): string | undefined {
    const { strategy, sampling } = viewpoints;
    const type: unknown = strategy?.type;
    const windows = type === 'building-windows';
    if (strategy !== undefined && !windows && type !== 'centroid') return `viewpoints.strategy.type must be "centroid" or "building-windows", not ${JSON.stringify(type)}.`;
    const unread = unknownKeyRefusal('viewpoints', viewpoints, ['dataRef', 'strategy', 'sampling', 'direction'])
        ?? unknownKeyRefusal('viewpoints.strategy', strategy ?? {}, windows ? ['type', 'floors'] : ['type'])
        ?? unknownKeyRefusal('viewpoints.sampling', sampling ?? {}, ['directions', 'azimuthOffsetDeg', 'pitchDeg'])
        ?? unknownKeyRefusal(`aggregation of a pass that counts ${aggregation.type}`, aggregation, aggregation.type === 'classes' ? ['type', 'by', 'includeBackground', 'backgroundLayerType'] : ['type'])
        ?? unknownKeyRefusal('camera', camera ?? {}, ['fov', 'clip'])
        ?? unknownKeyRefusal('camera.clip', camera?.clip ?? {}, ['near', 'far']);
    if (unread) return unread;
    if (windows && sampling !== undefined) return 'the windows of a building-windows strategy look out of their walls: take out viewpoints.sampling.';
    if (aggregation.type === 'classes' && aggregation.backgroundLayerType !== undefined && !aggregation.includeBackground)
        return 'aggregation.backgroundLayerType names the background, and the pass does not count it: set aggregation.includeBackground.';
    return undefined;
}

/** Why an impact pass is refused by its keys alone, before a table is read, or `undefined` when it takes them. */
export function impactRefusal(spec: ImpactComputeSpec): string | undefined {
    const { outputTableName, layers, aggregation, limit } = spec;
    const unknown = unknownKeyRefusal('the pass', spec, PASS_KEYS);
    if (unknown) return unknown;
    if (typeof outputTableName !== 'string' || outputTableName === '') return `outputTableName must name the new table, not ${JSON.stringify(outputTableName)}.`;
    const lacking = partsRefusal(spec);
    if (lacking) return lacking;
    const isTable = (ref: unknown) => ref === null || (typeof ref === 'string' && ref !== '');
    for (const layer of layers) {
        const { id, dataRef, afterRef = dataRef } = layer;
        const misspelled = unknownKeyRefusal(`layer "${id}"`, layer, LAYER_KEYS);
        if (misspelled) return misspelled;
        const wrong = !isTable(dataRef) ? 'dataRef' : !isTable(afterRef) ? 'afterRef' : undefined;
        if (wrong) return `layer "${id}": ${wrong} must name a table, or be null for a city without the layer, not ${JSON.stringify(layer[wrong])}.`;
        if (dataRef === null && afterRef === null) return `layer "${id}" stands in neither city.`;
    }
    if (layers.every((layer) => layer.afterRef === undefined)) return 'no layer has an afterRef, so both cities are the same.';
    const counts: unknown = aggregation.type;
    if (counts !== 'classes' && counts !== 'objects') return `aggregation.type must be "classes" or "objects", not ${JSON.stringify(counts)}.`;
    const refused = passKeysRefusal(spec) ?? unreadKeyRefusal(spec);
    if (refused) return refused;
    const ofClasses = counts === 'classes';
    if (!ofClasses && layers.every((layer) => layer.objectIdProperty === undefined))
        return 'aggregation objects gives a row for each building, and no layer names the column of their ids: set objectIdProperty.';
    if (limit === undefined) return undefined;
    if (limit === null || typeof limit !== 'object' || Array.isArray(limit)) return `limit must be an object of percentage points, not ${JSON.stringify(limit)}.`;
    const beyond = unknownKeyRefusal(`limit of a pass that counts ${counts}`, limit, ofClasses ? ['classes'] : ['looks', 'pixels']);
    if (beyond) return beyond;
    const [measure, points] = Object.entries(limit).find(([, value]) => value !== undefined && !(typeof value === 'number' && Number.isFinite(value) && value >= 0)) ?? [];
    return measure && `limit.${measure} must be a number of percentage points, 0 or more, not ${JSON.stringify(points)}.`;
}

/** Why a render pass is refused for a key of an impact pass, which it would ignore without a word, or `undefined` for one without. */
export function comparingKeyRefusal(spec: RenderComputeSpec): string | undefined {
    const { layers, limit } = spec as { layers: ReadonlyArray<{ id: string; afterRef?: unknown }>; limit?: unknown };
    const layer = layers.find(({ afterRef }) => afterRef !== undefined);
    const key = layer ? `the afterRef of layer "${layer.id}"` : limit !== undefined ? 'limit' : undefined;
    return key && `${key} is for two cities, which a render pass does not compare: set its type to "impact".`;
}

/** What an impact pass asks of autk-compute beyond npm's 5.0.0: each building's pixels over all looks, or what a render pass asks. */
export function impactNeeds(spec: ImpactComputeSpec): Ability[] {
    return spec.aggregation.type === 'objects' ? ['pixels'] : abilitiesNeeded(spec);
}

/**
 * How a map draws the result of an impact pass: buildings as their first layer that names their ids, and viewpoints as
 * their own table, `undefined`, or as points for the windows of a `building-windows` strategy.
 */
export function impactType({ aggregation, layers, viewpoints }: ImpactComputeSpec): LayerType | undefined {
    if (aggregation.type === 'objects') return layers.find((layer) => layer.objectIdProperty !== undefined)?.type;
    return viewpoints.strategy?.type === 'building-windows' ? 'points' : undefined;
}

/** A layer with the rows of its table in each city, `undefined` where it does not stand. A layer that stands in both has one table twice. */
type StandingLayer = { layer: ImpactLayerSpec; cities: [Table | undefined, Table | undefined] };
type Table = { dataRef: string; collection: FeatureCollection };

/** A measure of a row in the first city and in the second, from 0 to 1, and how many points it may change by and stay the same. */
type Measure = [name: string, before: number, after: number, limit: number];

/**
 * `row` with what each of `measures` says of the two cities under `compute`: `before_<name>` and `after_<name>`, the change
 * in percentage points, and whether it is a loss or a gain, for a change beyond the limit, and not one of a rounding.
 */
function withMeasures(row: Feature, measures: readonly Measure[], more: Record<string, string> = {}): Feature {
    const columns = measures.map(([name, before, after, limit]) => {
        const change = (after - before) * 100;
        const result = Math.abs(change) <= limit + 1e-9 ? 'same' : change < 0 ? 'loss' : 'gain';
        return { [`before_${name}`]: before, [`after_${name}`]: after, [`change_${name}`]: change, [`result_${name}`]: result };
    });
    return { ...row, properties: { ...row.properties, compute: Object.assign({}, row.properties?.compute, ...columns, more) } };
}

/** `items` in the order `first` has their names, then the others as they come. */
function inOrderOf<T>(first: readonly string[], items: readonly T[], names: readonly string[]): T[] {
    const order = new Map(first.map((name, at) => [name, at]));
    const place = (at: number) => order.get(names[at]) ?? first.length;
    return items.map((_, at) => at).sort((a, b) => place(a) - place(b)).map((at) => items[at]);
}

/** The name of each row by its object's id, and by the times that id came before, for the pieces of a building. */
function namesOf({ features }: FeatureCollection, property: string): string[] {
    const seen = new Map<string, number>();
    return features.map((feature) => {
        const id = String(feature.properties?.[property]);
        seen.set(id, (seen.get(id) ?? 0) + 1);
        return `${seen.get(id)} ${id}`;
    });
}

/** The change of each class's share, one row a viewer. A city left without a layer is all background, and needs no pass. */
async function classImpact(spec: ImpactComputeSpec, layers: readonly StandingLayer[], views: FeatureCollection, render: RenderRunner): Promise<FeatureCollection> {
    const { viewpoints, aggregation, camera, tileSize, limit } = spec;
    const byClass = aggregation.type === 'classes' && aggregation.by === 'class';
    const cut = (layer: ImpactLayerSpec, table: Table): CountedLayer[] => (byClass ? cutByClass({ layer, ...table }) : [{ id: layer.id, type: layer.type, collection: table.collection }]);
    const classNames = (cuts: readonly CountedLayer[]) => cuts.map(({ type, countAs = type }) => countAs);
    const cities: [CountedLayer[], CountedLayer[]] = [[], []];
    for (const { layer, cities: [first, second] } of layers) {
        const before = first ? cut(layer, first) : [];
        cities[0].push(...before);
        if (!second) continue;
        let { collection } = second;
        if (first && second !== first && layer.objectIdProperty !== undefined)
            collection = { ...collection, features: inOrderOf(namesOf(first.collection, layer.objectIdProperty), collection.features, namesOf(collection, layer.objectIdProperty)) };
        const after = cut(layer, { ...second, collection });
        cities[1].push(...inOrderOf(classNames(before), after, classNames(after)));
    }
    const background = backgroundOf(aggregation);
    const classes = [...classesOf(cities.flat(), background), ...(background === undefined ? [] : [background])];
    const params = { viewpoints: viewpointsOf(viewpoints, views), aggregation, camera, tileSize };
    const seen: Array<Feature[] | undefined> = [];
    for (const city of cities) seen.push(city.length > 0 ? (await render({ ...params, layers: city })).features : undefined);
    const share = (city: number, row: number, name: string): number => {
        const own = seen[city]?.[row];
        if (own) return metricsOf(own).classes?.[name] ?? 0;
        return name === background ? 1 : 0;
    };
    // The windows of a building-windows strategy are rows autk-compute makes, with its own metrics in them.
    const rows = viewpoints.strategy?.type !== 'building-windows' ? views.features : (seen[0] ?? seen[1])!.map((row) => {
        const compute = { ...row.properties!.compute };
        delete compute.render;
        return { ...row, properties: { ...row.properties, compute } };
    });
    return { ...views, features: rows.map((row, at) => withMeasures(row, classes.map((name): Measure => [name, share(0, at, name), share(1, at, name), limit?.classes ?? 1]))) };
}

/** Every look of `views`, as autk-compute expands a strategy and a sampling. The windows of a building look to the right first. */
function everyLook({ dataRef, strategy, sampling, direction }: RenderViewpointsSpec, views: FeatureCollection): CameraSample[] {
    if (direction) return looksOf(views, dataRef, direction);
    if (strategy?.type === 'building-windows') return looksOf(windowsTable(views, strategy.floors), dataRef, { vector: 'normal', turns: [30, 0, -30] });
    return expandCameraSamples(generateViewOrigins(views), sampling);
}

/** A row that draws nothing. */
const nothing = (properties: Record<string, unknown> = {}): Feature => ({ type: 'Feature', properties, geometry: { type: 'GeometryCollection', geometries: [] } });

/**
 * The change of each building's share of all looks and of all their pixels, one row a building of the layers that name
 * the column of its id. All looks belong to one row without a place, so autk-compute gives the share over all of them.
 *
 * autk-compute renders as many looks at a time as its memory has room for, which is fewer the more objects a city holds.
 * So both cities are handed as many, in one order, a building that stands in the other city alone as a row that draws
 * nothing: each look then falls on the same place of the same texture in both, however many looks there are.
 */
async function objectImpact(spec: ImpactComputeSpec, layers: readonly StandingLayer[], views: FeatureCollection, render: RenderRunner): Promise<FeatureCollection> {
    const { viewpoints, camera, tileSize, limit } = spec;
    const cities: [CountedLayer[], CountedLayer[]] = [[], []];
    const buildings: Array<{ layer: string; id: string; stands: [Feature | undefined, Feature | undefined] }> = [];
    for (const { layer: { id: layer, type, objectIdProperty }, cities: [first, second] } of layers) {
        const hand = (city: number, features: Feature[]) => cities[city].push({ id: layer, type, objectIdProperty, collection: { type: 'FeatureCollection', features } });
        if (objectIdProperty === undefined) {
            const [before, after] = [first, second].map((table) => table?.collection.features ?? []);
            const fill = (rows: Feature[]) => [...rows, ...Array.from({ length: Math.max(before.length, after.length) - rows.length }, () => nothing())];
            [before, after].forEach((rows, city) => hand(city, fill(rows)));
            continue;
        }
        const objectsOf = (table: Table | undefined) => (table ? joinedObjects(table.collection, objectIdProperty, type) : new Map<string, Feature>());
        const before = objectsOf(first);
        const after = second === first ? before : objectsOf(second);
        const ids = [...new Set([...before.keys(), ...after.keys()])];
        [before, after].forEach((objects, city) => hand(city, ids.map((id) => objects.get(id) ?? nothing({ [objectIdProperty]: id }))));
        for (const id of ids) buildings.push({ layer, id, stands: [before.get(id), after.get(id)] });
    }
    const samples = everyLook(viewpoints, views).map((look) => ({ ...look, collectionIndex: 0 }));
    const nobody = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: null, properties: {} }] } as unknown as FeatureCollection;
    const params = { viewpoints: { collection: nobody, samples }, coordinateOrigin: computeOrigin(views), aggregation: { type: 'objects', coverage: 'tile-pixels' }, camera, tileSize } as const;
    const seen: Array<NonNullable<ReturnType<typeof metricsOf>['objects']>> = [];
    for (const [at, city] of cities.entries())
        seen.push(layers.some((layer) => layer.cities[at]) ? metricsOf((await render({ ...params, layers: city })).features[0]).objects! : {});

    const several = new Set(buildings.map(({ layer }) => layer)).size > 1;
    return {
        type: 'FeatureCollection',
        features: buildings.map(({ layer, id, stands: [before, after] }) => {
            const [was, is] = seen.map((objects) => objects[`${encodeURIComponent(layer)}:${encodeURIComponent(id)}`]);
            return withMeasures({ ...(after ?? before)!, id: several ? `${layer}:${id}` : id }, [
                ['looks', was?.sampleRatio ?? 0, is?.sampleRatio ?? 0, limit?.looks ?? 1],
                ['pixels', was ? was.coverage!.fraction : 0, is ? is.coverage!.fraction : 0, limit?.pixels ?? 0.001],
            ], { stands: before && after ? 'both' : before ? 'before' : 'after', layer });
        }),
    };
}

/** What an impact pass runs on: how it reads the tables of its layers and of its viewpoints, and the installed autk-compute. */
export type ImpactTools = {
    layer(dataRef: string): Promise<FeatureCollection>;
    views(dataRef: string): Promise<FeatureCollection>;
    render: RenderRunner;
};

/**
 * The result of an impact pass whose keys {@link impactRefusal} takes. It throws, before anything is rendered, when there is
 * no viewpoint, or one without a place, when a row has no id where its layer names their column, and as a render pass does
 * for rows without a direction or a class.
 */
export async function impactOf(spec: ImpactComputeSpec, { layer: read, views: readViews, render }: ImpactTools): Promise<FeatureCollection> {
    const tables = new Map<string, Promise<Table>>();
    const tableOf = (dataRef: string): Promise<Table> => {
        if (!tables.has(dataRef)) tables.set(dataRef, read(dataRef).then((collection) => ({ dataRef, collection })));
        return tables.get(dataRef)!;
    };
    const standing = async (layer: ImpactLayerSpec): Promise<StandingLayer> => {
        const { dataRef: before, afterRef: after = before } = layer;
        const [first, second] = await Promise.all([before, after].map((ref) => (ref === null ? undefined : tableOf(ref))));
        return { layer, cities: [first, second] };
    };
    const layers = await Promise.all(spec.layers.map(standing));
    const views = await readViews(spec.viewpoints.dataRef);
    if (eyesOf(views, spec.viewpoints.dataRef).length === 0) throw new Error(`"${spec.viewpoints.dataRef}" has no row to look from.`);
    for (const { layer: { objectIdProperty }, cities } of layers) {
        for (const table of objectIdProperty === undefined ? [] : cities) {
            const { unnamed } = rowsByName(table?.collection.features ?? [], (row) => row.properties?.[objectIdProperty!]);
            if (unnamed > 0) throw new Error(`${someRows(unnamed, table!.collection.features.length, table!.dataRef)} no "${objectIdProperty}", so ${unnamed === 1 ? 'it' : 'they'} cannot be found in the other city.`);
        }
    }
    return spec.aggregation.type === 'classes' ? classImpact(spec, layers, views, render) : objectImpact(spec, layers, views, render);
}
