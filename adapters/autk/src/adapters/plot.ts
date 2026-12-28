import { PlotAdapter, PlotSpec, PlotMark } from '@urban-toolkit/the-urban-grammar';
import { enterWorkspace, tableKey, layerOf } from '../workspace';
import { Targets, PlotRegistry, GeoJsonCache, ComputeCache } from '../types';
import { addPlotLink, checkLinkedRows, exportKey, exportOf, exportOptions, osmElementsOf } from '../drawn';
import type { DrawnLayer, DrawnLayers, LayerExports, PlotCollections, PlotLinks, PlotRows } from '../drawn';
import { rowKeys, translateIds } from '../rows';
import { checkPlotSelection, openAxis, plotKey, plotOptions, plotSize } from '../plot-options';
import type { PlotColors } from '../plot-options';
import { AutkDb, isRenderableTable } from '@urban-toolkit/autk-db';
import { AutkPlot, PlotEvent as AutkPlotEvent, PlotStyle } from '@urban-toolkit/autk-plot';
import type { PlotEventData, PlotType, PlotTransformConfig } from '@urban-toolkit/autk-plot';
import type { ColorHEX } from '@urban-toolkit/autk-core';
import { MapEvent } from '@urban-toolkit/autk-map';
import type { MapEventData } from '@urban-toolkit/autk-map';
import { FeatureCollection } from 'geojson';
import { shownPicks } from './map';

function grammarMarkToPlotType(mark: PlotMark): PlotType {
    const mapping: Record<PlotMark, PlotType> = {
        'scatter': 'scatterplot',
        'bar': 'barchart',
        'line': 'linechart',
        'linechart': 'linechart',
        'parallel-coordinates': 'parallel-coordinates',
        'table': 'table',
        'heatmatrix': 'heatmatrix',
        'hexbin': 'hexbin',
        'boxplot': 'boxplot',
        'bubble': 'bubble',
        'density': 'density',
        'pie': 'pie',
        'donut': 'donut',
    };
    return mapping[mark];
}

/** autk-plot's colors before a run set its own, which a run whose spec sets neither gives back. */
let colorsBefore: { markColor: ColorHEX; highlightColor: ColorHEX } | undefined;

/**
 * Sets the page's plot colors for a run that draws plots. autk-plot keeps one mark color and one highlight color for the
 * whole page (`PlotStyle`), which every plot reads as it draws and as it shows a selection. So a run that sets them
 * colors every plot on the page, and a run whose plots set neither gives back the colors autk-plot had before a run set
 * any: a run draws in the colors its own spec gives, though a host makes a new grammar for each run and never destroys
 * the old one. A page whose specs set neither never has its colors touched. The plot adapter calls it just before it
 * draws each plot of a run, and `AutkGrammar.run` just before the run's plots show their first selections: so a run that
 * draws no plot, or fails before it draws one, leaves the colors as they are, and the plots of a run that loads its data
 * while another run draws its own are drawn in their run's colors.
 */
export function setPlotColors(colors: PlotColors): void {
    if (colors.markColor === undefined && colors.highlightColor === undefined && !colorsBefore) return;
    colorsBefore ??= { markColor: PlotStyle.default, highlightColor: PlotStyle.highlight };
    PlotStyle.setDefaultColor((colors.markColor ?? colorsBefore.markColor) as ColorHEX);
    PlotStyle.setHighlightColor((colors.highlightColor ?? colorsBefore.highlightColor) as ColorHEX);
}

/**
 * Links a plot to a layer of a map: picking on the layer selects the features in the plot, and a selection in
 * the plot highlights them on the layer. `rows` holds the key of the row the plot draws at each position: a selection
 * passes between the two by the rows each drew (see `translateIds`), since one position can be another row in each.
 * Returns what removes the link's handlers, which `AutkGrammar.destroy` calls: the plot stays drawn after it, and a
 * selection in it would still reach the destroyed map.
 */
export function linkPlotToLayer(plot: AutkPlot, rows: () => readonly string[], events: AutkPlotEvent[], layer: DrawnLayer): () => void {
    const { map, layerId } = layer;
    const hover = events.includes(AutkPlotEvent.HOVER);
    map.updateRenderInfo(layerId, { isClick: true, ...(hover && { isHover: true }) });

    // A pick names the layer it was made on, so a pick on another layer of the map leaves the plot alone.
    const picked = ({ layerId: pickedLayer, selection }: MapEventData) => {
        if (pickedLayer === layerId) plot.setSelection(translateIds(shownPicks(map, layerId, selection), layer.rows, rows()));
    };
    map.events.on(MapEvent.CLICK, picked);
    const offs = [() => map.events.off(MapEvent.CLICK, picked)];

    if (hover) {
        // setHover also emits a map event. Only forward pointer changes back to the plot.
        const hovered = ({ layerId: target, selection, source }: MapEventData) => {
            if (target === layerId && source === 'pointer') plot.setHover(translateIds(selection, layer.rows, rows()));
        };
        map.events.on(MapEvent.HOVER, hovered);
        offs.push(() => map.events.off(MapEvent.HOVER, hovered));
    }

    for (const event of new Set(events)) {
        const selected = ({ selection }: PlotEventData) => {
            const ids = translateIds(selection, rows(), layer.rows);
            if (event === AutkPlotEvent.HOVER) map.setHover(layerId, ids);
            else map.setSelection(layerId, ids);
        };
        plot.events.on(event, selected);
        offs.push(() => plot.events.off(event, selected));
    }
    return () => { for (const off of offs) off(); };
}

/**
 * A table's rows as a plot reads them from autk-db: the export of a table with a geometry, the one the maps of the run
 * draw, one feature per OpenStreetMap element with `osmElements`, and for a table without one, such as a CSV or JSON
 * table loaded without `geometryColumns`, which autk-db does not export as a layer, its rows, each a feature without a
 * geometry. autk-plot reads only the features' properties.
 */
async function tableRows(db: AutkDb, name: string, key: string, exports?: LayerExports, osmElements?: boolean): Promise<FeatureCollection> {
    const table = db.getTablesMetadata().find((candidate) => candidate.name === name);
    if (table && !isRenderableTable(table)) {
        const rows = await db.getTable(name);
        // A feature without a geometry, which GeoJSON allows and the plot does not read.
        return { type: 'FeatureCollection', features: rows.map((properties) => ({ type: 'Feature', geometry: null, properties })) } as unknown as FeatureCollection;
    }
    return exportOf(exports, exportKey(key, osmElements), () => layerOf(db, name, exportOptions(osmElements)));
}

/**
 * Stops a plot of width `'auto'` following its element's width, and leaves it drawn. autk-plot's `destroy()` disconnects
 * the plot's observer and, while the plot still owns its element, empties the element: what the element held goes back
 * in, and the element and each box in it that was scrolled are scrolled back where they were, at once, though the page
 * scrolls them smoothly. A box taken out of the page and put back starts at its top, and so can the element, emptied.
 */
export function stopFollowing(plot: AutkPlot, element: HTMLElement): void {
    const drawn = [...element.childNodes];
    const scrolled = [element, ...element.querySelectorAll('*')]
        .filter((box) => box.scrollTop !== 0 || box.scrollLeft !== 0)
        .map((box) => ({ box, top: box.scrollTop, left: box.scrollLeft }));
    plot.destroy();
    if (element.hasChildNodes()) return;
    element.append(...drawn);
    for (const { box, top, left } of scrolled) box.scrollTo({ top, left, behavior: 'instant' });
}

/** Takes a plot of width `'auto'` as soon as autk-plot has drawn it, with the element whose width it follows. */
export type FollowPlot = (plot: AutkPlot, element: HTMLElement) => void;

/**
 * The plot adapter `AutkGrammar` runs: a run hands `resolvePlot` its own `follow` and `live` (see
 * {@link createPlotAdapter}).
 */
export interface AutkPlotAdapter extends PlotAdapter {
    resolvePlot(context: unknown, spec: PlotSpec, index?: number, follow?: FollowPlot, live?: () => boolean): Promise<void>;
}

/**
 * The plot adapter `AutkGrammar` runs. Each plot it draws goes in `plotRegistry`, the keys of the rows it draws in
 * `plotRows`, and the collection it handed autk-plot in `plotCollections`, by the plot's `id`, else its `dataRef`. A table
 * it reads from autk-db is the export the maps of the run draw, from `exports`. `colors` gives the page's plot colors the
 * run's spec sets, which it sets just before it draws each plot (see {@link setPlotColors}). `resolvePlot` hands each
 * plot of width `'auto'` to the `follow` its run passes, with the element it draws in, as soon as autk-plot has drawn it,
 * and draws no plot once the `live` its run passes says `AutkGrammar` let the run go: the next run's plots, rows and
 * links are in place of its own.
 * What removes the handlers of a plot's links by its `mapRef` goes in `handlerCleanups`, which `AutkGrammar.destroy`
 * calls.
 */
export function createPlotAdapter(targets?: Targets, layers?: DrawnLayers, plotRegistry?: PlotRegistry, plotLinks?: PlotLinks, cache?: GeoJsonCache, computeCache?: ComputeCache, plotRows?: PlotRows, exports?: LayerExports, plotCollections?: PlotCollections, colors?: () => PlotColors, handlerCleanups?: Array<() => void>): AutkPlotAdapter {

    return {
        async resolvePlot(context: unknown, spec: PlotSpec, index: number = 0, follow?: FollowPlot, live: () => boolean = () => true): Promise<void> {
            if(!live() || !targets || !targets.plot) return;

            // One id holds every plot; a list gives each plot its own, in the order of the plots.
            const target = Array.isArray(targets.plot) ? targets.plot[index] : targets.plot;
            if(target === undefined) throw new Error(`Plot ${index} has no target: the plot targets name ${targets.plot.length} elements.`);

            const div = document.getElementById(target);
            if(!div) throw new Error(`Could not find plot target: ${target}`);

            const db = context as AutkDb | undefined;
            if(!db) throw new Error('No data context available for plot.');

            await enterWorkspace(db, spec.workspace);
            const key = tableKey(spec.workspace, spec.dataRef);
            // The rows of a GeoJSON source or a join are a row per feature, so a plot of OSM elements reads autk-db's. So
            // does a plot of the elements of a table a pass changed in place, which the pass leaves as they were.
            const elements = spec.osmElements === true && computeCache?.has(key) ? await osmElementsOf(db, spec.dataRef, key, exports) : undefined;
            const cached = spec.osmElements === true ? undefined : cache?.get(key);
            const geojson: FeatureCollection = elements ?? computeCache?.get(key) ?? cached ?? await tableRows(db, spec.dataRef, key, exports, spec.osmElements);
            // AutkGrammar may have let the run go while it waited: from here on the plot is made, without a wait.
            if(!live()) return;
            // Refused before the plot is made, so a refused selection leaves no plot on the page.
            checkPlotSelection(spec, geojson.features?.length ?? 0);
            // So is a group of columns in its axis that the table holds none of. The rows give every other group its columns.
            const opened = openAxis(spec, geojson.features ?? []);
            // mapRef names the table of the layers to link to: every layer that draws it, in every map. The maps are
            // drawn before the plots. A layer that reads its table otherwise than the plot, by OSM elements or by rows,
            // is refused before the plot is made too (checkLinkedRows).
            const linked = spec.mapRef ? (layers ?? []).filter((layer) => layer.dataRef === spec.mapRef) : [];
            for(const layer of linked) checkLinkedRows(plotKey(spec), geojson, layer, 'by its mapRef');

            const events = (spec.events ?? []) as unknown as AutkPlotEvent[];

            // autk-plot draws the plot as it makes it, in the page's colors: the run's, set here, after every wait of
            // the run, since another run may have set its own meanwhile.
            if (colors) setPlotColors(colors());
            const size = plotSize(spec);
            const plot = new AutkPlot(div, {
                type: grammarMarkToPlotType(spec.mark),
                collection: geojson,
                attributes: { axis: opened.axis as string[], ...(spec.color && { color: spec.color }), ...(spec.series && { series: spec.series }) },
                scales: opened.scales,
                filter: spec.filter,
                topK: spec.topK,
                events,
                ...plotOptions(opened, geojson.features ?? []),
                ...size,
                ...(spec.margins   && { margins: spec.margins }),
                ...(spec.transform && { transform: spec.transform as PlotTransformConfig }),
            });
            if (spec.annotations?.length) {
                try { plot.setAnnotations(spec.annotations); }
                catch (error) { plot.destroy(); throw error; }
            }
            // A plot handed width 'auto' follows its element's width from its first drawing until it is destroyed: its
            // run's follow hands it to AutkGrammar, whose destroy(), and next run(), stop it. A table is handed none.
            if(size.width === 'auto') follow?.(plot, div);
            // autk-plot's scatter plot draws every point in its mark color, and colors the points by `color` only when it
            // styles them for a selection: style them once, with nothing selected.
            if((spec.mark === 'scatter' || spec.mark === 'bubble') && spec.color !== undefined)
                plot.setSelection([]);

            plotRegistry?.set(plotKey(spec), plot);
            plotCollections?.set(plotKey(spec), geojson);
            // autk-plot names a row by its position in the collection it draws.
            const rows = rowKeys(geojson.features ?? []);
            plotRows?.set(plotKey(spec), rows);

            for(const layer of linked) {
                handlerCleanups?.push(linkPlotToLayer(plot, () => plotRows?.get(plotKey(spec)) ?? rows, events, layer));
                addPlotLink(plotLinks, plotKey(spec), layer);
            }
        }
    }
}
