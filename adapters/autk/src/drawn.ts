import type { MapSpec } from '@urban-toolkit/the-urban-grammar';
import type { AutkDb } from '@urban-toolkit/autk-db';
import type { AutkMap } from '@urban-toolkit/autk-map';
import type { AutkPlot } from '@urban-toolkit/autk-plot';
import type { FeatureCollection } from 'geojson';
import type { MapId } from './types';
import { layerOf } from './workspace';

/** A layer a map of the last run draws, as the map adapter registers it once the map's layers are loaded. */
export interface DrawnLayer {
    /** The map that draws it. */
    map: AutkMap;
    /** The map's index in the spec's `map` list. */
    mapIndex: number;
    /** The map's {@link MapId}: its `id`, else its index. */
    mapId: MapId;
    /** The layer's id in the map: its `title`, else its `dataRef`. */
    layerId: string;
    /** The table the layer draws. */
    dataRef: string;
    /** The key of the row the layer draws at each of its positions (see `rowKeys`); empty for a raster. */
    rows: readonly string[];
    /**
     * The collection the map adapter handed autk-map for the layer: the table's features with a geometry, or a raster's one, or
     * the marks the map draws of a layer with a `mark`.
     */
    collection: FeatureCollection;
    /** Whether it draws windows or marks in place of its rows, which autk-map can hold as a layer of buildings. */
    standsIn?: boolean;
}

/** Every layer the maps of the last run draw, one entry per layer of each map: the maps in order, layers bottom first. */
export type DrawnLayers = DrawnLayer[];

/**
 * A basemap a map of the last run draws, whose `layerId` is its `title`, else `Basemap`. It is kept apart from the
 * layers, each of which draws a table and has the collection of its features.
 */
export type DrawnBasemap = Pick<DrawnLayer, 'map' | 'mapIndex' | 'mapId' | 'layerId'>;

/** The layers each plot is linked to, by a link or its `mapRef`, keyed by the plot's `id`, else its `dataRef`. */
export type PlotLinks = Map<string, DrawnLayer[]>;

/** The key of the row each plot draws at each of its positions (see `rowKeys`), keyed by the plot's `id`, else its `dataRef`. */
export type PlotRows = Map<string, readonly string[]>;

/** The collection the plot adapter handed autk-plot for each plot, keyed by the plot's `id`, else its `dataRef`. */
export type PlotCollections = Map<string, FeatureCollection>;

/**
 * The element each plot of width `'auto'` draws in, keyed by the plot: autk-plot draws such a plot again at each new
 * width of its element until the plot is destroyed, which `AutkGrammar.destroy` does, and the next run as it starts,
 * before it checks its spec.
 */
export type AutoPlots = Map<AutkPlot, HTMLElement>;

/** The export of each table a map or a plot of the last run read, by its `tableKey`. */
export type LayerExports = Map<string, Promise<FeatureCollection>>;

/**
 * The key of a table's export in {@link LayerExports}: its `tableKey`, with ` osm-elements` added for the export of one
 * feature per OpenStreetMap element, which a layer or a plot with `osmElements` reads. A table's name holds no space, so
 * the two never meet.
 */
export function exportKey(key: string, osmElements?: boolean): string {
    return osmElements === true ? `${key} osm-elements` : key;
}

/** autk-db's options for a table's export: one feature per OpenStreetMap element with `osmElements`, else none. */
export function exportOptions(osmElements?: boolean): { osmElements: true } | undefined {
    return osmElements === true ? { osmElements: true } : undefined;
}

/** A table's export, taken once a run, so the maps and the plots of one table draw the same rows. */
export function exportOf(exports: LayerExports | undefined, key: string, load: () => Promise<FeatureCollection>): Promise<FeatureCollection> {
    if (!exports) return load();
    let collection = exports.get(key);
    if (!collection) {
        collection = load();
        exports.set(key, collection);
    }
    return collection;
}

/**
 * autk-db's export of the OpenStreetMap layer table `name` one feature per element, which a map layer or a plot with
 * `osmElements` reads when a compute pass changed that table in place, or `undefined` when autk-db gives no elements.
 * Maps and plots read a pass's result from the compute adapter's cache first, while autk-db keeps the elements the table
 * was built from, which the pass leaves as they were. autk-db exports an OSM table row by row once an update cleared
 * its element records, an in-place `writeBack` among them, and holds no table only a pass wrote: such a table is read
 * as without `osmElements`, the pass's rows.
 */
export async function osmElementsOf(db: AutkDb, name: string, key: string, exports?: LayerExports): Promise<FeatureCollection | undefined> {
    if (db.getTablesMetadata().find((table) => table.name === name)?.source !== 'osm') return undefined;
    const collection = await exportOf(exports, exportKey(key, true), () => layerOf(db, name, exportOptions(true)));
    return holdsOsmElements(collection) ? collection : undefined;
}

/**
 * Whether a collection is an OpenStreetMap table as autk-db exports it one feature per element, which a map layer or a
 * plot with `osmElements` reads: each of its features carries its element's `osm_id`, which no row of autk-db's export
 * row by row does.
 */
export function holdsOsmElements(collection: FeatureCollection | undefined): boolean {
    const features = collection?.features ?? [];
    return features.length > 0 && features.every((feature) => feature?.properties != null && 'osm_id' in feature.properties);
}

/**
 * Refuses a link, `by` the plot's mapRef or in `links`, between the plot `plotId`, which draws `plotRows`, and `layer`,
 * of which one reads its table one feature per OpenStreetMap element and the other one feature per row. Each finds the
 * other's rows by their feature ids (see `translateIds`), and autk-db names an element such as `way/123` but a row by a
 * number, so neither would find the other's rows. The two read their tables so when they disagree on `osmElements` over
 * a table whose elements autk-db keeps; a table it keeps none of is read row by row with `osmElements` too, and such a
 * link stands.
 */
export function checkLinkedRows(plotId: string, plotRows: FeatureCollection | undefined, layer: DrawnLayer, by: string): void {
    const plotElements = holdsOsmElements(plotRows);
    if (plotElements === holdsOsmElements(layer.collection)) return;
    const [elements, rows] = plotElements ? ['plot', 'layer'] : ['layer', 'plot'];
    throw new Error(`Plot "${plotId}" and layer "${layer.layerId}", linked ${by}, disagree on osmElements: the ${elements} reads its table one feature per OpenStreetMap element, named such as "way/123", and the ${rows} one feature per row, named by a number, so neither finds the other's rows. Set osmElements on both, or on neither.`);
}

/** A map's {@link MapId}: its `id`, else its index in the spec's `map` list, which `arrangeViews` gives its pane as its `key`. */
export function mapIdOf(spec: MapSpec | undefined, index: number): MapId {
    return spec?.id ?? index;
}

/**
 * Whether a layer, or a basemap, is on the map `mapId` names: a string names a map by its `id`, a number by its index.
 * Without one, every layer is.
 */
export function isOnMap(layer: Pick<DrawnLayer, 'mapIndex' | 'mapId'>, mapId?: MapId): boolean {
    if (mapId === undefined) return true;
    return typeof mapId === 'number' ? layer.mapIndex === mapId : layer.mapId === mapId;
}

/** Records that a plot is linked to a layer, once. */
export function addPlotLink(links: PlotLinks | undefined, plotKey: string, layer: DrawnLayer): void {
    const linked = links?.get(plotKey) ?? [];
    if (!linked.includes(layer)) links?.set(plotKey, [...linked, layer]);
}
