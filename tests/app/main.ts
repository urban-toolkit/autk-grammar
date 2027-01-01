import { AutkGrammar, applyCamera, playCameraMotion } from '@urban-toolkit/autk-grammar';
// The whole entry, for the exports a test reads at its call (runOnHostDb), so the page loads with a grammar that lacks one.
import * as grammarEntry from '@urban-toolkit/autk-grammar';
import type { AutkGrammarOptions, CameraTour, GrammarPickingEvent, Targets } from '@urban-toolkit/autk-grammar';
import type { CameraMotionStep, CameraSpec, DataSourceSpec, UrbanSpec } from '@urban-toolkit/the-urban-grammar';
import { ColorMap } from '@urban-toolkit/autk-core';
import type { ColorMapInterpolator, ColorRGB } from '@urban-toolkit/autk-core';
import { AutkDb } from '@urban-toolkit/autk-db';
import { AutkMap } from '@urban-toolkit/autk-map';
import { PlotStyle } from '@urban-toolkit/autk-plot';
import type { FeatureCollection, Geometry } from 'geojson';
import type { Compared, Kind } from './both-ways.mts';

export type TableSummary = { features: number; properties: string[] };
export type RunSummary = { tables: Record<string, TableSummary>; plotSvgs: number };

/** A pane the gallery hub's code made: the id of the element its view draws in, its view's `id`, and its box on the page. */
export type PaneBox = { target: string; viewId: string | null; left: number; top: number; width: number; height: number };

/** What autk-map holds for one layer of a map. */
export type LayerState = {
    id: string;
    type: string;
    color?: ColorRGB;
    strokeColor?: ColorRGB;
    showBorders?: boolean;
    polylinesWidth?: number;
    pointSize?: number;
    isColorMap?: boolean;
    isPick?: boolean;
    interpolator?: string;
    domain?: Array<number | string>;
    labels?: string[];
    highlightedIds?: number[];
    skippedIds?: number[];
    polylinesWidthByComponent?: number[];
};

/**
 * A map's terrain: the band autk-map was handed for it, the lowest and highest finite values of that band, the
 * `validation` it was handed (absent when it was handed none, which turns autk-map's validation on), and the heightfield
 * autk-map built from it: its cells across and down, its lowest and highest heights, and its bounds
 * `[minX, minY, maxX, maxY]` around the map's origin.
 */
export type TerrainState = {
    band: string;
    bandMin: number;
    bandMax: number;
    validation?: unknown;
    width: number;
    height: number;
    minHeight: number;
    maxHeight: number;
    bounds: number[];
};

/** A map's legend as the page shows it: its heading, its labels left to right, and whether it shows. */
export type LegendState = { title: string | null; labels: string[]; visible: boolean };

/**
 * Where a map's camera is, in the map's world: its eye, the point it looks at, its line of sight (a unit vector, read
 * from its view matrix) and its up direction, with the map's origin, the point of the workspace's CRS the world is
 * relative to.
 */
export type CameraView = { eye: number[]; lookAt: number[]; sight: number[]; up: number[]; origin: number[] };

/** A mark a plot draws: the row autk-plot binds to it, and its fill and stroke as the page computes them, `rgb(r, g, b)`. */
export type DrawnMark = { datum: Record<string, unknown> | null; fill: string; stroke: string };

/**
 * A table as the grammar's compute steps hold it (`ComputeSteps.computed`): the layer type a map draws it as, null when
 * they give none, and each feature's properties; null when they hold no result of a pass for it.
 */
export type ComputedRows = { layerType: string | null; rows: Array<Record<string, unknown> | null> } | null;

/** What `ComputeSteps.computed` gives for each table a test names, once the passes have run and once the sources after compute have. */
export type HostRun = { afterPasses: Record<string, ComputedRows>; atEnd: Record<string, ComputedRows> };

/**
 * What a host's own adapters around the grammar's saw of a run (`window.runWrapped`, `window.runWrappedAgain`): each
 * call of the wrap functions since the grammar was made, each workspace, source and pass the run sent through them, in
 * order, whether the run went on with the database the host's data adapter handed the grammar's, and how many databases
 * the host's data adapter has made over the grammar's runs.
 */
export type WrappedRun = { wrapped: string[]; steps: string[]; onHostDb: boolean; databases: number };

/**
 * What `window.runPastAnother` saw: how its first run ended, null when it resolved, else its error's message; once it
 * ended, whether the grammar's first map and the collection of the plot it names are still those the second run made;
 * and how many handlers the grammar took to remove at `destroy()` after the second run ended.
 */
export type PastAnother = { firstRun: string | null; secondMap: boolean; secondCollection: boolean; addedHandlers: number };

/** A map's `init()` held by `window.holdNextMapInit`: settles once the map waits in it, and lets it go on. */
export type MapInitHold = { reached: Promise<void>; release: () => void };

/** A run of `window.runStreets`: how long it took until its map had drawn a frame, in milliseconds, and how often it fetched its file. */
export type StreetsRun = { ms: number; fetched: number };

const examples = import.meta.glob<{ spec: UrbanSpec }>('../../gallery/src/examples/*.ts');

function element(tag: 'canvas' | 'div', id: string): HTMLElement {
    const el = document.createElement(tag);
    el.id = id;
    document.getElementById('stage')!.appendChild(el);
    return el;
}

declare global {
    interface Window {
        grammar: AutkGrammar;
        besideGrammar?: AutkGrammar;
        runSpec: (spec: UrbanSpec, plotTargets?: 'one' | 'each') => Promise<RunSummary>;
        runBeside: (spec: UrbanSpec) => Promise<void>;
        plotStyle: () => { markColor: string; highlightColor: string };
        runInPanes: (spec: UrbanSpec, width: number, height: number, styles?: 'hub') => Promise<{ targets: Record<string, unknown>; panes: PaneBox[] }>;
        runAgain: (spec: UrbanSpec) => Promise<void>;
        runExample: (name: string) => Promise<RunSummary>;
        exampleSpec: (name: string) => Promise<UrbanSpec>;
        valueAt: (table: string, index: number, path: string) => Promise<unknown>;
        featureExtents: (table: string) => Promise<number[][]>;
        dbRows: (query: string) => Promise<Array<Record<string, unknown>>>;
        dbLayer: (table: string, osmElements?: boolean) => Promise<FeatureCollection<Geometry | null>>;
        dbBands: (table: string) => Promise<Array<{ id: string; label?: string }>>;
        dbUpdate: (params: Parameters<AutkDb['updateTable']>[0]) => Promise<void>;
        hostDb?: AutkDb;
        runOnHostDb: (spec: UrbanSpec, names: string[]) => Promise<HostRun>;
        hostRows: (query: string) => Promise<Array<Record<string, unknown>>>;
        runWrapped: (spec: UrbanSpec) => Promise<WrappedRun>;
        runWrappedAgain: (spec: UrbanSpec) => Promise<WrappedRun>;
        runPastAnother: (first: UrbanSpec, second: UrbanSpec, plotId: string) => Promise<PastAnother>;
        bothWays: (kind: Kind) => Promise<Record<string, Compared>>;
        cutToTheFirst: () => ReturnType<typeof import('./both-ways.mts')['cutToTheFirst']>;
        runStreets: (count: number, how: 'inline' | 'url', camera?: CameraSpec, first?: DataSourceSpec) => Promise<StreetsRun>;
        largestBuffer: (spec: UrbanSpec) => Promise<number>;
        holdNextMapInit: (at?: 'start' | 'end') => MapInitHold;
        drawnCount: (canvasId: string, layerId: string) => number | undefined;
        handedToLayer: (canvasId: string, dataRef: string, layerId: string) => boolean;
        readMap: (canvasId: string) => Promise<string>;
        mapLayers: (canvasId: string) => LayerState[];
        drawnRows: (canvasId: string, layerId: string) => Array<Record<string, unknown> | null>;
        cameraState: (canvasId: string) => { eye: number[]; lookAt: number[] };
        cameraView: (canvasId: string) => CameraView;
        turnCamera: (canvasId: string, camera: CameraSpec) => void;
        playTour: (canvasId: string, motion: CameraMotionStep[]) => void;
        tour?: CameraTour;
        tourEnded?: boolean;
        rasterCells: (canvasId: string, layerId: string) => { values: number[]; rgba: number[] };
        handedBand: (canvasId: string, layerId: string, band: string) => number[];
        handedBbox: (canvasId: string, layerId: string) => number[];
        mapOrigin: (canvasId: string) => number[];
        terrain: (canvasId: string) => TerrainState | null;
        buildingTops: (canvasId: string, layerId: string) => Array<number | null>;
        meshCorners: (canvasId: string, layerId: string) => number[][][];
        onCanvas: (canvasId: string, points: number[][]) => number[][];
        mapUi: (canvasId: string) => { menu: boolean; legend: boolean; credit: boolean };
        legend: () => LegendState | null;
        plotMarks: (target?: string) => DrawnMark[];
        plotTicks: (target: string, selector: string) => Array<Array<[unknown, string]>>;
        plotAxisTitles: (target?: string) => string[];
        schemeColor: (value: number, interpolator: string, domain: number[]) => ColorRGB;
        domainLabels: (domain: number[]) => string[];
        pageReady?: boolean;
    }
}

function mapOn(canvasId: string): AutkMap {
    const map = window.grammar.maps.find((m) => m.canvas.id === canvasId);
    if (!map) throw new Error(`No map draws on #${canvasId}`);
    return map;
}

/**
 * The collection autk-map was handed for each layer of each map, recorded as autk-map loads it, so a test reads what a
 * map draws from what autk-map itself was given rather than from the grammar.
 */
const handed = new WeakMap<AutkMap, Map<string, FeatureCollection>>();
const loadCollection = AutkMap.prototype.loadCollection;
AutkMap.prototype.loadCollection = function (this: AutkMap, ...args: Parameters<AutkMap['loadCollection']>) {
    const [layerId, { collection }] = args;
    if (!handed.has(this)) handed.set(this, new Map());
    handed.get(this)!.set(layerId, collection as FeatureCollection);
    return loadCollection.apply(this, args);
};
window.drawnCount = (canvasId, layerId) => handed.get(mapOn(canvasId))?.get(layerId)?.features.length;

/**
 * Whether the collection the grammar's `mapLayers` gives for the layer `layerId` of the table `dataRef`, on the map on
 * #canvasId, is the very collection autk-map was handed for that layer, as `loadCollection` recorded it.
 */
window.handedToLayer = (canvasId: string, dataRef: string, layerId: string) => {
    const map = mapOn(canvasId);
    const layer = window.grammar.mapLayers(dataRef).find((candidate) => candidate.map === map && candidate.layerId === layerId);
    const recorded = handed.get(map)?.get(layerId);
    return recorded !== undefined && layer?.collection === recorded;
};

/**
 * The raster collection, the band's path and the `validation` autk-map was handed for the terrain of each map, recorded
 * as it builds it.
 */
const terrains = new WeakMap<AutkMap, { collection: FeatureCollection; property: string; validation: unknown }>();
const loadTerrain = AutkMap.prototype.loadTerrain;
AutkMap.prototype.loadTerrain = function (this: AutkMap, ...args: Parameters<AutkMap['loadTerrain']>) {
    const { source, validation } = args[0];
    if ('collection' in source) terrains.set(this, { collection: source.collection as FeatureCollection, property: source.property, validation });
    return loadTerrain.apply(this, args);
};

/**
 * The hold the next map's `init()` waits in, which `window.holdNextMapInit` sets, and that `init()` takes: at its start,
 * before autk-map's own `init()`, or at its end, after it. `wait` settles once the hold is released.
 */
let mapInitHold: { at: 'start' | 'end'; wait: () => Promise<void> } | undefined;
const init = AutkMap.prototype.init;
AutkMap.prototype.init = async function (this: AutkMap, ...args: Parameters<AutkMap['init']>) {
    const hold = mapInitHold;
    mapInitHold = undefined;
    if (hold?.at === 'start') await hold.wait();
    await init.apply(this, args);
    if (hold?.at === 'end') await hold.wait();
};

/**
 * Holds the next map a run makes in its `init()`, which the map adapter awaits once it has made the map, before it
 * loads the map's layers, until `release()`: a test does what it does there, such as `destroy()`, once `reached`
 * settles. The map waits at the start of its `init()`, before autk-map's own, or with `at` `'end'` once autk-map's own
 * `init()` has run: the map has then configured its canvas's WebGPU context, drawn a first frame and built its controls.
 */
window.holdNextMapInit = (at: 'start' | 'end' = 'start') => {
    let reached = () => {};
    let release = () => {};
    const atHold = new Promise<void>((resolve) => { reached = resolve; });
    const released = new Promise<void>((resolve) => { release = resolve; });
    mapInitHold = { at, wait: () => { reached(); return released; } };
    return { reached: atHold, release };
};

/**
 * The spec of a gallery example, loaded in the page, so a test can run it changed. The examples that name an enum
 * import the grammar at run time, which the test process cannot do: it never builds the grammar.
 */
window.exampleSpec = async (name: string) => {
    const load = examples[`../../gallery/src/examples/${name}.ts`];
    if (!load) throw new Error(`No gallery example named ${name}`);
    return (await load()).spec;
};

/** Runs a gallery example spec. */
window.runExample = async (name: string) => window.runSpec(await window.exampleSpec(name));

/**
 * Destroys the grammar of the previous run, empties the stage, and makes a canvas per map of `spec` and a div for its
 * plots, as `runSpec` describes. Returns the grammar's targets.
 */
function freshStage(spec: UrbanSpec, plotTargets: 'one' | 'each'): Targets {
    window.grammar?.destroy();
    document.getElementById('stage')!.innerHTML = '';
    const maps = Array.isArray(spec.map) ? spec.map.map((_, i) => `map${i}`) : spec.map ? ['map0'] : [];
    maps.forEach((id) => element('canvas', id));
    const plotCount = spec.plot === undefined ? 0 : Array.isArray(spec.plot) ? spec.plot.length : 1;
    const plotIds = plotTargets === 'each' ? Array.from({ length: plotCount }, (_, i) => `plot${i}`) : plotCount ? ['plot'] : [];
    plotIds.forEach((id) => element('div', id));
    return {
        ...(maps.length && { map: Array.isArray(spec.map) ? maps : maps[0] }),
        ...(plotIds.length && { plot: plotTargets === 'each' ? plotIds : 'plot' }),
    };
}

/**
 * Runs a spec, creating a canvas per map and a div for the plots: one div, `#plot`, that holds them all, or with
 * `plotTargets: 'each'` one div per plot, `#plot0`, `#plot1`, and so on. The grammar of the previous run is
 * destroyed first, so its maps release their GPU textures and buffers and their event handlers. (autk-map's maps
 * share one GPU device, which stays.)
 */
window.runSpec = async (spec: UrbanSpec, plotTargets: 'one' | 'each' = 'one') => {
    const grammar = new AutkGrammar(freshStage(spec, plotTargets));
    window.grammar = grammar;
    await grammar.run(spec);

    const tables: Record<string, TableSummary> = {};
    for (const table of Object.keys(grammar.data)) {
        const collection = await grammar.data[table];
        tables[table] = {
            features: collection.features.length,
            properties: Object.keys(collection.features[0]?.properties ?? {}),
        };
    }
    return { tables, plotSvgs: document.querySelectorAll(plotTargets === 'each' ? '[id^="plot"] svg' : '#plot svg').length };
};

/**
 * Runs a spec in the panes the gallery hub builds for a spec with a layout (gallery/src/views.ts, which places each
 * view as `arrangeViews` says), in a stage of `width` by `height` pixels. Returns the grammar's targets and each pane's
 * box, once the views are drawn. The hub's code is loaded here, so only the tests that ask for it depend on it. With
 * `styles: 'hub'` the page also takes the hub's stylesheet, which restyles the page's body and stage, as the hub does.
 */
window.runInPanes = async (spec: UrbanSpec, width: number, height: number, styles?: 'hub') => {
    if (styles === 'hub') await import('../../gallery/src/hub.css');
    const { createPanes } = await import('../../gallery/src/views');
    window.grammar?.destroy();
    const stage = document.getElementById('stage')!;
    stage.innerHTML = '';
    const { element, targets } = createPanes(spec, 'canvas');
    Object.assign(element.style, { width: `${width}px`, height: `${height}px` });
    stage.appendChild(element);

    const grammar = new AutkGrammar(targets);
    window.grammar = grammar;
    await grammar.run(spec);

    const panes = [...element.querySelectorAll<HTMLElement>('.view-pane')].map((pane) => {
        const box = pane.getBoundingClientRect();
        return {
            target: pane.firstElementChild?.id ?? '',
            viewId: pane.dataset.viewId ?? null,
            left: box.left,
            top: box.top,
            width: box.width,
            height: box.height,
        };
    });
    return { targets, panes };
};

/**
 * Runs a spec on a second grammar of the page, whose plots draw in a div of their own, #beside, as a page that shows
 * two specs does. The grammar of runSpec stays; the last second grammar is destroyed first.
 */
window.runBeside = async (spec: UrbanSpec) => {
    window.besideGrammar?.destroy();
    document.getElementById('beside')?.remove();
    element('div', 'beside');
    const grammar = new AutkGrammar({ plot: 'beside' });
    window.besideGrammar = grammar;
    await grammar.run(spec);
};

/** The mark and highlight colors autk-plot holds for the whole page (`PlotStyle`). */
window.plotStyle = () => ({ markColor: PlotStyle.default, highlightColor: PlotStyle.highlight });

/**
 * Runs a spec on the grammar of the last run, in the elements that run made, as a host that keeps one `AutkGrammar`
 * does: the grammar destroys the last run's maps itself, and the plot elements are emptied first.
 */
window.runAgain = async (spec: UrbanSpec) => {
    document.querySelectorAll('#stage [id^="plot"]').forEach((element) => { element.innerHTML = ''; });
    await window.grammar.run(spec);
};

/** Reads a (dot path) property of one feature, e.g. valueAt('neighborhoods', 0, 'sjoin.count.noise'). */
window.valueAt = async (table: string, index: number, path: string) => {
    const collection = await window.grammar.data[table];
    return path.split('.').reduce<unknown>(
        (value, key) => (value == null ? undefined : (value as Record<string, unknown>)[key]),
        collection.features[index]?.properties,
    );
};

/** Each feature's extent as [minX, minY, maxX, maxY], in workspace coordinates (World Mercator meters). */
window.featureExtents = async (table: string) => {
    const collection = await window.grammar.data[table];
    return collection.features.map((feature) => {
        const extent = [Infinity, Infinity, -Infinity, -Infinity];
        const visit = (value: unknown): void => {
            if (!Array.isArray(value)) return;
            if (typeof value[0] !== 'number') {
                value.forEach(visit);
                return;
            }
            extent[0] = Math.min(extent[0], value[0]);
            extent[1] = Math.min(extent[1], value[1]);
            extent[2] = Math.max(extent[2], value[0]);
            extent[3] = Math.max(extent[3], value[1]);
        };
        const walk = (geometry: Geometry | null): void => {
            if (geometry?.type === 'GeometryCollection') geometry.geometries.forEach(walk);
            else if (geometry) visit(geometry.coordinates);
        };
        walk(feature.geometry);
        return extent;
    });
};

/**
 * The autk-db database of the last run. The grammar keeps it as its engine's context and does not expose it, so a test
 * reads autk-db's own tables, apart from the grammar's caches, through it.
 */
function lastDb(): AutkDb {
    const db = (window.grammar as unknown as { grammarEngine?: { context?: AutkDb } }).grammarEngine?.context;
    if (!db) throw new Error('The last run made no database.');
    return db;
}

/** The rows a SELECT gives in `db`, in the workspace it works in, with counts (DuckDB's BIGINTs) as numbers. */
async function rowsOf(db: AutkDb, query: string): Promise<Array<Record<string, unknown>>> {
    const rows = await db.rawQuery({ query, output: { type: 'RETURN_OBJECT' } }) as Array<Record<string, unknown>>;
    return rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, typeof value === 'bigint' ? Number(value) : value])));
}

/** The rows a SELECT over the last run's tables gives in autk-db, in the default workspace, with counts as numbers. */
window.dbRows = async (query: string) => rowsOf(lastDb(), query);

/** A table as autk-db exports it, not as the grammar's caches hold it; with `osmElements`, one feature per OSM element. */
window.dbLayer = (table: string, osmElements?: boolean) => lastDb().getLayer(table, osmElements ? { osmElements: true } : undefined);

/** The bands of a raster table of the last run, each band's id and label, as autk-db's `getRaster` gives them. */
window.dbBands = async (table: string) => {
    const raster = await lastDb().getRaster(table) as unknown as { features: Array<{ properties?: { bands?: Array<{ id: string; label?: string }> } }> };
    return raster.features[0]?.properties?.bands ?? [];
};

/**
 * Runs autk-db's own `updateTable` on the last run's database with the parameters as given, as 5.6.0's data adapter ran
 * it for an update of a table without a geometry, whose `jsonObject` it handed on unchanged.
 */
window.dbUpdate = async (params) => {
    await lastDb().updateTable(params);
};

/**
 * Runs a spec's workspaces, data sources and compute passes on an autk-db database the page makes and owns, through the
 * grammar's `createComputeSteps`, one step at a time as a host runs them: `workspaces`, the sources `dataPhases` runs
 * before compute, each pass, then the sources it runs after compute. Draws no map or plot. The database stays in
 * `window.hostDb`, back in its default workspace, for `hostRows`. Returns what the steps' `computed` gives for each table
 * of `names`, once the passes have run and once the sources after compute have.
 */
window.runOnHostDb = async (spec: UrbanSpec, names: string[]) => {
    // Read at the call, so that a grammar without it fails this call alone, not the page.
    const { createComputeSteps } = grammarEntry as Partial<typeof grammarEntry>;
    if (typeof createComputeSteps !== 'function') throw new Error('This autk-grammar exports no createComputeSteps.');
    const db = new AutkDb();
    await db.init();
    window.hostDb = db;
    const steps = createComputeSteps();
    const computed = () => Object.fromEntries(names.map((name): [string, ComputedRows] => {
        const table = steps.computed(name);
        return [name, table ? { layerType: table.layerType ?? null, rows: table.collection.features.map((feature) => feature.properties) } : null];
    }));
    const { before, after } = grammarEntry.dataPhases(spec);
    if (spec.workspaces?.length) await steps.resolveWorkspaces(db, spec.workspaces);
    for (const source of before) await steps.resolveSource(db, source);
    for (const pass of spec.compute ?? []) await steps.resolveCompute(db, pass);
    const afterPasses = computed();
    for (const source of after) await steps.resolveSource(db, source);
    await grammarEntry.enterWorkspace(db);
    return { afterPasses, atEnd: computed() };
};

/** The rows a SELECT gives in the database `runOnHostDb` made, in its default workspace, with counts as numbers. */
window.hostRows = async (query: string) => {
    if (!window.hostDb) throw new Error('No database of the page: runOnHostDb or runWrapped makes one.');
    return rowsOf(window.hostDb, query);
};

/**
 * The grammar `runWrapped` made last, with each call of its wrap functions, the steps of its last run, and each database
 * its host's data adapter made, in order.
 */
type WrappedHost = { grammar?: AutkGrammar; wrapped: string[]; steps: string[]; databases: AutkDb[] };
let wrappedHost: WrappedHost | undefined;

/**
 * Runs a spec as `runSpec` does, on a grammar made with a host's own adapters around its own (`wrapDataAdapter` and
 * `wrapComputeAdapter`): they record each call of the wrap functions and each workspace, source and pass the run sends
 * through them, then hand it to the grammar's adapter. The data adapter hands the grammar's an autk-db database the page
 * makes where it is given none, as the README's example of a host's adapters does: a new one for each run of the
 * grammar, at its first call (`runWrappedAgain` runs it again). The last run's database stays in `window.hostDb`, for
 * `hostRows`. A step names its entry by its type and the table it writes.
 */
window.runWrapped = async (spec: UrbanSpec) => {
    const host: WrappedHost = { wrapped: [], steps: [], databases: [] };
    const hostDb = async (): Promise<AutkDb> => {
        const db = new AutkDb();
        await db.init();
        host.databases.push(db);
        window.hostDb = db;
        return db;
    };
    const named = (entry: { type?: string; outputTableName?: string; dataRef?: string }) =>
        `${entry.type ?? 'gpgpu'} ${entry.outputTableName ?? entry.dataRef}`;
    const options: AutkGrammarOptions = {
        wrapDataAdapter: (adapter) => {
            host.wrapped.push('data');
            return {
                ...adapter,
                async resolveWorkspaces(context, workspaces) {
                    host.steps.push('workspaces');
                    return adapter.resolveWorkspaces(context ?? await hostDb(), workspaces);
                },
                async resolveSource(context, source) {
                    host.steps.push(`source ${named(source as { type?: string; outputTableName?: string; dataRef?: string })}`);
                    return adapter.resolveSource(context ?? await hostDb(), source);
                },
            };
        },
        wrapComputeAdapter: (adapter) => {
            host.wrapped.push('compute');
            return {
                async resolveCompute(context, pass) {
                    host.steps.push(`pass ${named(pass)}`);
                    return adapter.resolveCompute(context, pass);
                },
            };
        },
    };
    host.grammar = new AutkGrammar(freshStage(spec, 'one'), options);
    window.grammar = host.grammar;
    wrappedHost = host;
    return runOnWrappedHost(spec);
};

/**
 * Runs a spec again on the grammar `runWrapped` made, in the elements it made, as a host that keeps one grammar does:
 * the plot elements are emptied first, as `runAgain` does. Returns what the host's adapters saw of this run.
 */
window.runWrappedAgain = async (spec: UrbanSpec) => {
    if (!wrappedHost?.grammar || window.grammar !== wrappedHost.grammar) throw new Error('No grammar runWrapped made is the page\'s: call runWrapped first.');
    document.querySelectorAll('#stage [id^="plot"]').forEach((element) => { element.innerHTML = ''; });
    return runOnWrappedHost(spec);
};

/** Runs a spec on the grammar `runWrapped` made, and gives what its host's adapters saw of the run. */
async function runOnWrappedHost(spec: UrbanSpec): Promise<WrappedRun> {
    const host = wrappedHost!;
    host.steps.length = 0;
    await host.grammar!.run(spec);
    const db = host.databases[host.databases.length - 1];
    return { wrapped: [...host.wrapped], steps: [...host.steps], onHostDb: db !== undefined && lastDb() === db, databases: host.databases.length };
}

/**
 * Runs `first` on a grammar made with a host's data adapter around its own (`wrapDataAdapter`), which holds the run at
 * its last source, once the grammar's adapter has loaded it, while `second` runs to its end on the same grammar, in the
 * same elements, as a host that keeps one grammar runs a spec while the last one loads. The first run then goes on.
 * Gives how it ended and what the grammar holds then (see `PastAnother`); `plotId` names the plot to look at.
 */
window.runPastAnother = async (first: UrbanSpec, second: UrbanSpec, plotId: string) => {
    const { before, after } = grammarEntry.dataPhases(first);
    const held = [...before, ...after].at(-1);
    let reached = () => {};
    let release = () => {};
    const atHold = new Promise<void>((resolve) => { reached = resolve; });
    const released = new Promise<void>((resolve) => { release = resolve; });
    const grammar = new AutkGrammar(freshStage(first, 'each'), {
        wrapDataAdapter: (adapter) => ({
            ...adapter,
            async resolveSource(context, source) {
                const db = await adapter.resolveSource(context, source);
                if (source === held) {
                    reached();
                    await released;
                }
                return db;
            },
        }),
    });
    window.grammar = grammar;
    const handlers = () => (grammar as unknown as { _handlerCleanups: unknown[] })._handlerCleanups.length;
    const firstRun = grammar.run(first).then(() => null, (error: Error) => error.message);
    let made: { map?: AutkMap; collection?: FeatureCollection; handlers: number };
    try {
        await Promise.race([atHold, firstRun]);
        await grammar.run(second);
        // What the second run made, before the first goes on.
        made = { map: grammar.maps[0], collection: grammar.plotCollection(plotId), handlers: handlers() };
    } finally {
        release();
    }
    return {
        firstRun: await firstRun,
        secondMap: grammar.maps[0] === made.map,
        secondCollection: grammar.plotCollection(plotId) === made.collection,
        addedHandlers: handlers() - made.handlers,
    };
};

/**
 * Loads the made-up layers of a kind, and one of the gallery, as a run that only draws them and into autk-db, and compares
 * each; and what autk-db does to the layers after the first (tests/app/both-ways.mts). Loaded here, since they read the
 * adapter's own source, so only the tests that ask for them depend on it.
 */
window.bothWays = async (kind) => (await import('./both-ways.mts')).bothWays(kind, async (file) => (await fetch(`/data/${file}`)).json());
window.cutToTheFirst = async () => (await import('./both-ways.mts')).cutToTheFirst();

/**
 * Draws the first `count` streets of tests/app/streets.ts, made here since they are too many to hand to the page, with a
 * pick on their layer, `streets`: given inline, or by the URL of a file of them. `first` is loaded before them and not
 * drawn. Every map:picking event goes to `window.pickings`, as `runListening` (tests/test-page.ts) keeps them. The time
 * ends once the graphics card has drawn the map's first frame.
 */
window.runStreets = async (count, how, camera, first) => {
    const { streets } = await import('./streets');
    const collection = streets(count);
    const file = how === 'url' ? URL.createObjectURL(new Blob([JSON.stringify(collection)])) : undefined;
    const source = { type: 'geojson', outputTableName: 'streets', ...(file ? { geojsonFileUrl: file } : { geojsonObject: collection }) } as DataSourceSpec;
    const spec: UrbanSpec = { data: first ? [first, source] : [source], map: { ...(camera && { camera }), layerRefs: [{ dataRef: 'streets', isPick: true, width: 6 }] } };
    const pickings: GrammarPickingEvent[] = [];
    const { fetch } = window;
    let fetched = 0;
    window.fetch = (...request) => { if (request[0] === file) fetched += 1; return fetch(...request); };
    try {
        const grammar = new AutkGrammar(freshStage(spec, 'one'));
        window.grammar = grammar;
        grammar.interactions.on('map:picking', (event) => pickings.push(event));
        Object.assign(window, { pickings });
        const from = performance.now();
        await grammar.run(spec);
        const [map] = grammar.maps;
        map.requestRender();
        await new Promise((drawn) => requestAnimationFrame(drawn));
        await map.renderer.device.queue.onSubmittedWorkDone();
        return { ms: Math.round(performance.now() - from), fetched };
    } finally {
        window.fetch = fetch;
        if (file) URL.revokeObjectURL(file);
    }
};

/** The bytes of the largest buffer a run makes on the graphics card for what it draws, those the page reads back left out. */
window.largestBuffer = async (spec: UrbanSpec) => {
    const { createBuffer } = GPUDevice.prototype;
    let largest = 0;
    GPUDevice.prototype.createBuffer = function (this: GPUDevice, descriptor) {
        if (!(descriptor.usage & GPUBufferUsage.MAP_READ)) largest = Math.max(largest, descriptor.size);
        return createBuffer.call(this, descriptor);
    };
    try {
        await window.runSpec(spec);
        return largest;
    } finally {
        GPUDevice.prototype.createBuffer = createBuffer;
    }
};

/**
 * Reads a map canvas as a PNG data URL, in the animation frame that draws the map.
 *
 * A map draws on demand, and Chrome can read an idle WebGPU canvas back as transparent. So this
 * asks the map for one frame and reads the canvas in an animation frame callback registered after
 * the map's own, which runs in the same frame, before the frame is shown. requestRender() does
 * nothing for a map whose draw() never ran, so such a map reads back blank.
 */
window.readMap = (canvasId: string) => {
    const map = mapOn(canvasId);
    map.requestRender();
    return new Promise<string>((resolve) => requestAnimationFrame(() => resolve(map.canvas.toDataURL('image/png'))));
};

/** Where the camera of the map on #canvasId is and what it looks at. */
window.cameraState = (canvasId: string) => {
    const { camera } = mapOn(canvasId);
    return { eye: [...camera.getEye()], lookAt: [...camera.getLookAt()] };
};

/**
 * Where the camera of the map on #canvasId is, with its line of sight, its up direction and the map's origin. The line
 * of sight comes from the view matrix so the test checks the rendered direction independently of the target.
 */
window.cameraView = (canvasId: string) => {
    const map = mapOn(canvasId);
    const { camera } = map;
    camera.update();
    const matrix = camera.getModelViewMatrix();
    return {
        eye: [...camera.getEye()],
        lookAt: [...camera.getLookAt()],
        sight: [-matrix[2], -matrix[6], -matrix[10]],
        up: [...camera.getUp()],
        origin: [...map.layerManager.origin],
    };
};

/** Turns the camera of the map on #canvasId with the grammar's `applyCamera`, as a host does. */
window.turnCamera = (canvasId: string, camera: CameraSpec) => applyCamera(mapOn(canvasId), camera);

/**
 * Plays a camera tour on the map on #canvasId with the grammar's `playCameraMotion`, as a host does. `window.tour` holds
 * the tour, and `window.tourEnded` turns true once its `done` settles.
 */
window.playTour = (canvasId: string, motion: CameraMotionStep[]) => {
    const tour = playCameraMotion(mapOn(canvasId), motion);
    window.tour = tour;
    window.tourEnded = false;
    void tour.done.then(() => {
        if (window.tour === tour) window.tourEnded = true;
    });
};

/**
 * The positions of the features a layer hides, in order, read with autk-map's public getters: a vector layer gives them
 * (`skippedIds`); a points layer gives which of its point instances are hidden (`skippedVertices`), and each of its
 * features (`components`) holds the instances up to its running count `nPoints`. Undefined for a layer that hides none
 * of either kind, a raster.
 */
function skippedIdsOf(layer: unknown): number[] | undefined {
    const { skippedIds, skippedVertices, components } = layer as
        { skippedIds?: number[]; skippedVertices?: Float32Array; components?: Array<{ nPoints: number }> };
    if (Array.isArray(skippedIds)) return [...skippedIds].sort((a, b) => a - b);
    if (!skippedVertices || !Array.isArray(components)) return undefined;
    return components.flatMap((component, position) => {
        const first = position > 0 ? components[position - 1].nPoints : 0;
        return first < component.nPoints && skippedVertices[first] > 0 ? [position] : [];
    });
}

/** The render state autk-map holds for each layer of the map on #canvasId, in its layer order. */
window.mapLayers = (canvasId: string) => mapOn(canvasId).layerManager.layers.map((layer) => {
    const info = layer.layerRenderInfo;
    const highlighted = (layer as unknown as { highlightedIds?: number[] }).highlightedIds;
    const skipped = skippedIdsOf(layer);
    return {
        id: layer.layerInfo.id,
        type: layer.layerInfo.typeLayer,
        color: info.color,
        strokeColor: info.strokeColor,
        showBorders: info.showBorders,
        polylinesWidth: info.polylinesWidth,
        pointSize: info.pointSize,
        isColorMap: info.isColorMap,
        isPick: info.isClick,
        interpolator: info.colormap.config.interpolator,
        domain: info.colormap.computedDomain ? [...info.colormap.computedDomain] : undefined,
        labels: info.colormap.computedLabels ? [...info.colormap.computedLabels] : undefined,
        highlightedIds: highlighted ? [...highlighted] : undefined,
        skippedIds: skipped,
        polylinesWidthByComponent: info.polylinesWidthByComponent ? [...info.polylinesWidthByComponent] : undefined,
    };
});

/**
 * The properties of the feature a vector layer of the map on #canvasId draws at each of its positions, the positions
 * its picks and highlights name. autk-map draws each feature it was handed as one component, and none for a feature
 * with nothing to draw; a component names its feature by its index among those handed.
 */
window.drawnRows = (canvasId: string, layerId: string) => {
    const map = mapOn(canvasId);
    const collection = handed.get(map)?.get(layerId);
    const layer = map.layerManager.searchByLayerId(layerId) as unknown as { components?: Array<{ featureIndex: number }> } | null;
    if (!collection || !layer?.components) throw new Error(`#${canvasId} draws no vector layer ${layerId}`);
    return layer.components.map((component) => collection.features[component.featureIndex]?.properties ?? null);
};

/** A raster layer's cell values and the RGBA autk-map colors its cells with (four 0..255 values a cell). */
window.rasterCells = (canvasId: string, layerId: string) => {
    const layer = mapOn(canvasId).layerManager.searchByLayerId(layerId) as unknown as
        { rasterValues?: Float32Array; rasterData?: Float32Array } | null;
    if (!layer?.rasterValues || !layer.rasterData) throw new Error(`#${canvasId} has no raster layer ${layerId}`);
    return { values: Array.from(layer.rasterValues), rgba: Array.from(layer.rasterData) };
};

/** The values of a band of the raster collection autk-map was handed for a layer of the map on #canvasId. */
window.handedBand = (canvasId: string, layerId: string, band: string) => {
    const collection = handed.get(mapOn(canvasId))?.get(layerId);
    const values = (collection?.features[0]?.properties as Record<string, unknown> | null | undefined)?.[band];
    if (!values) throw new Error(`#${canvasId} was handed no band ${band} for ${layerId}`);
    return Array.from(values as ArrayLike<number>);
};

/** The `bbox` of the collection autk-map was handed for a layer of the map on #canvasId, such as a raster's extent. */
window.handedBbox = (canvasId: string, layerId: string) => {
    const bbox = handed.get(mapOn(canvasId))?.get(layerId)?.bbox;
    if (!bbox) throw new Error(`#${canvasId} was handed no bbox for ${layerId}`);
    return [...bbox];
};

/** The origin of the map on #canvasId, from which autk-map draws every layer: the middle of the first collection it loaded. */
window.mapOrigin = (canvasId: string) => [...mapOn(canvasId).layerManager.origin];

/**
 * The top of each building a buildings layer of the map on #canvasId draws, one per feature it was handed, at its
 * positions: the highest height of the feature's vertices, or null when autk-map draws none of its parts.
 */
window.buildingTops = (canvasId: string, layerId: string) => {
    const layer = mapOn(canvasId).layerManager.searchByLayerId(layerId) as unknown as
        { position?: Float32Array; components?: Array<{ nPoints: number }> } | null;
    const position = layer?.position;
    if (!position || !layer.components) throw new Error(`#${canvasId} draws no buildings layer ${layerId}`);
    let first = 0;
    return layer.components.map(({ nPoints }) => {
        // A component's nPoints counts the vertices up to its own last, x, y and height each.
        let top: number | null = null;
        for (let vertex = first; vertex < nPoints; vertex++) top = Math.max(top ?? -Infinity, position[vertex * 3 + 2]);
        first = nPoints;
        return top;
    });
};

/**
 * The corners of each part of a buildings layer, or of a layer of windows, of the map on #canvasId, at its positions: the
 * vertices autk-map draws it with, `[x, y, z]` in the CRS of the map's workspace.
 */
window.meshCorners = (canvasId: string, layerId: string) => {
    const { layerManager } = mapOn(canvasId);
    const layer = layerManager.searchByLayerId(layerId) as unknown as { position?: Float32Array; components?: Array<{ nPoints: number }> } | null;
    const position = layer?.position;
    if (!position || !layer.components) throw new Error(`#${canvasId} draws no buildings layer ${layerId}`);
    const [ox, oy] = layerManager.origin;
    let first = 0;
    return layer.components.map(({ nPoints }) => {
        const corners = Array.from({ length: nPoints - first }, (_, i) => {
            const at = (first + i) * 3;
            return [position[at] + ox, position[at + 1] + oy, position[at + 2]];
        });
        first = nPoints;
        return corners;
    });
};

/** Where each of `points`, `[x, y, z]` in the CRS of the map's workspace, falls on #canvasId, in CSS pixels from its top left. */
window.onCanvas = (canvasId: string, points: number[][]) => {
    const { canvas, camera, layerManager } = mapOn(canvasId);
    const [ox, oy] = layerManager.origin;
    camera.update();
    const m = camera.getViewProjectionMatrix();
    return points.map(([east, north, z]) => {
        const [x, y] = [east - ox, north - oy];
        const w = m[3] * x + m[7] * y + m[11] * z + m[15];
        const [right, up] = [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13]];
        return [((right / w + 1) / 2) * canvas.clientWidth, ((1 - up / w) / 2) * canvas.clientHeight];
    });
};

/**
 * Which of autk-map's floating elements the map on #canvasId put next to its canvas: its menu, its legend and its
 * "made with autark" credit. autk-map adds them to the canvas's parent, which every map of this page shares.
 */
window.mapUi = (canvasId: string) => {
    const parent = mapOn(canvasId).canvas.parentElement;
    return {
        menu: parent?.querySelector('[id^="autkMapUi-"]') != null,
        legend: parent?.querySelector('[id^="autkMapLegend-"]') != null,
        credit: parent?.querySelector('.autk-map-branding') != null,
    };
};

/**
 * The terrain of the map on #canvasId, or null when it draws none (see `TerrainState`). autk-map gives no public
 * getter for a terrain's heightfield, so this reads the one its terrain render path keeps (`_terrainRenderPath`): its
 * `heightfield` in 4.1.1, and on Autark's main the `heightfield` of its `heightSource`, which a raster's heights become.
 */
window.terrain = (canvasId: string) => {
    const map = mapOn(canvasId);
    type Heightfield = Omit<TerrainState, 'band' | 'bandMin' | 'bandMax' | 'validation'>;
    const path = (map as unknown as {
        _terrainRenderPath?: { heightfield?: Heightfield; heightSource?: { heightfield?: Heightfield } } | null;
    })._terrainRenderPath;
    const heightfield = path?.heightfield ?? path?.heightSource?.heightfield;
    const handedTerrain = terrains.get(map);
    if (!heightfield || !handedTerrain) return null;
    const values = (handedTerrain.collection.features[0]?.properties as Record<string, ArrayLike<number>> | null)?.[handedTerrain.property] ?? [];
    let bandMin = Infinity;
    let bandMax = -Infinity;
    for (let i = 0; i < values.length; i++) {
        if (!Number.isFinite(values[i])) continue;
        bandMin = Math.min(bandMin, values[i]);
        bandMax = Math.max(bandMax, values[i]);
    }
    const { width, height, minHeight, maxHeight, bounds } = heightfield;
    const { property: band, validation } = handedTerrain;
    return { band, bandMin, bandMax, ...(validation !== undefined && { validation }), width, height, minHeight, maxHeight, bounds: [...bounds] };
};

/** The legend of the page's map. */
window.legend = () => {
    const el = document.querySelector<HTMLElement>('[id^="autkMapLegend-"]');
    if (!el) return null;
    return {
        title: el.firstElementChild?.textContent ?? null,
        labels: Array.from(el.querySelectorAll('text'), (t) => t.textContent ?? ''),
        visible: el.style.visibility !== 'hidden',
    };
};

/**
 * The elements `selector` finds inside the element whose id is `target`, the first of that id in the page. autk-plot
 * gives the svg of every plot the id `plot` too, so a selector `#plot ...` would also reach into another element's plot.
 */
function within(target: string, selector: string): Element[] {
    return Array.from(document.getElementById(target)?.querySelectorAll(selector) ?? []);
}

/**
 * The marks the plots in the element #target draw (every `.autkMark`: a point, a bar, a cell, a line or a table row),
 * in the page's order, each with the row autk-plot binds to it and its colors as the page computes them. A value autk-db
 * read as a BIGINT, such as a CSV table's whole numbers, comes back as a number.
 */
window.plotMarks = (target = 'plot') => within(target, '.autkMark').map((mark) => {
    const style = getComputedStyle(mark);
    const datum = (mark as Element & { __data__?: Record<string, unknown> }).__data__;
    return {
        datum: datum ? Object.fromEntries(Object.entries(datum).map(([key, value]) => [key, typeof value === 'bigint' ? Number(value) : value])) : null,
        fill: style.fill,
        stroke: style.stroke,
    };
});

/**
 * The tick labels of the axes the selector finds in the element #target (`#axisX`, `#axisY`, or parallel coordinates'
 * `.autkBrush[autkBrushId]`), axis by axis, each tick as the value d3 binds to it and the text it shows.
 */
window.plotTicks = (target: string, selector: string) => within(target, selector).map((axis) =>
    Array.from(axis.querySelectorAll('.tick'), (tick): [unknown, string] =>
        [(tick as Element & { __data__?: unknown }).__data__, tick.querySelector('text')?.textContent ?? '']));

/** The text of each axis title (`.axis-label`) of the plots in the element #target, in the page's order. */
window.plotAxisTitles = (target = 'plot') => within(target, '.axis-label').map((title) => title.textContent ?? '');

/** autk-core's color for a value on a scheme over a domain, as autk-map colors a raster cell. */
window.schemeColor = (value: number, interpolator: string, domain: number[]) =>
    ColorMap.getColor(value, interpolator as ColorMapInterpolator, domain as [number, number]);

/** autk-core's legend labels for a domain. */
window.domainLabels = (domain: number[]) => ColorMap.computeLabels(domain);

// Set last, once every helper above is defined: openTestPage (tests/test-page.ts) waits for it before a test calls one.
window.pageReady = true;
