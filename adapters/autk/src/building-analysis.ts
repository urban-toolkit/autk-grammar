import type { Feature, FeatureCollection, Geometry, Point, Position } from 'geojson';
import { ColorMapDomainStrategy, TriangulatorBuildingWithWindows } from '@urban-toolkit/autk-core';
import { ComputeRender } from '@urban-toolkit/autk-compute';
import { MapEvent, type AutkMap, type LayerThematic } from '@urban-toolkit/autk-map';
import type { BuildingAnalysisSpec } from '@urban-toolkit/the-urban-grammar';
import { hiddenNow } from './adapters/map';
import type { DrawnLayers } from './drawn';

const windowsId = 'selected_building_windows';
type WindowScore = { parks: number; water: number; sky: number; score: number };
export type BuildingResult =
    | { type: 'summary'; count: number; measured: number; tallest: number | null; average: number | null }
    | { type: 'viewScore'; picked: number; windows: Record<string, WindowScore> }
    | { type: 'visibility'; picked: number; scores: number[] }
    | { type: 'error'; message: string };

function heightOf(props: Feature['properties']): number | undefined {
    const height = parseFloat(String(props?.height ?? props?.['building:height']));
    if (Number.isFinite(height) && height > 0) return height;
    const levels = parseFloat(String(props?.['building:levels'] ?? props?.levels));
    if (Number.isFinite(levels) && levels > 0) return levels * 3.4;
}

// Gallery A08 samples a vertical line through the mean of the largest outer ring's vertices.
function verticalSamples(feature: Feature): FeatureCollection<Point> {
    const rings: Position[][] = [];
    function scan(g: Geometry) {
        if (g.type === 'GeometryCollection') g.geometries.forEach(scan);
        if (g.type === 'Polygon') rings.push(g.coordinates[0]);
        if (g.type === 'MultiPolygon') for (const polygon of g.coordinates) rings.push(polygon[0]);
    }
    scan(feature.geometry);
    const area = (ring: Position[]) => Math.abs(ring.reduce((sum, [x, y], i) => {
        const next = ring[(i + 1) % ring.length];
        return sum + (x * next[1] - y * next[0]);
    }, 0));
    const ring = rings.filter(r => r?.length >= 3).sort((a, b) => area(b) - area(a))[0];
    if (!ring) throw new Error('The selected building has no polygon footprint.');
    const [x, y] = [0, 1].map(axis => ring.reduce((sum, p) => sum + p[axis], 0) / ring.length);
    const parts = feature.properties?.parts;
    const tallest = Array.isArray(parts) ? Math.max(0, ...parts.map(p => heightOf(p) ?? 0)) : 0;
    const height = tallest || heightOf(feature.properties) || 20;
    const count = Math.max(1, Math.round(height / 3.4));
    return { type: 'FeatureCollection', features: Array.from({ length: count }, (_, level) => {
        const z = count === 1 ? Math.min(height, 1.7) : height * level / (count - 1);
        return { type: 'Feature', properties: { level, z }, geometry: { type: 'Point', coordinates: [x, y, z] } };
    }) };
}

// I01 estimates three metres per tagged floor. A08 instead samples at 3.4 m intervals.
function taggedHeight(feature: Feature): number | undefined {
    const props = feature.properties;
    const parts = Array.isArray(props?.parts) ? props.parts : [];
    let tallest = 0;
    for (const part of [props, ...parts]) {
        for (const key of ['height', 'building:height', 'building:levels', 'levels']) {
            const value = Number.parseFloat(String(part?.[key]));
            if (!Number.isFinite(value) || value <= 0) continue;
            tallest = Math.max(tallest, key.endsWith('levels') ? value * 3 : value);
            break;
        }
    }
    return tallest || undefined;
}

function buildingSummary(map: AutkMap, id: string, buildings: FeatureCollection, output?: HTMLOutputElement) {
    const clear = output?.ownerDocument.createElement('button');
    if (clear) {
        clear.type = 'button';
        clear.textContent = 'Clear selection';
        clear.onclick = () => {
            map.setSelection(id, []);
            map.events.emit(MapEvent.CLICK, { layerId: id, selection: [] });
        };
        output?.after(clear);
    }
    map.updateRenderInfo(id, { isHover: true });
    map.setTooltip(id, index => {
        const feature = buildings.features[index];
        if (!feature) return null;
        const name = feature.properties?.name;
        const title = typeof name === 'string' && name.trim() || 'Building ' + (index + 1);
        const height = taggedHeight(feature);
        return title + '\n' + Math.round(height ?? 20) + ' m · ' +
            (height ? 'From OpenStreetMap tags' : 'Display height (no height tags)');
    });
    let result: Extract<BuildingResult, { type: 'summary' }>;
    function select(selection: number[]) {
        let count = 0, measured = 0, tallest = 0, total = 0;
        for (const index of selection) {
            const feature = buildings.features[index];
            if (!feature) continue;
            const value = taggedHeight(feature);
            count++;
            total += value ?? 20;
            if (value) {
                measured++;
                tallest = Math.max(tallest, value);
            }
        }
        const average = count ? total / count : null;
        result = { type: 'summary', count, measured, tallest: tallest || null, average };
        if (clear) clear.disabled = !count;
        if (output) output.textContent = count
            ? 'Selected: ' + count + ' · With height data: ' + measured + ' (' + Math.round(100 * measured / count)
                + '%) · Tallest: ' + (tallest ? tallest.toFixed(0) + ' m' : 'unknown')
                + ' · Average display height: ' + average?.toFixed(0) + ' m'
            : 'Double-click buildings to see their heights.';
    }
    select([]);
    return {
        id, select,
        get result() { return result; },
        dispose() { map.setTooltip(id, null); clear?.remove(); output?.remove(); },
    };
}

export function buildingAnalysis(map: AutkMap, layers: DrawnLayers, spec: BuildingAnalysisSpec, host: HTMLElement | null) {
    const id = spec.buildings;
    function read(key: string, type: string) {
        const drawn = layers.find(l => l.map === map && l.layerId === key);
        if (!drawn || drawn.ofWindows || map.layerManager.searchByLayerId(key)?.layerInfo.typeLayer !== type)
            throw new Error('buildingAnalysis needs a ' + type + ' layer named ' + key);
        return drawn.collection;
    }
    const buildings = read(id, 'buildings');
    if (map.activeClickLayer?.layerInfo.id !== id) throw new Error('buildingAnalysis needs a pickable buildings layer.');
    const context = spec.type === 'viewScore' ? [
        { id: spec.parks, type: 'parks' as const, collection: read(spec.parks, 'parks') },
        { id: spec.water, type: 'water' as const, collection: read(spec.water, 'water') },
    ] : [];
    if (spec.type === 'viewScore' && map.layerManager.searchByLayerId(windowsId))
        throw new Error('buildingAnalysis reserves ' + windowsId);
    const output = host?.ownerDocument.createElement('output');
    if (output) {
        output.style.cssText = 'display:block;padding:6px 10px;font:14px/1.5 system-ui;color:inherit';
        host?.append(output);
    }
    if (spec.type === 'summary') return buildingSummary(map, id, buildings, output);
    function report(text: string) {
        if (output) output.textContent = text;
    }
    const prompt = 'Double-click a building to ' + (spec.type === 'visibility' ? 'measure visibility.' : 'score its windows.');
    report(prompt);
    let replaced: number | undefined;
    let version = 0;
    let result: BuildingResult | undefined;
    let pending = Promise.resolve();

    function color(scores: number[]) {
        const features = buildings.features.map((f, i) => ({
            ...f, properties: { ...f.properties, visibilityValue: scores[i] ?? 0 },
        }));
        map.updateThematic(id, { collection: { type: 'FeatureCollection', features }, property: 'properties.visibilityValue' });
        map.updateRenderInfo(id, { isColorMap: true });
    }
    if (spec.type === 'visibility') {
        map.updateColorMap(id, { colorMap: { domainSpec: { type: ColorMapDomainStrategy.MIN_MAX } } });
        color([]);
    }

    function reset() {
        result = undefined;
        if (spec.type === 'visibility') color([]);
        else {
            if (replaced !== undefined) {
                map.removeLayer(windowsId);
                const hidden = [...hiddenNow(map.layerManager.searchByLayerId(id))];
                map.setSkipped(id, hidden.filter(i => i !== replaced));
                replaced = undefined;
            }
        }
        report(prompt);
    }

    async function run(picked: number, ticket: number) {
        const target = buildings.features[picked];
        if (!target) throw new Error('Missing building ' + picked);
        const scene: FeatureCollection = { type: 'FeatureCollection', features: buildings.features.flatMap((f, i) =>
            i === picked ? [] : [{ ...f, properties: { ...f.properties, _renderObjectId: i } }]) };
        const render = new ComputeRender();
        if (spec.type === 'visibility') {
            const samples = await render.run({
                layers: [{ id, collection: scene, type: 'buildings', objectIdProperty: '_renderObjectId' }],
                viewpoints: { collection: verticalSamples(target), sampling: { directions: 36 } },
                aggregation: { type: 'objects' }, tileSize: 64,
            });
            if (ticket !== version) return;
            const scores = buildings.features.map(() => 0);
            for (const sample of samples.features) {
                const objects = sample.properties?.compute?.render?.objects ?? {};
                for (const key of Object.keys(objects)) {
                    const i = Number(decodeURIComponent(key.slice(key.indexOf(':') + 1)));
                    if (objects[key].visible && i !== picked && scores[i] !== undefined)
                        scores[i] += Number(objects[key].sampleRatio ?? 0);
                }
            }
            const values = scores.map(sum => sum / Math.max(1, samples.features.length));
            color(values);
            result = { type: 'visibility', picked, scores: values };
            report(`Building ${picked} · ${values.filter(v => v > 0).length} visible buildings`);
        } else {
            const collection: FeatureCollection = { type: 'FeatureCollection', features: [target] };
            const floors = 10;
            const [geometry, components] = TriangulatorBuildingWithWindows.buildMesh(collection, map.layerManager.origin as [number, number], floors);
            if (!geometry.length || !components.length) throw new Error('No windows on the selected building.');
            const samples = await render.run({
                layers: [{ id, collection: scene, type: 'buildings' }, ...context],
                viewpoints: { collection, strategy: { type: 'building-windows', floors } },
                aggregation: { type: 'classes', includeBackground: true, backgroundLayerType: 'sky' }, tileSize: 32,
            });
            if (ticket !== version) return;
            const windows: Record<string, WindowScore> = {};
            for (const sample of samples.features) {
                const { parks = 0, water = 0, sky = 0 } = sample.properties?.compute?.render?.classes ?? {};
                windows[String(sample.properties?.windowId)] = { parks, water, sky, score: water * .2 + parks * .35 + sky * .45 };
            }
            const thematic: LayerThematic[] = components.map(c => ({
                valid: c.featureId ? 1 : 0, value: windows[String(c.featureId)]?.score ?? 0,
            }));
            const skipped = hiddenNow(map.layerManager.searchByLayerId(id));
            if (skipped.has(picked)) return reset();
            replaced = picked;
            map.setSkipped(id, [...skipped, picked]);
            map.loadMesh(windowsId, { type: 'buildings', geometry, components, thematic });
            map.updateColorMap(windowsId, { colorMap: { domainSpec: { type: ColorMapDomainStrategy.PERCENTILE, params: [5, 95] } } });
            map.updateRenderInfo(windowsId, { isColorMap: true, opacity: 1 });
            result = { type: 'viewScore', picked, windows };
            const values = Object.values(windows);
            const mean = (key: keyof WindowScore) =>
                values.reduce((sum, w) => sum + w[key], 0) / Math.max(1, values.length);
            const percent = (key: keyof WindowScore) => (100 * mean(key)).toFixed(1) + '%';
            report(`Building ${picked} · ${values.length} windows · Parks ${percent('parks')} · Water ${percent('water')}`
                + ` · Sky ${percent('sky')} · View score ${mean('score').toFixed(3)}`);
        }
    }

    return {
        id,
        get result() { return result; },
        dispose() { version++; output?.remove(); },
        select(selection: number[]) {
            const ticket = ++version;
            reset();
            if (!selection.length) return;
            const picked = selection[selection.length - 1];
            if (selection.length > 1 && spec.type === 'viewScore') map.setSelection(id, [picked]);
            report(`Analyzing building ${picked}…`);
            // Serialize GPU jobs. Skip queued picks superseded by another pick, a clear or teardown.
            pending = pending.then(() => ticket === version ? run(picked, ticket) : undefined).catch(error => {
                if (ticket !== version) return;
                reset();
                result = { type: 'error', message: String(error) };
                report(result.message);
            });
        },
    };
}
