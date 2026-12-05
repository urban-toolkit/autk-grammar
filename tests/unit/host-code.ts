// Code a host writes against the grammar's types, which host-types.mts compiles: a patch keeps it compiling, as it did
// with 5.6.0. It is never run.
import type { HeatmapSourceSpec, JoinSourceSpec } from '../../grammar/src/types';
import type { HeatmapAggregateFunction } from '../../grammar/src/constants';
import type { MapSpec } from '../../grammar/src/types';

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
