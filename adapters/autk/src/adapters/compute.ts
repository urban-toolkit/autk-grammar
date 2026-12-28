import { ClustersComputeSpec, ComputeAdapter, ComputeSpec, GpgpuComputeSpec, RenderComputeSpec, WindowsComputeSpec } from '@urban-toolkit/the-urban-grammar';
import type { LayerType, RenderLayerSpec, WorkspaceName } from '@urban-toolkit/the-urban-grammar';
import { AutkDb } from '@urban-toolkit/autk-db';
import { AutkComputeEngine } from '@urban-toolkit/autk-compute';
import { FeatureCollection } from 'geojson';
import { ComputeCache, ComputeLayerTypes, GeoJsonCache } from '../types';
import { computeLayerNames, runCompute } from '../compute-params';
import { clustersTable, windowKeysRefusal, windowsByRowHeight, windowsTable, withWindowColumns } from '../compute-tables';
import { enterWorkspace, inWorkspaceCrs, tableKey, layerOf } from '../workspace';
import { writeBack } from '../write-back';
import { rowKeys } from '../rows';

/**
 * The layer types a render pass draws. autk-compute skips a layer of any other type, points among them, with only a
 * warning, so the adapter refuses one.
 */
const RENDER_LAYER_TYPES: ReadonlyArray<RenderLayerSpec['type']> = ['surface', 'parks', 'water', 'roads', 'buildings', 'polygons', 'polylines'];

/** The `type` of each kind of compute pass; a pass without one is a GPGPU pass. */
const COMPUTE_TYPES: ReadonlyArray<NonNullable<ComputeSpec['type']>> = ['gpgpu', 'render', 'windows', 'clusters'];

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
 * pass's workspace, which it leaves current: a GPGPU pass or a render pass on autk-compute, or a windows or clusters
 * pass on the CPU through autk-core. It does nothing without a database.
 *
 * A host calls it to run compute passes exactly as the grammar does. GPGPU and render passes need WebGPU. Results are
 * kept in the caches, and in autk-db too for a pass with `writeBack`: `cache` receives each pass's result under
 * {@link tableKey} of its `outputTableName`, or of the table it computed over, and a later pass reads a table from it
 * first. `types` receives the layer type of each
 * table a pass wrote under its own `outputTableName`, which a map needs to draw it. `sources` is the cache the data
 * adapter fills: a pass reads a `fromFeature` table from it next, the features autk-db kept of it, when a GeoJSON source
 * put the table there with its coordinates in the workspace's CRS.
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

    async function resolveRender(db: AutkDb, spec: RenderComputeSpec): Promise<void> {
        for (const layer of spec.layers) {
            if (!(RENDER_LAYER_TYPES as readonly string[]).includes(layer.type))
                throw new Error(`Render pass "${spec.outputTableName}": layer "${layer.id}" has the type "${layer.type}", which a render pass cannot draw. A layer's type is one of ${RENDER_LAYER_TYPES.join(', ')}.`);
        }

        const layers = await Promise.all(spec.layers.map(async (layer) => ({
            id: layer.id,
            collection: await read(db, layer.dataRef, spec.workspace),
            type: layer.type,
            objectIdProperty: layer.objectIdProperty,
        })));

        const result = await new AutkComputeEngine().renderPipeline({
            layers,
            viewpoints: {
                collection: await read(db, spec.viewpoints.dataRef, spec.workspace),
                strategy: spec.viewpoints.strategy,
                sampling: spec.viewpoints.sampling,
            },
            aggregation: spec.aggregation,
            camera: spec.camera,
            tileSize: spec.tileSize,
        });

        // With `building-windows` the result holds one point per window, not the viewpoints' features.
        await store(db, result, spec.viewpoints.dataRef, `Render pass "${spec.outputTableName}"`, spec,
            spec.viewpoints.strategy?.type === 'building-windows' ? 'points' : undefined);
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
            else if (spec.type === 'windows') await resolveWindows(context, spec);
            else if (spec.type === 'clusters') await resolveClusters(context, spec);
            else await resolveGpgpu(context, spec);
            return context;
        }
    }
}
