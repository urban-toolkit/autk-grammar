import type { AutkPlot } from '@urban-toolkit/autk-plot';
import type { DrawnLayer, PlotCollections, PlotRows } from './drawn';
import type { MapId, PlotRegistry } from './types';
import { isOnMap } from './drawn';
import { translateIds } from './rows';

type Target = string | DrawnLayer;
type Binding = { target: Target; filter: boolean };
type Mask = Map<string, Set<string>>;

/** Directional links are one hop. The renderer never emits a new gesture for a linked update. */
export class SelectionLinks {
    private readonly outgoing = new Map<string, Binding[]>();
    private readonly filters = new Map<Target, Mask>();
    private readonly hidden = new Map<DrawnLayer, readonly number[]>();
    private readonly original: PlotRows;

    constructor(private plots: PlotRegistry, private rows: PlotRows, private collections: PlotCollections) {
        this.original = new Map(rows);
    }

    add(source: string, target: Target, filter: boolean, skipped: readonly number[] = []): void {
        const bindings = this.outgoing.get(source) ?? [];
        if (bindings.some(b => b.target === target)) throw new Error('Duplicate link target for plot ' + source);
        bindings.push({ target, filter });
        this.outgoing.set(source, bindings);
        if (filter && !this.filters.has(target)) this.filters.set(target, new Map());
        if (typeof target !== 'string') this.hidden.set(target, skipped);
    }

    /** Public selections always address the unfiltered collection, including duplicate feature ids. */
    positions(id: string, ids: number[], toOriginal: boolean): number[] {
        const full = this.original.get(id), current = this.rows.get(id);
        if (!full || !current || full === current) return ids;
        return toOriginal ? translateIds(ids, current, full) : translateIds(ids, full, current);
    }

    setHidden(layer: DrawnLayer, ids: number[]): void {
        if (!this.hidden.has(layer)) return layer.map.setSkipped(layer.layerId, ids);
        this.hidden.set(layer, ids);
        this.renderLayer(layer);
    }

    private renderLayer(layer: DrawnLayer): void {
        const skipped = new Set(this.hidden.get(layer));
        const masks = [...this.filters.get(layer)!.values()];
        if (masks.length) layer.rows.forEach((key, i) => {
            if (!masks.every(mask => mask.has(key))) skipped.add(i);
        });
        layer.map.setSkipped(layer.layerId, [...skipped]);
    }

    private renderPlot(id: string, plot: AutkPlot, masks: Mask): void {
        const full = this.original.get(id)!;
        const current = this.rows.get(id)!;
        const collection = this.collections.get(id)!;
        const active = [...masks.values()];
        const rows: string[] = [];
        const features = collection.features.filter((_, i) => {
            if (!active.every(mask => mask.has(full[i]))) return false;
            rows.push(full[i]);
            return true;
        });
        const next = masks.size ? rows : full;
        if (next.length === current.length && next.every((key, i) => key === current[i])) return;
        const selected = translateIds(plot.selection, current, next);
        plot.updateCollection(masks.size ? { ...collection, features } : collection);
        this.rows.set(id, next);
        plot.setSelection(selected);
    }

    forward(source: string, ids: number[], hover = false, mapId?: MapId): void {
        const rows = this.original.get(source);
        if (!rows) return;
        for (const { target, filter } of this.outgoing.get(source) ?? []) {
            if (typeof target !== 'string' && !isOnMap(target, mapId)) continue;
            if (filter) {
                if (hover) continue;
                const masks = this.filters.get(target)!;
                if (ids.length) masks.set(source, new Set(ids.map(i => rows[i])));
                else masks.delete(source);
                if (typeof target === 'string') this.renderPlot(target, this.plots.get(target)!, masks);
                else this.renderLayer(target);
            } else if (typeof target === 'string') {
                const plot = this.plots.get(target)!;
                const translated = translateIds(ids, rows, this.rows.get(target)!);
                if (hover) plot.setHover(translated);
                else plot.setSelection(translated);
            }
        }
    }
}
