import type { CustomDataSourceSpec, UrbanSpec } from '@urban-toolkit/the-urban-grammar';
import { AutkDb, DEFAULT_WORKSPACE_NAME } from '@urban-toolkit/autk-db';
import type { LoadGeojsonParams, Table } from '@urban-toolkit/autk-db';
import {
    computeBoundingBox, createCoordinateTransform, DEFAULT_WORKSPACE_CRS, isSupportedCrs, mapGeometryTypeToLayerType, normalizeBuildingFeature, pointInGeometry,
} from '@urban-toolkit/autk-core';
import type { BoundingBox, LayerType } from '@urban-toolkit/autk-core';
import type { Feature, FeatureCollection, GeoJsonProperties, Geometry, Position } from 'geojson';
import { NO_GEOMETRY } from './adapters/data';
import type { HeldLayers } from './adapters/data';
import { movedShape } from './given-rows';
import type { PlanPoint } from './given-rows';
import { anyCorner, cornersOf } from './layer-size';

/**
 * Why a run of `spec` needs autk-db from its start, in words that follow "since", or `undefined` when its document only draws
 * GeoJSON layers. Such a run keeps them in memory, which is asked of each one again as it comes (`LayersInMemory.hold`).
 * A document that draws nothing is run for its tables, so it keeps autk-db. So does a map that looks at a pole, which has a
 * point far off in autk-db's Mercator and none in autk-core's.
 */
export function whyDatabase(spec: UrbanSpec): string | undefined {
    const [data, maps, plots] = [spec.data ?? [], [spec.map ?? []].flat(), [spec.plot ?? []].flat()];
    if (maps.length === 0 && plots.length === 0) return 'the document draws no map and no plot';
    if (spec.compute?.length) return 'the document has compute passes';
    const other = data.find(({ type }) => type !== 'geojson');
    if (other) return `the document has a source of type "${other.type}"`;
    const cropped = (data as CustomDataSourceSpec[]).find(({ boundingBox }) => boundingBox);
    if (cropped) return `autk-db cuts "${cropped.outputTableName}" to its boundingBox`;
    if (spec.workspaces?.length || [...data, ...maps, ...plots].some(({ workspace = DEFAULT_WORKSPACE_NAME }) => workspace !== DEFAULT_WORKSPACE_NAME))
        return 'the document has workspaces of its own';
    if (maps.some(({ flowData }) => flowData)) return 'a map draws the trips of its flowData';
    if (maps.some(({ layerRefs }) => layerRefs?.some(({ layerType }) => layerType === 'windows'))) return 'a map draws a layer of windows';
    if (maps.some(({ camera }) => camera?.standAt)) return "a map's camera stands at a row";
    if (maps.some(({ camera }) => Math.abs(camera?.center?.[1] ?? 0) === 90)) return "a map's camera looks at a pole";
    return undefined;
}

/** The types of a layer of areas, to whose outline autk-db cuts the layers after it, then every type memory holds. */
const AREAS: ReadonlySet<string> = new Set(['polygons', 'surface', 'parks', 'water', 'buildings']);
const HELD: ReadonlySet<string> = new Set([...AREAS, 'polylines', 'roads', 'points']);

/** The grid autk-db puts each corner on, in the units of its default workspace, and `value` on it. */
const PRECISION_GRID = 0.01;
const onGrid = (value: number): number => Math.round(value * (1 / PRECISION_GRID)) / (1 / PRECISION_GRID);

/** The most comparisons of a layer's corners with the first layer, half a second at most. autk-db, which has an index for it, takes a layer past them. */
const MOST_COMPARISONS = 10_000_000;

const cutTo = (name: string, first: string): string => `autk-db cuts "${name}" to "${first}", the first layer it loads`;

/** Whether each row has an id of its own that autk-db takes, a string or a number. */
function haveOwnIds(rows: readonly Feature[]): boolean {
    const ids = new Set(rows.map(({ id }) => id));
    return ids.size === rows.length && [...ids].every((id) => typeof id === 'string' || Number.isFinite(id));
}

/**
 * A row's properties as autk-db's JSON keeps them, in an object of the run's own: null for a number that is not finite, a
 * date as its text, and nothing for an undefined value. autk-db leaves out the mark of a layer's type.
 */
function keptProperties(properties: GeoJsonProperties | undefined): GeoJsonProperties {
    if (!properties) return properties === undefined ? {} : null;
    const isKept = (value: unknown) => value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value);
    const kept = Object.values(properties).every(isKept) ? { ...properties } : JSON.parse(JSON.stringify(properties)) as Record<string, unknown>;
    if ('__autk_layer' in kept) delete kept.__autk_layer;
    return kept;
}

/** A layer as autk-db exports it, with the mark of its type. */
type HeldLayer = FeatureCollection & { __autk_layer: LayerType };

/**
 * GeoJSON layers in memory, in place of autk-db, for a run that only draws them. It answers what the adapters ask a database
 * of such a run: each layer in World Mercator, with the rows, order, ids, properties and box autk-db would give it. Its shapes
 * are the source's own, where autk-db puts each corner on a grid of 1 cm, up to 0.71 cm from where it lies, may start a ring
 * at another corner and turn it the other way, gives a corner without a height 0 in a shape that has some, and keeps no
 * fourth number of a corner. And autk-db refuses a layer for one shape that grid spoils, such as a line shorter than a step
 * of it, or an area across itself, which is held here with the rest.
 */
export class LayersInMemory implements HeldLayers {
    readonly given: LoadGeojsonParams[] = [];
    private readonly layers = new Map<string, HeldLayer>();
    /** The first layer, to which autk-db cuts each later one: its rows with a shape, and the box around them, which every layer comes with. */
    private first?: { name: string; type: LayerType; rows: Feature[]; box: BoundingBox };

    constructor() {
        // The adapters ask nothing else of such a run. A host that reaches for its database is told how to have one.
        for (const call of Object.getOwnPropertyNames(AutkDb.prototype)) {
            if (!(call in this)) Object.assign(this, { [call]: () => { throw new Error(`This run draws its layers from memory, and has no autk-db to call ${call} on: a grammar made with wrapDataAdapter runs on one.`); } });
        }
    }

    hold(layer: LoadGeojsonParams): string | undefined {
        const { outputTableName: name, sourceCrs = 'EPSG:4326', geojsonObject } = layer;
        try {
            const features = geojsonObject?.type === 'FeatureCollection' ? geojsonObject.features : [];
            if (!features.some(({ geometry }) => anyCorner(geometry, () => true))) return `no row of "${name}" has a shape`;
            const type = layer.layerType ?? mapGeometryTypeToLayerType(features[0].geometry.type);
            if (!HELD.has(type)) return `"${name}" is a layer of type "${type}"`;
            if (!isSupportedCrs(sourceCrs)) return `autk-core does not know ${sourceCrs}, the coordinateFormat of "${name}"`;
            if (this.layers.has(name)) return `two sources write "${name}"`;
            if (!haveOwnIds(features)) return `the rows of "${name}" do not each have an id of their own`;
            // Over areas, autk-db cuts lines and areas to their outline, and gives them back in another order.
            if (this.first && AREAS.has(this.first.type) && type !== 'points' && type !== 'buildings') return cutTo(name, this.first.name);

            const move = createCoordinateTransform(sourceCrs, DEFAULT_WORKSPACE_CRS);
            const [bare, drawn]: Feature[][] = [[], []];
            for (const { id, geometry, properties } of features) {
                let corners = 0;
                const shape = movedShape(geometry, (corner) => { corners += 1; return move(corner); });
                if (!shape) throw new Error('a position needs two numbers');
                // autk-map fails on an area without a ring, and draws nothing for an empty collection.
                const row: Feature = { type: 'Feature', id, geometry: corners > 0 ? shape : NO_GEOMETRY, properties: keptProperties(properties) };
                (corners > 0 ? drawn : bare).push(type === 'buildings' ? normalizeBuildingFeature(row) : row);
            }
            const whyNot = this.first && this.whyNotIn(name, drawn);
            if (whyNot) return whyNot;

            // autk-db gives the rows without a corner first in the first layer, and in no later one.
            const rows = this.first ? drawn : [...bare, ...drawn];
            this.first ??= { name, type, rows: drawn, box: computeBoundingBox({ type: 'FeatureCollection', features: drawn })! };
            const { minLon, minLat, maxLon, maxLat } = this.first.box;
            this.layers.set(name, { type: 'FeatureCollection', features: rows, __autk_layer: type, bbox: [minLon, minLat, maxLon, maxLat] });
            this.given.push(layer);
            return undefined;
        } catch (error) {
            // Such as a pole, which has no place on a map: autk-db then says what is wrong with the layer.
            return `a row of "${name}" has no place in ${DEFAULT_WORKSPACE_CRS} (${error instanceof Error ? error.message : String(error)})`;
        }
    }

    /**
     * Why autk-db has to take the rows `rows` of the layer `name`, which comes after the first, or `undefined` when each has a
     * corner in the first layer: autk-db then keeps it whole, in its place. It drops a row that touches nothing of that layer:
     * none of its areas, when it is of areas, else not the box around it.
     */
    private whyNotIn(name: string, rows: readonly Feature[]): string | undefined {
        const { name: first, type, rows: firstRows, box } = this.first!;
        const boxOnGrid = ({ minLon, minLat, maxLon, maxLat }: BoundingBox) => [minLon, minLat, maxLon, maxLat].map(onGrid);
        const places: Array<{ area?: Geometry | null; around: number[]; corners: number }> = AREAS.has(type)
            ? firstRows.map(({ geometry }) => ({ area: movedShape(geometry, ([x, y]) => [onGrid(x), onGrid(y)]), around: boxOnGrid(computeBoundingBox(geometry)!), corners: cornersOf([{ geometry }]) }))
            : [{ around: boxOnGrid(box), corners: 0 }];
        let left = MOST_COMPARISONS;
        const isIn = ([atX, atY]: Position): boolean => {
            const [x, y] = [onGrid(atX), onGrid(atY)];
            left -= places.length;
            return left >= 0 && places.some(({ area, around: [west, south, east, north], corners }) => {
                if (x < west || x > east || y < south || y > north) return false;
                left -= corners;
                return !area || pointInGeometry([x, y], area);
            });
        };
        if (rows.every(({ geometry }) => anyCorner(geometry, isIn))) return undefined;
        return left < 0 ? `"${name}" has too many corners to compare with "${first}", the first layer` : cutTo(name, first);
    }

    getCurrentWorkspace(): string {
        return DEFAULT_WORKSPACE_NAME;
    }

    getWorkspaceConfiguration(): { crs: string; precisionGrid: number } {
        return { crs: DEFAULT_WORKSPACE_CRS, precisionGrid: PRECISION_GRID };
    }

    getTablesMetadata(): Table[] {
        return [...this.layers].map(([name, { __autk_layer: type }]) => ({ source: 'geojson', name, type, columns: [] }));
    }

    getLayersMetadata(): Table[] {
        return this.getTablesMetadata();
    }

    async getLayer(name: string): Promise<FeatureCollection> {
        const layer = this.layers.get(name);
        if (!layer) throw new Error(`Table ${name} not found.`);
        return layer;
    }

    async getBoundingBoxFromLayer(name: string): Promise<BoundingBox> {
        return computeBoundingBox(await this.getLayer(name))!;
    }

    movePoints(points: readonly PlanPoint[], from: string, to: string): Array<PlanPoint | undefined> {
        const move = createCoordinateTransform(from, to);
        return points.map((point) => {
            try { return move(point) as PlanPoint; } catch { return undefined; }
        });
    }
}
