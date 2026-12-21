import type { MapSpec } from '@urban-toolkit/the-urban-grammar';
import { pointInRing } from '@urban-toolkit/autk-core';
import type { LonLat, Place } from '@urban-toolkit/autk-core';
import type { AutkDb } from '@urban-toolkit/autk-db';
import { AutkMap, MapEvent } from '@urban-toolkit/autk-map';
import { tripSummary } from './trip-summary';

export const flowSummaries = new WeakMap<AutkMap, ReturnType<typeof tripSummary>>();

export const flowRows = new WeakMap<AutkMap, number[]>();

function coordinate(p: LonLat): boolean {
    return Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)
        && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;
}

function identifier(name: string): string {
    if (!name || typeof name !== 'string') throw new Error('Expected a flow table or column name.');
    return '"' + name.split('"').join('""') + '"';
}

export async function loadFlows(map: AutkMap, db: AutkDb, spec: MapSpec, live: () => boolean): Promise<void> {
    const regions = new Map<string, Place>();
    const names = new Set<string>();
    function create(name: string, color: string) {
        if (!name.trim() || names.has(name) || !/^#[0-9a-f]{6}$/i.test(color))
            throw new Error('Each region and flow needs a unique name and a #rrggbb color.');
        names.add(name);
        return map.createNamedSelection(name, color);
    }
    for (const { name, ring, color } of spec.regions ?? []) {
        const end = ring[ring.length - 1];
        if (ring.length < 4 || !ring.every(coordinate) || ring[0][0] !== end[0] || ring[0][1] !== end[1])
            throw new Error('Expected a closed longitude/latitude ring for ' + name);
        const place: Place = { kind: 'region', ring };
        regions.set(name, place);
        create(name, color).addPlace(place);
    }
    for (const flow of spec.flows ?? []) {
        const from = regions.get(flow.from), to = regions.get(flow.to);
        if (!from || !to || !coordinate(flow.a) || !coordinate(flow.b))
            throw new Error('Unknown region or invalid arrow coordinates for ' + flow.name);
        create(flow.name, flow.color).addFlow({ from, to, a: flow.a, b: flow.b });
    }

    const data = spec.flowData;
    if (!data) return;
    if (!Array.isArray(data.origin) || !Array.isArray(data.destination)
        || data.origin.length !== 2 || data.destination.length !== 2)
        throw new Error('flowData needs two columns per endpoint.');
    const limit = data.limit ?? 2500;
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('flowData.limit must be a positive integer.');
    // Read endpoints and any summary columns in the same order while this workspace is active.
    const summary = data.tripSummary;
    const extra = summary ? [summary.hour, summary.durationSeconds, summary.fareUsd] : [];
    const columns = [...data.origin, ...data.destination, ...extra].map((name, i) => identifier(name) + ' AS c' + i);
    const rows = await db.rawQuery({
        query: 'SELECT ' + columns.join(', ') + ' FROM ' + identifier(data.dataRef),
        output: { type: 'RETURN_OBJECT' },
    }) as Record<string, unknown>[];
    if (!live()) return;
    const pairs = rows.map(row => {
        const values = [row.c0, row.c1, row.c2, row.c3].map(v => v == null ? NaN : Number(v));
        return [[values[0], values[1]], [values[2], values[3]]] as [LonLat, LonLat];
    });
    const inside = (p: LonLat, place: Place) => place.kind === 'region' && pointInRing(p, place.ring);
    const active = new Set<string>();
    const charts = summary && tripSummary(rows, draw);
    if (charts) flowSummaries.set(map, charts);
    function refresh() {
        if (!live()) return;
        const flows = map.namedSelections.flatMap(s => s.flows);
        const places = map.namedSelections.flatMap(s => s.places).filter(p => p.kind === 'region');
        const matches: number[] = [];
        if (flows.length || places.length) {
            pairs.forEach(([a, b], index) => {
                if (!coordinate(a) || !coordinate(b)) return;
                if (flows.length ? flows.some(f => inside(a, f.from) && inside(b, f.to))
                    : places.some(p => inside(a, p) || inside(b, p))) matches.push(index);
            });
            flowRows.set(map, matches);
        } else flowRows.delete(map);
        if (charts) charts.update(flowRows.get(map));
        else draw(matches);
    }
    function draw(matches: number[]) {
        if (!live()) return;
        for (const [side, id] of ['flow-origins', 'flow-destinations'].entries()) {
            if (active.delete(id)) map.removeLayer(id);
            if (!matches.length) continue;
            map.loadCollection(id, { type: 'points', sourceCrs: 'EPSG:4326', collection: {
                type: 'FeatureCollection',
                features: matches.slice(0, limit).map(i => ({
                    type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: pairs[i][side] },
                })),
            } });
            active.add(id);
            const color = side ? { r: 173, g: 80, b: 31 } : { r: 18, g: 106, b: 130 };
            map.updateRenderInfo(id, { color: { ...color, alpha: 1 }, opacity: 0.85, pointSize: 55 });
        }
    }
    refresh();
    map.events.on(MapEvent.NAMED_SELECTION, refresh);
}
