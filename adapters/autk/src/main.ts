import { DataAdapter, ComputeAdapter, IEngine, PlotSpec, UrbanSpec, WorkspaceSpec, createEngine } from "@urban-toolkit/the-urban-grammar";
import { AutkDb, DEFAULT_WORKSPACE_CRS } from "@urban-toolkit/autk-db";
import { buildingAnalysis, type BuildingResult } from "./building-analysis";
import { flowRows, flowSummaries } from "./flows";
import { MapEvent } from "@urban-toolkit/autk-map";
import type { AutkMap } from "@urban-toolkit/autk-map";
import type { MapEventData } from "@urban-toolkit/autk-map";
import { PlotEvent } from "@urban-toolkit/autk-plot";
import type { AutkPlot, PlotEventData } from "@urban-toolkit/autk-plot";
import { FeatureCollection } from "geojson";
import { createMapAdapter } from "./adapters/map";
import type { AutkMapAdapter } from "./adapters/map";
import { createPlotAdapter, linkPlotToLayer, setPlotColors, stopFollowing } from "./adapters/plot";
import type { AutkPlotAdapter } from "./adapters/plot";
import { checkPlotKeys, plotColorsOf, plotKey } from "./plot-options";
import type { PlotColors } from "./plot-options";
import { basemapTitleOf, layerIdOf, shownPicks } from "./adapters/map";
import { enterWorkspace, layerOf, tableKey } from "./workspace";
import { wiredAdapters } from "./compute-steps";
import type { HeldLayers, RunDatabase } from "./adapters/data";
import { LayersInMemory, whyDatabase } from "./layers-in-memory";
import { mountParams } from './params';
import { placedLenses, shareLenses } from './lens';
import type { LensMap } from './lens';
import { releaseTour, tourOf } from "./camera";
import type { CameraTour } from "./camera";
import { Targets, PlotRegistry, GeoJsonCache, ComputeCache, ComputeLayerTypes, GrammarEventEmitter } from "./types";
import type { AutkGrammarOptions, GrammarMapLayer, GrammarPlotSelectionEvent, MapId } from "./types";
import { AutoPlots, DrawnBasemap, DrawnLayer, DrawnLayers, LayerExports, PlotCollections, PlotLinks, PlotRows, addPlotLink, checkLinkedRows, isOnMap, mapIdOf } from "./drawn";
import { SelectionLinks } from './selection-links';
import { translateIds } from "./rows";

function asList<T>(value: T[] | T | undefined): T[] {
    return value === undefined ? [] : Array.isArray(value) ? value : [value];
}

/**
 * An id names one view: no two maps or plots may share one, and an id is never empty. A plot without an id is known
 * by its dataRef, so no two plots may be known by one name either: two plots of a table without ids, or a plot whose
 * id is the dataRef of a plot without one.
 */
function checkViewIds(spec: UrbanSpec): void {
    const seen = new Set<string>();
    for (const view of [...asList(spec.map), ...asList(spec.plot)]) {
        if (view.id === undefined) continue;
        if (view.id === '') throw new Error('A map or plot has an empty id.');
        if (seen.has(view.id)) throw new Error(`Two maps or plots have the id "${view.id}"; an id names one view.`);
        seen.add(view.id);
    }
    const plots = new Map<string, PlotSpec>();
    for (const plot of asList(spec.plot)) {
        const key = plotKey(plot);
        const known = plots.get(key);
        if (known)
            throw new Error(known.id === undefined && plot.id === undefined
                ? `Two plots of the table "${key}" have no id; give each plot an id.`
                : `A plot's id "${key}" is the dataRef of a plot without an id; give each plot an id.`);
        plots.set(key, plot);
    }
}

/** The data adapter a host's `wrapDataAdapter` returned, refused unless it loads a source and sets up workspaces. */
function hostDataAdapter(adapter: DataAdapter | undefined): DataAdapter {
    if (typeof adapter?.resolveSource !== 'function' || typeof adapter.resolveWorkspaces !== 'function')
        throw new Error('wrapDataAdapter must return a data adapter with resolveSource and resolveWorkspaces, as the one it is given has: { ...adapter, resolveSource } keeps its resolveWorkspaces.');
    return adapter;
}

/** The compute adapter a host's `wrapComputeAdapter` returned, refused unless it runs a pass. */
function hostComputeAdapter(adapter: ComputeAdapter | undefined): ComputeAdapter {
    if (typeof adapter?.resolveCompute !== 'function')
        throw new Error('wrapComputeAdapter must return a compute adapter with resolveCompute, as the one it is given has.');
    return adapter;
}

/** The database of a run of `spec`: the layers themselves, in memory, when the document only draws them, else autk-db. */
function databaseOf(spec: UrbanSpec): RunDatabase {
    const why = whyDatabase(spec);
    return why === undefined ? { inMemory: () => new LayersInMemory() as unknown as AutkDb & HeldLayers } : { why };
}

/** Ends a run `AutkGrammar` let go at its next source or pass (see {@link whileLive}), which its `run` catches. */
class RunLetGo extends Error {}

/**
 * The data and compute adapters of a run's engine: `data` and `compute`, the grammar's own or a host's around them,
 * which each call reaches while the run is live. A call of a run `AutkGrammar` let go throws `RunLetGo` instead, and so
 * ends the run: the source or the pass would write into the grammar's caches, which are the next run's.
 */
function whileLive(data: DataAdapter, compute: ComputeAdapter, live: () => boolean): { db: DataAdapter; compute: ComputeAdapter } {
    const goOn = () => {
        if (!live()) throw new RunLetGo('destroy(), or the next run, let this run go.');
    };
    return {
        db: {
            resolveSource: async (context, source) => {
                goOn();
                return data.resolveSource(context, source);
            },
            // The engine sets up no workspaces with an adapter without the call, as before.
            ...(data.resolveWorkspaces && {
                resolveWorkspaces: async (context: unknown, workspaces: WorkspaceSpec[]) => {
                    goOn();
                    return data.resolveWorkspaces!(context, workspaces);
                },
            }),
        },
        compute: {
            resolveCompute: async (context, pass) => {
                goOn();
                return compute.resolveCompute(context, pass);
            },
        },
    };
}

export class AutkGrammar {
    /** The data adapter of a run of a spec: a host's, on autk-db, else the grammar's own, on the database the spec needs. */
    private dataAdapter?: (spec: UrbanSpec) => DataAdapter;
    private mapAdapter?: AutkMapAdapter;
    private plotAdapter?: AutkPlotAdapter;
    private computeAdapter?: ComputeAdapter;
    private grammarEngine?: IEngine;
    /**
     * The last run's caches: `_computeCache`, `_computeTypes`, `_exports` and `_geojsonCache`. `destroy` puts new ones in
     * their place rather than emptying them, and each call of an adapter reads them as it starts, so a call of a run let
     * go writes into that run's, which no later run reads.
     */
    private _computeCache: ComputeCache = new Map();
    private _computeTypes: ComputeLayerTypes = new Map();
    private _data: Record<string, Promise<FeatureCollection>> = {};
    private _layers: DrawnLayers = [];
    /** The basemaps of the last run's maps, which `highlightOnMap` finds by their titles. */
    private _basemaps: DrawnBasemap[] = [];
    private _maps: AutkMap[] = [];
    private readonly _analyses = new Map<AutkMap, ReturnType<typeof buildingAnalysis>>();

    /**
     * What the `buildingAnalysis` of map `mapIndex` has measured: for `summary`, a result from the start, a count of 0
     * while nothing is picked; for `visibility` and `viewScore`, the last pass's result or error, and `undefined` while
     * nothing is picked, while a pass runs and once the selection clears. `undefined` for a map without one.
     */
    getBuildingAnalysis(mapIndex = 0): BuildingResult | undefined {
        return this._analyses.get(this._maps[mapIndex])?.result;
    }
    private readonly _controls?: string | string[];
    private _plotRegistry: PlotRegistry = new Map();
    /**
     * Removes the handlers the last run added, which `destroy` calls: the links between its plots and its maps' layers,
     * and its forwarding to `interactions`.
     */
    private readonly _handlerCleanups: Array<() => void> = [];
    private _plotLinks: PlotLinks = new Map();
    private _selectionLinks?: SelectionLinks;
    private _plotRows: PlotRows = new Map();
    /** The collection each plot of the last run was handed, which `plotCollection` gives. */
    private _plotCollections: PlotCollections = new Map();
    /**
     * Each plot of width 'auto' of the last run, with the element whose width it follows until the next run, or
     * `destroy`, stops it.
     */
    private _autoPlots: AutoPlots = new Map();
    /**
     * Counts each stop of the plots of width 'auto' (`_stopAutoPlots`): at each `destroy`, and as each run starts. A run
     * draws its plots for the count its own `destroy` left: a plot of width 'auto' it draws once the count has moved on
     * is stopped as soon as it is drawn. The count moves on without a `destroy` when `run` refuses a spec: a run still
     * loading then stays live and goes on to its end, but each plot of width 'auto' it draws from then on stays at the
     * width it is drawn at, and those it drew before at their last.
     */
    private _generation = 0;
    private _exports: LayerExports = new Map();
    /** Each GeoJSON table a run loaded and each table a join wrote, which its plots read before the database. */
    private _geojsonCache: GeoJsonCache = new Map();
    /** The CRS the last run's default workspace stores its tables in, as autk-db holds it, which `workspaceCrs` gives. */
    private _workspaceCrs?: string;
    /** The page's plot colors the last run's spec sets, which its plots draw in. */
    private _plotColors: PlotColors = {};

    readonly interactions = new GrammarEventEmitter();

    /**
     * @param targets The elements of the page the maps and plots draw in.
     * @param options A host's own adapters around the grammar's, which every run calls instead (see {@link AutkGrammarOptions}).
     */
    constructor(targets?: Targets, options?: AutkGrammarOptions) {
        this._controls = targets?.controls;
        // The data and compute adapters share the run's caches as a host's compute steps share theirs (createComputeSteps).
        // Each call takes the caches the grammar holds as it starts, so one that outlives its run keeps to its run's.
        const wired = (run: RunDatabase) => wiredAdapters(targets, () => ({ sources: this._geojsonCache, cache: this._computeCache, types: this._computeTypes }), run);
        const { data, compute } = wired({ why: 'the page wraps the data adapter (wrapDataAdapter)' });
        // A host's data adapter gets the run's database back and may ask it anything, so its runs are always on autk-db.
        const host = options?.wrapDataAdapter && hostDataAdapter(options.wrapDataAdapter(data));
        this.dataAdapter = (spec) => host ?? wired(databaseOf(spec)).data;
        this.computeAdapter = options?.wrapComputeAdapter ? hostComputeAdapter(options.wrapComputeAdapter(compute)) : compute;
        // So does each map and each plot: its adapter is made on the caches as its call starts.
        this.mapAdapter = {
            resolveMap: (context, spec, index, live) =>
                createMapAdapter(targets, this._layers, this._computeCache, this._maps, this._computeTypes, this._exports, this._geojsonCache)
                    .resolveMap(context, spec, index, live),
        };
        this.plotAdapter = {
            resolvePlot: (context, spec, index, follow, live) =>
                createPlotAdapter(targets, this._layers, this._plotRegistry, this._plotLinks, this._geojsonCache, this._computeCache, this._plotRows, this._exports, this._plotCollections, () => this._plotColors, this._handlerCleanups)
                    .resolvePlot(context, spec, index, follow, live),
        };
    }

    /**
     * The coordinate reference system the default workspace of the last {@link run} stores its tables in, as autk-db
     * holds it, which is the CRS of the features {@link data} gives: the `coordinateFormat` of the spec's `workspaces`
     * entry for the default workspace, else autk-db's default, `'EPSG:3395'` (World Mercator). Before a run, and once
     * {@link destroy} has run, autk-db's default.
     *
     * A source reads its coordinates in EPSG:4326 (WGS84) by default, and autk-db transforms them to its workspace's
     * CRS as it loads them. An `update` source's `geojsonObject` gives them in its workspace's CRS, which autk-db stores
     * as they come, so a host that prepares those rows (for example by serialising a GeoDataFrame) reprojects them to
     * that CRS: for a spec it is about to run, the `coordinateFormat` of the spec's `workspaces` entry for the table's
     * workspace, else autk-db's default. This value is the default workspace's once the spec has run.
     */
    get workspaceCrs(): string {
        return this._workspaceCrs ?? DEFAULT_WORKSPACE_CRS;
    }

    get data(): Record<string, Promise<FeatureCollection>> {
        return this._data;
    }

    /**
     * The maps the last {@link run} drew, one per `map` entry of the spec, in order.
     *
     * Each map draws on demand: one frame once its layers are loaded, then one each
     * time it changes. Between frames a map canvas can read back empty, so to read a
     * map's pixels (for example with `canvas.toDataURL()`), call its `requestRender()`
     * and read in a `requestAnimationFrame` callback registered after that call.
     */
    get maps(): readonly AutkMap[] {
        return this._maps;
    }

    /** Matching endpoint row positions before the display limit, or undefined without an active selection. */
    getFlowRows(mapIndex = 0): readonly number[] | undefined {
        return flowRows.get(this._maps[mapIndex])?.slice();
    }

    /**
     * The camera tour each map of the last {@link run} plays, or last played, in the order of {@link maps}: `undefined`
     * for a map that played none. A map plays the `motion` of its `camera` once it is drawn, and the run does not wait
     * for it. A tour's `done` settles once its last step ends, or once it is stopped: `destroy()`, and so the next run,
     * stops the tours of the maps it destroys, and a tour played on a map stops the one it was playing.
     *
     * @example
     * await grammar.run(spec);
     * await grammar.tours[0]?.done; // the first map's tour has ended
     */
    get tours(): ReadonlyArray<CameraTour | undefined> {
        return this._maps.map((map) => tourOf(map));
    }

    /**
     * Every layer the maps of the last {@link run} draw for a table, found by the table's name (a layer's `dataRef`):
     * for each, the map that draws it, the layer's id in that map, which is its `title`, else its `dataRef`, and the
     * collection the run handed autk-map for it. The maps come in the spec's order, each map's layers bottom first. Empty
     * when no map draws the table.
     *
     * @param dataRef The table's name.
     * @param mapId The map to look in, by its {@link MapId}: a string names a map by its `id`, a number by its index in
     * the spec's `map` list. Without it, every map.
     */
    mapLayers(dataRef: string, mapId?: MapId): GrammarMapLayer[] {
        return this._layersOf(dataRef, mapId).map(({ map, layerId, collection }) => ({ map, layerId, collection }));
    }

    /**
     * The collection the last {@link run} handed autk-plot for the plot `plotId` names, its `id`, else its `dataRef`: the
     * table's rows, in the order the plot draws them, so a `plot:selection` id is a position in its features. It is the
     * collection itself, not a copy: read it, and change nothing in it. `undefined` when no plot has that name.
     *
     * @param plotId The plot: its `id`, else its `dataRef`.
     */
    plotCollection(plotId: string): FeatureCollection | undefined {
        return this._plotCollections.get(plotId);
    }

    /**
     * The layer a map of the last {@link run} draws for a table, found by the table's name (a layer's `dataRef`):
     * the map that draws it, the layer's id in that map, which is its `title`, else its `dataRef`, and the collection the
     * run handed autk-map for it. `undefined` when no map draws the table. When several layers draw it, the last one,
     * which is the last map's; {@link mapLayers} lists them all.
     *
     * @param dataRef The table's name.
     * @param mapId The map to look in, by its {@link MapId}: a string names a map by its `id`, a number by its index in
     * the spec's `map` list. Without it, every map.
     *
     * @example
     * const layer = grammar.mapLayer('buildings');
     * layer?.map.updateRenderInfo(layer.layerId, { opacity: 0.5 });
     */
    mapLayer(dataRef: string, mapId?: MapId): GrammarMapLayer | undefined {
        return this.mapLayers(dataRef, mapId).pop();
    }

    /** Change the host's hidden rows without discarding active plot filters. */
    setHidden(dataRef: string, ids: number[], mapId?: MapId): void {
        const layer = this._layersOf(dataRef, mapId).pop();
        if (layer) this._selectionLinks?.setHidden(layer, ids);
    }

    /** The drawn layers of a table, on every map or on the one `mapId` names. */
    private _layersOf(dataRef: string, mapId?: MapId): DrawnLayer[] {
        return this._layers.filter((layer) => layer.dataRef === dataRef && isOnMap(layer, mapId));
    }

    /**
     * Releases what the last run created: every map (its layers' GPU buffers, its textures, its canvas context, the
     * controls it adds to the page and its event handlers) and the grammar's own registries, caches and event
     * forwarding, removes the handlers that link its plots to its maps, and stops each plot of width `'auto'` following
     * its element's width. The plots stay drawn as they are until the next run draws in their elements, and a selection
     * in one no longer reaches a map. autk-map's maps share one GPU device, which stays for the maps of
     * the next run. Call it before the page or the container goes away; `run` calls it before it starts, so running a
     * new spec on the same instance does not leak the maps of the old one. `run` stops the plots of width `'auto'`
     * before it checks its spec, so a spec it refuses leaves none following its element. A run still loading at
     * `destroy`, which the next run calls once it takes its spec, loads no source, runs no pass, makes no map and draws
     * no plot from then on, and destroys a map it was loading; its `run` resolves without setting `data` or
     * `workspaceCrs`, and without switching its database back to the default workspace unless that switch was already
     * under way, so a host that keeps the run's database finds it in the workspace the run's last step left current.
     * A source or a pass of the grammar's own adapters already under way ends in that run's caches, since `destroy`
     * puts new ones in their place.
     */
    destroy(): void {
        // First: autk-plot's destroy never throws, so the plots stop even when a map's destroy throws.
        this._stopAutoPlots();
        for (const cleanup of this._handlerCleanups.splice(0)) cleanup();
        for (const map of this._maps) {
            releaseTour(map);
            map.destroy();
        }
        this._analyses.clear();
        this._maps.length = 0;
        this._layers.length = 0;
        this._basemaps = [];
        this._plotRegistry.clear();
        this._plotLinks.clear();
        this._selectionLinks = undefined;
        this._plotRows.clear();
        this._plotCollections.clear();
        // New caches, not emptied ones: a source, a pass, a map or a plot of the last run still under way works in its own.
        this._exports = new Map();
        this._geojsonCache = new Map();
        this._computeCache = new Map();
        this._computeTypes = new Map();
        this.grammarEngine = undefined;
        this._data = {};
        this._workspaceCrs = undefined;
    }

    /**
     * Stops each plot of width 'auto' of the last run following its element's width, and leaves it drawn, as every plot
     * stays (see {@link stopFollowing}). A plot of a width in pixels never follows its element, so it is left as it is.
     * Counts one more generation, so a plot of width 'auto' that a run still loading draws from now on is stopped too.
     */
    private _stopAutoPlots(): void {
        this._generation += 1;
        for (const [plot, element] of this._autoPlots) stopFollowing(plot, element);
        this._autoPlots.clear();
    }

    /**
     * Takes a plot of width 'auto' that the run of `generation` drew, which follows its element until the next run, or
     * `destroy`, stops it. A plot a run draws for an older generation is stopped at once, and stays drawn.
     */
    private _follow(plot: AutkPlot, element: HTMLElement, generation: number): void {
        if (generation === this._generation) this._autoPlots.set(plot, element);
        else stopFollowing(plot, element);
    }

    async run(spec: UrbanSpec) {
        // Before the checks below can refuse the spec: a host may have emptied the plots' elements for this run, and a
        // plot still following its element would draw the last run's rows back in as it widens.
        this._stopAutoPlots();

        if(!this.dataAdapter)
            throw new Error('Database adapter not initialized. Please call the constructor first.');

        if(!this.mapAdapter)
            throw new Error('Map engine not initialized. Please call the constructor first.');

        if(!this.plotAdapter)
            throw new Error('Plot adapter not initialized. Please call the constructor first.');

        if(!this.computeAdapter)
            throw new Error('Compute adapter not initialized. Please call the constructor first.');

        checkViewIds(spec);
        for (const plot of asList(spec.plot)) checkPlotKeys(plot);
        const plotColors = plotColorsOf(asList(spec.plot));
        const lenses = placedLenses(asList(spec.map));

        this.destroy();
        // The generation this run draws its plots for, until destroy(), or the next run, moves it on.
        const generation = this._generation;
        const mapAdapter = this.mapAdapter;
        const plotAdapter = this.plotAdapter;
        // autk-plot keeps one mark color and one highlight color for the page, which a plot reads as it draws. The plot
        // adapter sets the run's just before it draws each plot (setPlotColors), so a run that draws no plot, or fails
        // before it draws one, leaves them as they are.
        this._plotColors = plotColors;

        // Whether the grammar still runs this run: destroy(), which the next run calls too, lets it go. A spec run()
        // refuses calls no destroy(), so a run still loading then stays live.
        const live = () => this.grammarEngine === engine;
        const engine = createEngine({
            // A map whose lens is another map's is handed the place that map's lens starts at.
            spec: lenses.shared.length > 0 ? { ...spec, map: lenses.maps } : spec,
            adapters: {
                // A run that was let go loads no more sources and runs no more passes: they would work in the next
                // run's caches.
                ...whileLive(this.dataAdapter(spec), this.computeAdapter, live),
                // Nor does it make a map or draw a plot: the next run's are in their place.
                map: { resolveMap: (context, map, index) => mapAdapter.resolveMap(context as AutkDb | undefined, map, index, live) },
                // Each plot of width 'auto' this run draws follows its element, unless the generation has moved on
                // before it is drawn (_follow).
                plot: {
                    resolvePlot: (context, plot, index) =>
                        plotAdapter.resolvePlot(context, plot, index, (drawn, element) => this._follow(drawn, element, generation), live),
                },
            }
        });
        this.grammarEngine = engine;

        let db: AutkDb | undefined;
        try {
            await engine.run();
            // destroy(), or a later run, let this run go while it ran: they released what it made, and from then on it
            // made no map and drew no plot, so it sets up nothing more on the grammar. Nor does it switch the workspace of
            // its database, which a host may share, or have closed once the run was let go.
            if (!live()) return;
            db = engine.context as AutkDb | undefined;
            // Leave the database in the default workspace, whose tables `data` lists, in the CRS `workspaceCrs` gives.
            if (db) await enterWorkspace(db);
        } catch (error) {
            // destroy(), or a later run, let this run go: it ends at its next source or pass (whileLive). A step it had
            // under way can still fail on its own, such as a source, a pass, a map's load or the switch of its database's
            // workspace, but its error is that of a run the host let go, so its run() resolves all the same.
            if (!live()) return;
            throw error;
        }
        // destroy(), or a later run, can let the run go while the database switches, too.
        if (!live()) return;
        if (db) this._workspaceCrs = db.getWorkspaceConfiguration().crs;
        this._basemaps = asList(spec.map).flatMap((mapSpec, mapIndex) => {
            const map = this._maps[mapIndex];
            return map && mapSpec.basemap ? [{ map, mapIndex, mapId: mapIdOf(mapSpec, mapIndex), layerId: basemapTitleOf(mapSpec) }] : [];
        });
        this._wireLinks(spec);
        this._handlerCleanups.push(...shareLenses(this._maps as unknown as LensMap[], lenses.shared));
        // The plots show their first selections in the run's colors too, though another run drew its plots since.
        if (this._plotRegistry.size > 0) setPlotColors(plotColors);
        this._pickFromTheStart(spec);
        this._selectFromTheStart(spec);
        this._rewireInteractions(spec);

        if (!db) {
            console.warn('Grammar engine produced no data context.');
            this._data = {};
            return;
        }

        // The run's own passes' results, as its own database: the next run's destroy() puts new caches in place.
        const computeCache = this._computeCache;
        const dataObj: Record<string, Promise<FeatureCollection>> = {};
        for (const table of db.getLayersMetadata()) {
            Object.defineProperty(dataObj, table.name, {
                get: () => {
                    const computed = computeCache.get(table.name);
                    return computed ? Promise.resolve(computed) : layerOf(db, table.name);
                },
                enumerable: true,
                configurable: true,
            });
        }
        // A table a compute pass wrote under its own name is not in the database.
        for (const name of computeCache.keys()) {
            if (name in dataObj) continue;
            Object.defineProperty(dataObj, name, {
                get: () => Promise.resolve(computeCache.get(name)!),
                enumerable: true,
                configurable: true,
            });
        }
        this._data = dataObj;
    }

    /**
     * Highlights features on every layer that draws the table `dataRef`, in every map (see {@link mapLayers}), or only
     * in the map `mapId` names. If a plot is linked to one of those layers, by a link or its `mapRef`, the plot
     * selection is updated too, to the same rows: the plot finds them by their feature ids, since it can draw the
     * table's rows in another order and draws the rows without a geometry, which a layer leaves out.
     *
     * When no layer of any map draws a table of that name, the name is a basemap's `title`, `Basemap` for one that sets
     * none, and the call selects tiles of it, in place of those selected before: on every map whose basemap has that
     * title, or only on the map `mapId` names. It does nothing on a map with terrain, nor with an autk-map whose tiles
     * cannot be selected, such as 5.0.0.
     *
     * @param dataRef The table's name, or a basemap's `title`.
     * @param featureIds The features to highlight: their positions among those the layer draws. When several layers draw the
     * table, the positions are those of the one that picks, the first map's when more than one map has one, or else of the
     * last layer, and each other layer highlights the same rows, of which one with a `mark` can have several marks, or none.
     * So pass the `mapId` of a `map:picking` event back with its positions. For a basemap, the
     * numbers of the tiles to select, as a `map:picking` event gives them (see {@link GrammarPickingEvent}): a number no
     * tile has is ignored, and more than 1,048,576 tiles leave the selection as it is, with a warning in the console.
     * @param mapId The map to highlight on, by its {@link MapId}: a string names a map by its `id`, a number by its
     * index in the spec's `map` list. Without it, every map that draws the table, or has the basemap.
     *
     * @example
     * // Selects two tiles side by side, in columns 77200 and 77201 and row 98530 of a basemap whose pickZoom is 18.
     * grammar.highlightOnMap('Basemap', [77200, 77201].map((x) => 98530 * 2 ** 18 + x));
     */
    highlightOnMap(dataRef: string, featureIds: number[], mapId?: MapId): void {
        // A name means one thing on every map: a table when any layer draws it, else a basemap.
        if (!this._layers.some((layer) => layer.dataRef === dataRef)) {
            for (const basemap of this._basemaps) {
                if (basemap.layerId === dataRef && isOnMap(basemap, mapId)) basemap.map.setSelection(dataRef, featureIds);
            }
            return;
        }
        const layers = this._layersOf(dataRef, mapId);
        const named = layers.find(({ map, layerId }) => map.activeClickLayer?.layerInfo.id === layerId) ?? layers[layers.length - 1];
        if (!named) return;
        for (const layer of layers) {
            const { map, layerId } = layer;
            // A layer of marks can have several of one row, or none, so each layer is lit at its own positions of the rows.
            const ids = layer === named ? featureIds : translateIds(featureIds, named.rows, layer.rows);
            map.setSelection(layerId, ids);
            const analysis = this._analyses.get(map);
            if (analysis?.id === layerId) analysis.select(ids);
        }
        this._selectInLinkedPlots(layers, featureIds, named);
    }

    /**
     * Clears highlighted features on every layer that draws the table `dataRef`, in every map (see {@link mapLayers}),
     * or only in the map `mapId` names. If a plot is linked to one of those layers, by a link or its `mapRef`, the plot
     * selection is cleared too. When no layer of any map draws a table of that name, the name is a basemap's `title`, as
     * in {@link highlightOnMap}, and the call clears the tiles selected on it.
     *
     * @param dataRef The table's name, or a basemap's `title`.
     * @param mapId The map to clear, by its {@link MapId}: a string names a map by its `id`, a number by its index in
     * the spec's `map` list. Without it, every map that draws the table, or has the basemap.
     */
    clearHighlightOnMap(dataRef: string, mapId?: MapId): void {
        this.highlightOnMap(dataRef, [], mapId);
    }

    /**
     * Clears the selection on the plot `plotId` names: its `id`, else its `dataRef`.
     * If that plot is linked to map layers, by links or its `mapRef`, their highlights are cleared too: on every map,
     * or only on the map `mapId` names.
     *
     * @param plotId The plot: its `id`, else its `dataRef`.
     * @param mapId The map whose linked layers to clear, by its {@link MapId}: a string names a map by its `id`, a
     * number by its index in the spec's `map` list. Without it, every linked layer.
     */
    clearHighlightOnPlot(plotId: string, mapId?: MapId): void {
        this.setPlotSelection(plotId, [], mapId);
    }

    /**
     * Applies a selection to the plot `plotId` names: its `id`, else its `dataRef`.
     * If that plot is linked to map layers, by links or its `mapRef`, their highlights are updated too, to the same rows
     * (see {@link highlightOnMap}): on every map, or only on the map `mapId` names.
     *
     * @param plotId The plot: its `id`, else its `dataRef`.
     * @param featureIds The features to select: their positions among those the plot draws.
     * @param mapId The map whose linked layers to highlight, by its {@link MapId}: a string names a map by its `id`, a
     * number by its index in the spec's `map` list. Without it, every linked layer.
     */
    setPlotSelection(plotId: string, featureIds: number[], mapId?: MapId): void {
        const current = this._selectionLinks?.positions(plotId, featureIds, false) ?? featureIds;
        this._plotRegistry.get(plotId)?.setSelection(current);
        this._selectionLinks?.forward(plotId, featureIds, false, mapId);
        // A layer is lit at its own positions of the selected rows.
        const rows = this._plotRows.get(plotId) ?? [];
        for (const layer of this._plotLinks.get(plotId) ?? []) {
            if (isOnMap(layer, mapId)) layer.map.setSelection(layer.layerId, translateIds(current, rows, layer.rows));
        }
    }

    /**
     * Applies a selection made on `layers`, by the positions `featureIds` of one of them, `named`, to every plot linked to any
     * of them, at the plot's own positions of the selected rows.
     */
    private _selectInLinkedPlots(layers: DrawnLayer[], featureIds: number[], named: DrawnLayer): void {
        for (const [plotId, linked] of this._plotLinks) {
            if (!linked.some((layer) => layers.includes(layer))) continue;
            this._plotRegistry.get(plotId)?.setSelection(translateIds(featureIds, named.rows, this._plotRows.get(plotId) ?? []));
        }
    }

    /** Wire links after all target plots and layers have registered their original rows. */
    private _wireLinks(spec: UrbanSpec): void {
        const maps = asList(spec.map);
        const plots = asList(spec.plot);
        const actions = new SelectionLinks(this._plotRegistry, this._plotRows, this._plotCollections);
        this._selectionLinks = actions;
        for (const link of spec.links ?? []) {
            if (link.action !== undefined && link.action !== 'highlight' && link.action !== 'filter')
                throw new Error('Unknown link action ' + link.action);
            const plotSpec = plots.find((p) => plotKey(p) === link.source);
            const plot = this._plotRegistry.get(link.source);
            if (!plotSpec || !plot)
                throw new Error(`Link source "${link.source}" is not the id (or the dataRef) of a plot of this specification.`);

            const mapIndex = maps.findIndex((m) => m.id === link.target);
            const target = plots.find(p => plotKey(p) === link.target);
            if (target && mapIndex < 0) {
                if (link.layer !== undefined || link.source === link.target || !this._plotRegistry.has(link.target))
                    throw new Error('Invalid plot link target ' + link.target);
                if (tableKey(plotSpec.workspace, plotSpec.dataRef) !== tableKey(target.workspace, target.dataRef)
                    || !!plotSpec.osmElements !== !!target.osmElements)
                    throw new Error('Linked plots must use the same table, workspace and osmElements setting.');
                actions.add(link.source, link.target, link.action === 'filter');
                continue;
            }
            const map = this._maps[mapIndex];
            if (mapIndex < 0 || !map)
                throw new Error(`Link target "${link.target}" is not the id of a map of this specification.`);

            const layerRef = maps[mapIndex].layerRefs.find((l) =>
                link.layer !== undefined ? layerIdOf(l) === link.layer : l.dataRef === plotSpec.dataRef);
            if (!layerRef)
                throw new Error(link.layer !== undefined
                    ? `Link from "${link.source}": map "${link.target}" has no layer "${link.layer}".`
                    : `Link from "${link.source}": map "${link.target}" draws no layer of the table "${plotSpec.dataRef}"; name the layer.`);

            // The link names its map, so it is that map's layer that it links, though other maps draw the table too.
            const layer = this._layers.find((drawn) => drawn.mapIndex === mapIndex && drawn.layerId === layerIdOf(layerRef));
            if (!layer) continue;
            checkLinkedRows(link.source, this._plotCollections.get(link.source), layer, 'in links');
            if (link.action === 'filter') {
                if (tableKey(plotSpec.workspace, plotSpec.dataRef) !== tableKey(maps[mapIndex].workspace, layer.dataRef))
                    throw new Error('A filter must target a layer of the same table and workspace.');
                if (!layer.rows.length && layer.collection.features.length)
                    throw new Error('A filter needs a vector layer.');
                actions.add(link.source, layer, true, layerRef.skippedComps);
                continue;
            }
            this._handlerCleanups.push(linkPlotToLayer(plot, () => this._plotRows.get(link.source) ?? [], (plotSpec.events ?? []) as unknown as PlotEvent[], layer));
            addPlotLink(this._plotLinks, link.source, layer);
        }
    }

    /**
     * Draws each layer's `pickedComps` as picked once the maps, the plots and their links exist, as `highlightOnMap` does
     * for that one layer: the layer highlights the features, and the plots linked to it select the same rows. Only the
     * layer of a map that picks takes picks, and autk-map lets one layer of a map pick, so a layer that no longer picks,
     * since a link or a plot's `mapRef` made another layer of its map pick, is refused. So is one linked to a
     * plot that sets `selection`, which sets what both show too. The tiles a basemap's `pickedComps` names are selected,
     * and refused, the same way.
     */
    private _pickFromTheStart(spec: UrbanSpec): void {
        const plots = asList(spec.plot);
        asList(spec.map).forEach((mapSpec, mapIndex) => {
            for (const layerRef of mapSpec.layerRefs) {
                if (!layerRef.pickedComps) continue;
                const layerId = layerIdOf(layerRef);
                const layer = this._layers.find((drawn) => drawn.mapIndex === mapIndex && drawn.layerId === layerId);
                if (!layer) continue;
                const picking = layer.map.activeClickLayer?.layerInfo.id;
                if (picking !== layerId)
                    throw new Error(`Layer "${layerId}": pickedComps draws features as picked on the layer that picks, but ${picking === undefined ? 'no layer of its map picks' : `a link or a plot's mapRef made layer "${picking}" of its map pick`}: autk-map lets one layer of a map pick.`);
                for (const [plotId, linked] of this._plotLinks) {
                    const plot = plots.find((candidate) => plotKey(candidate) === plotId);
                    if (linked.includes(layer) && (plot?.selection?.length ?? 0) > 0)
                        throw new Error(`Layer "${layerId}": pickedComps and the selection of plot "${plotId}", which is linked to it, both set what the two show: set one of them.`);
                }
                layer.map.setSelection(layerId, layerRef.pickedComps);
                this._selectInLinkedPlots([layer], layerRef.pickedComps, layer);
            }
        });
        for (const { map, mapIndex, layerId } of this._basemaps) {
            const pickedComps = asList(spec.map)[mapIndex].basemap?.pickedComps;
            if (!pickedComps) continue;
            const picking = map.activeClickLayer?.layerInfo.id;
            if (picking !== layerId)
                throw new Error(`Map ${mapIndex}: the basemap's pickedComps draws tiles as selected on the layer that picks, but a link or a plot's mapRef ${picking === undefined ? 'took picking from the basemap' : `made layer "${picking}" of the map pick`}: autk-map lets one layer of a map pick.`);
            map.setSelection(layerId, pickedComps);
        }
    }

    /**
     * Applies each plot's `selection` once the plots and their links exist, as `setPlotSelection` does: the plot selects
     * the rows, and the layers it is linked to, by `mapRef` or `links`, highlight them. autk-plot's `setSelection` emits
     * no event, so no `plot:selection` reports it.
     */
    private _selectFromTheStart(spec: UrbanSpec): void {
        for (const plot of asList(spec.plot)) {
            if (plot.selection && plot.selection.length > 0) this.setPlotSelection(plotKey(plot), plot.selection);
        }
    }

    /**
     * Forwards the events of the run's maps and plots to `interactions`. The run's `destroy` removed the last run's
     * handlers, and the links this run made since keep theirs in `_handlerCleanups`, beside these.
     */
    private _rewireInteractions(spec: UrbanSpec): void {
        // Wire every map to the grammar bus once, though several maps can draw one table, and name the map in each
        // pick. autk-map names the picked layer by its id in the map, which is its title, else its dataRef.
        const maps = asList(spec.map);
        this._maps.forEach((map, index) => {
            const params = maps[index].params;
            if (params?.length && this._controls !== undefined) {
                const id = Array.isArray(this._controls) ? this._controls[index] : this._controls;
                const host = id && document.getElementById(id);
                if (!host) throw new Error('Missing controls target for map ' + index);
                this._handlerCleanups.push(mountParams(host, map, params));
            }
            const mapId = mapIdOf(maps[index], index);
            const request = maps[index].buildingAnalysis;
            const controls = Array.isArray(this._controls) ? this._controls[index] : this._controls;
            const summary = flowSummaries.get(map);
            if (summary) {
                const host = controls && document.getElementById(controls);
                if (!host) throw new Error('tripSummary requires a controls target for map ' + index);
                this._handlerCleanups.push(summary.mount(host));
            }
            const analysis = request && buildingAnalysis(map, this._layers, request,
                controls ? document.getElementById(controls) : null);
            if (analysis) {
                this._analyses.set(map, analysis);
                this._handlerCleanups.push(analysis.dispose);
                const picked = maps[index].layerRefs.find(layer => layerIdOf(layer) === analysis.id)?.pickedComps;
                if (picked?.length) analysis.select(picked);
            }
            const handler = ({ layerId, selection }: MapEventData) => {
                const shown = shownPicks(map, layerId, selection);
                if (analysis?.id === layerId) analysis.select(shown);
                this.interactions.emit('map:picking', { mapId, layerId, selection: shown });
            };
            map.events.on(MapEvent.CLICK, handler);
            this._handlerCleanups.push(() => map.events.off(MapEvent.CLICK, handler));
        });

        // Forward plot gestures once. Hover stays local and never becomes a selection.
        for (const [plotId, plot] of this._plotRegistry) {
            for (const ev of [PlotEvent.CLICK, PlotEvent.BRUSH, PlotEvent.BRUSH_X, PlotEvent.BRUSH_Y, PlotEvent.HOVER] as const) {
                const handler = (event: PlotEventData) => {
                    const selection = this._selectionLinks?.positions(plotId, event.selection, true) ?? event.selection;
                    this._selectionLinks?.forward(plotId, selection, ev === PlotEvent.HOVER);
                    if (ev === PlotEvent.HOVER) return;
                    this.interactions.emit('plot:selection', {
                        plotId,
                        event: ev as GrammarPlotSelectionEvent['event'],
                        selection,
                    });
                };
                plot.events.on(ev, handler);
                this._handlerCleanups.push(() => plot.events.off(ev, handler));
            }
        }
    }
}
