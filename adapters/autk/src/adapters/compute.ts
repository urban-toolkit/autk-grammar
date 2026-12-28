import { ClustersComputeSpec, ComputeAdapter, ComputeSpec, GpgpuComputeSpec, ImpactComputeSpec, RenderComputeSpec, ShadeComputeSpec, WindowsComputeSpec } from '@urban-toolkit/the-urban-grammar';
import type { LayerType, RenderLayerSpec, WorkspaceName } from '@urban-toolkit/the-urban-grammar';
import { AutkDb } from '@urban-toolkit/autk-db';
import { AutkComputeEngine } from '@urban-toolkit/autk-compute';
import { FeatureCollection } from 'geojson';
import { ComputeCache, ComputeLayerTypes, GeoJsonCache } from '../types';
import { computeLayerNames, runCompute } from '../compute-params';
import { clustersTable, hasShape, windowKeysRefusal, windowsByRowHeight, windowsTable, withWindowColumns } from '../compute-tables';
import { givenShapes, pointMover } from '../given-rows';
import { comparingKeyRefusal, impactNeeds, impactOf, impactRefusal, impactType } from '../impact';
import { withObjectsJoined } from '../joined-objects';
import { backgroundOf, classesOf, cutByClass } from '../render-layers';
import type { PassLayer } from '../render-layers';
import { abilitiesNeeded, abilityRefusal, eyesOf, partsRefusal, passKeysRefusal, placesIn, viewpointsOf } from '../render-looks';
import type { PassParams, RenderRunner } from '../render-looks';
import { shadeOf, shadeRefusal, shadeType } from '../shade';
import { minutesCast, minutesInShade, shadeAbilityRefusal } from '../shade-gpu';
import { enterWorkspace, inWorkspaceCrs, plainRowsOf, tableKey, layerOf } from '../workspace';
import { unitRefusal } from '../workspace-unit';
import { writeBack } from '../write-back';
import { rowKeys } from '../rows';

/**
 * The layer types a render pass draws. autk-compute skips a layer of any other type, points among them, with only a
 * warning, so the adapter refuses one.
 */
const RENDER_LAYER_TYPES: ReadonlyArray<RenderLayerSpec['type']> = ['surface', 'parks', 'water', 'roads', 'buildings', 'polygons', 'polylines'];

/** Why `pass` refuses its layers, one of a type it cannot draw, or `undefined` when it draws them all. */
function typeRefusal(layers: ReadonlyArray<{ id: string; type: string }>, pass: string): string | undefined {
    const layer = layers.find(({ type }) => !(RENDER_LAYER_TYPES as readonly string[]).includes(type));
    return layer && `layer "${layer.id}" has the type "${layer.type}", which ${pass} cannot draw. A layer's type is one of ${RENDER_LAYER_TYPES.join(', ')}.`;
}

/** The `type` of each kind of compute pass; a pass without one is a GPGPU pass. */
const COMPUTE_TYPES: ReadonlyArray<NonNullable<ComputeSpec['type']>> = ['gpgpu', 'render', 'impact', 'shade', 'windows', 'clusters'];

/** Runs a render pass on the installed autk-compute, one function for all of them, so what it can do is asked once a page. */
const renderPass: RenderRunner = (params) => new AutkComputeEngine().renderPipeline(params);

/** The type of the table `name`, which the database knows or an earlier pass wrote. */
function layerTypeOf(db: AutkDb, name: string, workspace: string | undefined, types?: ComputeLayerTypes): LayerType | undefined {
    return types?.get(tableKey(workspace, name)) ?? db.getTablesMetadata().find((table) => table.name === name)?.type as LayerType | undefined;
}

/**
 * The features of a GeoJSON source's table that autk-db kept, each as `source` gave it, in the order of `kept`, the table
 * as autk-db exports it, which maps and `grammar.data` show. autk-db cuts a table to its workspace's box and crop as it
 * loads it, and keeps its rows in an order of its own: the data adapter hands it a first feature without a geometry after
 * the first one with one. A feature is found among autk-db's rows by its feature id (`rowKeys`), as maps and plots find a
 * row. Without `source`, `kept`.
 */
function sourceRowsKept(kept: FeatureCollection, source: FeatureCollection | undefined): FeatureCollection {
    if (!source) return kept;
    const features = source.features ?? [];
    const byKey = new Map(rowKeys(features).map((key, at) => [key, features[at]]));
    return { ...source, features: rowKeys(kept.features ?? []).flatMap((key) => byKey.get(key) ?? []) };
}

/**
 * The compute adapter `AutkGrammar` runs. Its `resolveCompute(db, pass)` runs one entry of a spec's `compute`, in the
 * pass's workspace, which it leaves current: a GPGPU, render, impact or shade pass on autk-compute, or a windows or clusters
 * pass on the CPU through autk-core. It does nothing without a database.
 *
 * A host calls it to run compute passes exactly as the grammar does. Those on autk-compute need WebGPU. Results are
 * kept in the caches, and in autk-db too for a pass with `writeBack`: `cache` receives each pass's result under
 * {@link tableKey} of its `outputTableName`, or of the table it computed over, and a later pass reads a table from it
 * first. `types` receives the layer type of each
 * table a pass wrote under its own `outputTableName`, which a map needs to draw it. `sources` is the cache the data
 * adapter fills: a pass reads a `fromFeature` table from it next, the features autk-db kept of it, when a GeoJSON source
 * put the table there with its coordinates in the workspace's CRS, and an impact or shade pass, or a render pass with a
 * `direction` or a count `by`, reads its layers and what it looks from or measures from it, every row the source gave.
 */
export function createComputeAdapter(cache?: ComputeCache, types?: ComputeLayerTypes, sources?: GeoJsonCache): ComputeAdapter {

    /** Reads a table, from the cache when an earlier pass wrote it there. */
    async function read(db: AutkDb, name: string, workspace?: string): Promise<FeatureCollection> {
        return cache?.get(tableKey(workspace, name)) ?? await layerOf(db, name);
    }

    /**
     * Stores a pass's result under `outputTableName`, or, without it, in place of the table `source`, and with
     * `writeBack` keeps it in autk-db too (see {@link writeBack}; `label` names the pass in a refusal). A map draws a
     * new table as the spec's `layerType` says, else as `resultType`, else as it draws `source`.
     */
    async function store(
        db: AutkDb, result: FeatureCollection, source: string, label: string,
        spec: { workspace?: WorkspaceName; outputTableName?: string; layerType?: LayerType; writeBack?: boolean }, resultType?: LayerType,
    ): Promise<void> {
        const name = spec.outputTableName ?? source;
        const type = spec.layerType ?? resultType ?? layerTypeOf(db, source, spec.workspace, types);
        if (spec.writeBack) await writeBack(db, label, name, result, type, spec.outputTableName === undefined);
        if (!cache) return;
        cache.set(tableKey(spec.workspace, name), result);
        if (spec.outputTableName && type) types?.set(tableKey(spec.workspace, name), type);
    }

    /** Every row the source of a table gave, whole, for a pass that looks each row's own way, counts by class, compares two cities or measures shade. */
    const readWhole = (db: AutkDb, name: string, workspace?: string): Promise<FeatureCollection> => givenShapes(db, name, workspace, { computed: cache, sources });

    /** The rows of such a pass's layer: those of {@link readWhole} that have a shape, since autk-core stops at one without, or at an empty polygon. */
    async function readLayer(db: AutkDb, name: string, workspace?: string): Promise<FeatureCollection> {
        const table = await readWhole(db, name, workspace);
        return { ...table, features: table.features.filter((row) => hasShape(row.geometry)) };
    }

    /** Why such a pass, which looks from the rows of `views`, is refused in its workspace, one that is not in meters. Without a place among them, it is refused for that. */
    async function workspaceRefusal(db: AutkDb, views: FeatureCollection): Promise<string | undefined> {
        const [place] = placesIn(views);
        return place && await unitRefusal(db, [place.origin[0], place.origin[1]]);
    }

    async function resolveRender(db: AutkDb, spec: RenderComputeSpec): Promise<void> {
        const refuse = (message: string) => new Error(`Render pass "${spec.outputTableName}": ${message}`);
        const refused = partsRefusal(spec) ?? typeRefusal(spec.layers, 'a render pass') ?? comparingKeyRefusal(spec) ?? passKeysRefusal(spec) ?? await abilityRefusal(renderPass, abilitiesNeeded(spec));
        if (refused) throw refuse(refused);

        const { viewpoints, aggregation, camera, tileSize } = spec;
        const byClass = aggregation.type === 'classes' && aggregation.by === 'class';
        // Without either key, a pass reads its tables as a map draws them, cut to the first one, as it did before it had them.
        const whole = viewpoints.direction !== undefined || aggregation.by !== undefined;
        const layers = await Promise.all(spec.layers.map(async (layer) => ({ layer, dataRef: layer.dataRef, collection: await (whole ? readLayer : read)(db, layer.dataRef, spec.workspace) })));
        const views = await (whole ? readWhole : read)(db, viewpoints.dataRef, spec.workspace);
        const unit = whole ? await workspaceRefusal(db, views) : undefined;
        if (unit) throw refuse(unit);
        // autk-compute counts one row for an id and stops at the second, so the rows of an object are joined.
        const wholeLayer = ({ layer: { id, type, objectIdProperty }, collection }: PassLayer) =>
            ({ id, type, objectIdProperty, collection: aggregation.type === 'objects' && objectIdProperty !== undefined ? withObjectsJoined(collection, objectIdProperty, type) : collection });
        let params: PassParams;
        try {
            // autk-compute gives a row without a place 0 of every class, the sky among them.
            if (whole) eyesOf(views, viewpoints.dataRef);
            params = {
                layers: byClass ? layers.flatMap(cutByClass) : layers.map(wholeLayer),
                viewpoints: viewpointsOf(viewpoints, views), aggregation, camera, tileSize,
            };
            if (byClass) classesOf(params.layers, backgroundOf(aggregation));
        } catch (error) {
            throw refuse(error instanceof Error ? error.message : String(error));
        }
        const result = await renderPass(params);

        // With `building-windows` the result holds one point per window, not the viewpoints' features.
        await store(db, result, spec.viewpoints.dataRef, `Render pass "${spec.outputTableName}"`, spec,
            spec.viewpoints.strategy?.type === 'building-windows' ? 'points' : undefined);
    }

    async function resolveImpact(db: AutkDb, spec: ImpactComputeSpec): Promise<void> {
        const label = `Impact pass "${spec.outputTableName}"`;
        const refused = impactRefusal(spec) ?? typeRefusal(spec.layers, 'an impact pass') ?? await abilityRefusal(renderPass, impactNeeds(spec));
        if (refused) throw new Error(`${label}: ${refused}`);
        const readViews = async (dataRef: string) => {
            const views = await readWhole(db, dataRef, spec.workspace);
            const unit = await workspaceRefusal(db, views);
            if (unit) throw new Error(unit);
            return views;
        };
        let result: FeatureCollection;
        try {
            result = await impactOf(spec, { layer: (dataRef) => readLayer(db, dataRef, spec.workspace), views: readViews, render: renderPass });
        } catch (error) {
            throw new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
        }
        await store(db, result, spec.viewpoints.dataRef, label, spec, impactType(spec));
    }

    /**
     * The rows of the table `name` of `workspace`, in the order its source gave them, which autk-db's export need not keep,
     * and with no need for a geometry. The database works in the pass's own workspace again after it.
     */
    async function readInOrder(db: AutkDb, name: string, workspace: string | undefined, own: string | undefined): Promise<FeatureCollection> {
        const key = tableKey(workspace, name);
        const given = cache?.get(key) ?? sources?.get(key);
        if (given) return given;
        await enterWorkspace(db, workspace);
        try {
            return await plainRowsOf(db, name) ?? await layerOf(db, name);
        } finally {
            await enterWorkspace(db, own);
        }
    }

    async function resolveShade(db: AutkDb, spec: ShadeComputeSpec): Promise<void> {
        const label = `Shade pass "${spec.outputTableName}"`;
        const refused = shadeRefusal(spec) ?? shadeAbilityRefusal();
        if (refused) throw new Error(`${label}: ${refused}`);
        let result: FeatureCollection;
        try {
            result = await shadeOf(spec, {
                crs: db.getWorkspaceConfiguration().crs, move: pointMover(db), minutes: minutesInShade, casters: minutesCast,
                layer: (dataRef) => readLayer(db, dataRef, spec.workspace), receivers: (dataRef) => readWhole(db, dataRef, spec.workspace),
                sun: ({ dataRef, workspace }) => readInOrder(db, dataRef, workspace ?? spec.workspace, spec.workspace),
            });
        } catch (error) {
            throw new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
        }
        await store(db, result, spec.receivers.dataRef, label, spec, shadeType(spec));
    }

    async function resolveWindows(db: AutkDb, spec: WindowsComputeSpec): Promise<void> {
        const refuse = (message: string) => new Error(`Windows pass "${spec.outputTableName}": ${message}`);
        const refused = windowKeysRefusal(spec);
        if (refused) throw refuse(refused);
        // The buildings are read as a render pass reads its viewpoints, so the windows are those its building-windows
        // strategy renders from.
        const buildings = await read(db, spec.dataRef, spec.workspace);
        let windows: FeatureCollection;
        try {
            windows = spec.rowHeight === undefined ? windowsTable(buildings, spec.floors!) : windowsByRowHeight(buildings, spec.rowHeight);
        } catch (error) {
            throw refuse(`autk-core places no windows on "${spec.dataRef}": ${error instanceof Error ? error.message : String(error)}`);
        }
        try {
            windows = withWindowColumns(windows, buildings, spec);
        } catch (error) {
            throw refuse(error instanceof Error ? error.message : String(error));
        }
        await store(db, windows, spec.dataRef, `Windows pass "${spec.outputTableName}"`, spec, 'points');
    }

    async function resolveClusters(db: AutkDb, spec: ClustersComputeSpec): Promise<void> {
        if (typeof spec.outputColumnName !== 'string' || spec.outputColumnName === '')
            throw new Error(`Clusters pass over "${spec.dataRef}": outputColumnName must name the column of the cluster ids, not ${JSON.stringify(spec.outputColumnName)}.`);
        // The table is read as a GPGPU pass reads its own: as an earlier pass wrote it, else as autk-db keeps it.
        const table = await read(db, spec.dataRef, spec.workspace);
        await store(db, clustersTable(table, spec.outputColumnName), spec.dataRef, `Clusters pass over "${spec.dataRef}"`, spec);
    }

    async function resolveGpgpu(db: AutkDb, spec: GpgpuComputeSpec): Promise<void> {
        // A table an earlier compute pass wrote is read from the cache, so passes chain.
        // Only the pass's own table must load; a `fromFeature` table that cannot
        // falls back to the directive's `default`.
        const layers: Record<string, FeatureCollection | undefined> = {};
        const workspaceCrs = db.getWorkspaceConfiguration().crs;
        for (const name of computeLayerNames(spec)) {
            const key = tableKey(spec.workspace, name);
            // A `fromFeature` table a GeoJSON source loaded is read as the source gave it, each feature with its own
            // tags, but only the features autk-db kept, in the order `grammar.data` gives them (sourceRowsKept).
            // autk-db keeps each feature of a buildings table in its building model, the parts' geometries inside a
            // GeometryCollection, whose polygons a batched entry that reads the geometry packs one by one with their
            // parts' tags (buildBatchedUniforms). The pass's own table is read as autk-db keeps it, as a map draws it,
            // so its result holds the rows the map draws.
            const cached = cache?.get(key);
            if (cached) layers[name] = cached;
            else if (name === spec.dataRef) layers[name] = await layerOf(db, name);
            else {
                try { layers[name] = sourceRowsKept(await layerOf(db, name), inWorkspaceCrs(sources?.get(key), workspaceCrs)); }
                catch { layers[name] = undefined; }
            }
        }

        const engine = new AutkComputeEngine();
        const result = await runCompute(spec, layers, params => engine.gpgpuPipeline(params));

        await store(db, result, spec.dataRef, `GPGPU pass over "${spec.dataRef}"`, spec);
    }

    return {
        async resolveCompute(context: AutkDb | undefined, spec: ComputeSpec): Promise<AutkDb | undefined> {
            // A pass of any other type would run as a GPGPU pass, and fail on the fields it lacks.
            const type: unknown = (spec as { type?: unknown }).type;
            if (type !== undefined && !(COMPUTE_TYPES as readonly unknown[]).includes(type))
                throw new Error(`Unknown compute pass type "${String(type)}".`);
            if (!context) return;
            await enterWorkspace(context, spec.workspace);
            if (spec.type === 'render') await resolveRender(context, spec);
            else if (spec.type === 'impact') await resolveImpact(context, spec);
            else if (spec.type === 'shade') await resolveShade(context, spec);
            else if (spec.type === 'windows') await resolveWindows(context, spec);
            else if (spec.type === 'clusters') await resolveClusters(context, spec);
            else await resolveGpgpu(context, spec);
            return context;
        }
    }
}
