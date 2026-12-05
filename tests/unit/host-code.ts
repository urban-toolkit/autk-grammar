// Code a host writes against the grammar's types, which host-types.mts compiles: a patch keeps it compiling, as it did
// with 5.6.0. It is never run.
import type { HeatmapSourceSpec, JoinSourceSpec, MapSpec, PlotSpec } from '../../grammar/src/types';
import type { HeatmapAggregateFunction } from '../../grammar/src/constants';

type HeatmapEntry = NonNullable<HeatmapSourceSpec['groupBy']>[number];
type JoinEntry = NonNullable<JoinSourceSpec['groupBy']>[number];

/** Maps that hide their legend alone or their menu alone, beside maps that hide or show both, as before. */
export const maps: MapSpec[] = [
    { layerRefs: [{ dataRef: 'zones', getFnv: 'v' }], showUi: { legend: false } },
    { layerRefs: [{ dataRef: 'zones', getFnv: 'v' }], showUi: { menu: false, legend: true } },
    { layerRefs: [{ dataRef: 'zones', getFnv: 'v' }], showUi: false },
    { layerRefs: [{ dataRef: 'zones', getFnv: 'v' }], showUi: true },
];

/** A map's showUi sets the menu and the legend, and no other control. */
// @ts-expect-error selection is no control a map's showUi sets.
export const selectionEditor: MapSpec = { layerRefs: [{ dataRef: 'zones' }], showUi: { selection: true } };

/** A heatmap whose aggregate the host's user may leave out, which a run refuses. */
export function heatmapOf(column: string, aggregateFn?: HeatmapAggregateFunction): HeatmapSourceSpec {
    return {
        type: 'heatmap', outputTableName: 'heat', joinDataRef: 'spots', near: { distance: 500 }, grid: { rows: 2, columns: 2 },
        groupBy: [{ column, aggregateFn }],
    };
}

/** Entries a host fills in before its run, a heatmap's as a join's. */
export const entries: [HeatmapEntry, JoinEntry] = [{ column: 'id' }, { column: 'id' }];

/** A heatmap refuses collect, which lists rows while a cell holds one value, and so does its type. */
// @ts-expect-error collect is no aggregate of a heatmap.
export const collected: HeatmapEntry = { column: 'id', aggregateFn: 'collect' };

/** A plot that fills the width of its element, such as a host's pane, beside a plot of a width in pixels. */
export const plots: PlotSpec[] = [
    { id: 'pane', dataRef: 'spots', mark: 'scatter', axis: ['x', 'y'], width: 'auto', height: 300 },
    { id: 'fixed', dataRef: 'spots', mark: 'bar', axis: ['x', 'y'], width: 420, height: 300 },
];

/** A plot's width is a number of pixels or 'auto', and no other word. */
// @ts-expect-error full is no width of a plot.
export const full: PlotSpec = { dataRef: 'spots', mark: 'bar', axis: ['x'], width: 'full' };
