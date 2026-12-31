import { test, expect, type Page } from '@playwright/test';
import { PNG } from 'pngjs';
import type {
    BasemapSpec, CameraMotionStep, CameraSpec, ColorMapInterpolator, ComputeSpec, CustomDataSourceSpec, DataSourceSpec, GeoTiffDataSourceSpec,
    HeatmapSourceSpec, ImpactComputeSpec, MapLayerSpec, MapSpec, PlotSpec, RenderComputeSpec, ShadeComputeSpec, TerrainSpec, UrbanSpec,
} from '@urban-toolkit/the-urban-grammar';
import type { CameraView, DrawnMark, MapInitHold, PaneBox, RunSummary, TerrainState } from './app/main';
import { serveExtensions, type ExtensionRequests } from './duckdb-extensions';
import {
    at, block, colorsAt, DESIGNS, exampleTiles, eye, ground, inMeters, layerById, mapLayers, openTestPage, pickMiddle, recordedImpact, runListening, runSpec,
    scene, serveTiles, tileAt, tileOf, type SceneRow,
} from './test-page';
import { spec as interactionExternal } from '../gallery/src/examples/interaction-external';
import { spec as heatmapGeojson } from '../gallery/src/examples/heatmap-vis-geojson';

// Runs gallery example specs end to end (data, compute, map, plot) so an Autark
// release that breaks the grammar fails here. See tests/README.md.

let pageErrors: string[] = [];
let extensionRequests: ExtensionRequests = { served: [], missing: [] };

test.beforeEach(async ({ page }) => {
    pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    // DuckDB's extensions come from the tests' copy (tests/duckdb-extensions.ts), never from extensions.duckdb.org.
    extensionRequests = await serveExtensions(page);
    await openTestPage(page);
});

test.afterEach(() => {
    expect(pageErrors, 'uncaught errors in the page').toEqual([]);
    expect(extensionRequests.missing, 'DuckDB asked for extensions the tests\' copy does not hold: add them to EXTENSIONS in tests/duckdb-extensions.ts').toEqual([]);
});

function run(page: Page, example: string): Promise<RunSummary> {
    return page.evaluate((name) => window.runExample(name), example);
}

/**
 * Fails when a map canvas is a single flat color, i.e. nothing was drawn. Reads the canvas
 * itself (window.readMap), in the frame that draws the map, so the map's controls and
 * watermark on top of it are not counted.
 */
async function expectDrawn(page: Page, canvasId: string, minColors = 8) {
    await page.waitForTimeout(1500);
    const dataUrl = await page.evaluate((id) => window.readMap(id), canvasId);
    const image = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
    await test.info().attach(`${canvasId}.png`, { body: image, contentType: 'image/png' });
    const png = PNG.sync.read(image);
    const colors = new Set<number>();
    for (let i = 0; i < png.data.length && colors.size < 16; i += 4 * 97) {
        colors.add((png.data[i] << 16) | (png.data[i + 1] << 8) | png.data[i + 2]);
    }
    expect(colors.size, `#${canvasId} looks blank`).toBeGreaterThan(minColors);
}

test('loads CSV and JSON sources', async ({ page }) => {
    // DuckDB loads its extensions (spatial, then json) from extensions.duckdb.org. A run must not need that host, so this
    // run has it out of reach: every request to it fails as if the runner were offline.
    await page.context().route('https://extensions.duckdb.org/**', (route) => route.abort('internetdisconnected'));
    const { tables } = await run(page, 'load-multiple');
    expect(tables.noise.features).toBeGreaterThan(1000);
    expect(tables.noise.properties).toContain('Unique Key');
    // The tests' copy answered DuckDB's request for spatial, which autk-db loads as its database starts.
    expect(extensionRequests.served).toContain('spatial');
});

test('draws a GeoJSON layer', async ({ page }) => {
    const { tables } = await run(page, 'geojson-vis');
    expect(tables.neighborhoods.features).toBe(38);
    await expectDrawn(page, 'map0');
});

test('builds OSM layer tables from a PBF file', async ({ page }) => {
    const { tables } = await run(page, 'osm-layers-pbf');
    for (const layer of ['surface', 'parks', 'water', 'roads', 'buildings']) {
        expect(tables[`table_osm_${layer}`]?.features, `table_osm_${layer}`).toBeGreaterThan(0);
    }
    await expectDrawn(page, 'map0');
});

// A box around Wall Street, inside the gallery's lower Manhattan extract: [west, south, east, north] in degrees.
const BOX = [-74.0125, 40.705, -74.008, 40.7085];

/** Reads the lower Manhattan extract for `queryArea` into the tables box_surface, box_roads and box_buildings. */
function boxSpec(queryArea: unknown): UrbanSpec {
    const source = {
        type: 'osm',
        outputTableName: 'box',
        pbfFileUrl: '/data/lower_mnt.osm.pbf',
        queryArea,
        autoLoadLayers: { layers: ['surface', 'roads', 'buildings'] },
    };
    return { data: [source as DataSourceSpec] };
}

/** A point given in degrees, in autk-db's workspace coordinates: World Mercator (EPSG:3395) meters, on the WGS84 ellipsoid. */
function worldMercator(lon: number, lat: number): [number, number] {
    const a = 6378137;
    const e = 0.0818191908426215;
    const phi = (lat * Math.PI) / 180;
    const s = e * Math.sin(phi);
    return [(a * lon * Math.PI) / 180, a * Math.log(Math.tan(Math.PI / 4 + phi / 2) * ((1 - s) / (1 + s)) ** (e / 2))];
}

test('loads the OSM layers inside a bbox from a PBF file', async ({ page }) => {
    const { tables } = await runSpec(page, {
        ...boxSpec({ bbox: BOX }),
        map: { layerRefs: [{ dataRef: 'box_surface' }, { dataRef: 'box_roads' }, { dataRef: 'box_buildings' }] },
    });
    for (const layer of ['surface', 'roads', 'buildings']) {
        expect(tables[`box_${layer}`]?.features, `box_${layer}`).toBeGreaterThan(0);
    }

    // autk-db cuts the surface and the roads to the box, and keeps or drops each building whole: a building
    // may reach past the box, but not lie apart from it. 1 m covers autk-db's rounding.
    const [west, south] = worldMercator(BOX[0], BOX[1]);
    const [east, north] = worldMercator(BOX[2], BOX[3]);
    const inside = ([x0, y0, x1, y1]: number[]) => x0 >= west - 1 && y0 >= south - 1 && x1 <= east + 1 && y1 <= north + 1;
    const touches = ([x0, y0, x1, y1]: number[]) => x1 >= west - 1 && y1 >= south - 1 && x0 <= east + 1 && y0 <= north + 1;
    const extents = (table: string) => page.evaluate((name) => window.featureExtents(name), table);
    expect((await extents('box_surface')).filter((extent) => !inside(extent)), 'surface outside the box').toEqual([]);
    expect((await extents('box_roads')).filter((extent) => !inside(extent)), 'roads outside the box').toEqual([]);
    expect((await extents('box_buildings')).filter((extent) => !touches(extent)), 'buildings apart from the box').toEqual([]);
    await expectDrawn(page, 'map0');
});

test('refuses a bbox that is not [west, south, east, north] in degrees, and a bbox with named areas', async ({ page }) => {
    const refused = (queryArea: unknown, message: string) =>
        expect(runSpec(page, boxSpec(queryArea))).rejects.toThrow(`OSM source "box": ${message}`);
    const shape = 'queryArea.bbox must hold four numbers, [west, south, east, north] in degrees.';
    await refused({ bbox: BOX.slice(0, 3) }, shape);
    await refused({ bbox: [...BOX, 0] }, shape);
    await refused({ bbox: [...BOX.slice(0, 3), '40.7085'] }, shape);
    await refused({ bbox: [-181, 40.705, -74.008, 40.7085] }, 'queryArea.bbox west and east must be longitudes from -180 to 180.');
    await refused({ bbox: [-74.0125, 40.705, -74.008, 90.5] }, 'queryArea.bbox south and north must be latitudes from -90 to 90.');
    await refused({ bbox: [-74.008, 40.705, -74.0125, 40.7085] }, 'queryArea.bbox west (-74.008) must be less than east (-74.0125)');
    await refused({ bbox: [-74.0125, 40.705, -74.008, 40.705] }, 'queryArea.bbox south (40.705) must be less than north (40.705).');
    const both = 'queryArea takes either bbox or geocodeArea with areas, not both.';
    await refused({ bbox: BOX, geocodeArea: 'New York', areas: ['Financial District'] }, both);
    await refused({ bbox: BOX, areas: ['Financial District'] }, both);
});

// OSM tag sets, read from an Overpass API the test answers itself, so a run needs no network. Inside BOX: two cafes and
// a bench, a footway, and a park.
const TAGGED = {
    version: 0.6,
    elements: [
        { type: 'node', id: 1, lat: 40.706, lon: -74.011, tags: { amenity: 'cafe', name: 'Cafe One' } },
        { type: 'node', id: 2, lat: 40.707, lon: -74.01, tags: { amenity: 'cafe', name: 'Cafe Two' } },
        { type: 'node', id: 3, lat: 40.7075, lon: -74.0095, tags: { amenity: 'bench' } },
        {
            type: 'way', id: 10, nodes: [11, 12, 13], tags: { highway: 'footway' },
            geometry: [{ lat: 40.7055, lon: -74.012 }, { lat: 40.7065, lon: -74.0105 }, { lat: 40.708, lon: -74.009 }],
        },
        {
            type: 'way', id: 20, nodes: [21, 22, 23, 24, 21], tags: { leisure: 'park', name: 'Pocket Park' },
            geometry: [
                { lat: 40.7062, lon: -74.0115 }, { lat: 40.7062, lon: -74.0105 }, { lat: 40.7072, lon: -74.0105 },
                { lat: 40.7072, lon: -74.0115 }, { lat: 40.7062, lon: -74.0115 },
            ],
        },
    ],
};

/** An OSM source for BOX with three tag sets, and no layers: the cafes as points, the highways as lines, the parks as polygons. */
function taggedSource(fields: object = {}): DataSourceSpec {
    return {
        type: 'osm',
        outputTableName: 'osm',
        queryArea: { bbox: BOX },
        tagSets: [
            { name: 'cafes', type: 'points', tags: [{ key: 'amenity', value: 'cafe' }] },
            { name: 'paths', type: 'polylines', tags: [{ key: 'highway' }] },
            { name: 'parks', type: 'polygons', tags: [{ key: 'leisure', value: 'park' }] },
        ],
        ...fields,
    } as DataSourceSpec;
}

/**
 * Answers the page's Overpass API requests: the query of a source's tag sets with `answer`, any other (the coastline
 * query) with no elements. Returns the queries the page sends, in the order it sends them, as they come. autk-db asks the
 * API's status for a free slot before each query; an answer that is not ok lets it go on at once.
 */
async function answerOverpass(page: Page, answer: object): Promise<string[]> {
    const queries: string[] = [];
    const headers = { 'access-control-allow-origin': '*' };
    await page.route('https://overpass-api.de/api/status', (route) => route.fulfill({ status: 404, headers, body: '' }));
    await page.route('https://overpass-api.de/api/interpreter', (route) => {
        const query = decodeURIComponent((route.request().postData() ?? '').replace(/^data=/, ''));
        queries.push(query);
        const body = query.includes('->.tagHits') ? answer : { elements: [] };
        return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(body) });
    });
    return queries;
}

/**
 * Answers the page's Overpass API requests for an OSM source's layers: each query of buildings (one a tile of the area)
 * with `layers.buildings`, the query of roads with `layers.roads`, and any other (the coastline query) with no elements.
 */
async function answerOverpassLayers(page: Page, layers: { roads: object[]; buildings: object[] }): Promise<void> {
    const headers = { 'access-control-allow-origin': '*' };
    await page.route('https://overpass-api.de/api/status', (route) => route.fulfill({ status: 404, headers, body: '' }));
    await page.route('https://overpass-api.de/api/interpreter', (route) => {
        const query = decodeURIComponent((route.request().postData() ?? '').replace(/^data=/, ''));
        const elements = query.includes('way["building"') ? layers.buildings : query.includes('way["highway"') ? layers.roads : [];
        return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({ version: 0.6, elements }) });
    });
}

test('draws the other OSM layers when autk-map raises no building of the buildings, and warns why, naming the keys autk-core raises a part from', async ({ page }) => {
    // Three buildings tagged building=yes alone, as many OSM buildings are, between two roads inside BOX. autk-map raises
    // none of them and makes no buildings layer: the run refused the whole spec, where 5.6.0 drew the surface and the roads.
    // A way through `points`, `[lon, lat]`, its nodes numbered from id + 1. A closed way ends on its first node, as OSM
    // closes one: autk-db reads a way as an area only when its first and last nodes are one.
    const way = (id: number, tags: object, points: number[][], closed = false) => {
        const nodes = points.map((_, i) => id + i + 1);
        const ring = closed ? [...points, points[0]] : points;
        return { type: 'way', id, tags, nodes: closed ? [...nodes, nodes[0]] : nodes, geometry: ring.map(([lon, lat]) => ({ lat, lon })) };
    };
    const road = (id: number, lat: number) => way(id, { highway: 'residential' }, [[-74.012, lat], [-74.0085, lat]]);
    const building = (id: number, i: number) => {
        const [west, east] = [-74.0115 + i * 0.0012, -74.0109 + i * 0.0012];
        return way(id, { building: 'yes' }, [[west, 40.7068], [east, 40.7068], [east, 40.7074], [west, 40.7074]], true);
    };
    await answerOverpassLayers(page, { roads: [road(100, 40.706), road(110, 40.708)], buildings: [building(200, 0), building(210, 1), building(220, 2)] });
    const warnings: string[] = [];
    page.on('console', (message) => {
        if (message.type() === 'warning') warnings.push(message.text());
    });

    const { tables } = await runSpec(page, {
        data: [{ type: 'osm', outputTableName: 'plain', queryArea: { bbox: BOX }, autoLoadLayers: { layers: ['surface', 'roads', 'buildings'] } } as DataSourceSpec],
        map: { camera: { zoom: 17.5 }, layerRefs: [{ dataRef: 'plain_surface' }, { dataRef: 'plain_roads' }, { dataRef: 'plain_buildings' }] },
    });
    expect(tables.plain_buildings?.features).toBe(3);
    expect(tables.plain_roads?.features).toBeGreaterThan(0);
    // The map draws the surface and the roads, and has no buildings layer, which the run's lookup does not name.
    expect((await mapLayers(page)).map((layer) => layer.id).sort()).toEqual(['plain_roads', 'plain_surface']);
    expect(await page.evaluate(() => window.grammar.mapLayer('plain_buildings') === undefined)).toBe(true);
    expect(await page.evaluate(() => window.grammar.mapLayer('plain_roads')?.layerId)).toBe('plain_roads');
    // One warning says why, naming the four keys.
    expect(warnings.filter((text) => text.startsWith('Layer "plain_buildings"'))).toEqual([
        expect.stringContaining('Layer "plain_buildings": autk-map drew no building of the 3 features of the table "plain_buildings", so the map has no layer of them: '
            + 'autk-core raises a building part only from height, building:height, levels or building:levels'),
    ]);
    expect(await drawnPixels(page, 'surface and roads, without buildings'), 'pixels of the surface and the roads').toBeGreaterThan(1000);
});

/** The value at `path` of each of the first `count` features of `table`. */
function valuesOf(page: Page, table: string, count: number, path: string): Promise<unknown[]> {
    return page.evaluate(async ({ table, count, path }) => {
        const values: unknown[] = [];
        for (let i = 0; i < count; i++) values.push(await window.valueAt(table, i, path));
        return values;
    }, { table, count, path });
}

test('loads the features each tag set chooses from Overpass, one table of one geometry type a set', async ({ page }) => {
    const queries = await answerOverpass(page, TAGGED);
    const { tables } = await runSpec(page, {
        data: [taggedSource()],
        map: { layerRefs: [{ dataRef: 'osm_parks_polygons' }, { dataRef: 'osm_paths_polylines' }, { dataRef: 'osm_cafes_points' }] },
    });
    expect(queries.filter((query) => query.includes('->.tagHits')), 'one query for the tag sets').toHaveLength(1);
    // A source with tag sets and no layers makes the tables of its sets alone.
    expect(Object.keys(tables).sort()).toEqual(['osm_cafes_points', 'osm_parks_polygons', 'osm_paths_polylines']);
    // The two cafes, not the bench, whose amenity is another. Each feature's properties are its tags.
    expect(tables.osm_cafes_points.features).toBe(2);
    expect((await valuesOf(page, 'osm_cafes_points', 2, 'name')).sort()).toEqual(['Cafe One', 'Cafe Two']);
    expect(tables.osm_paths_polylines.features).toBe(1);
    expect(await valuesOf(page, 'osm_paths_polylines', 1, 'highway')).toEqual(['footway']);
    expect(tables.osm_parks_polygons.features).toBe(1);
    expect(await valuesOf(page, 'osm_parks_polygons', 1, 'name')).toEqual(['Pocket Park']);
    // A map draws each table as its geometry type.
    expect((await mapLayers(page)).map((layer) => [layer.id, layer.type])).toEqual([
        ['osm_parks_polygons', 'polygons'], ['osm_paths_polylines', 'polylines'], ['osm_cafes_points', 'points'],
    ]);
});

test('queries Overpass again with forceRefresh, and reads the answer the browser cached without it', async ({ page }) => {
    const queries = await answerOverpass(page, TAGGED);
    // The queries sent by the end of each run: a first run, the same spec again, then with forceRefresh.
    const sent: number[] = [];
    for (const fields of [{}, {}, { forceRefresh: true }]) {
        const { tables } = await runSpec(page, { data: [taggedSource(fields)] });
        expect(tables.osm_cafes_points?.features, 'the same tables each run').toBe(2);
        sent.push(queries.length);
    }
    expect(sent[0]).toBeGreaterThan(0);
    expect(sent[1], 'the second run reads the cached answer').toBe(sent[0]);
    expect(sent[2], 'forceRefresh queries the API again').toBe(2 * sent[0]);
});

test('draws and plots an OSM table as one feature per OSM element with osmElements, and row by row without it', async ({ page }) => {
    await runSpec(page, {
        data: [{
            type: 'osm', outputTableName: 'box', pbfFileUrl: '/data/lower_mnt.osm.pbf', queryArea: { bbox: BOX },
            autoLoadLayers: { layers: ['roads', 'buildings'] },
        } as DataSourceSpec],
        map: {
            layerRefs: [
                { dataRef: 'box_buildings', title: 'Building parts', osmElements: true },
                { dataRef: 'box_roads', title: 'Road elements', osmElements: true },
                { dataRef: 'box_roads', title: 'Road rows' },
            ],
        },
        plot: { dataRef: 'box_roads', mark: 'table', axis: ['osm_type', 'osm_id', 'highway'], osmElements: true },
    });
    const drawn = (layerId: string) => page.evaluate((id) => window.drawnRows('map0', id), layerId);
    // Each road element is a way, with its id and its tags.
    const elements = await drawn('Road elements');
    expect(elements.length).toBeGreaterThan(0);
    expect(elements.filter((row) => row?.osm_type !== 'way' || !Number.isInteger(row?.osm_id) || typeof row?.highway !== 'string')).toEqual([]);
    // The same table drawn row by row, from an export of its own: each row holds its tags, and no OSM id.
    const rows = await drawn('Road rows');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((row) => row == null || 'osm_id' in row || typeof row.highway !== 'string')).toEqual([]);
    // A building's parts are drawn as elements of their own, each naming its building.
    const parts = await drawn('Building parts');
    expect(parts.length).toBeGreaterThan(0);
    expect(parts.filter((row) => !['way', 'relation'].includes(String(row?.osm_type)) || row?.building_id == null)).toEqual([]);
    // The plot draws a row per road element.
    const plotted = await page.evaluate(() => [...document.querySelectorAll('#plot tr.autkMark')]
        .map((row) => (row as Element & { __data__?: { osm_id?: number } }).__data__?.osm_id));
    const ascending = (ids: unknown[]) => ids.map(Number).sort((a, b) => a - b);
    expect(ascending(plotted)).toEqual(ascending(elements.map((row) => row?.osm_id)));
    await expectDrawn(page, 'map0');
});

test('refuses a link or a mapRef between a plot and a layer of which one reads OSM elements and the other rows, and links them read alike', async ({ page }) => {
    const box = {
        type: 'osm', outputTableName: 'box', pbfFileUrl: '/data/lower_mnt.osm.pbf', queryArea: { bbox: BOX },
        autoLoadLayers: { layers: ['roads'] },
    } as DataSourceSpec;
    const roads = (fields: Record<string, unknown>) => plotOf({
        id: 'roads', dataRef: 'box_roads', mark: 'table', axis: ['osm_type', 'osm_id', 'highway'], events: ['click'], ...fields,
    });

    // A plot and a layer that both read the road elements: a click on a row of the table lights that element.
    await runSpec(page, {
        data: [box],
        map: { layerRefs: [{ dataRef: 'box_roads', title: 'Roads', osmElements: true }] },
        plot: roads({ osmElements: true, mapRef: 'box_roads' }),
    });
    const drawn = await page.evaluate(() => window.drawnRows('map0', 'Roads'));
    expect(drawn.length).toBeGreaterThan(0);
    const clicked = await page.evaluate((osmId) => {
        type Row = Element & { __data__?: { osm_id?: unknown } };
        const row = [...document.querySelectorAll<Row>('#plot tr.autkMark')].find((candidate) => candidate.__data__?.osm_id === osmId);
        row?.dispatchEvent(new MouseEvent('click'));
        return row?.__data__?.osm_id;
    }, drawn[0]?.osm_id);
    expect(clicked).toBe(drawn[0]?.osm_id);
    const lit = (await layerById(page)).Roads.highlightedIds ?? [];
    expect(lit.length).toBeGreaterThan(0);
    expect(lit.filter((position) => drawn[position]?.osm_id !== clicked)).toEqual([]);

    // One reads the road elements and the other, without osmElements, the table's rows. autk-db names an element
    // "way/<id>" and a row by a number, so the link found no row in either view: a click on a row lit nothing, and a pick
    // selected nothing. Refused by a mapRef and in links.
    const refusal = (spec: UrbanSpec) => runSpec(page, spec).then(() => 'linked', (error: Error) => error.message);
    expect.soft(await refusal({
        data: [box],
        map: { layerRefs: [{ dataRef: 'box_roads', title: 'Roads' }] },
        plot: roads({ osmElements: true, mapRef: 'box_roads' }),
    })).toContain('Plot "roads" and layer "Roads", linked by its mapRef, disagree on osmElements: the plot reads its table one feature per OpenStreetMap element, named such as "way/123", and the layer one feature per row, named by a number, so neither finds the other\'s rows. Set osmElements on both, or on neither.');
    // The plot of rows shows a column the rows have: they have no osm_type, which autk-plot refuses to draw.
    expect.soft(await refusal({
        data: [box],
        map: { id: 'm', layerRefs: [{ dataRef: 'box_roads', title: 'Roads', osmElements: true }] },
        plot: roads({ axis: ['highway'] }),
        links: [{ source: 'roads', target: 'm', layer: 'Roads' }],
    })).toContain('Plot "roads" and layer "Roads", linked in links, disagree on osmElements: the layer reads its table one feature per OpenStreetMap element, named such as "way/123", and the plot one feature per row, named by a number, so neither finds the other\'s rows. Set osmElements on both, or on neither.');

    // osmElements reads a table that is not an OSM layer row by row, so a plot with it and a layer without it read the
    // same rows of the zones, and stay linked.
    await runSpec(page, {
        data: [area, zones],
        map: { layerRefs: [{ dataRef: 'zones', title: 'Zones' }] },
        plot: plotOf({ id: 'z', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], osmElements: true, mapRef: 'zones' }),
    });
    await page.evaluate(() => window.grammar.setPlotSelection('z', [2]));
    const zone = await page.evaluate(() => window.grammar.plotCollection('z')?.features[2]?.properties?.id);
    const litZones = (await layerById(page)).Zones.highlightedIds ?? [];
    const drawnZones = await page.evaluate(() => window.drawnRows('map0', 'Zones'));
    expect(litZones.map((position) => drawnZones[position]?.id)).toEqual([zone]);
});

test('reads tag sets from a PBF extract without querying Overpass', async ({ page }) => {
    const queries = await answerOverpass(page, TAGGED);
    const { tables } = await runSpec(page, { data: [taggedSource({ pbfFileUrl: '/data/lower_mnt.osm.pbf' })] });
    expect(queries).toEqual([]);
    expect(tables.osm_paths_polylines?.features).toBeGreaterThan(0);
});

/** A GeoJSON source of one polygon whose coordinates are declared as EPSG:4326 degrees. */
function onePolygon(name: string, ring: number[][]): DataSourceSpec {
    return {
        type: 'geojson',
        outputTableName: name,
        coordinateFormat: 'EPSG:4326',
        geojsonObject: {
            type: 'FeatureCollection',
            features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } }],
        },
    };
}

/** The message a spec's run is refused with, or '' when it runs. */
function refusal(page: Page, spec: UrbanSpec): Promise<string> {
    return runSpec(page, spec).then(() => '', (error: Error) => error.message);
}

test("reports autk-db's reason for refusing a GeoJSON layer, with no CRS advice", async ({ page }) => {
    // Its points lie on one line, so the polygon has no area and collapses on autk-db's 1 cm grid
    // whatever the CRS (urban-toolkit/curio#899). Its coordinates are the degrees it declares.
    const message = await refusal(page, {
        data: [onePolygon('flat', [[-73.99, 40.75], [-73.985, 40.75], [-73.98, 40.75], [-73.99, 40.75]])],
    });
    expect(message).toContain('Failed to load GeoJSON layer "flat": ');
    expect(message).toContain('collapses');
    expect(message).not.toContain('coordinateFormat');
});

test('refuses a layer of projected meters read as degrees, with its bounding box and CRS advice', async ({ page }) => {
    // A square in Web Mercator meters in Midtown Manhattan, declared as EPSG:4326.
    const message = await refusal(page, {
        data: [onePolygon('meters', [[-8236000, 4975000], [-8235000, 4975000], [-8235000, 4976000], [-8236000, 4976000], [-8236000, 4975000]])],
    });
    expect(message).toContain('bbox: [');
    expect(message).toContain('Verify that coordinateFormat matches the actual CRS of the input data');
});

test('aggregates a spatial join', async ({ page }) => {
    await run(page, 'spatial-join');
    const counts = await page.evaluate(async () => {
        const values: number[] = [];
        for (let i = 0; i < 38; i++) values.push(Number(await window.valueAt('neighborhoods', i, 'sjoin.count.noise') ?? 0));
        return values;
    });
    expect(counts.reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
    await expectDrawn(page, 'map0');
});

test('draws a heatmap raster', async ({ page }) => {
    // Heatmaps are rasters: they are drawn on the map but not listed in grammar.data.
    const { tables } = await run(page, 'heatmap-vis-geojson');
    expect(tables.noise.features).toBeGreaterThan(1000);
    await expectDrawn(page, 'map0');
});

test('runs a GPU compute function', async ({ page }) => {
    await run(page, 'compute-function');
    const compactness = await page.evaluate(() => window.valueAt('neighborhoods', 0, 'compute.result'));
    expect(typeof compactness).toBe('number');
    expect(compactness as number).toBeGreaterThan(0);
    expect(compactness as number).toBeLessThanOrEqual(1);
    await expectDrawn(page, 'map0');
});

test('packs a batched compute past the 64 KiB a uniform buffer holds', async ({ page }) => {
    // 2108 bounding boxes pack into 67,456 B, more than a 64 KiB uniform buffer binding holds:
    // autk-compute 3 failed GPU validation on them and read back zeros. autk-compute 4 reads each
    // packed array from a storage buffer, so every box counts all 2108, the last ones included.
    const n = 2108;
    const square = (i: number) => {
        const x = -71.1 + (i % 50) * 0.002;
        const y = 42.3 + Math.floor(i / 50) * 0.002;
        return { type: 'Polygon' as const, coordinates: [[[x, y], [x + 0.001, y], [x + 0.001, y + 0.001], [x, y + 0.001], [x, y]]] };
    };
    const spec: UrbanSpec = {
        data: [{
            type: 'geojson',
            outputTableName: 'boxes',
            geojsonObject: {
                type: 'FeatureCollection',
                features: Array.from({ length: n }, (_, i) => ({ type: 'Feature' as const, properties: { v: 1 }, geometry: square(i) })),
            },
        }],
        compute: [{
            dataRef: 'boxes',
            attributes: { w: 'v' },
            uniforms: { v: { fromFeature: { layer: 'boxes', path: 'properties.v', iterate: 'batched' } } },
            uniformMatrices: { o: { fromFeature: { layer: 'boxes', path: 'geometry.coordinates.0', iterate: 'batched' }, cols: 2 } },
            outputColumnName: 'count',
            // o packs [xmin,ymin, xmax,ymin, xmax,ymax, xmin,ymax] per feature: count the boxes that have a width.
            wgslFunction: [
                'var n = 0.0;',
                'for (var i = 0u; i < u32(num_features); i++) {',
                '    if (o[i * 8u + 2u] > o[i * 8u]) { n += v[i]; }',
                '}',
                'return n * w;',
            ],
        }],
    };
    await runSpec(page, spec);
    const counts = await page.evaluate((last) => Promise.all([
        window.valueAt('boxes', 0, 'compute.count'),
        window.valueAt('boxes', last, 'compute.count'),
    ]), n - 1);
    expect(counts).toEqual([n, n]);
});

test('links a plot to the map', async ({ page }) => {
    const { plotSvgs } = await run(page, 'barchart-click');
    expect(plotSvgs).toBeGreaterThan(0);
    expect(await page.locator('#plot svg rect').count()).toBeGreaterThanOrEqual(38);
    await expectDrawn(page, 'map0');

    // External code can drive the linked views without errors.
    await page.evaluate(() => {
        window.grammar.highlightOnMap('neighborhoods', [0, 1, 2]);
        window.grammar.setPlotSelection('neighborhoods', [0, 1, 2]);
        window.grammar.clearHighlightOnMap('neighborhoods');
        window.grammar.clearHighlightOnPlot('neighborhoods');
    });
});

test('draws a bar chart of a CSV table without coordinates, from its rows', async ({ page }) => {
    // autk-db exports a table as a layer only when it has a geometry, and the plot always asked for that export, so a
    // chart of a CSV or JSON table loaded without geometryColumns failed: "Table sales is not a renderable layer".
    const { plotSvgs } = await runSpec(page, {
        data: [{ type: 'csv', outputTableName: 'sales', csvObject: [['month', 'total'], ['Jan', 3], ['Feb', 5], ['Mar', 2]] }],
        plot: { dataRef: 'sales', mark: 'bar', axis: ['month', 'total'] },
    });
    expect(plotSvgs).toBe(1);
    const bars = await page.evaluate(() => [...document.querySelectorAll('#plot rect.autkMark')]
        .map((bar) => (bar as Element & { __data__?: { month?: string; total?: number } }).__data__)
        .map((datum) => `${datum?.month} ${datum?.total}`));
    expect(bars.sort()).toEqual(['Feb 5', 'Jan 3', 'Mar 2']);
});

test('draws a layer and a plot that name selectFields, and still reports feature ids', async ({ page }) => {
    // interaction-external names nta2020 as the key of its pickable layer and of its plot.
    // Neither adapter reads selectFields: the spec draws as before, and a click on a plot mark
    // reports the clicked feature's id, not its key value.
    expect((interactionExternal.map as MapSpec).layerRefs[0].selectFields).toEqual(['nta2020']);
    expect((interactionExternal.plot as PlotSpec).selectFields).toEqual(['nta2020']);

    const { tables, plotSvgs } = await run(page, 'interaction-external');
    expect(tables.neighborhoods.properties).toContain('nta2020');
    expect(plotSvgs).toBeGreaterThan(0);
    await expectDrawn(page, 'map0');

    expect(await page.locator('#plot .autkMark').count()).toBeGreaterThan(0);
    const { clicked, emitted } = await page.evaluate(() => new Promise<{ clicked: unknown; emitted: unknown }>((resolve) => {
        const mark = document.querySelector('#plot .autkMark') as Element & { __data__?: { autkIds?: number[] } };
        const clicked = mark.__data__?.autkIds;
        window.grammar.interactions.on('plot:selection', ({ selection }) => resolve({ clicked, emitted: selection }));
        setTimeout(() => resolve({ clicked, emitted: 'no plot:selection event within 5 s' }), 5000);
        mark.dispatchEvent(new MouseEvent('click'));
    }));
    expect(clicked).toEqual([expect.any(Number)]);
    expect(emitted).toEqual(clicked);
    const [id] = emitted as number[];
    expect(Number.isInteger(id) && id >= 0 && id < tables.neighborhoods.features, `feature id ${id}`).toBe(true);
});

test('draws two maps from one spec', async ({ page }) => {
    await run(page, 'multi-map');
    await expectDrawn(page, 'map0');
    await expectDrawn(page, 'map1');
});

// Layer options: small inline tables in Midtown Manhattan. `zones`, `blocks` and `lots` are four
// squares each, valued 0 to 30 (`lots` 0 to 60), `paths` three east-west lines. autk-db crops every
// table to the first polygon table it loads, so each spec loads `area`, one square around them all, first.
const area: DataSourceSpec = {
    type: 'geojson',
    outputTableName: 'area',
    geojsonObject: {
        type: 'FeatureCollection',
        features: [{
            type: 'Feature',
            properties: {},
            geometry: { type: 'Polygon', coordinates: [[[-74.0, 40.735], [-73.96, 40.735], [-73.96, 40.775], [-74.0, 40.775], [-74.0, 40.735]]] },
        }],
    },
};
function squares(name: string, y: number, step = 10): DataSourceSpec {
    const square = (i: number) => {
        const x = -73.99 + i * 0.004;
        return { type: 'Polygon' as const, coordinates: [[[x, y], [x + 0.003, y], [x + 0.003, y + 0.003], [x, y + 0.003], [x, y]]] };
    };
    return {
        type: 'geojson',
        outputTableName: name,
        geojsonObject: {
            type: 'FeatureCollection',
            features: [0, 1, 2, 3].map((i) => ({ type: 'Feature' as const, properties: { id: i, v: i * step }, geometry: square(i) })),
        },
    };
}
const zones = squares('zones', 40.75);
const blocks = squares('blocks', 40.756);
const lots = squares('lots', 40.762, 20);
const paths: DataSourceSpec = {
    type: 'geojson',
    outputTableName: 'paths',
    geojsonObject: {
        type: 'FeatureCollection',
        features: [0, 1, 2].map((i) => ({
            type: 'Feature' as const,
            properties: { id: i },
            geometry: { type: 'LineString' as const, coordinates: [[-73.99, 40.748 - i * 0.002], [-73.975, 40.748 - i * 0.002]] },
        })),
    },
};
// `spots`: nine points on a grid around the middle of `area`, 0.004 degrees apart, so that autk-map's default
// discs, 128 planar units across, stay apart.
const spots: DataSourceSpec = {
    type: 'geojson',
    outputTableName: 'spots',
    geojsonObject: {
        type: 'FeatureCollection',
        features: [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({
            type: 'Feature' as const,
            properties: { id: i },
            geometry: { type: 'Point' as const, coordinates: [-73.984 + (i % 3) * 0.004, 40.751 + Math.floor(i / 3) * 0.004] },
        })),
    },
};

test('names a layer by its title, and the legend and the lookup by data name follow it', async ({ page }) => {
    await runSpec(page, {
        data: [area, zones, paths],
        map: { layerRefs: [{ dataRef: 'zones', title: 'Zone value', getFnv: 'v' }, { dataRef: 'paths' }] },
    });
    // The title is the autk-map layer id; a layer without one keeps its dataRef.
    expect((await mapLayers(page)).map((layer) => layer.id).sort()).toEqual(['Zone value', 'paths']);
    expect((await page.evaluate(() => window.legend()))?.title).toBe('Zone value');

    const lookup = await page.evaluate(() => {
        const find = (dataRef: string) => {
            const layer = window.grammar.mapLayer(dataRef);
            return layer ? { layerId: layer.layerId, map: window.grammar.maps.indexOf(layer.map) } : null;
        };
        return { zones: find('zones'), paths: find('paths'), missing: find('missing') };
    });
    expect(lookup).toEqual({ zones: { layerId: 'Zone value', map: 0 }, paths: { layerId: 'paths', map: 0 }, missing: null });
});

test('refuses two layers with one id in a map, and takes one title in two maps', async ({ page }) => {
    await expect(runSpec(page, {
        data: [area, zones, paths],
        map: { layerRefs: [{ dataRef: 'zones', title: 'Same' }, { dataRef: 'paths', title: 'Same' }] },
    })).rejects.toThrow('Map 0 draws two layers with the id "Same"');
    // A title is a layer id, so it cannot be another layer's dataRef in the same map.
    await expect(runSpec(page, {
        data: [area, zones, paths],
        map: { layerRefs: [{ dataRef: 'zones', title: 'paths' }, { dataRef: 'paths' }] },
    })).rejects.toThrow('Map 0 draws two layers with the id "paths"');

    await runSpec(page, {
        data: [area, zones, paths],
        map: [{ layerRefs: [{ dataRef: 'zones', title: 'Same' }] }, { layerRefs: [{ dataRef: 'paths', title: 'Same' }] }],
    });
    expect((await mapLayers(page, 'map0')).map((layer) => layer.id)).toEqual(['Same']);
    expect((await mapLayers(page, 'map1')).map((layer) => layer.id)).toEqual(['Same']);
});

test('draws a basemap of web map tiles under the layers, from a preset or a source of its own, and refuses a name that is not a preset or a title a layer has', async ({ page }) => {
    // The tiles come from a route, not the network: one 256-pixel PNG for every tile asked for.
    const tile = new PNG({ width: 256, height: 256 });
    tile.data.fill(200);
    const tileBody = PNG.sync.write(tile);
    const asked: string[] = [];
    await page.route(/^https:\/\/(tile\.openstreetmap\.org|tiles\.example\.test)\//, (route) => {
        asked.push(new URL(route.request().url()).host);
        return route.fulfill({ status: 200, contentType: 'image/png', body: tileBody });
    });

    await runSpec(page, {
        data: [area, zones],
        map: { layerRefs: [{ dataRef: 'zones' }], basemap: { source: 'openStreetMap', title: 'Streets', opacity: 0.5 } },
    });
    const preset = await mapLayers(page);
    expect(preset.map((layer) => [layer.id, layer.type])).toContainEqual(['Streets', 'tiles']);
    expect(preset.map((layer) => layer.id)).toContain('zones');
    await expect.poll(() => asked.includes('tile.openstreetmap.org')).toBe(true);

    // Without a title the basemap is "Basemap" in the layer list.
    await runSpec(page, {
        data: [area, zones],
        map: {
            layerRefs: [{ dataRef: 'zones' }],
            basemap: { source: { urlTemplate: 'https://tiles.example.test/{z}/{x}/{y}.png', attribution: 'Example tiles' } },
        },
    });
    expect((await mapLayers(page)).map((layer) => [layer.id, layer.type])).toContainEqual(['Basemap', 'tiles']);
    await expect.poll(() => asked.includes('tiles.example.test')).toBe(true);

    await expect(runSpec(page, {
        data: [area, zones],
        map: { layerRefs: [{ dataRef: 'zones' }], basemap: { source: 'cartoLight' as 'openStreetMap' } },
    })).rejects.toThrow('Map 0: "cartoLight" is not a basemap preset (esriWorldImagery, openStreetMap, osmLight, osmDark).');
    await expect(runSpec(page, {
        data: [area, zones],
        map: { layerRefs: [{ dataRef: 'zones' }], basemap: { source: 'openStreetMap', title: 'zones' } },
    })).rejects.toThrow('Map 0: the basemap\'s title "zones" is also a layer\'s.');
});

/**
 * The share of the pixels of the map on #map0, or on #canvasId, drawn in `[r, g, b]`, give or take 8 in each channel, read
 * in the animation frame that draws the map (window.readMap).
 */
async function shareIn(page: Page, [r, g, b]: readonly number[], canvasId = 'map0'): Promise<number> {
    const dataUrl = await page.evaluate((id) => window.readMap(id), canvasId);
    const png = PNG.sync.read(Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'));
    let count = 0;
    for (let i = 0; i < png.data.length; i += 4) {
        if (Math.abs(png.data[i] - r) <= 8 && Math.abs(png.data[i + 1] - g) <= 8 && Math.abs(png.data[i + 2] - b) <= 8) count++;
    }
    return count / (png.width * png.height);
}

test('draws a basemap in the CRS of its workspace, Web Mercator or a UTM zone, its tiles where its layers are', async ({ page }) => {
    // Every tile is one opaque color that neither the map's background nor its layer has, from a route, not the network.
    // Each run's tiles have a path of their own, so a tile the run before asked for late is not counted. autk-map fetches
    // tiles in CORS mode.
    const magenta = [255, 0, 255];
    const tile = tileOf(magenta);
    const asked = new Map<string, number[][]>();
    await page.route('https://tiles.example.test/**', (route) => {
        const [run, ...zxy] = new URL(route.request().url()).pathname.slice(1).replace(/\.png$/, '').split('/');
        asked.set(run, [...(asked.get(run) ?? []), zxy.map(Number)]);
        return route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: tile });
    });

    for (const [crs, run] of [['EPSG:3857', 'web'], ['EPSG:32618', 'utm']]) {
        await runSpec(page, {
            workspaces: [{ coordinateFormat: crs, precisionGrid: 0.01 }],
            data: [area, zones],
            map: {
                layerRefs: [{ dataRef: 'zones' }],
                basemap: { source: { urlTemplate: `https://tiles.example.test/${run}/{z}/{x}/{y}.png`, attribution: 'Example tiles' } },
            },
        });
        // autk-map draws the map, and its tile layer, in the workspace's CRS.
        expect(await page.evaluate(() => window.grammar.maps[0].workspaceCrs)).toBe(crs);
        // Every tile in view is drawn from its own image, none from a coarser tile's while it loads: none is missing.
        await expect.poll(() => page.evaluate(() => {
            const stats = window.grammar.maps[0].getTileStats('Basemap');
            return stats && stats.selectedTiles > 0 ? stats.selectedTiles - stats.readyTiles : null;
        }), `${crs}: the tiles in view not loaded yet`).toBe(0);
        // The tiles of the finest zoom asked for are those the camera looks at, around the middle of the zones: the tile
        // that holds that middle is one of them. Tiles placed in another CRS would lie tens of kilometers away.
        const tiles = asked.get(run) ?? [];
        const finest = Math.max(...tiles.map(([z]) => z));
        expect(tiles, `${crs}: the tiles asked for`).toContainEqual(tileAt(-73.9825, 40.7515, finest));
        // The tiles cover the map but for the zones drawn over them.
        await expect.poll(() => shareIn(page, magenta), `${crs}: the share of the map in the tiles' color`).toBeGreaterThan(0.5);
    }
});

test('building analysis follows the latest pick, initial picks and clearing', async ({ page }) => {
    const city: DataSourceSpec = {
        type: 'geojson', outputTableName: 'city', layerType: 'buildings',
        geojsonObject: { type: 'FeatureCollection', features: [0, 1, 2].map(i => {
            const x = -73.99 + i * 0.0004;
            return { type: 'Feature' as const, properties: { height: 12 },
                geometry: { type: 'Polygon' as const, coordinates: [[[x, 40.75], [x + 0.0002, 40.75],
                    [x + 0.0002, 40.7502], [x, 40.7502], [x, 40.75]]] } };
        }) },
    };
    const buildingAnalysis = { type: 'visibility' as const, buildings: 'Blocks' };
    await runSpec(page, { data: [city], map: {
        layerRefs: [{ dataRef: 'city', title: 'Blocks', isPick: true, pickedComps: [0] }], buildingAnalysis,
    } });
    const selected = () => page.evaluate(() => {
        const value = window.grammar.getBuildingAnalysis();
        if (value?.type === 'error') throw Error(value.message);
        if (value?.type === 'summary') throw Error('Expected a GPU analysis');
        return value?.picked;
    });
    await expect.poll(selected).toBe(0);
    await page.evaluate(() => {
        window.grammar.highlightOnMap('city', [0]);
        window.grammar.highlightOnMap('city', [1]);
    });
    await expect.poll(selected).toBe(1);
    await page.evaluate(() => {
        window.grammar.highlightOnMap('city', [2]);
        window.grammar.clearHighlightOnMap('city');
    });
    expect(await selected()).toBeUndefined();
    const center = await page.evaluate(() => window.grammar.maps[0].lonLatToScreen(-73.9895, 40.7501));
    if (!center) throw new Error('Missing center of the middle building');
    const position = { x: center[0], y: center[1] };
    await page.locator('#map0').dblclick({ position });
    await expect.poll(selected).toBe(1);
    await page.locator('#map0').dblclick({ position });
    await expect.poll(selected).toBeUndefined();
    await expect(runSpec(page, { data: [city], map: {
        layerRefs: [{ dataRef: 'city', title: 'Blocks' }], buildingAnalysis,
    } })).rejects.toThrow('pickable buildings layer');
});

test('named regions include boundary points and limit only the displayed flow pairs', async ({ page }) => {
    const map: MapSpec = {
        layerRefs: [{ dataRef: 'area' }],
        regions: [{ name: 'area', color: '#126a82', ring: [
            [-74, 40.74], [-73.98, 40.74], [-73.98, 40.76], [-74, 40.76], [-74, 40.74],
        ] }],
        flowData: { dataRef: 'trips', origin: ['x', 'y'], destination: ['u', 'v'], limit: 1 },
    };
    const data: DataSourceSpec[] = [area, { type: 'csv', outputTableName: 'trips', csvObject: [
        ['x', 'y', 'u', 'v'], [-74, 40.75, -73.97, 40.75], [-73.97, 40.75, -73.99, 40.75],
        [-73.97, 40.75, -73.97, 40.75],
    ] }];
    await runSpec(page, { data, map });
    expect(await page.evaluate(() => window.grammar.getFlowRows())).toEqual([0, 1]);
    for (const id of ['flow-origins', 'flow-destinations'])
        expect(await page.evaluate(key => window.drawnCount('map0', key), id)).toBe(1);
    await page.evaluate(() => {
        const selection = window.grammar.maps[0].namedSelections[0];
        const place = selection.places[0];
        if (place.kind === 'region') selection.moveRegion(place.ring, [1, 0]);
    });
    expect(await page.evaluate(() => window.grammar.getFlowRows())).toEqual([]);
    expect((await mapLayers(page)).some(layer => layer.id.startsWith('flow-'))).toBe(false);
    await expect(runSpec(page, { data, map: { ...map, flows: [{
        name: 'bad', from: 'area', to: 'missing', a: [-74, 40.75], b: [-73.97, 40.75], color: '#6d28d9',
    }] } })).rejects.toThrow('Unknown region');
});

test('loads imagery and streaming terrain without a data table', async ({ page }) => {
    for (const [url, body] of [
        ['https://tiles.example.test/**', tileOf([255, 0, 255])],
        ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/**', tileOf([128, 100, 0])],
    ] as const)
        await page.route(url, route => route.fulfill({ contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body }));
    const basemap = { source: { urlTemplate: 'https://tiles.example.test/{z}/{x}/{y}.png', attribution: 'Example tiles' } };
    const camera = { center: [-43.1, -22.9] as [number, number], zoom: 13 };
    const terrain = { tileSource: 'awsTerrarium' as const };
    await expect(runSpec(page, { map: { layerRefs: [], terrain } })).rejects.toThrow('camera center and zoom');
    for (const surface of [{ basemap }, { basemap, terrain }]) {
        await runSpec(page, { map: { layerRefs: [], camera, ...surface } });
        await expect.poll(() => page.evaluate(() => window.grammar.maps[0].getTileStats('Basemap')?.readyTiles ?? 0)).toBeGreaterThan(0);
        if ('terrain' in surface)
            await expect.poll(() => page.evaluate(() => window.grammar.maps[0].getTerrainTileStats()?.complete)).toBe(true);
    }
});

test('measures the camera from the ground of terrain tiles as they load, and plays a tour again from that ground', async ({ page }) => {
    // Terrarium tiles give red * 256 + green + blue / 256 - 32768 meters: [136, 192, 0] is 2240 m, about Mexico City's.
    // The route holds the tiles until `gate` settles, so a tour can start before they load.
    let gate = Promise.resolve();
    await page.route('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/**', async (route) => {
        await gate;
        // A tile the map of a run let go asked for is no longer wanted.
        await route.fulfill({ contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: tileOf([136, 192, 0]) }).catch(() => {});
    });
    const center: [number, number] = [-99.13, 19.43];
    const spec = (camera: CameraSpec): UrbanSpec => ({ map: { layerRefs: [], camera, terrain: { tileSource: 'awsTerrarium' } } });
    const lookedAt = () => page.evaluate(() => window.cameraView('map0').lookAt[2]);
    const distanceOf = (view: CameraView) => Math.hypot(...view.eye.map((value, i) => value - view.lookAt[i]));
    for (const camera of [{ center, zoom: 16 }, { center, zoom: 15, pitch: 60 }]) {
        await runSpec(page, spec(camera));
        // Once the tiles under the point the camera looks at load, it looks at their ground, and the eye stands the zoom's
        // distance from it, above the ground. The camera looked at z = 0, and so the eye stood about 1.7 km high, under
        // the ground the tiles raise.
        await expect.poll(lookedAt, JSON.stringify(camera)).toBeCloseTo(2240, 1);
        const view = await page.evaluate(() => window.cameraView('map0'));
        const distance = await mercatorDistance(page, camera.zoom);
        const pitch = (camera.pitch ?? 0) * Math.PI / 180;
        expect(distanceOf(view) / distance, JSON.stringify(camera)).toBeCloseTo(1, 4);
        expect(view.eye[2] - view.lookAt[2], JSON.stringify(camera)).toBeCloseTo(distance * Math.cos(pitch), 1);
        expect(view.eye[2], JSON.stringify(camera)).toBeGreaterThan(2240 + 800);
    }

    // A tour that starts before the tiles load turns the view around z = 0, so its zoom took the eye under the ground. Once
    // the tiles a second later give the ground, the tour plays again from its start, raised to that ground: the same
    // tour, whose done settles once that play ends, 7 seconds in rather than 6.
    let open = () => {};
    gate = new Promise<void>((resolve) => { open = resolve; });
    await runSpec(page, spec({ center, zoom: 15, motion: [{ type: 'zoom', amount: 1, seconds: 6 }] }));
    const started = await page.evaluate(() => {
        window.tour = window.grammar.tours[0];
        return performance.now();
    });
    await page.waitForTimeout(1000);
    open();
    const ended = await page.evaluate(async (since) => {
        const tour = window.grammar.tours[0];
        await tour?.done;
        return { same: tour !== undefined && tour === window.tour, elapsed: performance.now() - since };
    }, started);
    expect(ended.same, 'grammar.tours holds the tour the run played').toBe(true);
    expect(ended.elapsed, 'the tour played again once the tiles loaded').toBeGreaterThan(6500);
    const view = await page.evaluate(() => window.cameraView('map0'));
    expect(view.lookAt[2]).toBeCloseTo(2240, 1);
    expect(distanceOf(view) / await mercatorDistance(page, 16)).toBeCloseTo(1, 4);
});

test('refuses a basemap without an origin, and drapes one over a terrain without a layer', async ({ page }) => {
    // The tiles come from a route, not the network. autk-map fetches tiles in CORS mode.
    const tile = tileOf([255, 0, 255]);
    await page.route('https://tiles.example.test/**', (route) =>
        route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: tile }));
    const basemap = { source: { urlTemplate: 'https://tiles.example.test/{z}/{x}/{y}.png', attribution: 'Example tiles' } };

    // autk-map places the tiles from the map's origin, which a map that draws no layer and no terrain does not have: it
    // logged that it loads no tiles, and the run drew the map without them.
    await expect(runSpec(page, { data: [area], map: { layerRefs: [], basemap } }))
        .rejects.toThrow('Map 0: a basemap needs a layer, raster terrain or a camera center and zoom.');

    // A terrain sets the origin of a map without a layer, and the tiles are draped over it.
    const dem: DataSourceSpec = {
        type: 'geotiff', outputTableName: 'dem', geotiffFileUrl: geotiffUrl(9, 9, [-73.99, 40.75, -73.97, 40.765], (column, row) => 10 + column + row),
    };
    await runSpec(page, { data: [dem], map: { layerRefs: [], terrain: { dataRef: 'dem' }, basemap } });
    expect((await mapLayers(page)).map((layer) => [layer.id, layer.type])).toEqual([['Basemap', 'tiles']]);
    expect(await page.evaluate(() => window.terrain('map0'))).not.toBeNull();
    await expect.poll(() => page.evaluate(() => window.grammar.maps[0].getTileStats('Basemap')?.readyTiles ?? 0), 'tiles loaded over the terrain')
        .toBeGreaterThan(0);
});

test('refuses a basemap autk-map does not load, from a source whose urlTemplate has no {y}', async ({ page }) => {
    // autk-map refuses the source and asks for no tile; were one asked for, a route would answer it, not the network.
    await page.route('https://tiles.example.test/**', (route) => route.fulfill({ status: 404 }));
    // autk-map 5 throws why it loads no tiles, which the run's refusal names; 4.1.1 logged it on the console.
    await expect(runSpec(page, {
        data: [area, zones],
        map: {
            layerRefs: [{ dataRef: 'zones' }],
            basemap: { source: { urlTemplate: 'https://tiles.example.test/{z}/{x}.png', attribution: 'Example tiles' } },
        },
    })).rejects.toThrow('Map 0: autk-map did not load the basemap "Basemap": Tile source urlTemplate must contain {y} or {reverseY}.');
});

test("refuses a basemap on a map whose workspace is in a CRS autk-core does not know, New York's State Plane", async ({ page }) => {
    // Refused before the map is made, so no tile is asked for; were one asked for, a route would answer it, not the
    // network. autk-db stores the tables in EPSG:2263, which its PROJ knows, and autk-core's proj4 does not: autk-map
    // could not draw the tiles in it.
    await page.route('https://tiles.example.test/**', (route) => route.fulfill({ status: 404 }));
    await expect(runSpec(page, {
        workspaces: [{ coordinateFormat: 'EPSG:2263', precisionGrid: 0.01 }],
        data: [area, zones],
        map: {
            layerRefs: [{ dataRef: 'zones' }],
            basemap: { source: { urlTemplate: 'https://tiles.example.test/{z}/{x}/{y}.png', attribution: 'Example tiles' } },
        },
    })).rejects.toThrow("Map 0: autk-core does not know EPSG:2263, the CRS of the map's workspace, so autk-map cannot place the basemap's tiles in it: set the workspace's coordinateFormat to a CRS autk-map knows, such as EPSG:3395, autk-db's default, EPSG:3857, or a WGS 84 UTM zone, EPSG:326xx or EPSG:327xx.");
});

/** A map that draws nothing but a basemap of `exampleTiles`, with the keys `basemap` and `map` add. */
const tileMap = (basemap: Partial<BasemapSpec>, map: Partial<MapSpec> = {}): MapSpec =>
    ({ layerRefs: [], camera: { center: [-43.1, -22.9], zoom: 13 }, ...map, basemap: { source: exampleTiles, ...basemap } });

/** What the last run left on the page of its maps: the maps the grammar knows, and autk-map's controls. */
const mapsLeft = (page: Page) => page.evaluate(() => ({
    maps: window.grammar.maps.length,
    controls: document.querySelectorAll('#stage .autk-map-branding, #stage [id^="autkMapUi-"], #stage [id^="autkMapSubMenu-"], #stage [id^="autkMapLegend-"]').length,
}));

test('refuses isPick on the basemap of a map with terrain, before the map is made', async ({ page }) => {
    // autk-map selects no tiles on terrain. No map asks for a tile or a height; were one asked for, a route would answer
    // it, not the network.
    const asked: string[] = [];
    for (const url of ['https://tiles.example.test/**', 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/**'])
        await page.route(url, (route) => {
            asked.push(route.request().url());
            return route.fulfill({ status: 404 });
        });
    for (const terrain of [{ tileSource: 'awsTerrarium' as const }, { dataRef: 'dem' }]) {
        await expect(runSpec(page, { map: tileMap({ isPick: true }, { terrain }) }), JSON.stringify(terrain))
            .rejects.toThrow('Map 0: Tiles cannot be selected on a map with terrain. Take out terrain, or isPick from the basemap.');
        expect(await mapsLeft(page), JSON.stringify(terrain)).toEqual({ maps: 0, controls: 0 });
    }
    expect(asked).toEqual([]);
});

test('selects the tiles of a basemap with isPick when the installed autk-map can, and refuses it, leaving no map, when it cannot', async ({ page }) => {
    await serveTiles(page);
    // A basemap without isPick draws with any autk-map, and does not pick.
    await runSpec(page, { map: tileMap({ pickZoom: 16 }) });
    expect((await layerById(page)).Basemap.isPick).toBe(false);
    // What the installed autk-map can do is read from what it does: 5.0.0 leaves Click off on tiles told to take it.
    const canSelect = await page.evaluate(() => {
        const [map] = window.grammar.maps;
        map.updateRenderInfo('Basemap', { isClick: true });
        return map.activeClickLayer?.layerInfo.id === 'Basemap';
    });
    console.log(`The installed autk-map ${canSelect ? 'can' : 'cannot'} select tiles.`);

    if (!canSelect) {
        await expect(runSpec(page, { map: tileMap({ isPick: true, pickZoom: 16 }) }))
            .rejects.toThrow('Map 0: the installed autk-map cannot select tiles. Take isPick out of the basemap, or install an Autark release that can.');
        expect(await mapsLeft(page)).toEqual({ maps: 0, controls: 0 });
        return;
    }
    await runListening(page, { map: tileMap({ isPick: true, pickZoom: 16 }) });
    expect((await layerById(page)).Basemap.isPick).toBe(true);
    await expect.poll(() => page.evaluate(() => window.grammar.maps[0].getTileStats('Basemap')?.readyTiles ?? 0)).toBeGreaterThan(0);
    const { layerId, selection } = await pickMiddle(page);
    expect(layerId).toBe('Basemap');
    expect(selection.length).toBeGreaterThan(0);
});

test('draws a lens when the installed autk-map has one, and refuses it, leaving no map, when it has none', async ({ page }) => {
    const spec: UrbanSpec = { data: [zones], map: { lens: { dataRef: 'zones' }, layerRefs: [{ dataRef: 'zones', isLens: true }] } };
    // A map without one draws with any autk-map, whose maps say whether they have a lens.
    await runSpec(page, { data: [zones], map: { layerRefs: [{ dataRef: 'zones' }] } });
    const hasLens = await page.evaluate(() => 'setLens' in window.grammar.maps[0]);
    console.log(`The installed autk-map has ${hasLens ? 'a' : 'no'} lens.`);

    if (!hasLens) {
        await expect(runSpec(page, spec)).rejects.toThrow('Map 0: the installed autk-map has no lens. Take lens out of the map, or install an Autark release that has one.');
        expect(await mapsLeft(page)).toEqual({ maps: 0, controls: 0 });
        return;
    }
    await runSpec(page, spec);
    expect(await page.evaluate(() => (window.grammar.maps[0] as unknown as { lens: number[] | null }).lens)).toHaveLength(4);
});

test("reports a basemap's picks by its title, with the tiles' numbers as autk-map gives them, a million of them too", async ({ page }) => {
    // The test sends the event autk-map sends, so it runs with any autk-map.
    await serveTiles(page);
    await runSpec(page, { map: tileMap({ title: 'Photo' }, { id: 'photo' }) });
    expect(await page.evaluate(() => {
        // As many tiles as a selection holds, up to the last of zoom 26, the finest.
        const numbers = Array.from({ length: 2 ** 20 }, (_, i) => 4 ** 26 - 2 ** 20 + i);
        const reported: unknown[] = [];
        window.grammar.interactions.on('map:picking', ({ selection, ...event }) => {
            reported.push({ ...event, unchanged: selection.length === numbers.length && selection.every((number, i) => number === numbers[i]) });
        });
        window.grammar.maps[0].events.emit('click' as never, { selection: numbers, layerId: 'Photo' } as never);
        return reported;
    })).toEqual([{ mapId: 'photo', layerId: 'Photo', unchanged: true }]);
});

test('links plots to a map by id: two plots of one table, a named layer, and a pick back', async ({ page }) => {
    await runSpec(page, {
        data: [area, zones],
        map: { id: 'zmap', layerRefs: [{ dataRef: 'zones', title: 'Zones' }] },
        plot: [
            { id: 'first', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], events: ['click'] },
            { id: 'second', dataRef: 'zones', mark: 'scatter', axis: ['v', 'id'], events: ['click'] },
        ],
        links: [{ source: 'first', target: 'zmap' }, { source: 'second', target: 'zmap', layer: 'Zones' }],
    });
    const highlighted = async () => (await layerById(page)).Zones?.highlightedIds;

    // Both plots are known, though they draw one table.
    expect(await page.evaluate(() => [...(window.grammar as any)._plotRegistry.keys()])).toEqual(['first', 'second']);

    // A selection in either plot highlights the layer; the plot's table names the layer when the link does not.
    await page.evaluate(() => (window.grammar as any)._plotRegistry.get('first').events.emit('click', { selection: [1, 2] }));
    expect(await highlighted()).toEqual([1, 2]);
    await page.evaluate(() => (window.grammar as any)._plotRegistry.get('second').events.emit('click', { selection: [3] }));
    expect(await highlighted()).toEqual([3]);

    // A pick on the layer selects the features in both linked plots.
    await page.evaluate(() => window.grammar.maps[0].events.emit('click' as never, { selection: [2], layerId: 'Zones' } as never));
    expect(await page.evaluate(() => [...(window.grammar as any)._plotRegistry.get('first').selection])).toEqual([2]);
    expect(await page.evaluate(() => [...(window.grammar as any)._plotRegistry.get('second').selection])).toEqual([2]);
});

test('names the picked layer in map:picking by its id, with two layers on one map', async ({ page }) => {
    await runSpec(page, {
        data: [area, blocks, zones],
        map: { layerRefs: [{ dataRef: 'blocks', isPick: true }, { dataRef: 'zones', title: 'Zones', isPick: true }] },
    });
    // autk-map reports a pick with the id of the layer picked: a feature of the titled layer, then one of the other.
    const reported = await page.evaluate(() => {
        const events: unknown[] = [];
        window.grammar.interactions.on('map:picking', (event) => { events.push(event); });
        const map = window.grammar.maps[0];
        map.events.emit('click' as never, { selection: [2], layerId: 'Zones' } as never);
        map.events.emit('click' as never, { selection: [1], layerId: 'blocks' } as never);
        return events;
    });
    expect(reported).toEqual([{ mapId: 0, layerId: 'Zones', selection: [2] }, { mapId: 0, layerId: 'blocks', selection: [1] }]);
});

test('forwards the picks of both maps of multi-map, each naming its map by its id, else its index', async ({ page }) => {
    // Both maps draw one table. The grammar kept one map per table, the last, and forwarded the picks of that map only.
    const picks = () => page.evaluate(() => {
        const events: unknown[] = [];
        window.grammar.interactions.on('map:picking', (event) => { events.push(event); });
        window.grammar.maps.forEach((map, index) =>
            map.events.emit('click' as never, { selection: [index + 2], layerId: 'neighborhoods' } as never));
        return events;
    });
    await run(page, 'multi-map');
    expect(await page.evaluate(() => window.grammar.maps.length)).toBe(2);
    expect(await picks()).toEqual([
        { mapId: 0, layerId: 'neighborhoods', selection: [2] },
        { mapId: 1, layerId: 'neighborhoods', selection: [3] },
    ]);

    // A map with an id is named by it.
    const spec = await exampleSpec(page, 'multi-map');
    const [first, second] = spec.map as MapSpec[];
    await runSpec(page, { ...spec, map: [{ ...first, id: 'areas' }, second] });
    expect(await picks()).toEqual([
        { mapId: 'areas', layerId: 'neighborhoods', selection: [2] },
        { mapId: 1, layerId: 'neighborhoods', selection: [3] },
    ]);
});

test('map parameters apply without a toolbar and reject missing or duplicate targets', async ({ page }) => {
    const spec: UrbanSpec = {
        data: [area, zones],
        map: { layerRefs: [{ dataRef: 'zones', title: 'Districts', opacity: 1 }], params: [
            { name: 'Fill', target: 'opacity', value: 0.375, layer: 'Districts' },
            { name: 'Style', target: 'style', value: 'dark' },
        ] },
    };
    await runSpec(page, spec);
    expect(await page.evaluate(() => {
        const map = window.grammar.maps[0];
        return [map.style.currentStyle, map.layerManager.searchByLayerId('Districts')?.layerRenderInfo.opacity];
    })).toEqual(['dark', 0.375]);
    const map = spec.map as MapSpec;
    expect(await refusal(page, { ...spec, map: { ...map, params: [
        { name: 'Fill', target: 'opacity', value: 1, layer: 'zones' },
    ] } })).toContain('Unknown layer');
    expect(await refusal(page, { ...spec, map: { ...map, params: [
        ...map.params!, { name: 'More', target: 'opacity', value: 1, layer: 'Districts' },
    ] } })).toContain('Duplicate map parameter target');
});

test('plot filters intersect, preserve row ids and clear independently of hidden map rows', async ({ page }) => {
    await runSpec(page, {
        data: [area, zones],
        map: { id: 'm', layerRefs: [{ dataRef: 'zones', skippedComps: [0] }] },
        plot: ['a', 'b', 'c'].map(id => ({
            id, dataRef: 'zones', mark: 'scatter' as const, axis: ['id', 'v'], events: ['click' as const, 'hover' as const],
        })),
        links: [
            { source: 'a', target: 'c', action: 'filter' }, { source: 'b', target: 'c', action: 'filter' },
            { source: 'a', target: 'm', action: 'filter' }, { source: 'b', target: 'm', action: 'filter' },
            { source: 'c', target: 'm' }, { source: 'c', target: 'b' },
        ],
    }, 'each');
    const result = await page.evaluate(() => {
        const g = window.grammar;
        const plots = (g as any)._plotRegistry;
        const count = () => document.querySelectorAll('#plot2 circle.autkMark').length;
        const skipped = () => [...(g.maps[0].layerManager.searchByLayerId('zones') as any).skippedIds].sort();
        const n = count();
        const events: number[][] = [];
        g.interactions.on('plot:selection', ({ selection }) => events.push(selection));
        g.setPlotSelection('a', [0, 1, 3]);
        g.setPlotSelection('b', [1, 2, 3]);
        const overlap = count();
        const hidden = skipped();
        plots.get('a').events.emit('hover', { selection: [2] });
        plots.get('c').events.emit('click', { selection: [1] });
        const selected = [...plots.get('b').selection];
        const lit = [...(g.maps[0].layerManager.searchByLayerId('zones') as any).highlightedIds];
        g.setHidden('zones', [3]);
        const changed = skipped();
        g.setPlotSelection('b', [2]);
        const empty = count();
        g.clearHighlightOnPlot('b');
        const one = count();
        g.clearHighlightOnPlot('a');
        return { n, overlap, hidden, events, selected, lit, changed, empty, one, all: count(), restored: skipped() };
    });
    expect(result).toEqual({
        n: 4, overlap: 2, hidden: [0, 2], events: [[3]], selected: [3], lit: [3],
        changed: [0, 2, 3], empty: 0, one: 3, all: 4, restored: [3],
    });
});

test('two plots highlight each other without a map or feedback', async ({ page }) => {
    await runSpec(page, {
        data: [area, zones],
        plot: [
            { id: 'a', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], events: ['click', 'hover'], selection: [1] },
            { id: 'b', dataRef: 'zones', mark: 'scatter', axis: ['v', 'id'], events: ['click', 'hover'] },
        ],
        links: [{ source: 'a', target: 'b' }, { source: 'b', target: 'a' }],
    }, 'each');
    const result = await page.evaluate(() => {
        const g = window.grammar;
        const plots = (g as any)._plotRegistry;
        const a = plots.get('a'), b = plots.get('b');
        const first = [...b.selection];
        const events: string[] = [];
        g.interactions.on('plot:selection', ({ plotId }) => events.push(plotId));
        b.events.emit('click', { selection: [2] });
        a.events.emit('hover', { selection: [3] });
        const hover = [...b._plot._hoverFeatureIds];
        a.events.emit('hover', { selection: [] });
        const clicked = [...a.selection];
        g.destroy();
        b.events.emit('click', { selection: [4] });
        return { first, events, hover, cleared: [...b._plot._hoverFeatureIds], clicked, after: [...a.selection] };
    });
    expect(result).toEqual({ first: [1], events: ['b'], hover: [3], cleared: [], clicked: [2], after: [2] });
});

test('linked hover follows only pointer events on the linked layer and preserves selection', async ({ page }) => {
    await runSpec(page, {
        data: [area, blocks, zones],
        map: { id: 'm', layerRefs: [{ dataRef: 'blocks' }, { dataRef: 'zones', title: 'Zones' }] },
        plot: { id: 'p', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], events: ['click', 'hover'] },
        links: [{ source: 'p', target: 'm', layer: 'Zones' }],
    });
    const result = await page.evaluate(() => {
        const map = window.grammar.maps[0];
        const plot = (window.grammar as any)._plotRegistry.get('p');
        plot.setSelection([3]);
        const changes: number[][] = [];
        plot.setHover = (ids: number[]) => changes.push(ids);
        const hover = (layerId: string, selection: number[]) =>
            map.events.emit('hover' as never, { layerId, selection, source: 'pointer' } as never);
        hover('blocks', [1]);
        hover('Zones', [2]);
        hover('Zones', []);
        plot.events.emit('hover', { selection: [1] });
        return { changes, selection: [...plot.selection] };
    });
    expect(result).toEqual({ changes: [[2], []], selection: [3] });
});

test('selects in a linked plot only what is picked on its own layer', async ({ page }) => {
    await runSpec(page, {
        data: [area, blocks, zones],
        map: { id: 'm', layerRefs: [{ dataRef: 'blocks', isPick: true }, { dataRef: 'zones', title: 'Zones' }] },
        plot: { id: 'p', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], events: ['click'] },
        links: [{ source: 'p', target: 'm', layer: 'Zones' }],
    });
    const selection = () => page.evaluate(() => [...(window.grammar as any)._plotRegistry.get('p').selection]);
    const pick = (layerId: string, ids: number[]) => page.evaluate(([layer, selected]) =>
        window.grammar.maps[0].events.emit('click' as never, { selection: selected, layerId: layer } as never), [layerId, ids] as const);
    await pick('Zones', [3]);
    expect(await selection()).toEqual([3]);
    // A pick on the other layer of the map leaves the plot as it was.
    await pick('blocks', [1]);
    expect(await selection()).toEqual([3]);
});

test('draws each plot in its own target when the plot targets are a list', async ({ page }) => {
    const plots: PlotSpec[] = [
        { id: 'first', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'] },
        { id: 'second', dataRef: 'zones', mark: 'scatter', axis: ['v', 'id'] },
    ];
    const svgsIn = (id: string) => page.evaluate((target) => document.querySelectorAll(`#${target} svg`).length, id);

    // A list gives plot i the target i. (With one target, a later plot replaces the earlier one.)
    await runSpec(page, { data: [area, zones], plot: plots }, 'each');
    expect(await svgsIn('plot0')).toBe(1);
    expect(await svgsIn('plot1')).toBe(1);
});

test("draws a plot of width 'auto' at its element's width and again at each new width, keeping a brush drawn on it", async ({ page }) => {
    // The plot's element is 520 pixels wide, where autk-plot draws a plot without a width 800 pixels wide.
    await page.addStyleTag({ content: '#plot0 { width: 520px; }' });
    const zonesPlot = (width: number | 'auto'): PlotSpec =>
        ({ id: 'p', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], events: ['brush'], width, height: 300 });
    const svgWidth = () => page.evaluate(() => document.querySelector('#plot0 svg.autk-plot')?.getAttribute('width'));
    const resize = (width: number) => page.evaluate((w) => { document.getElementById('plot0')!.style.width = `${w}px`; }, width);
    await runSpec(page, { data: [area, zones], plot: zonesPlot('auto') }, 'each');
    expect(await svgWidth()).toBe('520');

    // A brush drawn with the mouse over the middle of the drawing area selects the zones there.
    const overlay = (await page.locator('#plot0 .autkBrush .overlay').boundingBox())!;
    await page.mouse.move(overlay.x + overlay.width * 0.2, overlay.y + overlay.height * 0.02);
    await page.mouse.down();
    await page.mouse.move(overlay.x + overlay.width * 0.8, overlay.y + overlay.height * 0.98, { steps: 8 });
    await page.mouse.up();
    /** The brush's rectangle: whether it shows, and its left edge and width as parts of the drawing area's width. */
    const brush = () => page.evaluate(() => {
        const area = Number(document.querySelector('#plot0 .autkBrush .overlay')!.getAttribute('width'));
        const rect = document.querySelector<SVGRectElement>('#plot0 .autkBrush .selection')!;
        return { area, shown: rect.style.display !== 'none', left: Number(rect.getAttribute('x')) / area, width: Number(rect.getAttribute('width')) / area };
    });
    const selection = () => page.evaluate(() => [...(window.grammar as any)._plotRegistry.get('p').selection].sort());
    const brushed = await brush();
    const selected = await selection();
    expect(brushed.shown).toBe(true);
    expect(selected.length).toBeGreaterThan(0);

    // The element grows to 720 pixels: the plot is drawn again at that width, and the brush covers the same part of
    // the drawing area, so the same zones stay selected. No plot:selection event reports it, since none changed.
    await page.evaluate(() => {
        (window as any).selectionEvents = 0;
        window.grammar.interactions.on('plot:selection', () => { (window as any).selectionEvents += 1; });
    });
    await resize(720);
    await page.waitForFunction(() => document.querySelector('#plot0 svg.autk-plot')?.getAttribute('width') === '720');
    const widened = await brush();
    expect(widened.area).toBeGreaterThan(brushed.area);
    expect(widened.shown).toBe(true);
    expect(widened.left).toBeCloseTo(brushed.left, 3);
    expect(widened.width).toBeCloseTo(brushed.width, 3);
    expect(await selection()).toEqual(selected);
    expect(await page.evaluate(() => (window as any).selectionEvents)).toBe(0);

    // The element narrows to 400 pixels: the plot is drawn again at that width, narrower than it first was, and the
    // brush and the selection stay as they were.
    await resize(400);
    await page.waitForFunction(() => document.querySelector('#plot0 svg.autk-plot')?.getAttribute('width') === '400');
    const narrowed = await brush();
    expect(narrowed.area).toBeLessThan(brushed.area);
    expect(narrowed.shown).toBe(true);
    expect(narrowed.left).toBeCloseTo(brushed.left, 3);
    expect(narrowed.width).toBeCloseTo(brushed.width, 3);
    expect(await selection()).toEqual(selected);
    expect(await page.evaluate(() => (window as any).selectionEvents)).toBe(0);

    // A plot of a width in pixels keeps it, whatever the width of its element.
    await runSpec(page, { data: [area, zones], plot: zonesPlot(400) }, 'each');
    expect(await svgWidth()).toBe('400');
    await resize(640);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await svgWidth()).toBe('400');
});

test("clears, rather than misplaces, the brush of a plot of width 'auto' whose events list two kinds of brush, at a new width", async ({ page }) => {
    // autk-plot draws the brush of the last kind events lists, here a brushX, and scaled a brush back to a new width as a
    // brush, else a brushX: the brushX came back with no position, its rectangle shown at x="NaN".
    await page.addStyleTag({ content: '#plot0 { width: 520px; }' });
    await runSpec(page, {
        data: [area, zones],
        plot: { id: 'p', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], events: ['brush', 'brushX'], width: 'auto', height: 300 },
    }, 'each');
    const overlay = (await page.locator('#plot0 .autkBrush .overlay').boundingBox())!;
    await page.mouse.move(overlay.x + overlay.width * 0.2, overlay.y + overlay.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(overlay.x + overlay.width * 0.8, overlay.y + overlay.height * 0.5, { steps: 8 });
    await page.mouse.up();
    /** Whether the brush's rectangle shows, and where it starts. */
    const brush = () => page.evaluate(() => {
        const rect = document.querySelector<SVGRectElement>('#plot0 .autkBrush .selection')!;
        return { shown: rect.style.display !== 'none', x: rect.getAttribute('x') };
    });
    const selection = () => page.evaluate(() => [...(window.grammar as any)._plotRegistry.get('p').selection].sort());
    expect((await brush()).shown).toBe(true);
    const selected = await selection();
    expect(selected.length).toBeGreaterThan(0);

    // The element grows to 720 pixels: the plot is drawn again with no brush, and its rows stay selected.
    await page.evaluate(() => { document.getElementById('plot0')!.style.width = '720px'; });
    await page.waitForFunction(() => document.querySelector('#plot0 svg.autk-plot')?.getAttribute('width') === '720');
    expect((await brush()).shown).toBe(false);
    expect(await selection()).toEqual(selected);
});

test("draws a table of width 'auto' once, filling its element at each width, its rows where they were scrolled to", async ({ page }) => {
    // A table fills its element at any width. autk-plot drew a table of width 'auto' again at each new width of its
    // element, which rebuilt its rows scrolled back to the first.
    await page.addStyleTag({ content: '#plot0 { width: 520px; height: 160px; }' });
    await runSpec(page, { data: [area, spots], plot: { id: 't', dataRef: 'spots', mark: 'table', axis: ['id'], width: 'auto' } }, 'each');
    /** The box the table's rows scroll in: whether it is the one first drawn, how far it is scrolled, and its width. */
    const rows = () => page.evaluate(() => {
        const box = document.querySelector<HTMLElement>('#plot0 .autk-table-container')!;
        return { first: box.dataset.first === 'yes', top: box.scrollTop, width: Math.round(box.getBoundingClientRect().width) };
    });
    await page.evaluate(() => {
        const box = document.querySelector<HTMLElement>('#plot0 .autk-table-container')!;
        box.dataset.first = 'yes';
        box.scrollTop = 40;
    });
    const scrolled = await rows();
    expect(scrolled).toMatchObject({ first: true, top: 40 });

    // The element widens to 720 pixels: the table fills it, and its rows stay where they were scrolled to.
    await page.evaluate(() => { document.getElementById('plot0')!.style.width = '720px'; });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await rows()).toEqual({ first: true, top: 40, width: scrolled.width + 200 });
});

test("stops a plot of width 'auto' at destroy(), so it draws nothing over what the page then puts in its element", async ({ page }) => {
    // autk-plot draws a plot of width 'auto' again at each new width of its element, in the first <svg> the element
    // holds, until the plot is destroyed.
    await page.addStyleTag({ content: '#plot0 { width: 520px; }' });
    await runSpec(page, { data: [area, zones], plot: { id: 'p', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], width: 'auto', height: 300 } }, 'each');
    expect(await page.evaluate(() => document.querySelector('#plot0 svg.autk-plot')?.getAttribute('width'))).toBe('520');

    // The page destroys the grammar and puts a drawing of its own in the plot's element, which then widens.
    await page.evaluate(() => {
        window.grammar.destroy();
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.id = 'other';
        svg.append(document.createElementNS('http://www.w3.org/2000/svg', 'circle'));
        document.getElementById('plot0')!.replaceChildren(svg);
    });
    await page.evaluate(() => { document.getElementById('plot0')!.style.width = '720px'; });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    // The page's drawing stays as it put it: no plot took it over, emptied it and added its HTML beside it.
    expect(await page.evaluate(() => {
        const other = document.getElementById('other')!;
        return {
            circles: other.querySelectorAll('circle').length,
            plotClass: other.classList.contains('autk-plot'),
            plotHtml: document.querySelectorAll('#plot0 div.autk-registered-html').length,
        };
    })).toEqual({ circles: 1, plotClass: false, plotHtml: 0 });
});

test("leaves the plots drawn at destroy(), and a plot of width 'auto' at its last width as its element widens", async ({ page }) => {
    await page.addStyleTag({ content: '#plot0, #plot1 { width: 520px; }' });
    const zonesPlot = (id: string, width: number | 'auto'): PlotSpec =>
        ({ id, dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], width, height: 300 });
    /** The width of the plot each element draws, and how many marks it draws. */
    const drawn = () => page.evaluate(() => ['plot0', 'plot1'].map((id) => ({
        width: document.querySelector(`#${id} svg.autk-plot`)?.getAttribute('width'),
        marks: document.querySelectorAll(`#${id} .autkMark`).length,
    })));
    await runSpec(page, { data: [area, zones], plot: [zonesPlot('fixed', 400), zonesPlot('auto', 'auto')] }, 'each');
    const plots = [{ width: '400', marks: 4 }, { width: '520', marks: 4 }];
    expect(await drawn()).toEqual(plots);

    // destroy() leaves both plots as they were drawn, and the plot of width 'auto' no longer follows its element.
    await page.evaluate(() => window.grammar.destroy());
    expect(await drawn()).toEqual(plots);
    await page.evaluate(() => { document.getElementById('plot1')!.style.width = '720px'; });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await drawn()).toEqual(plots);
});

test("stops the last run's plot of width 'auto' before run() checks the next spec, so a spec it refuses leaves the emptied element empty", async ({ page }) => {
    // A host that keeps one grammar empties the plot elements before each run, as runAgain does. run() refused a spec
    // before it called destroy(), so the last run's plot of width 'auto' still followed its element, and drew the last
    // run's rows back in at the element's next width.
    await page.addStyleTag({ content: '#plot0 { width: 520px; }' });
    const zonesPlot = (fields: Record<string, unknown>) => plotOf({ dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], height: 300, ...fields });
    const children = () => page.evaluate(() => document.getElementById('plot0')!.childNodes.length);
    await runSpec(page, { data: [area, zones], plot: zonesPlot({ id: 'p', width: 'auto' }) }, 'each');
    expect(await page.evaluate(() => document.querySelector('#plot0 svg.autk-plot')?.getAttribute('width'))).toBe('520');

    // The next spec's two plots set different mark colors, which run() refuses before it draws anything.
    await expect(page.evaluate((spec) => window.runAgain(spec), {
        data: [area, zones],
        plot: [zonesPlot({ id: 'a', markColor: '#2ca02c' }), zonesPlot({ id: 'b', markColor: '#1f77b4' })],
    } as UrbanSpec)).rejects.toThrow('Plots "a" and "b" set different markColor values, "#2ca02c" and "#1f77b4": autk-plot draws every plot of a page in one mark color.');
    expect(await children()).toBe(0);

    // The element widens: the last run's plot no longer follows it, so the element stays as the host emptied it.
    await page.evaluate(() => { document.getElementById('plot0')!.style.width = '720px'; });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await children()).toBe(0);
});

test("stops a plot of width 'auto' that a run still loading draws after run() refused a spec, at the width it is drawn at", async ({ page }) => {
    // run() moves the generation on before it checks a spec, and a spec it refuses calls no destroy(), so a run still
    // loading then goes on to its end, and each plot of width 'auto' it draws from then on is stopped as soon as it is
    // drawn (_follow): it stays drawn at that width.
    await page.addStyleTag({ content: '#plot0 { width: 520px; }' });
    const zonesPlot = (fields: Record<string, unknown>) => plotOf({ dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], height: 300, ...fields });
    /** The width of each plot #plot0 holds, and how many marks it draws. */
    const drawn = () => page.evaluate(() => ({
        widths: [...document.querySelectorAll('#plot0 svg.autk-plot')].map((svg) => svg.getAttribute('width')),
        marks: document.querySelectorAll('#plot0 .autkMark').length,
    }));
    // A first run makes the grammar and its plot element.
    await runSpec(page, { data: [area, zones], plot: zonesPlot({ id: 'p', width: 400 }) }, 'each');

    // A run of a plot of width 'auto' starts, and runAgain, which empties the plot's element, runs a spec run() refuses
    // while that run loads. The run goes on to its end, and draws its plot.
    const loading: UrbanSpec = { data: [area, zones], plot: zonesPlot({ id: 'p', width: 'auto' }) };
    const refused: UrbanSpec = { data: [area, zones], plot: [zonesPlot({ id: 'a', markColor: '#2ca02c' }), zonesPlot({ id: 'b', markColor: '#1f77b4' })] };
    expect(await page.evaluate(([first, second]) => {
        const runs = [window.grammar.run(first), window.runAgain(second)];
        return Promise.all(runs.map((run) => run.then(() => null, (error: Error) => error.message)));
    }, [loading, refused] as const)).toEqual([null, 'Plots "a" and "b" set different markColor values, "#2ca02c" and "#1f77b4": autk-plot draws every plot of a page in one mark color.']);
    expect(await drawn()).toEqual({ widths: ['520'], marks: 4 });

    // The element widens, and the plot stays at the width it was drawn at.
    await page.evaluate(() => { document.getElementById('plot0')!.style.width = '720px'; });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await drawn()).toEqual({ widths: ['520'], marks: 4 });
});

test("draws only the next run's plots in the elements of the last run's plots of width 'auto' as they widen", async ({ page }) => {
    // The next run stops the last run's plots of width 'auto', as destroy() does. runAgain empties the plot elements and
    // runs a spec on the same grammar, as a host that keeps one does.
    await page.addStyleTag({ content: '#plot0, #plot1 { width: 520px; }' });
    const zonesPlot = (id: string, width: number | 'auto'): PlotSpec =>
        ({ id, dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], width, height: 300 });
    /** The width of each plot each element holds. */
    const drawn = () => page.evaluate(() => ['plot0', 'plot1'].map((id) =>
        [...document.querySelectorAll(`#${id} svg.autk-plot`)].map((svg) => svg.getAttribute('width'))));
    const widenTo = async (width: number) => {
        await page.evaluate((w) => { for (const id of ['plot0', 'plot1']) document.getElementById(id)!.style.width = `${w}px`; }, width);
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    };
    const runAgain = (spec: UrbanSpec) => page.evaluate((s) => window.runAgain(s), spec);
    await runSpec(page, { data: [area, zones], plot: [zonesPlot('a', 'auto'), zonesPlot('b', 'auto')] }, 'each');
    expect(await drawn()).toEqual([['520'], ['520']]);

    // The next run draws one plot, 400 pixels wide, in #plot0, and none in #plot1.
    await runAgain({ data: [area, zones], plot: zonesPlot('c', 400) });
    expect(await drawn()).toEqual([['400'], []]);
    await widenTo(720);
    expect(await drawn()).toEqual([['400'], []]);

    // A plot of width 'auto' in #plot0 again, then a run that draws no plot.
    await runAgain({ data: [area, zones], plot: zonesPlot('d', 'auto') });
    expect(await drawn()).toEqual([['720'], []]);
    await runAgain({ data: [area, zones] });
    expect(await drawn()).toEqual([[], []]);
    await widenTo(900);
    expect(await drawn()).toEqual([[], []]);
});

test("draws no plot of a run still loading at destroy(), so none of width 'auto' follows its element, and ends the run", async ({ page }) => {
    // A run draws its plots once its tables have loaded. destroy() stopped only the plots drawn before it, so a plot of
    // width 'auto' drawn after it followed its element, and the run then failed reading the engine destroy() let go. The
    // run then drew its plot and stopped it at once; now it draws none.
    await page.addStyleTag({ content: '#plot0 { width: 520px; }' });
    const zonesPlot = (width: number | 'auto'): PlotSpec =>
        ({ id: 'p', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], width, height: 300 });
    const svgWidths = () => page.evaluate(() => [...document.querySelectorAll('#plot0 svg.autk-plot')].map((svg) => svg.getAttribute('width')));
    // A first run makes the grammar and its plot element.
    await runSpec(page, { data: [area, zones], plot: zonesPlot(400) }, 'each');

    // The page empties the plot's element, runs a spec whose plot has width 'auto' on the same grammar, and destroys the
    // grammar while the run loads its tables. The run draws no plot, sets no data, and ends.
    expect(await page.evaluate(async (spec) => {
        document.getElementById('plot0')!.replaceChildren();
        const running = window.grammar.run(spec);
        window.grammar.destroy();
        await running;
        return { marks: document.querySelectorAll('#plot0 .autkMark').length, tables: Object.keys(window.grammar.data) };
    }, { data: [area, zones], plot: zonesPlot('auto') } as UrbanSpec)).toEqual({ marks: 0, tables: [] });
    expect(await svgWidths()).toEqual([]);

    // The element widens, and stays empty.
    await page.evaluate(() => { document.getElementById('plot0')!.style.width = '720px'; });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await svgWidths()).toEqual([]);
});

test("destroys the map a run was loading at destroy(), so it leaves nothing on the page", async ({ page }) => {
    // A map a run still loading at destroy() made went on loading, joined the grammar's maps, which destroy() had emptied,
    // and stayed on the page, with its controls, its event handlers and its GPU buffers, until the next destroy().
    const spec: UrbanSpec = { data: [area, zones], map: { layerRefs: [{ dataRef: 'zones' }] } };
    // A first run makes the grammar and its canvas.
    await runSpec(page, spec);

    // A run of the same spec on the same grammar makes its map, which the page holds as it starts, destroys the grammar,
    // and lets the map go on.
    expect(await page.evaluate(async (s) => {
        const hold = window.holdNextMapInit();
        const running = window.grammar.run(s).then(() => null, (error: Error) => error.message);
        await Promise.race([hold.reached, running]);
        window.grammar.destroy();
        hold.release();
        return {
            run: await running,
            maps: window.grammar.maps.length,
            controls: document.querySelectorAll('#stage .autk-map-branding, #stage [id^="autkMapUi-"], #stage [id^="autkMapSubMenu-"], #stage [id^="autkMapLegend-"]').length,
        };
    }, spec)).toEqual({ run: null, maps: 0, controls: 0 });
});

test("makes and draws nothing more for a run the next run let go as it loaded, so the next run's map, plot and links stay its own", async ({ page }) => {
    // A run still loading as the next run started went on once its tables had loaded: it made its map on the same canvas
    // and put it in place of the next run's in grammar.maps, drew its plot over the next run's and put its rows in their
    // place, and linked its plot, by its mapRef, to the next run's layer as well as to its own.
    const spec = (rows: DataSourceSpec): UrbanSpec => ({
        data: [area, rows],
        map: { layerRefs: [{ dataRef: 'zones' }] },
        plot: { id: 'p', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], events: ['click'], mapRef: 'zones' },
    });
    // Both runs draw a table named zones: the first's values are 0, 10, 20 and 30, the second's 0, 20, 40 and 60. The
    // first run is held at its last source until the second has run.
    const outcome = await page.evaluate(([first, second]) => window.runPastAnother(first, second, 'p'),
        [spec(squares('zones', 40.75)), spec(squares('zones', 40.75, 20))] as const);
    expect(outcome).toEqual({ firstRun: null, secondMap: true, secondCollection: true, addedHandlers: 0 });
    expect((await plotMarks(page, 'plot0')).map(({ datum }) => datum?.v)).toEqual([0, 20, 40, 60]);
});

test("keeps the next run's map drawn on the canvas where a map of a run it let go ends its load", async ({ page }) => {
    // A run let go destroys the map it was loading once the map has loaded, or failed to. autk-map's destroy()
    // unconfigures the WebGPU context of the canvas, which every map on the canvas shares, and only a resize of the window
    // configures it again, so the next run's map on the canvas drew nothing more: its canvas read back blank.
    const spec = (...dataRefs: string[]): UrbanSpec => ({
        data: [area, zones],
        map: { layerRefs: dataRefs.map((dataRef) => ({ dataRef, color: '#d62728' })) },
    });
    type Held = { held: Record<string, { hold: MapInitHold; run: Promise<string | null> }>; requested: number };
    /** Runs `s` on the grammar as `name`, without waiting for it, and waits until its map waits in `init()` at `at`. */
    const startHeld = (name: string, s: UrbanSpec, at?: 'start' | 'end') => page.evaluate(async ([n, run, where]) => {
        const pending = window as unknown as Held;
        const hold = window.holdNextMapInit(where);
        pending.held = { ...pending.held, [n]: { hold, run: window.grammar.run(run).then(() => null, (error: Error) => error.message) } };
        await Promise.race([hold.reached, pending.held[n].run]);
    }, [name, s, at] as const);
    /** Lets the map of the run `name` go on, and waits for the run's end: null, or its error's message. */
    const release = (name: string) => page.evaluate((n) => {
        const { hold, run } = (window as unknown as Held).held[n];
        hold.release();
        return run;
    }, name);
    /** autk-map's controls on the page, each map's own: by id, which names the map's controls, or by class. */
    const controls = () => page.evaluate(() =>
        [...document.querySelectorAll('#stage .autk-map-branding, #stage [id^="autkMapUi-"], #stage [id^="autkMapSubMenu-"], #stage [id^="autkMapLegend-"]')]
            .map((element) => element.id || element.className));
    const runAgain = (s: UrbanSpec) => page.evaluate((run) => window.runAgain(run), s);
    // A first run makes the grammar and its canvas.
    await runSpec(page, spec('zones'));

    // A run is let go as its map waits at the start of its init(), and the next run draws its map on the same canvas.
    await startHeld('loaded', spec('zones'));
    await runAgain(spec('zones'));
    expect(await drawnPixels(page, "the next run's map")).toBeGreaterThan(0);
    const nextControls = await controls();
    // Counts the frames the next run's map asks for from here.
    await page.evaluate(() => {
        const map = window.grammar.maps[0];
        const own = map.requestRender.bind(map);
        (window as unknown as Held).requested = 0;
        map.requestRender = () => {
            (window as unknown as Held).requested += 1;
            own();
        };
    });
    // The first map then loads, and is destroyed. The next run's map draws again, and asks for that frame itself: the
    // count is read first, since readMap, which drawnPixels calls, asks the map for a frame too.
    expect(await release('loaded')).toBeNull();
    const requested = await page.evaluate(() => (window as unknown as Held).requested);
    expect(await drawnPixels(page, "the next run's map, once the map of the run let go is destroyed")).toBeGreaterThan(0);
    expect(requested, "frames the next run's map asked for as the first map was destroyed").toBeGreaterThan(0);
    // The first map's controls went with it.
    expect(await controls()).toEqual(nextControls);
    expect(await page.evaluate(() => window.grammar.maps.length)).toBe(1);

    // The same, with a map of the run let go whose layers fail to load, which is destroyed as it fails. How that run's
    // run() ends is another test's.
    await startHeld('failing', spec('zones', 'nowhere'));
    await runAgain(spec('zones'));
    const failedNextControls = await controls();
    await release('failing');
    expect(await drawnPixels(page, "the next run's map, once the failed map of the run let go is destroyed")).toBeGreaterThan(0);
    expect(await controls()).toEqual(failedNextControls);

    // A run is let go as its map waits at the start of its init(), and the next run's map waits at the end of its own,
    // which configured the canvas's context and drew a first frame. The first map loads, and is destroyed while the next
    // one waits; then the next one loads, and is drawn.
    await startHeld('letGo', spec('zones'));
    await startHeld('next', spec('zones'), 'end');
    const loadingNextControls = await controls();
    expect(await release('letGo')).toBeNull();
    expect(await release('next')).toBeNull();
    expect(await drawnPixels(page, "the next run's map, loaded once the map of the run let go was destroyed")).toBeGreaterThan(0);
    expect(await controls()).toEqual(loadingNextControls);
});

test("switches no workspace of the database of a run let go, which a host may share or have closed", async ({ page }) => {
    // A run let go as its map loaded went on to its end, and there switched its database back to the default workspace.
    const west = (source: DataSourceSpec) => ({ ...source, workspace: 'west' }) as DataSourceSpec;
    const spec: UrbanSpec = { data: [west(area), west(zones)], map: { workspace: 'west', layerRefs: [{ dataRef: 'zones' }] } };
    // A first run makes the grammar, whose host's data adapter hands each run a database of the page's own, hostDb.
    await page.evaluate((s) => window.runWrapped(s), spec);

    // A run of the spec is let go as its map, in the workspace west, waits in its init(), and then goes on to its end.
    expect(await page.evaluate(async (s) => {
        const hold = window.holdNextMapInit();
        const running = window.grammar.run(s).then(() => null, (error: Error) => error.message);
        await Promise.race([hold.reached, running]);
        window.grammar.destroy();
        hold.release();
        return { run: await running, workspace: window.hostDb?.getCurrentWorkspace() };
    }, spec)).toEqual({ run: null, workspace: 'west' });
});

test("resolves the run() of a run let go though the step it had under way then fails", async ({ page }) => {
    // A run let go ended at its next source or pass, or before its next view, and its run() resolved; but when the step it
    // had under way failed on its own, here the load of its map's layers, its run() rejected with that step's error.
    await runSpec(page, { data: [area, zones], map: { layerRefs: [{ dataRef: 'zones' }] } });
    expect(await page.evaluate(async (spec) => {
        const hold = window.holdNextMapInit();
        const running = window.grammar.run(spec).then(() => null, (error: Error) => error.message);
        // The map was made, and waits in its init(), so its layers fail to load after the run is let go.
        const held = await Promise.race([hold.reached.then(() => true), running.then(() => false)]);
        window.grammar.destroy();
        hold.release();
        return { held, run: await running };
    }, { data: [area, zones], map: { layerRefs: [{ dataRef: 'zones' }, { dataRef: 'nowhere' }] } } as UrbanSpec)).toEqual({ held: true, run: null });
});

test("keeps what a run let go loads or computes out of the next run's caches, so the next run's plot and data are its own", async ({ page }) => {
    // destroy() emptied the grammar's caches, which a run it let go went on writing in: the GeoJSON source it was
    // loading put its table there once it came, and its pass then ran and put its result there, so the next run's plot
    // and data of a table of the same name gave the first run's rows.
    const plot: PlotSpec = { id: 'p', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'] };
    /** A GeoJSON source of `source`'s rows, which the page asks for at `/held/<name>.geojson` and gets on `release()`. */
    const held = async (name: string, source: DataSourceSpec) => {
        let release = () => {};
        let asked = () => {};
        const released = new Promise<void>((resolve) => { release = resolve; });
        const requested = new Promise<void>((resolve) => { asked = resolve; });
        await page.route(`**/held/${name}.geojson`, async (route) => {
            asked();
            await released;
            await route.fulfill({ json: (source as unknown as { geojsonObject: unknown }).geojsonObject });
        });
        const { outputTableName } = source as { outputTableName: string };
        const url = { type: 'geojson', outputTableName, geojsonFileUrl: `/held/${name}.geojson` } as DataSourceSpec;
        return { url, requested, release };
    };
    // The first run's zones are valued 0, 10, 20 and 30, and a pass clusters them in place once they come. The second
    // run's zones, which it loads at once, are valued 0, 20, 40 and 60, and its blocks come last.
    const firstZones = await held('first-zones', zones);
    const secondBlocks = await held('second-blocks', blocks);
    // A first run makes the grammar and its plot element.
    await runSpec(page, { data: [area, zones], plot }, 'each');

    type Pending = { firstRun?: Promise<string | null>; secondRun?: Promise<string | null> };
    // The page empties the plot's element and runs the first spec, which waits for its zones.
    await page.evaluate((spec) => {
        document.getElementById('plot0')!.replaceChildren();
        (window as unknown as Pending).firstRun = window.grammar.run(spec).then(() => null, (error: Error) => error.message);
    }, { data: [area, firstZones.url], compute: [{ type: 'clusters', dataRef: 'zones', outputColumnName: 'block' }], plot } as UrbanSpec);
    await firstZones.requested;
    // The second spec, on the same grammar, loads its zones, and waits for its blocks.
    await page.evaluate((spec) => {
        (window as unknown as Pending).secondRun = window.grammar.run(spec).then(() => null, (error: Error) => error.message);
    }, { data: [area, squares('zones', 40.75, 20), secondBlocks.url], plot } as UrbanSpec);
    await secondBlocks.requested;
    // The first run's zones come, and it ends; then the second run's blocks come, and it draws its plot.
    firstZones.release();
    expect(await page.evaluate(() => (window as unknown as Pending).firstRun)).toBeNull();
    secondBlocks.release();
    expect(await page.evaluate(() => (window as unknown as Pending).secondRun)).toBeNull();
    expect((await plotMarks(page, 'plot0')).map(({ datum }) => datum?.v)).toEqual([0, 20, 40, 60]);
    expect(await page.evaluate(async () => (await window.grammar.data.zones).features.map((feature) => feature.properties?.v as number)
        .sort((a, b) => a - b))).toEqual([0, 20, 40, 60]);
});

test("draws no plot of a run the next run let go as it loaded, so none of width 'auto' stays in an element the next run leaves alone", async ({ page }) => {
    // A run let go went on loading, then drew its plots, and a plot of width 'auto' of it, though stopped at once, stayed
    // drawn in an element the next run drew nothing in.
    await page.addStyleTag({ content: '#plot0, #plot1 { width: 520px; }' });
    const zonesPlot = (id: string, width: number | 'auto'): PlotSpec =>
        ({ id, dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], width, height: 300 });
    /** The width of each plot each element holds. */
    const drawn = () => page.evaluate(() => ['plot0', 'plot1'].map((id) =>
        [...document.querySelectorAll(`#${id} svg.autk-plot`)].map((svg) => svg.getAttribute('width'))));
    // A first run makes the grammar and its two plot elements.
    await runSpec(page, { data: [area, zones], plot: [zonesPlot('a', 400), zonesPlot('b', 400)] }, 'each');

    // The page empties the plot elements and runs a spec of two plots, the second of width 'auto' in #plot1, without
    // waiting for it, then a spec of one plot on the same grammar, which lets the first run go as it loads.
    const first: UrbanSpec = { data: [area, zones], plot: [zonesPlot('a', 400), zonesPlot('b', 'auto')] };
    const second: UrbanSpec = { data: [area, zones], plot: zonesPlot('c', 300) };
    expect(await page.evaluate(([one, two]) => {
        document.querySelectorAll('#stage [id^="plot"]').forEach((element) => element.replaceChildren());
        const runs = [window.grammar.run(one), window.grammar.run(two)];
        return Promise.all(runs.map((run) => run.then(() => null, (error: Error) => error.message)));
    }, [first, second] as const)).toEqual([null, null]);
    expect(await drawn()).toEqual([['300'], []]);

    // The elements widen, and nothing is drawn in #plot1.
    await page.evaluate(() => { for (const id of ['plot0', 'plot1']) document.getElementById(id)!.style.width = '720px'; });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await drawn()).toEqual([['300'], []]);
});

test('removes the links between plots and maps at destroy(), so a click on a plot left drawn reaches no map', async ({ page }) => {
    // A link's handlers stayed on its plot, which destroy() leaves drawn: a click on the plot then set a selection on the
    // destroyed map.
    await runSpec(page, {
        data: [area, zones],
        map: { id: 'm', layerRefs: [{ dataRef: 'zones', title: 'Zones' }] },
        plot: [
            { id: 'byRef', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], events: ['click'], mapRef: 'zones' },
            { id: 'byLink', dataRef: 'zones', mark: 'scatter', axis: ['v', 'id'], events: ['click'] },
        ],
        links: [{ source: 'byLink', target: 'm' }],
    }, 'each');
    // Counts the selections set on the map.
    await page.evaluate(() => {
        const map = window.grammar.maps[0] as unknown as { setSelection: (...args: unknown[]) => unknown };
        const own = map.setSelection.bind(map);
        (window as any).mapSelections = 0;
        map.setSelection = (...args: unknown[]) => { (window as any).mapSelections += 1; return own(...args); };
    });
    const click = (target: string) => page.evaluate((id) => { document.querySelector(`#${id} .autkMark`)!.dispatchEvent(new MouseEvent('click')); }, target);
    const selections = () => page.evaluate(() => (window as any).mapSelections);

    // A click on either plot sets a selection on the map: the first plot is linked by its mapRef, the second by links.
    await click('plot0');
    await click('plot1');
    expect(await selections()).toBe(2);

    // After destroy() both plots stay drawn, and a click on them reaches the map no more.
    await page.evaluate(() => window.grammar.destroy());
    expect(await page.evaluate(() => [...document.querySelectorAll('#plot0 .autkMark, #plot1 .autkMark')].length)).toBe(8);
    await click('plot0');
    await click('plot1');
    expect(await selections()).toBe(2);
});

test("keeps the element of a plot of width 'auto', and each box in it, scrolled where it was as destroy() stops the plot, at once", async ({ page }) => {
    // destroy() stops such a plot with autk-plot's destroy(), which empties the plot's element, and then puts back what the
    // element held. A box taken out of the page and put back starts at its top. On a page that scrolls the boxes
    // smoothly, destroy() scrolled such a box back over the next frames, and before those it was still at its top.
    await page.addStyleTag({ content: '#plot0 { width: 520px; height: 200px; overflow: auto; }' });
    await runSpec(page, { data: [area, zones], plot: { id: 'p', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], width: 'auto', height: 300 } }, 'each');
    // The page keeps a box of notes in the plot's element, under the plot, scrolled down and to the right, and scrolls the
    // element down, past the top of the plot.
    type Scrolled = { scrolled: () => { element: number[]; notes: number[]; parent?: string; plots: number } };
    await page.evaluate(() => {
        const element = document.getElementById('plot0')!;
        const box = document.createElement('div');
        box.id = 'notes';
        Object.assign(box.style, { width: '200px', height: '60px', overflow: 'auto', whiteSpace: 'pre', font: '12px monospace' });
        box.textContent = Array.from({ length: 30 }, (_, line) => `note ${line} `.repeat(12)).join('\n');
        element.append(box);
        box.scrollTop = 120;
        box.scrollLeft = 80;
        element.scrollTop = 100;
        (window as unknown as Scrolled).scrolled = () => ({
            element: [element.scrollTop, element.scrollLeft],
            notes: [box.scrollTop, box.scrollLeft],
            parent: box.parentElement?.id,
            plots: element.querySelectorAll('svg.autk-plot').length,
        });
    });
    const where = { element: [100, 0], notes: [120, 80], parent: 'plot0', plots: 1 };
    expect(await page.evaluate(() => (window as unknown as Scrolled).scrolled())).toEqual(where);

    // From here on the page scrolls both smoothly. They are read before the next frame.
    await page.addStyleTag({ content: '#plot0, #notes { scroll-behavior: smooth; }' });
    expect(await page.evaluate(() => {
        window.grammar.destroy();
        return (window as unknown as Scrolled).scrolled();
    })).toEqual(where);
});

test('refuses two plots known by one name: two of a table without ids, or an id that is the dataRef of another plot', async ({ page }) => {
    // A plot without an id is known by its dataRef. The second such plot of a table replaced the first in the registry,
    // so links, events and calls reached only the second.
    const plot = { mark: 'scatter' as const, axis: ['id', 'v'] };
    await expect(runSpec(page, { data: [area, zones], plot: [{ ...plot, dataRef: 'zones' }, { ...plot, dataRef: 'zones' }] }, 'each'))
        .rejects.toThrow('Two plots of the table "zones" have no id; give each plot an id.');
    await expect(runSpec(page, { data: [area, zones, blocks], plot: [{ ...plot, dataRef: 'zones' }, { ...plot, id: 'zones', dataRef: 'blocks' }] }, 'each'))
        .rejects.toThrow('A plot\'s id "zones" is the dataRef of a plot without an id; give each plot an id.');
    await expect(runSpec(page, { data: [area, zones, blocks], plot: [{ ...plot, id: 'blocks', dataRef: 'zones' }, { ...plot, dataRef: 'blocks' }] }, 'each'))
        .rejects.toThrow('A plot\'s id "blocks" is the dataRef of a plot without an id; give each plot an id.');

    // With an id each, both draw and both are known.
    const { plotSvgs } = await runSpec(page, {
        data: [area, zones],
        plot: [{ ...plot, id: 'one', dataRef: 'zones' }, { ...plot, id: 'two', dataRef: 'zones' }],
    }, 'each');
    expect(plotSvgs).toBe(2);
    expect(await page.evaluate(() => [...(window.grammar as any)._plotRegistry.keys()])).toEqual(['one', 'two']);
});

test('refuses two views with one id, and links that name nothing', async ({ page }) => {
    const views = {
        data: [area, zones],
        map: { id: 'zmap', layerRefs: [{ dataRef: 'zones', title: 'Zones' }] },
        plot: { id: 'sc', dataRef: 'zones', mark: 'scatter' as const, axis: ['id', 'v'], events: ['click' as const] },
    };
    await expect(runSpec(page, { ...views, plot: { ...views.plot, id: 'zmap' } })).rejects.toThrow('Two maps or plots have the id "zmap"');
    await expect(runSpec(page, { ...views, links: [{ source: 'nope', target: 'zmap' }] })).rejects.toThrow('Link source "nope" is not the id');
    await expect(runSpec(page, { ...views, links: [{ source: 'sc', target: 'nope' }] })).rejects.toThrow('Link target "nope" is not the id of a map');
    await expect(runSpec(page, { ...views, links: [{ source: 'sc', target: 'zmap', layer: 'nope' }] })).rejects.toThrow('has no layer "nope"');
    // A link without a layer needs the map to draw the plot's table.
    await expect(runSpec(page, {
        ...views,
        map: { id: 'zmap', layerRefs: [{ dataRef: 'paths' }] },
        data: [area, zones, paths],
        links: [{ source: 'sc', target: 'zmap' }],
    })).rejects.toThrow('draws no layer of the table "zones"');
});

test('highlights a titled layer, and links it to a plot, by its data name', async ({ page }) => {
    await runSpec(page, {
        data: [area, zones],
        map: { layerRefs: [{ dataRef: 'zones', title: 'Zones', isPick: true }] },
        plot: { dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], events: ['click'], mapRef: 'zones' },
    });
    const highlighted = async () => (await layerById(page)).Zones?.highlightedIds;
    expect((await layerById(page)).Zones).toMatchObject({ isPick: true, highlightedIds: [] });

    await page.evaluate(() => window.grammar.highlightOnMap('zones', [1, 2]));
    expect(await highlighted()).toEqual([1, 2]);
    await page.evaluate(() => window.grammar.clearHighlightOnMap('zones'));
    expect(await highlighted()).toEqual([]);
    // The plot's mapRef names the table, so a selection in the plot lands on the titled layer.
    await page.evaluate(() => window.grammar.setPlotSelection('zones', [3]));
    expect(await highlighted()).toEqual([3]);
    await page.evaluate(() => window.grammar.clearHighlightOnPlot('zones'));
    expect(await highlighted()).toEqual([]);

    const clicked = await page.evaluate(() => {
        const mark = document.querySelector('#plot .autkMark') as Element & { __data__?: { autkIds?: number[] } };
        mark.dispatchEvent(new MouseEvent('click'));
        return mark.__data__?.autkIds;
    });
    expect(clicked).toEqual([expect.any(Number)]);
    expect(await highlighted()).toEqual(clicked);
});

test('loads a GeoJSON whose features include null geometries: the map draws the others, and the plot counts every row', async ({ page }) => {
    // GeoJSON allows a null geometry, which autk-db refuses: its loader reads the layer's type off the first feature
    // ("First feature has no geometry or geometry type") and parses every feature's geometry as GeoJSON. So a GeoJSON
    // source with such a feature failed to load.
    type Mark = Element & { __data__?: { name?: string; autkIds?: number[] } };
    const point = (i: number) => ({ type: 'Point' as const, coordinates: [-73.985 + i * 0.002, 40.75 + i * 0.001] });
    for (const nulls of [['c'], ['a', 'c']]) {
        const features = ['a', 'b', 'c', 'd', 'e'].map((name, i) => ({
            type: 'Feature' as const,
            properties: { name, v: i * 10, w: 40 - i * 10 },
            geometry: nulls.includes(name) ? null : point(i),
        }));
        await runSpec(page, {
            data: [{ type: 'geojson', outputTableName: 'spots', geojsonObject: { type: 'FeatureCollection', features } }],
            map: { id: 'm', layerRefs: [{ dataRef: 'spots', title: 'Spots' }] },
            plot: { id: 'p', dataRef: 'spots', mark: 'scatter', axis: ['v', 'w'], events: ['brush'] },
            links: [{ source: 'p', target: 'm' }],
        });
        // The map draws the points of the rows with one, read as points though the first row has none.
        expect((await layerById(page)).Spots.type, `null geometries on ${nulls}`).toBe('points');
        const drawn = (await page.evaluate(() => window.drawnRows('map0', 'Spots'))).map((row) => row?.name);
        expect([...drawn].sort(), `null geometries on ${nulls}`).toEqual(['a', 'b', 'c', 'd', 'e'].filter((name) => !nulls.includes(name)));
        // The plot counts every row.
        const marks = await page.evaluate(() => [...document.querySelectorAll('#plot .autkMark')]
            .map((mark) => ({ name: (mark as Mark).__data__?.name, ids: (mark as Mark).__data__?.autkIds ?? [] })));
        expect(marks.map((mark) => mark.name).sort(), `null geometries on ${nulls}`).toEqual(['a', 'b', 'c', 'd', 'e']);
        // And a brush on d and e lights d and e.
        const brushed = marks.filter((mark) => mark.name === 'd' || mark.name === 'e').flatMap((mark) => mark.ids);
        await page.evaluate((ids) => (window.grammar as any)._plotRegistry.get('p').events.emit('brush', { selection: ids }), brushed);
        const lit = (await layerById(page)).Spots.highlightedIds ?? [];
        expect(lit.map((position) => drawn[position]).sort(), `null geometries on ${nulls}`).toEqual(['d', 'e']);
    }
});

test('highlights every map that draws a table, or the one a map key names, and links a plot to each', async ({ page }) => {
    // The grammar kept one map per table, the last: the first map's layer was never found, lit or linked.
    await runSpec(page, {
        data: [area, zones],
        map: [
            { id: 'left', layerRefs: [{ dataRef: 'zones', title: 'Zones' }] },
            { layerRefs: [{ dataRef: 'zones' }] },
        ],
        plot: { id: 'sc', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], events: ['click'], mapRef: 'zones' },
    });
    const lit = async () => [(await layerById(page, 'map0')).Zones?.highlightedIds, (await layerById(page, 'map1')).zones?.highlightedIds];
    const selection = () => page.evaluate(() => [...(window.grammar as any)._plotRegistry.get('sc').selection]);

    // The lookups find the layer of each map, and a map key, an id or an index, names one map.
    expect(await page.evaluate(() => {
        const where = (layer?: { map: unknown; layerId: string }) =>
            layer ? [window.grammar.maps.indexOf(layer.map as never), layer.layerId] : null;
        return {
            all: window.grammar.mapLayers('zones').map(where),
            last: where(window.grammar.mapLayer('zones')),
            byId: where(window.grammar.mapLayer('zones', 'left')),
            byIndex: where(window.grammar.mapLayer('zones', 1)),
            missing: where(window.grammar.mapLayer('zones', 'right')),
        };
    })).toEqual({ all: [[0, 'Zones'], [1, 'zones']], last: [1, 'zones'], byId: [0, 'Zones'], byIndex: [1, 'zones'], missing: null });

    // A highlight reaches both maps and selects in the plot, and a map key keeps it to one map.
    await page.evaluate(() => window.grammar.highlightOnMap('zones', [1, 2]));
    expect(await lit()).toEqual([[1, 2], [1, 2]]);
    expect(await selection()).toEqual([1, 2]);
    await page.evaluate(() => window.grammar.highlightOnMap('zones', [3], 1));
    expect(await lit()).toEqual([[1, 2], [3]]);
    await page.evaluate(() => window.grammar.clearHighlightOnMap('zones', 'left'));
    expect(await lit()).toEqual([[], [3]]);

    // The plot's mapRef links it to the layer of each map: its selection lights both, or the map a key names.
    await page.evaluate(() => window.grammar.setPlotSelection('sc', [0]));
    expect(await lit()).toEqual([[0], [0]]);
    await page.evaluate(() => window.grammar.setPlotSelection('sc', [2], 'left'));
    expect(await lit()).toEqual([[2], [0]]);
    await page.evaluate(() => window.grammar.clearHighlightOnPlot('sc', 1));
    expect(await lit()).toEqual([[2], []]);
    await page.evaluate(() => window.grammar.clearHighlightOnPlot('sc'));
    expect(await lit()).toEqual([[], []]);

    // A pick on the first map's layer selects in the plot too.
    await page.evaluate(() => window.grammar.maps[0].events.emit('click' as never, { selection: [3], layerId: 'Zones' } as never));
    expect(await selection()).toEqual([3]);

    // A link names its map: the plot's selection lights that map's layer only, though the other map draws the table too.
    await runSpec(page, {
        data: [area, zones],
        map: [{ id: 'left', layerRefs: [{ dataRef: 'zones', title: 'Zones' }] }, { layerRefs: [{ dataRef: 'zones' }] }],
        plot: { id: 'sc', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], events: ['click'] },
        links: [{ source: 'sc', target: 'left' }],
    });
    await page.evaluate(() => window.grammar.setPlotSelection('sc', [1]));
    expect(await lit()).toEqual([[1], []]);
});

test('links a plot and a map by the rows each drew, though the map draws nothing for a row with no geometry', async ({ page }) => {
    // Five points, a to e, as the host hands them; c has an empty geometry. The plot draws all five, in that order. The
    // map draws autk-db's export, and a points layer has no position for a row it draws nothing for, so from d on a
    // position is another row in each view. A link passed positions as they were, so a brush on d and e lit e and
    // nothing, and a pick on d selected c. (A polygon layer keeps a position for such a row, one that draws nothing.)
    const point = (i: number) => ({ type: 'Point' as const, coordinates: [-73.985 + i * 0.002, 40.75 + i * 0.001] });
    const features = ['a', 'b', 'c', 'd', 'e'].map((name, i) => ({
        type: 'Feature' as const,
        properties: { name, v: i * 10, w: 40 - i * 10 },
        geometry: name === 'c' ? { type: 'GeometryCollection' as const, geometries: [] } : point(i),
    }));
    await runSpec(page, {
        data: [{ type: 'geojson', outputTableName: 'spots', geojsonObject: { type: 'FeatureCollection', features } }],
        map: { id: 'm', layerRefs: [{ dataRef: 'spots', title: 'Spots' }] },
        plot: { id: 'p', dataRef: 'spots', mark: 'scatter', axis: ['v', 'w'], events: ['brush'] },
        links: [{ source: 'p', target: 'm' }],
    });
    type Mark = Element & { __data__?: { name?: string; autkIds?: number[] } };
    const marks = () => page.evaluate(() => [...document.querySelectorAll('#plot .autkMark')]
        .map((mark) => ({ name: (mark as Mark).__data__?.name, ids: (mark as Mark).__data__?.autkIds ?? [] })));
    // What the map draws at each position, read from what autk-map was handed: the four points, not c.
    expect((await layerById(page)).Spots.type).toBe('points');
    const drawn = (await page.evaluate(() => window.drawnRows('map0', 'Spots'))).map((row) => row?.name);
    expect([...drawn].sort()).toEqual(['a', 'b', 'd', 'e']);
    expect((await marks()).map((mark) => mark.name).sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
    // So d is at one position in the plot and another on the map.
    expect(drawn.indexOf('d')).not.toBe((await marks()).find((mark) => mark.name === 'd')!.ids[0]);

    // A brush on the marks of d and e lights exactly the points d and e.
    const brushed = (await marks()).filter((mark) => mark.name === 'd' || mark.name === 'e').flatMap((mark) => mark.ids);
    await page.evaluate((ids) => (window.grammar as any)._plotRegistry.get('p').events.emit('brush', { selection: ids }), brushed);
    const lit = (await layerById(page)).Spots.highlightedIds ?? [];
    expect(lit.map((position) => drawn[position]).sort()).toEqual(['d', 'e']);

    // A pick on the point d selects the mark of d.
    await page.evaluate((position) => window.grammar.maps[0].events.emit('click' as never, { selection: [position], layerId: 'Spots' } as never), drawn.indexOf('d'));
    const selection: number[] = await page.evaluate(() => [...(window.grammar as any)._plotRegistry.get('p').selection]);
    expect((await marks()).filter((mark) => mark.ids.some((id) => selection.includes(id))).map((mark) => mark.name)).toEqual(['d']);
});

test('draws a layer in its color, line width and outline', async ({ page }) => {
    await runSpec(page, {
        data: [area, zones, blocks, paths],
        map: {
            layerRefs: [
                { dataRef: 'zones', color: '#1f77b4', stroke: '#d62728', getFnv: 'v' },
                { dataRef: 'zones', title: 'Zones by value', color: '#1f77b4', getFnv: 'v', isColorMap: true },
                { dataRef: 'blocks', stroke: false },
                { dataRef: 'paths', color: '#2ca02c', width: 40 },
            ],
        },
    });
    const layers = await layerById(page);
    const blue = { r: 31, g: 119, b: 180, alpha: 1 };
    // A layer with a color is drawn in it rather than by its getFnv value, unless isColorMap is true.
    expect(layers.zones).toMatchObject({ color: blue, strokeColor: { r: 214, g: 39, b: 40, alpha: 1 } });
    expect(layers.zones.isColorMap).toBeFalsy();
    expect(layers.zones.showBorders).not.toBe(false);
    expect(layers['Zones by value']).toMatchObject({ color: blue, isColorMap: true });
    // stroke: false hides a polygon layer's outline.
    expect(layers.blocks.showBorders).toBe(false);
    // width is autk-map's polylinesWidth.
    expect(layers.paths).toMatchObject({ color: { r: 44, g: 160, b: 44, alpha: 1 }, polylinesWidth: 40 });
});

/** How many World Mercator (EPSG:3395) units a meter on the ground spans at a latitude: sec φ times sqrt(1 - e² sin² φ). */
function worldMercatorScale(lat: number): number {
    const phi = (lat * Math.PI) / 180;
    const s = 0.0818191908426215 * Math.sin(phi);
    return Math.sqrt(1 - s * s) / Math.cos(phi);
}

/**
 * How many pixels of the map on #map0, or on #canvasId, are drawn in `color`, `#rrggbb`, give or take 8 in each
 * channel. The image is attached to the test as `<name>.png`.
 */
async function pixelsIn(page: Page, color: string, name: string, canvasId = 'map0'): Promise<number> {
    await page.waitForTimeout(1500);
    const dataUrl = await page.evaluate((id) => window.readMap(id), canvasId);
    const image = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
    await test.info().attach(`${name}.png`, { body: image, contentType: 'image/png' });
    const png = PNG.sync.read(image);
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
    let count = 0;
    for (let i = 0; i < png.data.length; i += 4) {
        if (Math.abs(png.data[i] - r) <= 8 && Math.abs(png.data[i + 1] - g) <= 8 && Math.abs(png.data[i + 2] - b) <= 8) count++;
    }
    return count;
}

/**
 * How many pixels of the map on #map0, or on #canvasId, differ by more than 8 in some channel from the color most of
 * them have, the map's background: the pixels its features are drawn in. A map that drew nothing has none. The image is
 * attached to the test as `<name>.png`.
 */
async function drawnPixels(page: Page, name: string, canvasId = 'map0'): Promise<number> {
    await page.waitForTimeout(1500);
    const dataUrl = await page.evaluate((id) => window.readMap(id), canvasId);
    const image = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
    await test.info().attach(`${name}.png`, { body: image, contentType: 'image/png' });
    const png = PNG.sync.read(image);
    const counts = new Map<number, number>();
    for (let i = 0; i < png.data.length; i += 4) {
        const color = (png.data[i] << 16) | (png.data[i + 1] << 8) | png.data[i + 2];
        counts.set(color, (counts.get(color) ?? 0) + 1);
    }
    const [background] = [...counts].reduce((most, entry) => (entry[1] > most[1] ? entry : most));
    const [r, g, b] = [background >> 16, (background >> 8) & 255, background & 255];
    let drawn = 0;
    for (let i = 0; i < png.data.length; i += 4) {
        if (Math.abs(png.data[i] - r) > 8 || Math.abs(png.data[i + 1] - g) > 8 || Math.abs(png.data[i + 2] - b) > 8) drawn++;
    }
    return drawn;
}

test('draws the points of a points layer with a pointSize radius in meters on the ground', async ({ page }) => {
    const red = '#d62728';
    const spotsWith = (options: Partial<MapLayerSpec>): UrbanSpec => ({
        data: [area, spots],
        map: { layerRefs: [{ dataRef: 'spots', color: red, ...options }] },
    });
    // The points lie around 40.755 degrees north, where a meter on the ground spans about 1.32 planar units.
    const scale = worldMercatorScale(40.755);

    // Without pointSize, autk-map's radius of 64 planar units, about 49 m on the ground here.
    await runSpec(page, spotsWith({}));
    expect((await layerById(page)).spots.pointSize).toBe(64);
    const byDefault = await pixelsIn(page, red, 'default discs');
    expect(byDefault, 'pixels of the default discs').toBeGreaterThan(100);

    // 12 m is about 16 planar units, a quarter of that radius, so the discs cover about a sixteenth of the pixels.
    await runSpec(page, spotsWith({ pointSize: 12 }));
    const small = await pixelsIn(page, red, '12 m discs');
    expect(small, 'pixels of the 12 m discs').toBeGreaterThan(0);
    expect(small * 4, `the 12 m discs cover ${small} pixels, the default ones ${byDefault}`).toBeLessThan(byDefault);
    expect((await layerById(page)).spots.pointSize).toBeCloseTo(12 * scale, 3);

    await runSpec(page, spotsWith({ pointSize: 12, pointSizeUnits: 'planar' }));
    expect((await layerById(page)).spots.pointSize).toBe(12);
    await expect(runSpec(page, spotsWith({ pointSizeUnits: 'planar' }))).rejects.toThrow('requires pointSize');

    // 2 m, as for GPS fixes a meter or two apart. A polygon layer ignores pointSize, as it ignores width.
    await runSpec(page, {
        data: [area, zones, spots],
        map: { layerRefs: [{ dataRef: 'zones', pointSize: 2 }, { dataRef: 'spots', pointSize: 2 }] },
    });
    const layers = await layerById(page);
    expect(layers.spots.pointSize).toBeCloseTo(2 * scale, 4);
    expect(layers.zones.pointSize).toBeUndefined();
});

test('refuses a pointSize that is not a number of meters greater than 0, on any layer', async ({ page }) => {
    const refused = (dataRef: string, options: Record<string, unknown>, message: string) => expect(runSpec(page, {
        data: [area, zones, spots],
        map: { layerRefs: [{ dataRef, title: 'Named', ...options } as MapLayerSpec] },
    })).rejects.toThrow(`Layer "Named": ${message}`);
    await refused('spots', { pointSize: 0 }, 'pointSize must be a number of meters greater than 0, not 0.');
    await refused('spots', { pointSize: -2 }, 'pointSize must be a number of meters greater than 0, not -2.');
    await refused('spots', { pointSize: '2' }, 'pointSize must be a number of meters greater than 0, not "2".');
    await refused('zones', { pointSize: 0 }, 'pointSize must be a number of meters greater than 0, not 0.');
});

test('draws the buildings that have no height with buildingsZeroHeight, each 3 to 7 floors tall, and leaves them out without it', async ({ page }) => {
    // Six footprints in a row: three 30 m tall, and three with none of height, building:height, levels and building:levels.
    const footprint = (i: number) => {
        const x = -73.99 + i * 0.004;
        return { type: 'Polygon' as const, coordinates: [[[x, 40.75], [x + 0.002, 40.75], [x + 0.002, 40.752], [x, 40.752], [x, 40.75]]] };
    };
    const footprints: DataSourceSpec = {
        type: 'geojson', outputTableName: 'footprints', layerType: 'buildings',
        geojsonObject: {
            type: 'FeatureCollection',
            features: [0, 1, 2, 3, 4, 5].map((i) => ({ type: 'Feature' as const, properties: i % 2 === 0 ? { id: i, height: 30 } : { id: i }, geometry: footprint(i) })),
        },
    };
    // The map looks straight down on the row from about 2.9 km, so each roof is about 56 by 74 pixels.
    const buildingsWith = (options: Partial<MapLayerSpec>): UrbanSpec => ({
        data: [area, footprints],
        map: { camera: { zoom: 15.3 }, layerRefs: [{ dataRef: 'footprints', title: 'Footprints', ...options }] },
    });
    const tops = () => page.evaluate(() => window.buildingTops('map0', 'Footprints'));
    const tall = (heights: Array<number | null>) => heights.filter((top) => top !== null && Math.abs(top - 30) < 1e-3);

    // Without it, autk-map draws the three that have a height and leaves out the others.
    await runSpec(page, buildingsWith({}));
    const without = await tops();
    expect(without).toHaveLength(6);
    expect(tall(without)).toHaveLength(3);
    expect(without.filter((top) => top === null)).toHaveLength(3);
    const threeRoofs = await drawnPixels(page, 'three buildings with a height');
    expect(threeRoofs, 'pixels of the three roofs').toBeGreaterThan(5000);

    // With it, the others stand too, each at a random height of 3 to 7 floors of 3.4 m: only that range is checked.
    await runSpec(page, buildingsWith({ buildingsZeroHeight: true }));
    const withIt = await tops();
    expect(tall(withIt)).toHaveLength(3);
    const fallback = withIt.filter((top) => top === null || Math.abs(top - 30) >= 1e-3);
    expect(fallback).toHaveLength(3);
    for (const top of fallback) {
        expect(top).not.toBeNull();
        expect(top!).toBeGreaterThanOrEqual(10.2 - 1e-3);
        expect(top!).toBeLessThanOrEqual(23.8 + 1e-3);
    }
    // The canvas shows them: six roofs of one size cover about twice the pixels of three.
    const sixRoofs = await drawnPixels(page, 'all six buildings');
    expect(sixRoofs, `six roofs cover ${sixRoofs} pixels, three ${threeRoofs}`).toBeGreaterThan(threeRoofs * 1.6);
});

test('draws a map without a buildings layer autk-map raises no building of, warns why, and refuses legend and pickedComps on it', async ({ page }) => {
    // The zones have an id and a v, and none of height, building:height, levels and building:levels. autk-map logs
    // "Invalid Building Layer." and makes no layer. The run goes on without it, as 5.6.0 did, and says why; the layer's
    // lookup names no layer the map lacks, and the keys that need the layer are refused, naming the cause.
    const zonesAsBuildings = (options: Partial<MapLayerSpec>): UrbanSpec => ({
        data: [area, zones],
        map: { layerRefs: [{ dataRef: 'area' }, { dataRef: 'zones', title: 'Zones', layerType: 'buildings', ...options }] },
    });
    const warnings: string[] = [];
    page.on('console', (message) => {
        if (message.type() === 'warning') warnings.push(message.text());
    });
    const cause = 'autk-map drew no building of the 4 features of the table "zones", so the map has no layer of them: '
        + 'autk-core raises a building part only from height, building:height, levels or building:levels';
    await runSpec(page, zonesAsBuildings({}));
    expect(warnings.filter((text) => text.startsWith('Layer "Zones"'))).toEqual([expect.stringContaining(`Layer "Zones": ${cause}`)]);
    expect(Object.keys(await layerById(page))).toEqual(['area']);
    expect(await page.evaluate(() => window.grammar.mapLayer('zones') === undefined)).toBe(true);

    // legend and pickedComps need the layer. The map that failed is destroyed, so it leaves nothing on the page.
    await expect(runSpec(page, zonesAsBuildings({ getFnv: 'v', legend: true }))).rejects.toThrow(`Layer "Zones": legend needs the layer, and ${cause}`);
    expect(await page.evaluate(() => window.grammar.maps.length)).toBe(0);
    await expect(runSpec(page, zonesAsBuildings({ isPick: true, pickedComps: [0] }))).rejects.toThrow(`Layer "Zones": pickedComps needs the layer, and ${cause}`);
    expect(await page.evaluate(() => window.grammar.maps.length)).toBe(0);

    // With buildingsZeroHeight, each zone stands at a random height, and the map draws the layer.
    await runSpec(page, zonesAsBuildings({ buildingsZeroHeight: true }));
    expect((await layerById(page)).Zones?.type).toBe('buildings');
    expect(await page.evaluate(() => window.grammar.mapLayer('zones')?.layerId)).toBe('Zones');
});

test('draws a map in the colors of its style, and its picked features and the values it cannot color in its own colors', async ({ page }) => {
    // Four squares whose layer is colored by v, the third without one.
    const square = (i: number) => {
        const x = -73.99 + i * 0.004;
        return { type: 'Polygon' as const, coordinates: [[[x, 40.75], [x + 0.003, 40.75], [x + 0.003, 40.753], [x, 40.753], [x, 40.75]]] };
    };
    const gaps: DataSourceSpec = {
        type: 'geojson', outputTableName: 'gaps',
        geojsonObject: {
            type: 'FeatureCollection',
            features: [0, 1, 2, 3].map((i) => ({ type: 'Feature' as const, properties: i === 2 ? { id: i } : { id: i, v: i * 10 }, geometry: square(i) })),
        },
    };
    const colors = {
        background: '#102030', surface: '#203040', parks: '#2ca02c', water: '#1f77b4', roads: '#7f7f7f',
        buildings: '#8c564b', points: '#e377c2', polylines: '#bcbd22', polygons: '#d62728',
    };

    // A style of the spec's own: the background, and a layer without a color in the style's polygons color.
    await runSpec(page, { data: [area, zones], map: { style: colors, layerRefs: [{ dataRef: 'zones' }] } });
    expect(await pixelsIn(page, '#d62728', 'zones in the style')).toBeGreaterThan(400);
    expect(await pixelsIn(page, '#102030', 'background of the style')).toBeGreaterThan(10000);
    // A style by its name draws in that style's colors, not these.
    await runSpec(page, { data: [area, zones], map: { style: 'light', layerRefs: [{ dataRef: 'zones' }] } });
    expect(await pixelsIn(page, '#d62728', 'zones in light')).toBe(0);

    // highlightColor: the picked zones in orange rather than autk-map's blue.
    const picked = (highlightColor?: string): MapSpec => ({
        ...(highlightColor && { highlightColor }),
        layerRefs: [{ dataRef: 'zones', title: 'Zones', color: '#d9d9d9', isPick: true, pickedComps: [0, 2] }],
    });
    await runSpec(page, { data: [area, zones], map: picked('#ff7f0e') });
    expect(await pixelsIn(page, '#ff7f0e', 'picked in orange')).toBeGreaterThan(400);
    expect(await pixelsIn(page, '#5dade2', 'picked in orange, no blue')).toBe(0);
    // autk-map keeps one highlight color for each map, so two maps of one spec draw theirs.
    await runSpec(page, { data: [area, zones], map: [picked('#ff7f0e'), picked('#9467bd')] });
    expect(await pixelsIn(page, '#ff7f0e', 'orange on the first map')).toBeGreaterThan(400);
    expect(await pixelsIn(page, '#9467bd', 'no purple on the first map')).toBe(0);
    expect(await pixelsIn(page, '#9467bd', 'purple on the second map', 'map1')).toBeGreaterThan(400);
    expect(await pixelsIn(page, '#ff7f0e', 'no orange on the second map', 'map1')).toBe(0);

    // invalidValueColor: the square without a v in magenta, rather than autk-map's white.
    const byValue = (invalidValueColor?: string): UrbanSpec => ({
        data: [area, gaps],
        map: { ...(invalidValueColor && { invalidValueColor }), layerRefs: [{ dataRef: 'gaps', getFnv: 'v' }] },
    });
    await runSpec(page, byValue());
    expect(await pixelsIn(page, '#ff00ff', 'no value in white')).toBe(0);
    await runSpec(page, byValue('#ff00ff'));
    expect(await pixelsIn(page, '#ff00ff', 'no value in magenta')).toBeGreaterThan(400);

    // Refused before the map is made: a style that lacks a color or gives one autk-map cannot read, and colors not #rrggbb.
    const withoutParks = Object.fromEntries(Object.entries(colors).filter(([key]) => key !== 'parks'));
    await expect(runSpec(page, { data: [area, zones], map: { style: withoutParks as never, layerRefs: [{ dataRef: 'zones' }] } }))
        .rejects.toThrow(`Map 0: style gives no color for parks: a style of the spec's own gives each of background, surface, parks, water, roads, buildings, points, polylines, polygons.`);
    await expect(runSpec(page, { data: [area, zones], map: { style: { ...colors, water: 'blue' }, layerRefs: [{ dataRef: 'zones' }] } }))
        .rejects.toThrow('Map 0: style.water must be a color written #rrggbb, not "blue".');
    await expect(runSpec(page, { data: [area, zones], map: { ...picked('orange') } }))
        .rejects.toThrow('Map 0: highlightColor must be a color written #rrggbb, not "orange".');
    await expect(runSpec(page, byValue('#f0f')))
        .rejects.toThrow('Map 0: invalidValueColor must be a color written #rrggbb, not "#f0f".');
    expect(await page.evaluate(() => window.grammar.maps.length)).toBe(0);
});

test('hides the floating menu and legend of a map with showUi false, and keeps its credit', async ({ page }) => {
    const zonesWith = (showUi?: boolean): UrbanSpec => ({
        data: [area, zones],
        map: { ...(showUi !== undefined && { showUi }), layerRefs: [{ dataRef: 'zones', title: 'Zones', getFnv: 'v' }] },
    });
    const ui = () => page.evaluate(() => window.mapUi('map0'));

    // By default autk-map shows its menu, and the legend of the layer colored by value.
    await runSpec(page, zonesWith());
    expect(await ui()).toEqual({ menu: true, legend: true, credit: true });
    expect((await page.evaluate(() => window.legend()))?.visible).toBe(true);

    await runSpec(page, zonesWith(false));
    expect(await ui()).toEqual({ menu: false, legend: false, credit: true });
    expect(await page.evaluate(() => window.legend())).toBeNull();
    await expectDrawn(page, 'map0');

    await runSpec(page, zonesWith(true));
    expect(await ui()).toEqual({ menu: true, legend: true, credit: true });
});

test('hides the legend alone or the menu alone of a map whose showUi is an object, and keeps its credit', async ({ page }) => {
    const zonesWith = (showUi: MapSpec['showUi']): UrbanSpec => ({
        data: [area, zones],
        map: { showUi, layerRefs: [{ dataRef: 'zones', title: 'Zones', getFnv: 'v' }] },
    });
    const ui = () => page.evaluate(() => window.mapUi('map0'));

    // The legend hidden and the menu kept: autk-map builds no legend for the layer colored by value.
    await runSpec(page, zonesWith({ legend: false }));
    expect(await ui()).toEqual({ menu: true, legend: false, credit: true });
    expect(await page.evaluate(() => window.legend())).toBeNull();
    await expectDrawn(page, 'map0');

    // The menu hidden and the legend kept, which shows the layer's scale.
    await runSpec(page, zonesWith({ menu: false }));
    expect(await ui()).toEqual({ menu: false, legend: true, credit: true });
    expect((await page.evaluate(() => window.legend()))?.visible).toBe(true);
    await expectDrawn(page, 'map0');

    // A control the object leaves out is shown, as with showUi true, and both set to false hide both, as with false.
    await runSpec(page, zonesWith({}));
    expect(await ui()).toEqual({ menu: true, legend: true, credit: true });
    await runSpec(page, zonesWith({ menu: false, legend: false }));
    expect(await ui()).toEqual({ menu: false, legend: false, credit: true });

    // Refused: a control the grammar does not set, and a value that is not true or false. The map adapter's
    // resolveMap checks showUiRefusal before new AutkMap makes the map. That grammar.maps is empty shows only that the
    // last refused run kept no map: a map that fails once made is destroyed and never kept either.
    await expect(runSpec(page, zonesWith({ legend: false, unknown: true } as never)))
        .rejects.toThrow('Map 0: showUi sets menu, legend and selection, not "unknown".');
    await expect(runSpec(page, zonesWith({ legend: 'no' } as never)))
        .rejects.toThrow('Map 0: showUi.legend must be true or false, not "no".');
    expect(await page.evaluate(() => window.grammar.maps.length)).toBe(0);
});

test("shows the color scale of the layer that sets legend in the map's legend, and leaves picking as the layers set it", async ({ page }) => {
    // Zones valued 0 to 30 and lots valued 0 to 60, both colored by value; the lots pick.
    const twoScales = (zonesOptions: Partial<MapLayerSpec> = {}, lotsOptions: Partial<MapLayerSpec> = {}, mapOptions: Partial<MapSpec> = {}): UrbanSpec => ({
        data: [area, zones, lots],
        map: {
            ...mapOptions,
            layerRefs: [
                { dataRef: 'zones', title: 'Zones', getFnv: 'v', ...zonesOptions },
                { dataRef: 'lots', title: 'Lots', getFnv: 'v', isPick: true, ...lotsOptions },
            ],
        },
    });
    const legend = () => page.evaluate(() => window.legend());

    // By default the legend shows the last layer colored by value.
    await runSpec(page, twoScales());
    expect(await legend()).toMatchObject({ title: 'Lots', visible: true });

    // With legend on the zones: their scale, 0 to 30, while the lots still pick and the zones do not.
    await runSpec(page, twoScales({ legend: true }));
    expect(await legend()).toEqual({ title: 'Zones', labels: await page.evaluate((domain) => window.domainLabels(domain), [0, 30]), visible: true });
    const layers = await layerById(page);
    expect(layers.Lots.isPick).toBe(true);
    expect(layers.Zones.isPick).toBeFalsy();

    // A raster colored without a scheme of its own hides its legend, and shows it with legend.
    await runSpec(page, heatmapWith({}));
    expect((await legend())?.visible).toBe(false);
    await runSpec(page, heatmapWith({ legend: true }));
    expect(await legend()).toMatchObject({ title: 'heatmap', visible: true });

    // A map whose showUi hides its menu alone keeps the legend, which shows the layer that sets legend.
    await runSpec(page, twoScales({ legend: true }, {}, { showUi: { menu: false } }));
    expect(await legend()).toMatchObject({ title: 'Zones', visible: true });

    // Refused: two legends in a map, a legend the map's showUi hides, and a layer drawn in one color.
    await expect(runSpec(page, twoScales({ legend: true }, { legend: true })))
        .rejects.toThrow('Map 0: layers "Zones" and "Lots" each set legend: a map shows one legend.');
    await expect(runSpec(page, twoScales({ legend: true }, {}, { showUi: false })))
        .rejects.toThrow(`Layer "Zones": legend shows the layer in the map's legend, and the map's showUi is false, which hides the legend.`);
    await expect(runSpec(page, twoScales({ legend: true }, {}, { showUi: { legend: false } })))
        .rejects.toThrow(`Layer "Zones": legend shows the layer in the map's legend, and the map's showUi.legend is false, which hides the legend.`);
    await expect(runSpec(page, twoScales({ legend: true, color: '#1f77b4' })))
        .rejects.toThrow('Layer "Zones": legend shows the color scale of a layer colored by value, and the layer is drawn in one color.');
});

test('hides the features skippedComps names, on a layer of polygons, of lines or of points', async ({ page }) => {
    const red = '#d62728';
    const drawnIn = async (dataRef: string, options: Partial<MapLayerSpec>, name: string) => {
        await runSpec(page, { data: [area, zones, paths, spots], map: { layerRefs: [{ dataRef, title: 'Hidden', color: red, ...options }] } });
        return pixelsIn(page, red, name);
    };

    // Two of the four zones hidden: about half of the red is left.
    const zonesShown = await drawnIn('zones', {}, 'every zone');
    const zonesLeft = await drawnIn('zones', { skippedComps: [0, 2] }, 'zones 0 and 2 hidden');
    expect((await layerById(page)).Hidden.skippedIds).toEqual([0, 2]);
    expect(zonesLeft).toBeGreaterThan(zonesShown * 0.3);
    expect(zonesLeft).toBeLessThan(zonesShown * 0.7);

    // Every line hidden, and every point.
    expect(await drawnIn('paths', { width: 40 }, 'every path')).toBeGreaterThan(100);
    expect(await drawnIn('paths', { width: 40, skippedComps: [0, 1, 2] }, 'no path')).toBe(0);
    expect(await drawnIn('spots', {}, 'every spot')).toBeGreaterThan(100);
    expect(await drawnIn('spots', { skippedComps: [0, 1, 2, 3, 4, 5, 6, 7, 8] }, 'no spot')).toBe(0);
    expect((await layerById(page)).Hidden.skippedIds).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);

    // Refused: positions that are not features the layer draws, and a raster.
    await expect(drawnIn('zones', { skippedComps: [-1] }, 'refused'))
        .rejects.toThrow('Layer "Hidden": skippedComps must list the positions of features the layer draws, whole numbers from 0, not [-1].');
    await expect(drawnIn('zones', { skippedComps: [4] }, 'refused'))
        .rejects.toThrow('Layer "Hidden": skippedComps names position 4, past the 4 features the layer draws.');
    await expect(runSpec(page, heatmapWith({ skippedComps: [0] })))
        .rejects.toThrow('Layer "heatmap": skippedComps names features, and a raster layer has none.');
});

/**
 * Double-clicks the map on #map0 where `[lon, lat]` lies, as the user picks, and gives the selection of the next
 * map:picking event and the ids of the rows the plot `plotId` then selects. The point is put on the page by the map's
 * camera.
 */
function pickAt(page: Page, plotId: string, [lon, lat]: [number, number]) {
    return page.evaluate(async ({ plotId, point: [x, y] }) => {
        const map = window.grammar.maps[0];
        const [ox, oy] = map.layerManager.origin;
        map.camera.update();
        const m = map.camera.getViewProjectionMatrix();
        const [wx, wy] = [x - ox, y - oy];
        const [cx, cy, cw] = [m[0] * wx + m[4] * wy + m[12], m[1] * wx + m[5] * wy + m[13], m[3] * wx + m[7] * wy + m[15]];
        const box = map.canvas.getBoundingClientRect();
        const clientX = box.left + ((cx / cw + 1) / 2) * box.width;
        const clientY = box.top + ((1 - cy / cw) / 2) * box.height;
        const reported = await new Promise<number[] | string>((resolve) => {
            window.grammar.interactions.on('map:picking', ({ selection }) => resolve([...selection]));
            setTimeout(() => resolve('no map:picking event within 5 s'), 5000);
            map.canvas.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX, clientY }));
        });
        const rows = window.grammar.plotCollection(plotId)?.features ?? [];
        const selected = [...(window.grammar as any)._plotRegistry.get(plotId).selection] as number[];
        return { reported, plotted: selected.map((position) => rows[position]?.properties?.id).sort() };
    }, { plotId, point: worldMercator(lon, lat) });
}

/** Where spot `id` of `spots` lies, `[lon, lat]`. */
const spotAt = (id: number): [number, number] => [-73.984 + (id % 3) * 0.004, 40.751 + Math.floor(id / 3) * 0.004];

test('drops a hidden point a double click picks from map:picking and from the plot linked to its layer', async ({ page }) => {
    // autk-map 4.1.1's picking pass drew every point of a points layer, the hidden ones too, so a double click where
    // hidden spot 0 lies picked it: map:picking reported it, and the plot linked to the layer by mapRef selected its
    // row, until the grammar dropped it. On Autark's main the picking pass skips hidden points.
    await runSpec(page, {
        data: [area, spots],
        map: { layerRefs: [{ dataRef: 'spots', title: 'Spots', isPick: true, skippedComps: [0] }] },
        plot: { id: 'p', dataRef: 'spots', mark: 'table', axis: ['id'], mapRef: 'spots', events: ['click'] },
    });
    expect((await page.evaluate(() => window.drawnRows('map0', 'Spots'))).map((row) => row?.id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect((await layerById(page)).Spots.skippedIds).toEqual([0]);

    // A shown spot is picked, and its row selected.
    expect(await pickAt(page, 'p', spotAt(4))).toEqual({ reported: [4], plotted: [4] });
    // The hidden spot is not. autk-map 4.1.1 picked it, and the grammar dropped it, so the pick reported the spots
    // picked before; on Autark's main the picking pass skips hidden points, so the double click lands on no feature
    // and clears the pick.
    expect(await pickAt(page, 'p', spotAt(0))).toEqual({ reported: [], plotted: [] });
});

test('drops the picks of the features a layer hides when the pick is made, though a host shows or hides them after the run', async ({ page }) => {
    // The grammar kept the positions skippedComps hid as the layer loaded: after a host showed a feature again, its pick
    // was dropped, and after a host hid another, its pick was forwarded.
    // Zone 1, hidden as the layer loads, shown again with autk-map's own setSkipped: its pick is forwarded.
    await runSpec(page, {
        data: [area, zones],
        map: { layerRefs: [{ dataRef: 'zones', title: 'Zones', isPick: true, skippedComps: [1] }] },
        plot: { id: 'z', dataRef: 'zones', mark: 'table', axis: ['id'], mapRef: 'zones', events: ['click'] },
    });
    expect((await layerById(page)).Zones.skippedIds).toEqual([1]);
    await page.evaluate(() => window.grammar.maps[0].setSkipped('Zones', []));
    expect((await layerById(page)).Zones.skippedIds).toEqual([]);
    expect(await pickAt(page, 'z', [-73.9845, 40.7515])).toEqual({ reported: [1], plotted: [1] });

    // On a points layer, with the layer's own calls: spot 0
    // shown again is picked, and spot 4 hidden after the run is not.
    await runSpec(page, {
        data: [area, spots],
        map: { layerRefs: [{ dataRef: 'spots', title: 'Spots', isPick: true, skippedComps: [0] }] },
        plot: { id: 'p', dataRef: 'spots', mark: 'table', axis: ['id'], mapRef: 'spots', events: ['click'] },
    });
    await page.evaluate(() => window.grammar.maps[0].layerManager.searchByLayerId('Spots')?.setSkipped([]));
    expect((await layerById(page)).Spots.skippedIds).toEqual([]);
    expect(await pickAt(page, 'p', spotAt(0))).toEqual({ reported: [0], plotted: [0] });
    await page.evaluate(() => window.grammar.maps[0].layerManager.searchByLayerId('Spots')?.setSkipped([4]));
    expect((await layerById(page)).Spots.skippedIds).toEqual([4]);
    // Hidden, spot 4 is not picked: the double click lands on no feature and clears the pick (see above).
    expect(await pickAt(page, 'p', spotAt(4))).toEqual({ reported: [], plotted: [] });

    // Spot 4 picked while shown, then hidden: autk-map keeps it picked, so the next pick, of spot 1, reports both, and
    // the grammar drops spot 4 from map:picking and from the plot.
    await page.evaluate(() => window.grammar.maps[0].layerManager.searchByLayerId('Spots')?.setSkipped([]));
    expect(await pickAt(page, 'p', spotAt(4))).toEqual({ reported: [4], plotted: [4] });
    await page.evaluate(() => window.grammar.maps[0].layerManager.searchByLayerId('Spots')?.setSkipped([4]));
    expect((await layerById(page)).Spots).toMatchObject({ skippedIds: [4], highlightedIds: [4] });
    expect(await pickAt(page, 'p', spotAt(1))).toEqual({ reported: [1], plotted: [1] });
});

test('draws each line of a roads layer as wide as widthBy says, and a line without a width as wide as its kind of road', async ({ page }) => {
    // Four east-west lines of one length: three with a width w, the fourth without one.
    const lanes = (widths: number[]): DataSourceSpec => ({
        type: 'geojson', outputTableName: 'lanes',
        geojsonObject: {
            type: 'FeatureCollection',
            features: [0, 1, 2, 3].map((i) => ({
                type: 'Feature' as const,
                properties: i < 3 ? { id: i, w: widths[i] } : { id: i },
                geometry: { type: 'LineString' as const, coordinates: [[-73.99, 40.748 - i * 0.003], [-73.975, 40.748 - i * 0.003]] },
            })),
        },
    });
    const red = '#d62728';
    const lanesWith = (widths: number[], options: Partial<MapLayerSpec>): UrbanSpec => ({
        data: [area, lanes(widths)],
        map: { layerRefs: [{ dataRef: 'lanes', title: 'Lanes', layerType: 'roads', color: red, ...options }] },
    });
    /** The width autk-map holds for each line, by its id. */
    const widthsById = async () => {
        const drawn = await page.evaluate(() => window.drawnRows('map0', 'Lanes'));
        const widths = (await layerById(page)).Lanes.polylinesWidthByComponent ?? [];
        return Object.fromEntries(drawn.map((row, position) => [String(row?.id), widths[position]]));
    };

    // Without widthBy, each line as wide as autk-map draws its kind of road.
    await runSpec(page, lanesWith([40, 120, 240], {}));
    const byKind = await widthsById();
    expect(Object.keys(byKind).sort()).toEqual(['0', '1', '2', '3']);

    await runSpec(page, lanesWith([40, 120, 240], { widthScale: 2.5 }));
    expect(await widthsById()).toEqual(Object.fromEntries(Object.entries(byKind).map(([id, w]) => [id, Math.fround(w * 2.5)])));
    await expect(runSpec(page, lanesWith([40, 120, 240], { widthScale: 2, widthBy: 'w' })))
        .rejects.toThrow('widthScale needs a positive factor');

    // With widthBy, the three widths, and the fourth line keeps its kind's.
    await runSpec(page, lanesWith([40, 120, 240], { widthBy: 'w' }));
    expect(await widthsById()).toEqual({ 0: 40, 1: 120, 2: 240, 3: byKind[3] });
    const varied = await pixelsIn(page, red, 'lines 40, 120 and 240 wide');
    // The same lines, 40 each: the varied ones cover over twice as many pixels, (40 + 120 + 240) / 120 being 3.3.
    await runSpec(page, lanesWith([40, 40, 40], { widthBy: 'properties.w' }));
    expect(await widthsById()).toEqual({ 0: 40, 1: 40, 2: 40, 3: byKind[3] });
    const even = await pixelsIn(page, red, 'lines 40 wide');
    expect(even).toBeGreaterThan(0);
    expect(varied).toBeGreaterThan(even * 2);

    // Refused: a polylines layer, whose lines autk-map draws at one width, widthBy with width, and a path to no width.
    await expect(runSpec(page, lanesWith([40, 120, 240], { layerType: undefined, widthBy: 'w' })))
        .rejects.toThrow(`Layer "Lanes": widthBy sets the width of each line of a roads layer, and the layer is drawn as polylines: draw a table of lines as roads with layerType: 'roads'.`);
    await expect(runSpec(page, lanesWith([40, 120, 240], { widthBy: 'w', width: 30 })))
        .rejects.toThrow('Layer "Lanes": set width or widthBy, not both: width gives every line one width.');
    await expect(runSpec(page, lanesWith([40, 120, 240], { widthBy: 'lanes' })))
        .rejects.toThrow('Layer "Lanes": widthBy "lanes" gives no line of the layer a width: none has a positive number there.');
});

test("reads widthBy at a key with dots in it, as a join writes an aggregate under '<table>.<column>', as getFnv is read", async ({ page }) => {
    // Three east-west lines, each with the width a join of pins would give it: sjoin.avg['pins.w'].
    const joined: DataSourceSpec = {
        type: 'geojson', outputTableName: 'lanes',
        geojsonObject: {
            type: 'FeatureCollection',
            features: [40, 120, 240].map((w, i) => ({
                type: 'Feature' as const,
                properties: { id: i, sjoin: { avg: { 'pins.w': w } } },
                geometry: { type: 'LineString' as const, coordinates: [[-73.99, 40.748 - i * 0.003], [-73.975, 40.748 - i * 0.003]] },
            })),
        },
    };
    await runSpec(page, {
        data: [area, joined],
        map: { layerRefs: [{ dataRef: 'lanes', title: 'Lanes', layerType: 'roads', widthBy: 'sjoin.avg.pins.w' }] },
    });
    const drawn = await page.evaluate(() => window.drawnRows('map0', 'Lanes'));
    const widths = (await layerById(page)).Lanes.polylinesWidthByComponent ?? [];
    expect(Object.fromEntries(drawn.map((row, position) => [String(row?.id), widths[position]]))).toEqual({ 0: 40, 1: 120, 2: 240 });
});

test('colors two vector layers with different value ranges over one colorMapRange', async ({ page }) => {
    const twoLayers = (options: Partial<MapLayerSpec>): UrbanSpec => ({
        data: [area, zones, lots],
        map: { layerRefs: [{ dataRef: 'zones', getFnv: 'v', ...options }, { dataRef: 'lots', getFnv: 'v', ...options }] },
    });
    const domains = async () => {
        const layers = await layerById(page);
        return { zones: layers.zones.domain, lots: layers.lots.domain };
    };
    // Each layer on its own scale: 20 is two thirds up the zones' scale and a third up the lots'.
    await runSpec(page, twoLayers({ colorMapInterpolator: scheme('interpolateViridis') }));
    expect(await domains()).toEqual({ zones: [0, 30], lots: [0, 60] });

    // One range on both. autk-map colors a vector layer on the GPU by a value's place between its domain's
    // ends, so a value has one color on both layers.
    await runSpec(page, twoLayers({ colorMapInterpolator: scheme('interpolateViridis'), colorMapRange: [0, 50] }));
    const labels = await page.evaluate((domain) => window.domainLabels(domain), [0, 50]);
    const layers = await layerById(page);
    for (const id of ['zones', 'lots'])
        expect(layers[id], id).toMatchObject({ isColorMap: true, interpolator: 'interpolateViridis', domain: [0, 50], labels });

    // Without a scheme too, in autk-map's own.
    await runSpec(page, twoLayers({ colorMapRange: [0, 50] }));
    expect(await domains()).toEqual({ zones: [0, 50], lots: [0, 50] });

    // A vector layer ignores colorMapCenter and colorMapReverse: its scale runs from the range's low to its
    // high, with autk-core's middle value on a diverging scheme.
    await runSpec(page, twoLayers({ colorMapInterpolator: scheme('interpolateRdBu'), colorMapRange: [-10, 50], colorMapCenter: 0, colorMapReverse: true }));
    expect(await domains()).toEqual({ zones: [-10, 20, 50], lots: [-10, 20, 50] });

    // A categorical scheme ignores the range: each value stays a category of its own.
    await runSpec(page, twoLayers({ colorMapInterpolator: scheme('schemeCategory10'), colorMapRange: [0, 50] }));
    const categories = await domains();
    expect({ zones: [...categories.zones ?? []].sort(), lots: [...categories.lots ?? []].sort() })
        .toEqual({ zones: ['0', '10', '20', '30'], lots: ['0', '20', '40', '60'] });
});

test('refuses a colorMapRange that is not [low, high] with low below high, with colorMapDomain, or around a center outside it', async ({ page }) => {
    const refused = (options: Record<string, unknown>, message: string) => expect(runSpec(page, {
        data: [area, zones],
        map: { layerRefs: [{ dataRef: 'zones', title: 'Zones', getFnv: 'v', ...options } as MapLayerSpec] },
    })).rejects.toThrow(`Layer "Zones": ${message}`);
    const shape = 'colorMapRange must hold two numbers, [low, high].';
    await refused({ colorMapRange: [0] }, shape);
    await refused({ colorMapRange: [0, 10, 20] }, shape);
    await refused({ colorMapRange: [0, '10'] }, shape);
    await refused({ colorMapRange: { low: 0, high: 10 } }, shape);
    await refused({ colorMapRange: [10, 0] }, 'colorMapRange low (10) must be less than high (0).');
    await refused({ colorMapRange: [5, 5] }, 'colorMapRange low (5) must be less than high (5).');
    await refused({ colorMapRange: [0, 10], colorMapDomain: ['0', '10'] }, 'set colorMapRange or colorMapDomain, not both.');
    await refused({ colorMapRange: [0, 10], colorMapCenter: 12 }, 'colorMapCenter (12) must lie within colorMapRange [0, 10].');
    await refused({ colorMapRange: [0, 10], colorMapCenter: -1 }, 'colorMapCenter (-1) must lie within colorMapRange [0, 10].');
});

/**
 * The mean x, in pixels, of the pixels the map on #map0 draws in each of `colors`, `#rrggbb`, give or take 8 in each
 * channel. readMap reads the canvas in the frame that draws the map: the poll reads it again until more than 50 pixels
 * show each color.
 */
async function meanXOf(page: Page, colors: readonly string[], message: string): Promise<number[]> {
    const channels = colors.map((color) => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)));
    let xs: number[] = [];
    await expect.poll(async () => {
        const dataUrl = await page.evaluate(() => window.readMap('map0'));
        const png = PNG.sync.read(Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'));
        const sums = channels.map(() => 0);
        const counts = channels.map(() => 0);
        for (let i = 0; i < png.data.length; i += 4) {
            channels.forEach(([r, g, b], k) => {
                if (Math.abs(png.data[i] - r) <= 8 && Math.abs(png.data[i + 1] - g) <= 8 && Math.abs(png.data[i + 2] - b) <= 8) {
                    sums[k] += (i / 4) % png.width;
                    counts[k]++;
                }
            });
        }
        xs = sums.map((sum, k) => sum / counts[k]);
        return Math.min(...counts);
    }, { message }).toBeGreaterThan(50);
    return xs;
}

/** The mean x, in pixels, of the pixels the map on #map0 draws in `color` (see meanXOf), once it draws `zones` by `v` with the options `layer` gives. */
async function xOfColor(page: Page, layer: Partial<MapLayerSpec>, color: string): Promise<number> {
    await runSpec(page, {
        data: [area, zones],
        map: { layerRefs: [{ dataRef: 'zones', getFnv: 'v', ...layer }] },
    });
    const [x] = await meanXOf(page, [color], `${color} with ${JSON.stringify(layer)}`);
    return x;
}

/** d3's schemeObservable10, in its order. */
const observable10 = ['#4269d0', '#efb118', '#ff725c', '#6cc5b0', '#3ca951', '#ff8ab7', '#a463f2', '#97bbf5', '#9c6b4e', '#9498a0'];

/**
 * The color map autk-map holds for the layer of the last run that draws `dataRef`: the kind and the colors of a
 * palette of its own, or a scheme's name, and whether the layer is colored by value.
 */
function heldColorMap(page: Page, dataRef: string) {
    return page.evaluate((name) => {
        const layer = window.grammar.mapLayer(name);
        const { colormap, isColorMap } = layer!.map.layerManager.searchByLayerId(layer!.layerId)!.layerRenderInfo;
        const held = colormap.config as unknown as { type?: string; colors?: string[]; interpolator?: string };
        return { type: held.type, colors: held.colors, interpolator: held.interpolator, isColorMap };
    }, dataRef);
}

test('draws each category of a layer in the colorMapCategoryColors it gives, and refuses colors that do not pair with colorMapDomain or that a raster layer sets', async ({ page }) => {
    // `zones` is four squares valued 0, 10, 20 and 30: each takes the color its value's place in the domain gives.
    const colors = ['#e15759', '#4e79a7', '#59a14f', '#b07aa1'];
    await runSpec(page, {
        data: [area, zones],
        map: { layerRefs: [{ dataRef: 'zones', getFnv: 'v', colorMapDomain: ['0', '10', '20', '30'], colorMapCategoryColors: colors }] },
    });
    // autk-map holds the colors, with no scheme, over the domain the layer gives.
    expect(await heldColorMap(page, 'zones')).toEqual({ type: 'categorical', colors, interpolator: undefined, isColorMap: true });
    expect((await layerById(page)).zones.domain).toEqual(['0', '10', '20', '30']);
    for (const color of colors)
        expect(await pixelsIn(page, color, `zones in ${color}`), color).toBeGreaterThan(50);

    // The domain's order pairs the colors: the first color marks the first entry. The squares run west to east from
    // 0 to 30, so in domain order the first color lies on the westmost square and the last on the eastmost; with the
    // domain reversed, the first color lies where the last one did.
    const xOf = (domain: string[], color: string) => xOfColor(page, { colorMapDomain: domain, colorMapCategoryColors: colors }, color);
    const westmost = await xOf(['0', '10', '20', '30'], colors[0]);
    const eastmost = await xOf(['0', '10', '20', '30'], colors[3]);
    const reversed = await xOf(['30', '20', '10', '0'], colors[0]);
    expect(eastmost - westmost, 'the squares valued 0 and 30 lie apart').toBeGreaterThan(40);
    expect(Math.abs(reversed - eastmost), 'reversed, the first color marks the square valued 30').toBeLessThan(4);

    const refused = (options: Record<string, unknown>, message: string) => expect(runSpec(page, {
        data: [area, zones],
        map: { layerRefs: [{ dataRef: 'zones', title: 'Zones', getFnv: 'v', ...options } as MapLayerSpec] },
    })).rejects.toThrow(`Layer "Zones": ${message}`);
    const domain = ['0', '10', '20', '30'];
    await refused({ colorMapCategoryColors: colors }, 'colorMapCategoryColors needs colorMapDomain, which names the category each color marks.');
    await refused({ colorMapDomain: domain, colorMapCategoryColors: colors.slice(0, 3) },
        'colorMapCategoryColors has 3 colors for 4 colorMapDomain entries; they pair one to one.');
    await refused({ colorMapDomain: domain, colorMapCategoryColors: ['red', 'green', 'blue', 'gray'] }, 'colorMapCategoryColors must be a list of #rrggbb colors.');
    await refused({ colorMapDomain: domain, colorMapCategoryColors: colors, colorMapInterpolator: 'schemeCategory10' },
        'set colorMapInterpolator or colorMapCategoryColors, not both.');
    // A raster layer is refused colors that pair one to one with its colorMapDomain: a scheme colors its cells.
    await expect(runSpec(page, heatmapWith({ colorMapDomain: ['0', '1'], colorMapCategoryColors: colors.slice(0, 2) })))
        .rejects.toThrow('Layer "heatmap": colorMapCategoryColors colors the categories of a vector layer, and the layer is a raster: color its cells with colorMapInterpolator.');
});

test('draws the features a catchAllCategory gathers in its color of colorMapCategoryColors or of a categorical scheme, when the values are numbers', async ({ page }) => {
    // `zones` holds the numbers 0, 10, 20 and 30, west to east, and autk-map reads the values by the first, 0, a number
    // the domain names. The squares valued 20 and 30 take the third color, which then covers two squares, about twice
    // the pixels of the square valued 0, while the square valued 10 keeps its own color.
    const palette = ['#e15759', '#4e79a7', '#59a14f'];
    // `layer` gives the layer's options over a catch-all 'other' on `v`; `colors` are the first three the layer draws in.
    const thirdCoversTwo = async (layer: Partial<MapLayerSpec>, colors = palette) => {
        await runSpec(page, {
            data: [area, zones],
            map: { layerRefs: [{ dataRef: 'zones', getFnv: 'v', catchAllCategory: 'other', ...layer }] },
        });
        // readMap reads the canvas in the frame that draws the map: the poll reads it again until the colors show.
        await expect.poll(async () => {
            const dataUrl = await page.evaluate(() => window.readMap('map0'));
            const png = PNG.sync.read(Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'));
            const [first, second, third] = colors.map((color) => {
                const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
                let count = 0;
                for (let i = 0; i < png.data.length; i += 4) {
                    if (Math.abs(png.data[i] - r) <= 8 && Math.abs(png.data[i + 1] - g) <= 8 && Math.abs(png.data[i + 2] - b) <= 8)
                        count++;
                }
                return count;
            });
            return first > 50 && second > 50 ? third / first : 0;
        }, { message: `${colors[2]} on the squares valued 20 and 30, with ${JSON.stringify(layer)}` }).toBeGreaterThan(1.5);
    };
    // Named in colorMapDomain, the catch-all takes its entry's color, the third: the squares valued 20 and 30 both fall
    // to it.
    await thirdCoversTwo({ colorMapDomain: ['0', '10', 'other'], colorMapCategoryColors: palette });
    // Not named, it takes the last color, which also marks the domain's last entry: the square valued 20 by its value,
    // the square valued 30 by the catch-all.
    await thirdCoversTwo({ colorMapDomain: ['0', '10', '20'], colorMapCategoryColors: palette });
    // A getFnv that starts with properties. names the same value, which the catch-all reads and relabels where autk-map
    // reads it: read at properties.properties.v, every value was missing, and autk-map drew the numbers 20 and 30, which
    // the domain does not name, in invalidValueColor.
    await thirdCoversTwo({ getFnv: 'properties.v', colorMapDomain: ['0', '10', 'other'], colorMapCategoryColors: palette });
    // A categorical scheme colors them as its own colors do, here d3's first three of schemeCategory10. Handed the
    // scheme, autk-map read the labels by the first, '0', as numbers, dropped 'other', and drew the squares valued 20
    // and 30 in invalidValueColor.
    await thirdCoversTwo({ colorMapDomain: ['0', '10', 'other'], colorMapInterpolator: scheme('schemeCategory10') }, ['#1f77b4', '#ff7f0e', '#2ca02c']);
    // With neither a scheme nor colors, the layer takes schemeObservable10, here its first three colors. Without one,
    // autk-map kept its default ramp, interpolateReds over 0 and 10, read the label 'other' as no number, and drew the
    // squares valued 20 and 30 in invalidValueColor and none of the three colors.
    await thirdCoversTwo({ colorMapDomain: ['0', '10', 'other'] }, ['#4269d0', '#efb118', '#ff725c']);
});

test("draws the categories of a layer's colorMapDomain in schemeObservable10, in the domain's order, when the layer names neither a scheme nor colors", async ({ page }) => {
    // `zones` holds the numbers 0, 10, 20 and 30, west to east, and the layer has no catch-all. The scheme's first color
    // marks the domain's first entry and its fourth the fourth: in domain order, the squares valued 0 and 30. With the
    // domain reversed, the first color lies where the fourth did. Without a scheme, autk-map kept its default ramp,
    // interpolateReds over the lowest and highest values, 0 and 30, and drew none of the scheme's colors.
    const [first, fourth] = ['#4269d0', '#6cc5b0'];
    const westmost = await xOfColor(page, { colorMapDomain: ['0', '10', '20', '30'] }, first);
    const eastmost = await xOfColor(page, { colorMapDomain: ['0', '10', '20', '30'] }, fourth);
    const reversed = await xOfColor(page, { colorMapDomain: ['30', '20', '10', '0'] }, first);
    expect(eastmost - westmost, 'the squares valued 0 and 30 lie apart').toBeGreaterThan(40);
    expect(Math.abs(reversed - eastmost), 'reversed, the first color marks the square valued 30').toBeLessThan(4);
    // autk-map holds the scheme's colors as a palette of the layer's own, over the domain the layer gives, in its order.
    // Without a scheme, it held interpolateReds over [0, 30].
    const { domain } = (await layerById(page)).zones;
    expect({ ...(await heldColorMap(page, 'zones')), domain })
        .toEqual({ type: 'categorical', colors: observable10, interpolator: undefined, isColorMap: true, domain: ['30', '20', '10', '0'] });
});

test("matches a layer's categories as written, codes with leading zeros too, and draws a feature without the value in invalidValueColor, when a categorical scheme colors them", async ({ page }) => {
    // Four squares west to east, as `zones` lays them out, whose property `code` holds `values`, strings or null.
    const coded = (values: Array<string | null>): DataSourceSpec => {
        const source = squares('coded', 40.75) as CustomDataSourceSpec;
        const features = source.geojsonObject!.features.map((feature, i) => ({ ...feature, properties: { id: i, code: values[i] } }));
        return { ...source, geojsonObject: { type: 'FeatureCollection' as const, features } };
    };
    const byCode = (values: Array<string | null>, layer: Partial<MapLayerSpec>, map: Partial<MapSpec> = {}): UrbanSpec => ({
        data: [area, coded(values)],
        map: { ...map, layerRefs: [{ dataRef: 'coded', getFnv: 'code', ...layer }] },
    });
    // Codes written with leading zeros take the scheme's colors in the domain's order, west to east: schemeObservable10's
    // without a scheme, and a named scheme's alike. Handed the scheme, autk-map read '00' to '03' as the numbers 0 to 3,
    // matched them as '0' to '3', which the domain does not name, and drew every square in invalidValueColor.
    const zeros = ['00', '01', '02', '03'];
    await runSpec(page, byCode(zeros, { colorMapDomain: zeros }));
    const xs = await meanXOf(page, observable10.slice(0, 4), `schemeObservable10's first four colors on the codes ${zeros.join(', ')}`);
    xs.slice(1).forEach((x, i) => expect(x - xs[i], `the squares coded ${zeros[i]} and ${zeros[i + 1]} lie apart, west to east`).toBeGreaterThan(20));
    await runSpec(page, byCode(zeros, { colorMapDomain: zeros, colorMapInterpolator: scheme('schemeCategory10') }));
    await meanXOf(page, ['#1f77b4', '#ff7f0e', '#2ca02c', '#d62728'], `schemeCategory10's first four colors on the codes ${zeros.join(', ')}`);
    // A square without the value is drawn in invalidValueColor, here magenta. Handed the scheme, autk-map read the codes
    // '0' to '2' as numbers, and the missing value as the number 0 too: it drew that square in the color of '0'.
    await runSpec(page, byCode(['0', '1', '2', null], { colorMapDomain: ['0', '1', '2'] }, { invalidValueColor: '#ff00ff' }));
    const [missing] = await meanXOf(page, ['#ff00ff'], 'the square without a code in invalidValueColor');
    expect(missing - xs[2], 'the square without a code is the eastmost').toBeGreaterThan(20);
});

// A raster of codes, as a raster of land cover holds them: four columns over `area`, whose cells hold the codes 1, 2, 3
// and 7 from west to east, in a GeoTIFF the test makes.
const codes: DataSourceSpec = {
    type: 'geotiff', outputTableName: 'codes',
    geotiffFileUrl: geotiffUrl(4, 4, [-74.0, 40.735, -73.96, 40.775], (column) => [1, 2, 3, 7][column]),
};
function codesWith(layer: Partial<MapLayerSpec>): UrbanSpec {
    return { data: [codes], map: { layerRefs: [{ dataRef: 'codes', ...layer }] } };
}

test("draws the cells of a raster whose codes its colorMapDomain names in schemeObservable10, in the domain's order, when the layer names no scheme", async ({ page }) => {
    // A raster that names schemeObservable10 draws each cell whose code an entry of colorMapDomain names, as '3' names
    // 3, in the scheme's color for that entry, and leaves the cells of code 7 out. Without a scheme, the layer takes the
    // same scheme, by the same path. Without one, the adapter handed autk-map no color map: it kept interpolateReds over
    // the lowest and highest codes, 1 and 7, read neither the domain nor its order, drew every cell, none in the scheme's
    // colors, and showed no legend.
    const domain = ['1', '2', '3'];
    const colors = ['#4269d0', '#efb118', '#ff725c'];
    await runSpec(page, codesWith({ colorMapDomain: domain, colorMapInterpolator: scheme('schemeObservable10') }));
    const named = await page.evaluate(() => window.rasterCells('map0', 'codes'));
    await runSpec(page, codesWith({ colorMapDomain: domain }));
    const cells = await page.evaluate(() => window.rasterCells('map0', 'codes'));
    expect(cells.rgba, 'the cells as the layer that names schemeObservable10 draws them').toEqual(named.rgba);
    // autk-map holds the scheme over the domain, and shows it in the legend, as for a layer that names it.
    expect((await layerById(page)).codes).toMatchObject({ isColorMap: true, interpolator: 'schemeObservable10', domain, labels: domain });
    // Each cell of code 1, 2 or 3 takes the scheme's first, second or third color, opaque; a cell of code 7 is not drawn.
    // autk-db lays out the band from the south, row by row, so the codes run 1, 2, 3, 7 in each row.
    const rgba: Record<number, number[]> = { 1: [0x42, 0x69, 0xd0, 255], 2: [0xef, 0xb1, 0x18, 255], 3: [0xff, 0x72, 0x5c, 255], 7: [0, 0, 0, 0] };
    expect(cells.values.map((code, i) => [code, ...cells.rgba.slice(i * 4, i * 4 + 4)]))
        .toEqual(Array.from({ length: 16 }, (_, i) => [[1, 2, 3, 7][i % 4], ...rgba[[1, 2, 3, 7][i % 4]]]));
    // On the canvas, the three colors lie on the columns of codes 1, 2 and 3, west to east. With the domain reversed, the
    // first color lies where the third did, and the third where the first did.
    const [first, second, third] = await meanXOf(page, colors, `${colors.join(', ')} with the domain ${domain.join(', ')}`);
    expect(second - first, 'the columns of codes 1 and 2 lie apart').toBeGreaterThan(40);
    expect(third - second, 'the columns of codes 2 and 3 lie apart').toBeGreaterThan(40);
    await runSpec(page, codesWith({ colorMapDomain: ['3', '2', '1'] }));
    expect((await layerById(page)).codes.domain).toEqual(['3', '2', '1']);
    const [reversedFirst, , reversedThird] = await meanXOf(page, colors, `${colors.join(', ')} with the domain 3, 2, 1`);
    expect(Math.abs(reversedFirst - third), 'reversed, the first color marks the cells of code 3').toBeLessThan(4);
    expect(Math.abs(reversedThird - first), 'reversed, the third color marks the cells of code 1').toBeLessThan(4);
});

test('refuses colorMapCenter and colorMapReverse with colorMapDomain on a raster layer, whatever its scheme', async ({ page }) => {
    // A raster colored by the categories of its colorMapDomain draws each cell by its code, in the domain's order, and
    // has no scale of numbers to center or reverse. Taken, both did nothing with a categorical scheme, named or the
    // default: the cells kept the domain's order. With another scheme, every cell, of code 7 too, was drawn on a scale
    // of numbers, and the domain was read as no categories.
    const refused = (layer: Partial<MapLayerSpec>, message: string) =>
        expect(runSpec(page, codesWith(layer))).rejects.toThrow(`Layer "codes": ${message}`);
    const center = 'set colorMapCenter or colorMapDomain, not both.';
    const reverse = "set colorMapReverse or colorMapDomain, not both: with a categorical scheme, reverse colorMapDomain's order instead.";
    for (const colorMapInterpolator of [undefined, scheme('schemeObservable10'), scheme('interpolateViridis')]) {
        const categories: Partial<MapLayerSpec> = { colorMapDomain: ['1', '2', '3'], ...(colorMapInterpolator && { colorMapInterpolator }) };
        await refused({ ...categories, colorMapCenter: 2 }, center);
        await refused({ ...categories, colorMapReverse: true }, reverse);
    }
});

// An image of class colors, as a map of sidewalks comes: two cells across and two down over `area`, red where the column
// and the row from the south are the same and blue elsewhere, in an RGB GeoTIFF the test makes.
const classImage: DataSourceSpec = {
    type: 'geotiff', outputTableName: 'classes',
    geotiffFileUrl: rgbGeotiffUrl(2, 2, [-74.0, 40.735, -73.96, 40.775], (column, row) => (column === row ? [255, 0, 0] : [0, 0, 255])),
};

test('draws the classes of an RGB image of class colors in their colors, and lists them in the legend', async ({ page }) => {
    const layer: MapLayerSpec = {
        dataRef: 'classes', rgbBands: ['band_1', 'band_2', 'band_3'],
        colorMapDomain: ['sidewalk', 'road'], colorMapCategoryColors: ['#ff0000', '#0000ff'],
    };
    for (const legend of [undefined, true]) {
        await runSpec(page, { data: [classImage], map: { layerRefs: [{ ...layer, ...(legend && { legend }) }] } });
        // autk-map decodes each cell's color into its class, the first of colorMapDomain for red, and draws the class in
        // its color. autk-db lays out the bands from the south, so the cells run red, blue, blue, red.
        const cells = await page.evaluate(() => window.rasterCells('map0', 'classes'));
        expect(cells.values, `codes, legend ${legend}`).toEqual([0, 1, 1, 0]);
        expect(cells.rgba, `colors, legend ${legend}`).toEqual([[255, 0, 0, 255], [0, 0, 255, 255], [0, 0, 255, 255], [255, 0, 0, 255]].flat());
        // The layer is colored by its classes, which the legend lists. The decode put back the flag the image was made
        // with, false: with legend: true the run failed, saying the layer was drawn in one color, and without it the
        // legend did not show.
        expect((await layerById(page)).classes, `layer, legend ${legend}`)
            .toMatchObject({ isColorMap: true, domain: ['sidewalk', 'road'], labels: ['sidewalk', 'road'] });
        expect(await page.evaluate(() => window.legend()), `legend ${legend}`).toEqual({ title: 'classes', labels: ['sidewalk', 'road'], visible: true });
    }
});

test('draws an RGB image in true color, red, green and blue from the bands rgbBands names, and refuses a legend on it', async ({ page }) => {
    // Four cells of bytes, west to east and then south to north, none at 0 or 255.
    const pixels = [[200, 30, 10], [40, 220, 60], [90, 120, 240], [10, 20, 30]];
    const image: DataSourceSpec = {
        type: 'geotiff', outputTableName: 'image',
        geotiffFileUrl: rgbGeotiffUrl(2, 2, [-74.0, 40.735, -73.96, 40.775], (column, row) => pixels[row * 2 + column]),
    };
    const spec = (options: Partial<MapLayerSpec>): UrbanSpec =>
        ({ data: [image], map: { layerRefs: [{ dataRef: 'image', rgbBands: ['band_3', 'band_1', 'band_2'], ...options }] } });
    await runSpec(page, spec({}));
    // Red comes from the third band, green from the first and blue from the second, each byte drawn as it is, opaque:
    // bytes take no stretch, though no cell reaches 0 or 255.
    const cells = await page.evaluate(() => window.rasterCells('map0', 'image'));
    expect(cells.rgba.map((value) => Math.round(value))).toEqual(pixels.flatMap(([red, green, blue]) => [blue, red, green, 255]));
    expect((await layerById(page)).image.isColorMap).toBe(false);
    // A true color image has no color scale to show. The run refused legend: true saying the layer was drawn in one
    // color, and took isColorMap: true, which autk-map turned off without a word.
    const refusal = 'Layer "image": rgbBands draws the three bands as a true color image, which has no color scale, so it takes no legend and no isColorMap: true.';
    for (const options of [{ legend: true }, { isColorMap: true }])
        await expect(runSpec(page, spec(options)), JSON.stringify(options)).rejects.toThrow(refusal);
});

// Raster layers: the gallery's 30 x 30 noise heatmap, drawn over its neighborhoods.
const scheme = (name: string) => name as unknown as ColorMapInterpolator;
function heatmapWith(options: Partial<MapLayerSpec>): UrbanSpec {
    return {
        ...heatmapGeojson,
        map: { layerRefs: [{ dataRef: 'neighborhoods' }, { dataRef: 'heatmap', getFnv: 'count.noise', ...options }] },
    };
}

async function heatmapLayer(page: Page, canvasId = 'map0', layerId = 'heatmap') {
    const layer = (await layerById(page, canvasId))[layerId];
    const { values } = await page.evaluate(({ canvasId, layerId }) => window.rasterCells(canvasId, layerId), { canvasId, layerId });
    const finite = values.filter(Number.isFinite);
    expect(finite.length).toBeGreaterThan(0);
    return { layer, finite, min: Math.min(...finite), max: Math.max(...finite) };
}

/**
 * Counts the cells with a value of a raster layer (the heatmap on map0 unless named) whose color is not the
 * scheme's color for that value over *domain*.
 */
function cellsOffScheme(
    page: Page, interpolator: string, domain: number[], canvasId = 'map0', layerId = 'heatmap',
): Promise<{ colored: number; off: number }> {
    return page.evaluate(({ interpolator, domain, canvasId, layerId }) => {
        const { values, rgba } = window.rasterCells(canvasId, layerId);
        let colored = 0;
        let off = 0;
        values.forEach((value, i) => {
            if (!Number.isFinite(value)) return;
            colored++;
            const c = window.schemeColor(value, interpolator, domain);
            if (rgba[i * 4] !== c.r || rgba[i * 4 + 1] !== c.g || rgba[i * 4 + 2] !== c.b) off++;
        });
        return { colored, off };
    }, { interpolator, domain, canvasId, layerId });
}

function expectDomain(actual: Array<number | string> | undefined, expected: number[]) {
    expect(actual?.length, `domain ${JSON.stringify(actual)}`).toBe(expected.length);
    expected.forEach((value, i) => expect(Number(actual![i])).toBeCloseTo(value, 6));
}

test('colors a raster in its scheme, cells and legend labels', async ({ page }) => {
    await runSpec(page, heatmapWith({ colorMapInterpolator: scheme('interpolateViridis') }));
    const { layer, min, max } = await heatmapLayer(page);
    expect(min).toBeLessThan(max);
    expect(layer.interpolator).toBe('interpolateViridis');
    expect(layer.domain).toEqual([min, max]);
    const labels = await page.evaluate((domain) => window.domainLabels(domain), [min, max]);
    expect(layer.labels).toEqual(labels);
    expect(await page.evaluate(() => window.legend())).toEqual({ title: 'heatmap', labels, visible: true });
    // Every cell with a value is colored on the scheme, not in autk-map's default reds.
    const cells = await cellsOffScheme(page, 'interpolateViridis', [min, max]);
    expect(cells.colored).toBeGreaterThan(0);
    expect(cells.off).toBe(0);

    // isColorMap: false hides the legend; the cells keep the scheme.
    await runSpec(page, heatmapWith({ colorMapInterpolator: scheme('interpolateViridis'), isColorMap: false }));
    const hidden = await heatmapLayer(page);
    expect(hidden.layer.isColorMap).toBe(false);
    expect((await page.evaluate(() => window.legend()))?.visible).toBe(false);
    expect((await cellsOffScheme(page, 'interpolateViridis', [hidden.min, hidden.max])).off).toBe(0);
});

/** The heatmap cells with a value, each as its value and the opacity autk-map gave it (0..255). */
function cellOpacities(page: Page): Promise<Array<{ value: number; alpha: number }>> {
    return page.evaluate(() => {
        const { values, rgba } = window.rasterCells('map0', 'heatmap');
        return values.flatMap((value, i) => (Number.isFinite(value) ? [{ value, alpha: rgba[i * 4 + 3] }] : []));
    });
}

test('passes a raster transfer function to autk-map', async ({ page }) => {
    // autk-map's default (far-zero around 0) draws cells near 0 faint or clear.
    await runSpec(page, heatmapWith({ colorMapInterpolator: scheme('interpolateViridis') }));
    const faint = await cellOpacities(page);
    expect(faint.some((cell) => cell.alpha < 255)).toBe(true);

    // opacityMin 1 draws every cell with a value fully opaque.
    await runSpec(page, heatmapWith({ colorMapInterpolator: scheme('interpolateViridis'), transferFunction: { opacityMin: 1, opacityMax: 1 } }));
    const opaque = await cellOpacities(page);
    expect(opaque.length).toBe(faint.length);
    expect(opaque.filter((cell) => cell.alpha !== 255)).toEqual([]);
    expect((await cellsOffScheme(page, 'interpolateViridis', (await heatmapLayer(page)).layer.domain as number[])).off).toBe(0);

    // linear mode from 0.2: the lowest value is drawn at 20% opacity, the highest at 100%.
    await runSpec(page, heatmapWith({ transferFunction: { mode: 'linear', opacityMin: 0.2, opacityMax: 1 } }));
    const linear = await cellOpacities(page);
    const lowest = Math.min(...linear.map((cell) => cell.value));
    const highest = Math.max(...linear.map((cell) => cell.value));
    expect(new Set(linear.filter((cell) => cell.value === lowest).map((cell) => cell.alpha))).toEqual(new Set([51]));
    expect(new Set(linear.filter((cell) => cell.value === highest).map((cell) => cell.alpha))).toEqual(new Set([255]));
});

test('centers and reverses a raster color scale', async ({ page }) => {
    // Centered: from the center less the farthest value's distance to it, to the center plus that distance.
    await runSpec(page, heatmapWith({ colorMapInterpolator: scheme('interpolateRdBu'), colorMapCenter: 25 }));
    const centered = await heatmapLayer(page);
    const reach = Math.max(...centered.finite.map((v) => Math.abs(v - 25)));
    expectDomain(centered.layer.domain, [25 - reach, 25, 25 + reach]);
    const centeredDomain = centered.layer.domain as number[];
    expect(centered.layer.labels).toEqual(await page.evaluate((d) => window.domainLabels(d), centeredDomain));
    expect((await page.evaluate(() => window.legend()))?.labels).toEqual(centered.layer.labels);
    expect((await cellsOffScheme(page, 'interpolateRdBu', centeredDomain)).off).toBe(0);

    // Reversed: the scheme runs from the highest value to the lowest, so the highest cell takes its first color.
    await runSpec(page, heatmapWith({ colorMapInterpolator: scheme('interpolateViridis'), colorMapReverse: true }));
    const reversed = await heatmapLayer(page);
    expect(reversed.layer.domain).toEqual([reversed.max, reversed.min]);
    expect((await cellsOffScheme(page, 'interpolateViridis', [reversed.max, reversed.min])).off).toBe(0);
    const { highest, first } = await page.evaluate((max) => {
        const { values, rgba } = window.rasterCells('map0', 'heatmap');
        const i = values.indexOf(max);
        return { highest: rgba.slice(i * 4, i * 4 + 3), first: window.schemeColor(0, 'interpolateViridis', [0, 1]) };
    }, reversed.max);
    expect(highest).toEqual([first.r, first.g, first.b]);

    // Both, as a difference map draws: centered on 0 and reversed, so on RdBu red is the highest.
    await runSpec(page, heatmapWith({ colorMapInterpolator: scheme('interpolateRdBu'), colorMapCenter: 0, colorMapReverse: true }));
    const difference = await heatmapLayer(page);
    const far = Math.max(...difference.finite.map((v) => Math.abs(v)));
    expectDomain(difference.layer.domain, [far, 0, -far]);
    expect((await cellsOffScheme(page, 'interpolateRdBu', difference.layer.domain as number[])).off).toBe(0);
});

// The same points counted within 400 m of each cell instead of 1000 m: the same grid, with lower counts.
const nearHeatmap: DataSourceSpec = {
    type: 'heatmap',
    joinDataRef: 'noise',
    near: { distance: 400 },
    outputTableName: 'heatmap_near',
    grid: { rows: 30, columns: 30 },
    groupBy: [{ column: 'Unique Key', aggregateFn: 'count' }],
};

/** The heatmap on map0 and the 400 m heatmap on map1, both on Viridis, with *options*. */
function twoHeatmapsWith(options: Partial<MapLayerSpec>): UrbanSpec {
    const layer = (dataRef: string): MapLayerSpec => ({ dataRef, getFnv: 'count.noise', colorMapInterpolator: scheme('interpolateViridis'), ...options });
    return {
        data: [...(heatmapGeojson.data ?? []), nearHeatmap],
        map: [{ layerRefs: [layer('heatmap')] }, { layerRefs: [layer('heatmap_near')] }],
    };
}

/** A raster layer's colors: each cell value's RGB as `r,g,b`, and the opacity (0..255) of every cell with a value. */
function rasterColors(page: Page, canvasId: string, layerId: string): Promise<{ rgb: Record<string, string>; alphas: number[] }> {
    return page.evaluate(({ canvasId, layerId }) => {
        const { values, rgba } = window.rasterCells(canvasId, layerId);
        const rgb: Record<string, string> = {};
        const alphas: number[] = [];
        values.forEach((value, i) => {
            if (!Number.isFinite(value)) return;
            rgb[String(value)] = rgba.slice(i * 4, i * 4 + 3).join(',');
            alphas.push(rgba[i * 4 + 3]);
        });
        return { rgb, alphas };
    }, { canvasId, layerId });
}

/** The values two rasters both hold that they color differently, and how many values they both hold. */
function sharedValues(a: Record<string, string>, b: Record<string, string>) {
    const shared = Object.keys(a).filter((value) => value in b);
    return { count: shared.length, colorsDiffer: shared.filter((value) => a[value] !== b[value]) };
}

test('colors two rasters with different value ranges alike over one colorMapRange', async ({ page }) => {
    // Each raster on its own scale: a count both rasters hold is colored differently on the two maps.
    await runSpec(page, twoHeatmapsWith({}));
    const wide = await heatmapLayer(page, 'map0', 'heatmap');
    const near = await heatmapLayer(page, 'map1', 'heatmap_near');
    expect(near.max).toBeLessThan(wide.max - 1);
    expect(wide.layer.domain).toEqual([wide.min, wide.max]);
    expect(near.layer.domain).toEqual([near.min, near.max]);
    const apart = sharedValues((await rasterColors(page, 'map0', 'heatmap')).rgb, (await rasterColors(page, 'map1', 'heatmap_near')).rgb);
    expect(apart.colorsDiffer.length).toBeGreaterThan(0);

    // One range on both, ending between their highest counts, with every cell opaque as Curio draws rasters:
    // both maps color each value over the range, so a count has one color on both.
    const range: [number, number] = [0, Math.round((near.max + wide.max) / 2)];
    await runSpec(page, twoHeatmapsWith({ colorMapRange: range, transferFunction: { opacityMin: 1, opacityMax: 1 } }));
    const labels = await page.evaluate((domain) => window.domainLabels(domain), range);
    for (const [canvasId, layerId] of [['map0', 'heatmap'], ['map1', 'heatmap_near']]) {
        const { layer } = await heatmapLayer(page, canvasId, layerId);
        expect(layer.domain, layerId).toEqual(range);
        expect(layer.labels, layerId).toEqual(labels);
        expect((await cellsOffScheme(page, 'interpolateViridis', range, canvasId, layerId)).off, layerId).toBe(0);
    }
    const wideColors = await rasterColors(page, 'map0', 'heatmap');
    const nearColors = await rasterColors(page, 'map1', 'heatmap_near');
    const together = sharedValues(wideColors.rgb, nearColors.rgb);
    expect(together.count).toBeGreaterThan(1);
    expect(together.colorsDiffer).toEqual([]);
    expect([...wideColors.alphas, ...nearColors.alphas].filter((alpha) => alpha !== 255)).toEqual([]);
});

test('centers and reverses a raster color scale within its colorMapRange, and draws a range without a scheme', async ({ page }) => {
    // With a center: from the range's low through the center to its high, whatever the cell values.
    await runSpec(page, heatmapWith({ colorMapInterpolator: scheme('interpolateRdBu'), colorMapRange: [-40, 160], colorMapCenter: 20 }));
    const centered = await heatmapLayer(page);
    expect(centered.layer.domain).toEqual([-40, 20, 160]);
    expect(centered.layer.labels).toEqual(await page.evaluate((domain) => window.domainLabels(domain), [-40, 20, 160]));
    expect((await page.evaluate(() => window.legend()))?.labels).toEqual(centered.layer.labels);
    expect((await cellsOffScheme(page, 'interpolateRdBu', [-40, 20, 160])).off).toBe(0);

    // Reversed: from the range's high through the center to its low.
    await runSpec(page, heatmapWith({ colorMapInterpolator: scheme('interpolateRdBu'), colorMapRange: [-40, 160], colorMapCenter: 20, colorMapReverse: true }));
    expect((await heatmapLayer(page)).layer.domain).toEqual([160, 20, -40]);
    expect((await cellsOffScheme(page, 'interpolateRdBu', [160, 20, -40])).off).toBe(0);

    // Reversed without a center, on a sequential scheme: from the range's high to its low.
    await runSpec(page, heatmapWith({ colorMapInterpolator: scheme('interpolateViridis'), colorMapRange: [5, 50], colorMapReverse: true }));
    expect((await heatmapLayer(page)).layer.domain).toEqual([50, 5]);
    expect((await cellsOffScheme(page, 'interpolateViridis', [50, 5])).off).toBe(0);

    // A range alone colors the raster over it in autk-map's own scheme, and shows its legend.
    await runSpec(page, heatmapWith({ colorMapRange: [0, 100] }));
    const plain = await heatmapLayer(page);
    expect(plain.layer).toMatchObject({ isColorMap: true, domain: [0, 100] });
    expect((await page.evaluate(() => window.legend()))?.visible).toBe(true);
    if (!plain.layer.interpolator) throw Error('Expected the default raster interpolator');
    expect((await cellsOffScheme(page, plain.layer.interpolator, [0, 100])).off).toBe(0);
});

test('loads a GeoTIFF as a raster layer', async ({ page }) => {
    // Like heatmaps, rasters are drawn on the map but not listed in the summary's tables. A vector layer over the
    // same area comes first, so it sets the map's origin; a raster loaded first sets it at its own middle.
    const area = { type: 'Polygon' as const, coordinates: [[[-43.2, -22.95], [-43.0, -22.95], [-43.0, -22.8], [-43.2, -22.8], [-43.2, -22.95]]] };
    await runSpec(page, {
        data: [
            { type: 'geotiff', outputTableName: 'lst', geotiffFileUrl: '/data/niteroi_lst_verao_2001_2024.tif' },
            { type: 'geojson', outputTableName: 'area', geojsonObject: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: area, properties: {} }] } },
        ],
        map: { layerRefs: [{ dataRef: 'area' }, { dataRef: 'lst', colorMapInterpolator: scheme('interpolateYlOrRd') }] },
    });
    const layers = await page.evaluate(() => window.mapLayers('map0'));
    expect(layers.map((layer) => layer.type)).toEqual(['polygons', 'raster']);
    expect(layers[1].domain).toEqual([expect.any(Number), expect.any(Number)]);
    await expectDrawn(page, 'map0');
});

test('draws a map whose only layer is a raster, from the middle of the raster, where autk-map 4.1.1 put its origin at [0, 0]', async ({ page }) => {
    // autk-map draws every layer of a map from one origin, the middle of the geometries of the first collection it loads.
    // A raster's one feature has no geometry, so autk-map before urban-toolkit/autark#125 put the origin at [0, 0], some
    // 9,600 km from a raster of Manhattan, and drew an empty canvas.
    await runSpec(page, { ...heatmapGeojson, map: { layerRefs: [{ dataRef: 'heatmap', getFnv: 'count.noise' }] } });
    await expectDrawn(page, 'map0');
    const [west, south, east, north] = await page.evaluate(() => window.handedBbox('map0', 'heatmap'));
    expect(await page.evaluate(() => window.mapOrigin('map0'))).toEqual([(west + east) * 0.5, (south + north) * 0.5]);
});

test("keeps a map's origin where its first vector layer puts it, with a raster after it", async ({ page }) => {
    // The origin comes from the first collection autk-map loads, so a raster after a vector layer leaves it there.
    await runSpec(page, { ...heatmapGeojson, map: { layerRefs: [{ dataRef: 'noise' }] } });
    const fromPoints = await page.evaluate(() => window.mapOrigin('map0'));
    await runSpec(page, { ...heatmapGeojson, map: { layerRefs: [{ dataRef: 'noise' }, { dataRef: 'heatmap', getFnv: 'count.noise' }] } });
    expect(await page.evaluate(() => window.mapOrigin('map0'))).toEqual(fromPoints);
    // The raster's middle lies elsewhere, so the origin is the points' and not the raster's.
    const [west, south, east, north] = await page.evaluate(() => window.handedBbox('map0', 'heatmap'));
    expect(fromPoints).not.toEqual([(west + east) * 0.5, (south + north) * 0.5]);
});

test('draws the band of a raster that getFnv names, refuses one that names none of several, and draws a raster of one band', async ({ page }) => {
    // The temperature GeoTIFF holds 24 bands, one a year from 2001 to 2024. A name that matched no band drew band_1,
    // 2001's, without a word.
    const area = { type: 'Polygon' as const, coordinates: [[[-43.2, -22.95], [-43.0, -22.95], [-43.0, -22.8], [-43.2, -22.8], [-43.2, -22.95]]] };
    const temperatureBy = (getFnv: string): UrbanSpec => ({
        data: [
            { type: 'geotiff', outputTableName: 'lst', geotiffFileUrl: '/data/niteroi_lst_verao_2001_2024.tif' },
            { type: 'geojson', outputTableName: 'area', geojsonObject: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: area, properties: {} }] } },
        ],
        map: { layerRefs: [{ dataRef: 'area' }, { dataRef: 'lst', title: 'Temperature', getFnv }] },
    });
    const bands = Array.from({ length: 24 }, (_, i) => `band_${i + 1}`).join(', ');
    await expect(runSpec(page, temperatureBy('band_25')))
        .rejects.toThrow(`Layer "Temperature": getFnv "band_25" names none of its 24 bands: ${bands}.`);
    await expect(runSpec(page, temperatureBy('temperature.2024'))).rejects.toThrow('getFnv "temperature.2024" names none of its 24 bands');

    // A band by its id: the layer draws 2024's values, not 2001's.
    await runSpec(page, temperatureBy('band_24'));
    const drawn = await page.evaluate(() => window.rasterCells('map0', 'Temperature').values);
    expect(drawn).toEqual(await page.evaluate(() => window.handedBand('map0', 'Temperature', 'band_24')));
    expect(drawn).not.toEqual(await page.evaluate(() => window.handedBand('map0', 'Temperature', 'band_1')));

    // A heatmap of one band draws it, whatever getFnv names: autk-db labels it count_noise.
    await runSpec(page, heatmapWith({ getFnv: 'sum.noise' }));
    await heatmapLayer(page);
});

test('draws a GeoJSON polygon layer as parks when layerType says so', async ({ page }) => {
    const square = { type: 'Polygon' as const, coordinates: [[[-74.01, 40.70], [-74.0, 40.70], [-74.0, 40.71], [-74.01, 40.71], [-74.01, 40.70]]] };
    await runSpec(page, {
        data: [{
            type: 'geojson', outputTableName: 'g', layerType: 'parks',
            geojsonObject: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: square, properties: {} }] },
        }],
        map: { layerRefs: [{ dataRef: 'g' }] },
    });
    expect((await page.evaluate(() => window.mapLayers('map0'))).map((layer) => layer.type)).toEqual(['parks']);
});

test("draws a layer's table as another type of its kind of geometry with layerType, and refuses a type of another kind", async ({ page }) => {
    // A style in which each type has a color of its own, so each layer shows in the color of the type it is drawn as.
    const palette = {
        background: '#ffffff', surface: '#ff0000', parks: '#00ff00', water: '#0000ff', roads: '#ff00ff',
        buildings: '#00ffff', points: '#808000', polylines: '#800080', polygons: '#008080',
    };
    // A row of footprints loaded as a buildings table, and a row of squares 50 m tall loaded as polygons.
    const row = (name: string, y: number, properties: Record<string, unknown>, layerType?: 'buildings'): DataSourceSpec => ({
        type: 'geojson', outputTableName: name, ...(layerType && { layerType }),
        geojsonObject: {
            type: 'FeatureCollection',
            features: [0, 1, 2].map((i) => {
                const x = -73.99 + i * 0.004;
                return {
                    type: 'Feature' as const, properties: { id: i, ...properties },
                    geometry: { type: 'Polygon' as const, coordinates: [[[x, y], [x + 0.002, y], [x + 0.002, y + 0.002], [x, y + 0.002], [x, y]]] },
                };
            }),
        },
    });
    const footprints = row('footprints', 40.768, { height: 20 }, 'buildings');
    const towers = row('towers', 40.739, { height: 50 });
    await runSpec(page, {
        data: [area, zones, blocks, lots, paths, footprints, towers],
        map: {
            style: palette,
            layerRefs: [
                { dataRef: 'zones', layerType: 'parks' },
                { dataRef: 'blocks', layerType: 'water' },
                { dataRef: 'lots', layerType: 'surface' },
                { dataRef: 'paths', layerType: 'roads', width: 60 },
                { dataRef: 'footprints', layerType: 'polygons' },
                { dataRef: 'towers', layerType: 'buildings' },
            ],
        },
    });
    const types = Object.fromEntries((await mapLayers(page)).map((layer) => [layer.id, layer.type]));
    expect(types).toEqual({ zones: 'parks', blocks: 'water', lots: 'surface', paths: 'roads', footprints: 'polygons', towers: 'buildings' });
    expect(await pixelsIn(page, palette.parks, 'polygons as parks')).toBeGreaterThan(400);
    expect(await pixelsIn(page, palette.water, 'polygons as water')).toBeGreaterThan(400);
    expect(await pixelsIn(page, palette.surface, 'polygons as surface')).toBeGreaterThan(400);
    expect(await pixelsIn(page, palette.roads, 'lines as roads')).toBeGreaterThan(100);
    expect(await pixelsIn(page, palette.polygons, 'buildings flat as polygons')).toBeGreaterThan(100);
    expect(await pixelsIn(page, palette.polylines, 'no line drawn as polylines')).toBe(0);
    // The polygons drawn as buildings rise to their heights.
    expect(await page.evaluate(() => window.buildingTops('map0', 'towers'))).toEqual([50, 50, 50]);

    // A type of another kind of geometry is refused before autk-map draws nothing for it.
    const refused = (layerRef: MapLayerSpec, message: string) => expect(runSpec(page, {
        data: [area, zones, paths, spots], map: { layerRefs: [layerRef] },
    })).rejects.toThrow(message);
    await refused({ dataRef: 'zones', layerType: 'points' },
        'Layer "zones": layerType "points" cannot draw the table "zones", a polygons table: a table of polygons is drawn as polygons, surface, parks, water or buildings.');
    await refused({ dataRef: 'paths', layerType: 'parks' },
        'Layer "paths": layerType "parks" cannot draw the table "paths", a polylines table: a table of lines is drawn as polylines or roads.');
    await refused({ dataRef: 'spots', layerType: 'polygons' },
        'Layer "spots": layerType "polygons" cannot draw the table "spots", a points table: a table of points is drawn as points.');
    await expect(runSpec(page, heatmapWith({ layerType: 'polygons' })))
        .rejects.toThrow('Layer "heatmap": layerType "polygons" cannot draw the table "heatmap", a raster table: a raster table is drawn as raster.');
});

test('writes a compute pass into a new table and leaves its source alone', async ({ page }) => {
    const { tables } = await runSpec(page, {
        data: [{ type: 'geojson', geojsonFileUrl: '/data/mnt_neighs.geojson', outputTableName: 'neighborhoods' }],
        compute: [{
            dataRef: 'neighborhoods',
            attributes: { x: 'shape_area', y: 'shape_leng' },
            outputColumnName: 'result',
            wgslFunction: 'return (4.0 * 3.1415927 * x) / (y * y);',
            outputTableName: 'compactness',
        }],
        map: { layerRefs: [{ dataRef: 'compactness', getFnv: 'compute.result', getFnvType: 'quantitative', defaultFnv: 0 }] },
    });
    expect(tables.compactness.features).toBe(tables.neighborhoods.features);
    expect(await page.evaluate(() => window.valueAt('compactness', 0, 'compute.result'))).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.valueAt('neighborhoods', 0, 'compute.result'))).toBeUndefined();
    expect((await page.evaluate(() => window.mapLayers('map0'))).map((layer) => layer.type)).toEqual(['polygons']);
    await expectDrawn(page, 'map0');
});

test('runs a render compute pass into a new table', async ({ page }) => {
    const { tables } = await runSpec(page, {
        ...boxSpec({ bbox: BOX }),
        compute: [{
            type: 'render',
            outputTableName: 'visibility',
            layers: [{ id: 'buildings', dataRef: 'box_buildings', type: 'buildings' }, { id: 'roads', dataRef: 'box_roads', type: 'roads' }],
            viewpoints: { dataRef: 'box_buildings', sampling: { directions: 4 } },
            aggregation: { type: 'classes', includeBackground: true },
            tileSize: 64,
        }],
        map: { layerRefs: [{ dataRef: 'box_surface' }, { dataRef: 'visibility' }] },
    });
    expect(tables.visibility.features).toBe(tables.box_buildings.features);
    const render = await page.evaluate(() => window.valueAt('visibility', 0, 'compute.render'));
    expect(render, 'compute.render of the first viewpoint').toMatchObject({ sampleCount: 4, classes: { buildings: expect.any(Number), background: expect.any(Number) } });
    expect(await page.evaluate(() => window.valueAt('box_buildings', 0, 'compute.render'))).toBeUndefined();
    expect((await page.evaluate(() => window.mapLayers('map0'))).map((layer) => [layer.id, layer.type])).toEqual([['box_surface', 'surface'], ['visibility', 'buildings']]);
});

test('renders from a viewpoint at its own height, which autk-db keeps, from a source in meters or in degrees', async ({ page }) => {
    // Two walls 150 m tall and 500 m long, 100 m apart, and an eye midway that looks straight up through a lens of 90
    // degrees. On the ground a wall 50 m away and 150 m tall hides all but 50 of every 150 m across the view, about a third
    // of the frame. At 50 m up, the walls rise 100 m above the eye and hide half of it.
    const walls = scene('walls', [[block(-90, -50, -250, 250), { height: 150 }], [block(50, 90, -250, 250), { height: 150 }]], 'buildings');
    const eyes = scene('eyes', [[eye(0, 0, 0)], [eye(0, 0, 50)]]);
    // The same two eyes in degrees, which autk-db transforms as it loads them.
    const inDegrees: CustomDataSourceSpec = {
        type: 'geojson', outputTableName: 'eyes_in_degrees',
        geojsonObject: { type: 'FeatureCollection', features: [0, 50].map((z) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [-74.0134515834214, 40.712764850600436, z] } })) },
    };
    const skyFrom = (dataRef: string): ComputeSpec => ({
        type: 'render', outputTableName: `sky_${dataRef}`, layers: [{ id: 'walls', dataRef: 'walls', type: 'buildings' }],
        viewpoints: { dataRef, sampling: { pitchDeg: 90 } }, aggregation: { type: 'classes', includeBackground: true, backgroundLayerType: 'sky' },
    });
    await runSpec(page, { workspaces: inMeters, data: [ground, walls, eyes, inDegrees], compute: [skyFrom('eyes'), skyFrom('eyes_in_degrees')] });
    for (const table of ['eyes', 'eyes_in_degrees']) {
        const heights = await page.evaluate(async (name) =>
            (await window.grammar.data[name]).features.map((feature) => (feature.geometry as { coordinates: number[] }).coordinates[2]), table);
        expect(heights, `the heights of ${table} in autk-db`).toEqual([0, 50]);
        expect(await valuesOf(page, `sky_${table}`, 2, 'compute.render.classes.sky'), table).toEqual([0.34375, 0.5]);
    }
});

test('looks the way of each row and counts by class, or refuses both when the installed autk-compute can do neither', async ({ page }) => {
    // A tower to the north of the eye and one to the east, and a row for each way. Autark 5.0.0's autk-compute knows neither
    // key and would have both rows look east and count both towers as buildings, without a word. One that can do both, as
    // that of tests/vendor (see impact.spec.ts), sees one tower from each row.
    const towers = scene('towers', [[block(-20, 20, 40, 50), { height: 90, name: 'north' }], [block(40, 50, -20, 20), { height: 90, name: 'east' }]], 'buildings');
    const views = scene('views', [[eye(0, 0, 45), { bearing: 0 }], [eye(0, 0, 45), { bearing: 90 }]]);
    const attempt = async (pass: Partial<ComputeSpec>): Promise<Array<Record<string, number>> | string> => {
        const layers = [{ id: 'towers', dataRef: 'towers', type: 'buildings' }];
        try {
            await runSpec(page, { workspaces: inMeters, data: [ground, towers, views], compute: [{ type: 'render', outputTableName: 'seen', layers, viewpoints: { dataRef: 'views' }, aggregation: { type: 'classes' }, ...pass } as ComputeSpec] });
        } catch (error) {
            return (error as Error).message;
        }
        return await valuesOf(page, 'seen', 2, 'compute.render.classes') as Array<Record<string, number>>;
    };
    // Each tower covers 32 of the 64 columns and all rows of its own look.
    const own = await attempt({ viewpoints: { dataRef: 'views', direction: { bearing: 'bearing' } } } as Partial<ComputeSpec>);
    if (typeof own === 'string') expect(own).toContain('Render pass "seen": the installed autk-compute cannot look its own way from each row. Take viewpoints.direction out, or install an Autark release that can.');
    else expect(own).toEqual([{ buildings: 0.5 }, { buildings: 0.5 }]);
    const byName = await attempt({ layers: [{ id: 'towers', dataRef: 'towers', type: 'buildings', classProperty: 'name' }], aggregation: { type: 'classes', by: 'class' } } as Partial<ComputeSpec>);
    if (typeof byName === 'string') expect(byName).toContain('Render pass "seen": the installed autk-compute cannot count by class. Take aggregation.by and each classProperty out, or install an Autark release that can.');
    else expect(byName).toEqual([{ north: 0, east: 0.5 }, { north: 0, east: 0.5 }]);
    // Refused by every autk-compute, before it is asked.
    expect(await attempt({ viewpoints: { dataRef: 'views', direction: { bearing: 'bearing' }, sampling: { directions: 4 } } } as Partial<ComputeSpec>))
        .toContain('Render pass "seen": viewpoints.direction gives each row its own looks: take out viewpoints.sampling.');
    // So is a pass that a host hands over without its viewpoints.
    expect(await attempt({ viewpoints: undefined } as unknown as Partial<ComputeSpec>)).toContain('Render pass "seen": viewpoints must be an object that names the table to look from, { dataRef }, not undefined.');
});

/** What the pass that wrote `table` says of each of its rows under `compute`, in the rows' order. */
function computedOf(page: Page, table: string): Promise<Array<Record<string, any>>> {
    return page.evaluate(async (name) => (await window.grammar.data[name]).features.map((row) => row.properties!.compute), table);
}

const skyLoss = { type: 'classes', includeBackground: true, backgroundLayerType: 'sky' } as const;

test('compares two cities by the types of their layers, each before and after, and draws and plots the change', async ({ page }) => {
    // An eye 500 m up looks north, at a wall 1,000 m tall over the right half of its view. A second eye looks past its side.
    const wall = scene('wall', [[block(0, 100, 50, 60), { height: 1000 }]], 'buildings');
    const hut = scene('hut', [[block(-5, 5, -60, -50), { height: 3 }]], 'buildings');
    const eyes = scene('eyes', [[eye(0, 0, 500), { view: 'under the wall' }], [eye(-400, 0, 500), { view: 'beside it' }]]);
    const north = { dataRef: 'eyes', sampling: { azimuthOffsetDeg: 90 } };
    const change = (outputTableName: string, layers: ImpactComputeSpec['layers'], more: Partial<ImpactComputeSpec> = {}): ComputeSpec =>
        ({ type: 'impact', outputTableName, layers, viewpoints: north, aggregation: skyLoss, ...more });
    const tower = { id: 'tower', dataRef: null, afterRef: 'wall', type: 'buildings' } as const;
    await runSpec(page, {
        workspaces: inMeters, data: [ground, wall, hut, eyes],
        compute: [
            // Nothing stands in the first city, which is all sky. Then a hut behind the eyes stands in both.
            change('alone', [tower]), change('with_hut', [tower, { id: 'hut', dataRef: 'hut', type: 'buildings' }]),
            change('razed', [{ ...tower, dataRef: 'wall', afterRef: null }]), change('equal', [{ ...tower, dataRef: 'wall' }], { limit: { classes: 0 } }),
            change('unmoved', [tower], { limit: { classes: 50 } }),
        ],
        map: { layerRefs: [{ dataRef: 'ground' }, { dataRef: 'alone', getFnv: 'compute.change_sky' }] },
        plot: { dataRef: 'alone', mark: 'table', axis: ['view', { startsWith: 'compute.', except: ['before_buildings', 'after_buildings', 'change_buildings', 'result_buildings'] }] },
    });
    const lost = {
        before_buildings: 0, after_buildings: 0.5, change_buildings: 50, result_buildings: 'gain', before_sky: 1, after_sky: 0.5, change_sky: -50, result_sky: 'loss',
    };
    const same = { before_buildings: 0, after_buildings: 0, change_buildings: 0, result_buildings: 'same', before_sky: 1, after_sky: 1, change_sky: 0, result_sky: 'same' };
    expect(await computedOf(page, 'alone')).toEqual([lost, same]);
    expect(await computedOf(page, 'with_hut')).toEqual([lost, same]);
    const [razed] = await computedOf(page, 'razed');
    expect(razed).toMatchObject({ before_sky: 0.5, after_sky: 1, change_sky: 50, result_sky: 'gain', before_buildings: 0.5, after_buildings: 0 });
    expect((await computedOf(page, 'equal')).map((row) => [row.change_sky, row.result_sky, row.change_buildings])).toEqual([[0, 'same', 0], [0, 'same', 0]]);
    expect((await computedOf(page, 'unmoved'))[0]).toMatchObject({ change_sky: -50, result_sky: 'same' });
    // The result is the table of the viewpoints: points on a map, and in a plot their columns and those of the pass. A table
    // writes a minus sign, and sorts by its first column.
    expect((await layerById(page)).alone).toMatchObject({ type: 'points', isColorMap: true });
    const cells = await page.evaluate(() => Array.from(document.querySelectorAll('#plot tr'), (row) => Array.from(row.children, (cell) => cell.textContent)));
    expect(cells).toEqual([['view', 'before_sky', 'after_sky', 'change_sky', 'result_sky'], ['beside it', '1', '1', '0', 'same'], ['under the wall', '1', '0.5', '\u221250', 'loss']]);
});

test('compares two cities whole, though autk-db cuts every later table to the one loaded first', async ({ page }) => {
    // An eye 500 m up looks north, at a wall 1,000 m tall over the right half of its view, which only the second city has.
    // Below the horizon it sees the ground from 500 m to 1,000 m away, 16 of the 64 rows of its frame. The first city, a hut
    // behind the eye, is the workspace's first table: autk-db keeps no wall and no eye, and of the ground what the hut stands on.
    // A row whose shape is empty draws nothing, as on a map.
    const hut: SceneRow = [block(-5, 5, -60, -50), { height: 3 }];
    const wall: SceneRow = [block(0, 100, 50, 60), { height: 1000 }];
    const empty: SceneRow = [{ type: 'Polygon', coordinates: [] }, { height: 9 }];
    await runSpec(page, {
        workspaces: inMeters, data: [scene('city', [hut], 'buildings'), scene('city_with_wall', [hut, empty, wall], 'buildings'), ground, scene('eyes', [[eye(0, 0, 500)]])],
        compute: [{
            type: 'impact', outputTableName: 'change', layers: [{ id: 'city', dataRef: 'city', afterRef: 'city_with_wall', type: 'buildings' }, { id: 'ground', dataRef: 'ground', type: 'polygons' }],
            viewpoints: { dataRef: 'eyes', sampling: { azimuthOffsetDeg: 90 } }, aggregation: skyLoss,
        }],
    });
    const kept = await page.evaluate(async () => Promise.all(['city_with_wall', 'eyes'].map(async (table) => (await window.dbLayer(table)).features.length)));
    expect(kept, "the rows of the second city and of the eyes in autk-db's own copies").toEqual([1, 0]);
    expect(await computedOf(page, 'change')).toEqual([{
        before_buildings: 0, after_buildings: 0.5, change_buildings: 50, result_buildings: 'gain', before_polygons: 0.25, after_polygons: 0.125, change_polygons: -12.5, result_polygons: 'loss',
        before_sky: 0.75, after_sky: 0.375, change_sky: -37.5, result_sky: 'loss',
    }]);
});

test('finds the sky each design takes from the street as another program recorded it, and as two render passes have it', async ({ page }) => {
    const { data, sky } = recordedImpact();
    const up = { dataRef: 'street', sampling: { pitchDeg: 90 } };
    const landmark = { id: 'landmark', dataRef: 'landmark', type: 'buildings' } as const;
    const skyOf = (dataRef: string): ComputeSpec => ({ type: 'render', outputTableName: `sky_${dataRef}`, layers: [{ id: 'city', dataRef, type: 'buildings' }, landmark], viewpoints: up, aggregation: skyLoss });
    await runSpec(page, {
        workspaces: inMeters, data,
        compute: [skyOf('city'), ...DESIGNS.flatMap((design): ComputeSpec[] => [skyOf(design), {
            type: 'impact', outputTableName: `lost_${design}`, layers: [{ id: 'city', dataRef: 'city', afterRef: design, type: 'buildings' }, landmark], viewpoints: up, aggregation: skyLoss,
        }])],
    });
    const before = (await computedOf(page, 'sky_city')).map((row) => row.render.classes.sky);
    for (const design of DESIGNS) {
        const [rows, after] = [await computedOf(page, `lost_${design}`), await computedOf(page, `sky_${design}`)];
        expect(rows.map((row) => [row.before_sky, row.after_sky])).toEqual(before.map((share, at) => [share, after[at].render.classes.sky]));
        // Two pixels of 4,096 are 0.049 points.
        rows.forEach((row, at) => {
            const [was, is] = sky[design][at];
            expect(Math.abs(row.before_sky * 100 - was), `point ${at}, before`).toBeLessThan(0.05);
            expect(Math.abs(row.after_sky * 100 - is), `point ${at}, with ${design}`).toBeLessThan(0.05);
            expect(row.result_sky, `point ${at}, with ${design}`).toBe(is - was < -1 ? 'loss' : 'same');
        });
    }
});

test('refuses an impact pass in a workspace in degrees or in feet, and runs it in any that is in meters', async ({ page }) => {
    // A wall 60 m high, 40 m to the north of an eye 2 m up, fills the view from two rows under the horizon to its top, 34 of
    // the 64. In feet the ground would be 3.28 times too wide beside the wall's height, and in degrees the wall would stand
    // nearer than a frame shows. World Mercator, autk-db's default, is in meters by name, and puts the wall 53 m away.
    const wall = scene('wall', [[block(-60, 60, 40, 52), { height: 60 }]], 'buildings');
    const eyes = scene('eyes', [[eye(0, 0, 2)]]);
    const skyIn = async (coordinateFormat?: string, precisionGrid = 0.01): Promise<number> => {
        await runSpec(page, {
            ...(coordinateFormat && { workspaces: [{ coordinateFormat, precisionGrid }] }), data: [ground, wall, eyes],
            compute: [{ type: 'impact', outputTableName: 'x', layers: [{ id: 'wall', dataRef: null, afterRef: 'wall', type: 'buildings' }], viewpoints: { dataRef: 'eyes', sampling: { azimuthOffsetDeg: 90 } }, aggregation: skyLoss }],
        });
        return (await computedOf(page, 'x'))[0].after_sky;
    };
    // New York's State Plane in meters is a CRS autk-core does not know, and its own unit is found on the ground.
    expect([await skyIn('EPSG:32618'), await skyIn('EPSG:32118'), await skyIn()]).toEqual([30 / 64, 30 / 64, 31 / 64]);
    const refusal = (its: string) => `Impact pass "x": heights are in meters, and the workspace is in ${its}: set its coordinateFormat in workspaces to a CRS in meters, such as EPSG:32618, the UTM zone of the place.`;
    await expect(skyIn('EPSG:4326', 1e-7)).rejects.toThrow(refusal('EPSG:4326, whose unit is a degree'));
    await expect(skyIn('EPSG:2263')).rejects.toThrow(refusal('EPSG:2263, whose unit is a foot, 0.304 m on the ground'));
});

test("refuses an impact pass that compares nothing or looks from nowhere, and one by building where the installed autk-compute counts no building's pixels", async ({ page }) => {
    const wall = scene('wall', [[block(0, 100, 50, 60), { height: 1000, building_id: 'w' }]], 'buildings');
    const eyes = scene('eyes', [[eye(0, 0, 500)]]);
    // A row with an empty point, as a table of places in another program holds a place it did not find.
    const lost = scene('lost', [[eye(0, 0, 500)], [{ type: 'Point', coordinates: [] }]]);
    const attempt = (fields: Partial<ImpactComputeSpec>) => runSpec(page, {
        workspaces: inMeters, data: [ground, wall, eyes, lost],
        compute: [{ type: 'impact', outputTableName: 'x', layers: [{ id: 'wall', dataRef: null, afterRef: 'wall', type: 'buildings', objectIdProperty: 'building_id' }], viewpoints: { dataRef: 'eyes', sampling: { azimuthOffsetDeg: 90 } }, aggregation: skyLoss, ...fields }],
    });
    await expect(attempt({ layers: [{ id: 'wall', dataRef: 'wall', type: 'buildings' }] })).rejects.toThrow('Impact pass "x": no layer has an afterRef, so both cities are the same.');
    await expect(attempt({ limit: { looks: 2 } })).rejects.toThrow('Impact pass "x": limit of a pass that counts classes has no key "looks": it takes classes.');
    await expect(attempt({ layers: [{ id: 'wall', dataRef: null, afterRef: 'wall', type: 'buildings', objectIdProperty: 'id' }] })).rejects.toThrow('Impact pass "x": 1 of the 1 rows of "wall" has no "id", so it cannot be found in the other city.');
    await expect(attempt({ layers: [{ id: 'spots', dataRef: null, afterRef: 'eyes', type: 'points' as 'buildings' }] })).rejects.toThrow('Impact pass "x": layer "spots" has the type "points", which an impact pass cannot draw.');
    await expect(attempt({ viewpoints: { dataRef: 'lost' } })).rejects.toThrow('Impact pass "x": 1 of the 2 rows of "lost" has no place to look from.');
    await expect(attempt({ viewpoints: undefined })).rejects.toThrow('Impact pass "x": viewpoints must be an object that names the table to look from, { dataRef }, not undefined.');
    // Autark 5.0.0's autk-compute has no count of pixels. One that has, as that of tests/vendor (see impact.spec.ts), sees the wall.
    const refused = await attempt({ aggregation: { type: 'objects' } }).then(() => undefined, (error: Error) => error.message);
    if (refused === undefined) expect(await computedOf(page, 'x')).toMatchObject([{ after_looks: 1, after_pixels: 0.5, stands: 'after' }]);
    else expect(refused).toContain("Impact pass \"x\": the installed autk-compute cannot count each building's pixels over all looks. Count classes, or install an Autark release that can.");
});

test('measures shade, or refuses the pass when the installed autk-compute takes no pictures from the sun', async ({ page }) => {
    // An eye on the ground 30 m behind a tower 60 m tall, and the sun 45 degrees up on the other side.
    const attempt = (fields: Partial<ShadeComputeSpec> = {}) => runSpec(page, {
        workspaces: inMeters,
        data: [
            ground, scene('city', [[block(-20, 20, -10, 10), { height: 60 }]], 'buildings'), scene('eyes', [[eye(0, 40, 0)]]),
            { type: 'json', outputTableName: 'sun', jsonObject: [{ azimuth: 180, elevation: 45, minutes: 60, day: 1 }] },
        ],
        compute: [{ type: 'shade', outputTableName: 'x', layers: [{ id: 'city', dataRef: 'city', type: 'buildings' }], sun: { dataRef: 'sun' }, receivers: { dataRef: 'eyes', strategy: { type: 'points' } }, ...fields }],
    });
    // Refused by every autk-compute, before it is asked.
    await expect(attempt({ resolution: 3 })).rejects.toThrow('Shade pass "x": resolution must be a whole number of pixels from 8 to 8192, not 3.');
    // Autark 5.0.0's autk-compute takes none. One that does, as that of tests/vendor (see shade.spec.ts), finds the eye in shade.
    const refused = await attempt().then(() => undefined, (error: Error) => error.message);
    if (refused === undefined) expect(await computedOf(page, 'x')).toMatchObject([{ shade_minutes: 60, sun_minutes: 0 }]);
    else expect(refused).toContain('Shade pass "x": the installed autk-compute cannot take pictures from the sun. Install an Autark release that can.');
});

test('draws the windows of a building-windows render pass as points', async ({ page }) => {
    const { tables } = await runSpec(page, {
        ...boxSpec({ bbox: BOX }),
        compute: [{
            type: 'render',
            outputTableName: 'windows',
            layers: [{ id: 'buildings', dataRef: 'box_buildings', type: 'buildings' }],
            viewpoints: { dataRef: 'box_buildings', strategy: { type: 'building-windows', floors: 1 } },
            aggregation: { type: 'classes', includeBackground: true },
            tileSize: 8,
        }],
        map: { layerRefs: [{ dataRef: 'box_surface' }, { dataRef: 'windows' }] },
    });
    // The result is one point per window, each looking out from its facade and 30 degrees to either side.
    expect(tables.windows.features).toBeGreaterThan(tables.box_buildings.features);
    const [first] = await page.evaluate(() => window.featureExtents('windows'));
    expect([first[0], first[1]], 'the first window is a point').toEqual([first[2], first[3]]);
    expect(await page.evaluate(() => window.valueAt('windows', 0, 'compute.render.sampleCount'))).toBe(3);
    // So the map draws it as points, though the viewpoints table is drawn as buildings.
    expect((await page.evaluate(() => window.mapLayers('map0'))).map((layer) => [layer.id, layer.type])).toEqual([['box_surface', 'surface'], ['windows', 'points']]);
});

test("places buildings' windows in a table of their own, the points a building-windows render pass renders from", async ({ page }) => {
    const { tables } = await runSpec(page, {
        ...boxSpec({ bbox: BOX }),
        compute: [
            { type: 'windows', dataRef: 'box_buildings', floors: 2, outputTableName: 'windows' },
            {
                type: 'render',
                outputTableName: 'seen',
                layers: [{ id: 'buildings', dataRef: 'box_buildings', type: 'buildings' }],
                viewpoints: { dataRef: 'box_buildings', strategy: { type: 'building-windows', floors: 2 } },
                aggregation: { type: 'classes', includeBackground: true },
                tileSize: 8,
            },
        ],
        // Framed on the box, as compute-render frames it, with the windows small and colored by their building's height,
        // so each wall shows; from autk-map's own view the box is a speck, and its windows one gray disc.
        map: {
            camera: { zoom: 17.3 },
            layerRefs: [
                { dataRef: 'box_surface' },
                { dataRef: 'box_roads' },
                { dataRef: 'windows', getFnv: 'buildingHeight', colorMapInterpolator: scheme('interpolateInferno'), pointSize: 2 },
            ],
        },
    });
    // The same windows, in the same order: their ids, points, buildings and floors.
    const { windows, seen } = await page.evaluate(async () => {
        const read = async (table: string) => (await window.grammar.data[table]).features.map((feature) => ({
            id: feature.id,
            at: (feature.geometry as { coordinates: number[] }).coordinates,
            building: feature.properties?.sourceFeatureIndex,
            floor: feature.properties?.floorIndex,
            render: feature.properties?.compute?.render !== undefined,
        }));
        return { windows: await read('windows'), seen: await read('seen') };
    });
    expect(new Set(windows.map((point) => point.building)).size).toBeGreaterThan(1);
    expect(windows.length).toBeGreaterThan(tables.box_buildings.features);
    const placed = (list: typeof windows) => list.map(({ id, at, building, floor }) => ({ id, at, building, floor }));
    expect(placed(windows)).toEqual(placed(seen));
    // Each a point at the middle of a window, on one of two floors, with no render metrics.
    expect(windows.every((point) => point.at.length === 3 && point.at[2] > 0)).toBe(true);
    expect([...new Set(windows.map((point) => point.floor))].sort()).toEqual([0, 1]);
    expect(windows.filter((point) => point.render)).toEqual([]);
    expect(seen.every((point) => point.render)).toBe(true);
    // The buildings stay as they are, and the map draws the windows as points, colored by value.
    expect(await page.evaluate(() => window.valueAt('box_buildings', 0, 'floorIndex'))).toBeUndefined();
    expect((await mapLayers(page)).map((layer) => [layer.id, layer.type, layer.isColorMap ?? false]))
        .toEqual([['box_surface', 'surface', false], ['box_roads', 'roads', false], ['windows', 'points', true]]);
    await expectDrawn(page, 'map0');

    // A table of points has no facades to place windows on, and the pass says so.
    await expect(runSpec(page, {
        data: [area, spots],
        compute: [{ type: 'windows', dataRef: 'spots', floors: 1, outputTableName: 'w' }],
    })).rejects.toThrow('Windows pass "w": autk-core places no windows on "spots"');
});

// A house of 30 by 12 m, 10 m high, and its windows in rows of 3.5 m: 3 rows of 14, numbered from 0, each with the
// house's id.
const house = scene('house', [[block(0, 30, 0, 12), { height: 10, building_id: 'h1' }]], 'buildings');
const facades: ComputeSpec = { type: 'windows', dataRef: 'house', rowHeight: 3.5, columns: ['building_id'], indexColumnName: 'window', outputTableName: 'facades' };

test("draws each window of a windows pass upright on its wall, in the color of its value, in the place of its building, and picks it", async ({ page }) => {
    // Each window is colored red, green or blue by its number, over the house, whose own walls and roof are gray.
    await runListening(page, {
        workspaces: inMeters,
        data: [ground, house],
        compute: [facades, { dataRef: 'facades', attributes: { n: 'window' }, outputColumnName: 'shade', wgslFunction: 'return n % 3.0;' }],
        map: {
            camera: { zoom: 20.5, pitch: 60, bearing: 20 },
            layerRefs: [{ dataRef: 'house', title: 'House' }, {
                dataRef: 'facades', title: 'Facades', layerType: 'windows', replaces: 'building_id', isPick: true,
                getFnv: 'compute.shade', colorMapDomain: ['0', '1', '2'], colorMapCategoryColors: ['#ff0000', '#00ff00', '#0000ff'],
            }],
        },
        plot: { id: 'list', dataRef: 'facades', mark: 'table', axis: ['windowId', 'window'], mapRef: 'facades', events: ['click'] },
    });
    const windows = await page.evaluate(async () => (await window.grammar.data.facades).features.map(({ properties }) => properties as {
        window: number; windowId: string; building_id: string; floorIndex: number; center: number[]; normal: number[]; height: number;
    }));
    expect(windows.map((row) => row.window)).toEqual(Array.from({ length: 42 }, (_, i) => i));
    expect(new Set(windows.map((row) => row.building_id))).toEqual(new Set(['h1']));
    expect([...new Set(windows.map((row) => row.floorIndex))]).toEqual([0, 1, 2]);
    expect(windows[0].height).toBeCloseTo(10 / 3, 9);

    // The layer draws the 42 windows, then a roof, and the house under them is hidden.
    const layers = await layerById(page);
    expect(layers.Facades).toMatchObject({ type: 'buildings', isColorMap: true, isPick: true, skippedIds: [] });
    expect(layers.House.skippedIds).toEqual([0]);
    const corners = await page.evaluate(() => window.meshCorners('map0', 'Facades'));
    expect(corners.map((part) => part.length)).toEqual([...Array(42).fill(4), 5]);
    const extent = (axis: number) => [Math.min, Math.max].map((end) => end(...corners.flat().map((corner) => corner[axis])));
    const expected = [[583330, 583360], [4507340, 4507352], [0, 10]];
    expected.forEach((ends, axis) => ends.forEach((end, i) => expect(extent(axis)[i]).toBeCloseTo(end, 2)));

    // From the south-southwest the south and the west walls show. Each of their windows is in its own color at its middle,
    // and the roof has no value, so it is as light in each channel.
    const seen = windows.filter(({ normal }) => normal[1] < -0.5 || normal[0] < -0.5);
    expect(seen).toHaveLength(21);
    const roof = [583345, 4507346, 10];
    const colors = await colorsAt(page, [...seen.map((row) => row.center), roof], 'windows in place of the house');
    seen.forEach((row, i) => {
        const [first, second, third] = [0, 1, 2].map((channel) => colors[i][(row.window + channel) % 3]);
        expect(first, `window ${row.window}: ${colors[i]}`).toBeGreaterThan(100);
        expect(Math.max(second, third), `window ${row.window}: ${colors[i]}`).toBeLessThan(40);
    });
    const [r, g, b] = colors[21];
    expect(Math.max(r, g, b) - Math.min(r, g, b), `the roof: ${colors[21]}`).toBeLessThan(12);
    expect(r).toBeGreaterThan(100);

    // A click takes the window there, and gives its row to map:picking and to the plot. A click on the roof takes none.
    const clickAt = async (point: number[]) => {
        const before = await page.evaluate(() => window.pickings.length);
        const [[x, y]] = await page.evaluate((places) => window.onCanvas('map0', places), [point]);
        await page.locator('#map0').dblclick({ position: { x, y } });
        await expect.poll(() => page.evaluate(() => window.pickings.length), 'the double-click sends a map:picking event').toBeGreaterThan(before);
        return page.evaluate(() => ({
            ...window.pickings[window.pickings.length - 1],
            plotted: [...(window.grammar as any)._plotRegistry.get('list').selection].sort((one, other) => one - other),
        }));
    };
    // autk-db can start the house's outline at any corner, so a wall is known by the way it faces.
    const [south, west] = [1, 0].map((axis) => seen.find(({ normal, floorIndex }) => normal[axis] < -0.5 && floorIndex === 1)!.window);
    expect(await clickAt(windows[south].center)).toEqual({ mapId: 0, layerId: 'Facades', selection: [south], plotted: [south] });
    const both = [south, west].sort((one, other) => one - other);
    const second = await clickAt(windows[west].center);
    expect({ ...second, selection: [...second.selection].sort((one, other) => one - other) }).toEqual({ mapId: 0, layerId: 'Facades', selection: both, plotted: both });
    expect(await clickAt(roof)).toEqual({ mapId: 0, layerId: 'Facades', selection: [], plotted: [] });
    expect((await layerById(page)).Facades.highlightedIds).toEqual([]);

    // The house comes back while the map's menu hides its windows, and stays hidden under them whatever a host hides.
    const menu = (isSkip: boolean) => page.evaluate((skip) => window.grammar.maps[0].updateRenderInfo('Facades', { isSkip: skip }), isSkip);
    await menu(true);
    expect((await layerById(page)).House.skippedIds).toEqual([]);
    await menu(false);
    await page.evaluate(() => window.grammar.setHidden('house', []));
    expect((await layerById(page)).House.skippedIds).toEqual([0]);
});

test('draws every window its source gave, on the walls of a map in another CRS, where autk-db keeps only some of them', async ({ page }) => {
    await runSpec(page, { workspaces: inMeters, data: [ground, house], compute: [facades] });
    const collection = await page.evaluate(async () => (await window.grammar.data.facades) as unknown as CustomDataSourceSpec['geojsonObject']);
    const source: CustomDataSourceSpec = { type: 'geojson', outputTableName: 'facades', coordinateFormat: 'EPSG:32618', geojsonObject: collection };

    // The house's own table comes first, in World Mercator, so autk-db cuts the windows to it: a window's point lies on
    // its wall, and once moved and put on the grid many lie a hair outside. The layer and the plot have all 42.
    await runSpec(page, {
        data: [house, source],
        map: { camera: { zoom: 20.5, pitch: 60, bearing: 20 }, layerRefs: [{ dataRef: 'house' }, { dataRef: 'facades', title: 'Facades', layerType: 'windows', replaces: 'building_id', getFnv: 'window' }] },
        plot: { id: 'list', dataRef: 'facades', mark: 'table', axis: ['windowId'], mapRef: 'facades', events: ['click'] },
    });
    const corners = await page.evaluate(() => window.meshCorners('map0', 'Facades'));
    expect(corners).toHaveLength(43);
    expect(await plotMarks(page)).toHaveLength(42);
    expect((await layerById(page)).house.skippedIds).toEqual([0]);

    // They stand on the walls the map draws: from corner to corner of the house, 1.32 times as wide as in meters, and no
    // taller.
    const [[west, south, east, north]] = await page.evaluate(() => window.featureExtents('house'));
    const ends = [[west, east], [south, north], [0, 10]];
    ends.forEach(([low, high], axis) => {
        const values = corners.flat().map((corner) => corner[axis]);
        expect(Math.min(...values)).toBeCloseTo(low, 1);
        expect(Math.max(...values)).toBeCloseTo(high, 1);
    });
    // Around the house, three rows of windows side by side: 84 m each, as the walls are long.
    const widths = corners.slice(0, 42).map(([left, right]) => Math.hypot(right[0] - left[0], right[1] - left[1]));
    expect(widths.reduce((sum, width) => sum + width, 0) / (3 * 84)).toBeCloseTo(worldMercatorScale(40.7128), 2);
    await expectDrawn(page, 'map0');

    // The first layer of its map, or the only one, gives the map its origin.
    await runSpec(page, { data: [house, source], map: { layerRefs: [{ dataRef: 'facades', layerType: 'windows' }] } });
    expect(await page.evaluate(() => window.meshCorners('map0', 'facades').length)).toBe(43);
    const [x, y] = await page.evaluate(() => window.mapOrigin('map0'));
    expect([x, y].map((value, axis) => Math.abs(value - [(west + east) / 2, (south + north) / 2][axis]) < 0.5)).toEqual([true, true]);
});

test('refuses rows that are no windows, and a replaces that finds no building to hide', async ({ page }) => {
    // Beside the house and its windows: two eyes, a window with a row that lost its point, a building without a height, which
    // autk-map does not draw, and a shop, which has no windows.
    const size = { center: [...at(15, 0), 5], normal: [0, -1, 0], width: 6, height: 3 };
    const data = [
        ground, house, scene('eyes', [[eye(0, -9, 2)], [eye(9, -9, 2)]]), scene('lost', [[eye(15, 0, 5), size], [null, size] as unknown as SceneRow]),
        scene('flat', [[block(40, 50, 0, 12), { building_id: 'h1' }]], 'buildings'), scene('shop', [[block(60, 70, 0, 12), { building_id: 's1', height: 4 }]], 'buildings'),
    ];
    const run = (layerRefs: MapLayerSpec[], more: Partial<MapSpec> = {}) => runSpec(page, { workspaces: inMeters, data, compute: [facades], map: { layerRefs, ...more } });
    const refused = (layerRefs: MapLayerSpec[], message: string, more?: Partial<MapSpec>) => expect(run(layerRefs, more)).rejects.toThrow(message);
    const windows = (fields: Partial<MapLayerSpec> = {}): MapLayerSpec => ({ dataRef: 'facades', title: 'Facades', layerType: 'windows', ...fields });
    await refused([{ dataRef: 'eyes', layerType: 'windows' }],
        'Layer "eyes": 2 of the 2 rows of "eyes" are no windows: each needs a point, and the center, normal, width and height a windows pass gives it.');
    await refused([{ dataRef: 'lost', layerType: 'windows' }], 'Layer "lost": 1 of the 2 rows of "lost" are no windows: each needs a point');
    await refused([{ dataRef: 'house', layerType: 'windows' }],
        'Layer "house": layerType "windows" cannot draw the table "house", a buildings table: a table of polygons is drawn as polygons, surface, parks, water or buildings.');
    await refused([{ dataRef: 'house' }, windows({ replaces: 'osm_id' })],
        'Layer "Facades": replaces names "osm_id", which no row of "facades" has: a windows pass carries a column of the buildings with columns.');
    await refused([{ dataRef: 'ground' }, windows({ replaces: 'building_id' })], 'Layer "Facades": replaces names "building_id", which no buildings layer of the map holds.');
    await refused([{ dataRef: 'flat' }, windows({ replaces: 'building_id' })],
        'Layer "Facades": replaces names "building_id", which only a layer that is left out holds: autk-map drew no building of the 1 feature of the table "flat", so the map has no layer of them');
    await refused([{ dataRef: 'house', replaces: 'building_id' }],
        "Layer \"house\": replaces hides the buildings that windows stand for, and the layer does not draw windows: set layerType: 'windows'.");
    // Nor is a layer of windows one of buildings to measure, though autk-map holds it as one.
    await refused([windows({ isPick: true })], 'buildingAnalysis needs a buildings layer named Facades', { buildingAnalysis: { type: 'summary', buildings: 'Facades' } });
    // Windows that stand for no building the map draws are drawn, and the console says that they hide none.
    const warnings: string[] = [];
    page.on('console', (message) => {
        if (message.type() === 'warning') warnings.push(message.text());
    });
    await run([{ dataRef: 'shop' }, windows({ replaces: 'building_id' })]);
    expect(warnings.filter((text) => text.includes('replaces'))).toEqual(['Layer "Facades": replaces hides no building, since no window has the "building_id" of a building the map draws.']);
    expect((await layerById(page)).shop.skippedIds).toEqual([]);
    // A windows pass finds its rows by floors or by rowHeight, and carries only a column the buildings have.
    const pass = (fields: Record<string, unknown>, message: string) =>
        expect(runSpec(page, { workspaces: inMeters, data: [ground, house], compute: [{ ...facades, ...fields } as ComputeSpec] })).rejects.toThrow(message);
    await pass({ floors: 3 }, 'Windows pass "facades": set floors or rowHeight, not both');
    await pass({ columns: ['osm_id'] }, 'Windows pass "facades": no building of "house" has the column "osm_id".');
});

test('writes the cluster of touching geometries to a column, in place or into a new table', async ({ page }) => {
    // Four squares inside area: a and b share an edge, c stands apart, and d touches c at a corner only.
    const square = (name: string, x: number, y: number) => ({
        type: 'Feature' as const,
        properties: { name },
        geometry: { type: 'Polygon' as const, coordinates: [[[x, y], [x + 0.001, y], [x + 0.001, y + 0.001], [x, y + 0.001], [x, y]]] },
    });
    const blocks: DataSourceSpec = {
        type: 'geojson',
        outputTableName: 'blocks',
        geojsonObject: {
            type: 'FeatureCollection',
            features: [square('a', -73.99, 40.75), square('b', -73.989, 40.75), square('c', -73.985, 40.75), square('d', -73.984, 40.751)],
        },
    };
    const clustersOf = (table: string, column: string) => page.evaluate(async ([name, key]) =>
        Object.fromEntries((await window.grammar.data[name]).features.map((feature) =>
            [feature.properties?.name, feature.properties?.compute?.[key] ?? null])), [table, column] as const);

    // Into a new table, which the map draws as the table it was computed from; the blocks stay as they are.
    await runSpec(page, {
        data: [area, blocks],
        compute: [{ type: 'clusters', dataRef: 'blocks', outputColumnName: 'cluster', outputTableName: 'joined' }],
        map: { layerRefs: [{ dataRef: 'joined', getFnv: 'compute.cluster' }] },
    });
    const joined = await clustersOf('joined', 'cluster');
    expect(joined.a).toBe(joined.b);
    expect(joined.c).toBe(joined.d);
    expect(joined.a).not.toBe(joined.c);
    expect([joined.a, joined.c].sort()).toEqual([0, 1]);
    // The first row's cluster is 0.
    expect(await page.evaluate(() => window.valueAt('joined', 0, 'compute.cluster'))).toBe(0);
    expect(await clustersOf('blocks', 'cluster')).toEqual({ a: null, b: null, c: null, d: null });
    expect((await mapLayers(page)).map((layer) => [layer.id, layer.type, layer.isColorMap])).toEqual([['joined', 'polygons', true]]);

    // In place, beside the column of an earlier pass.
    await runSpec(page, {
        data: [area, blocks],
        compute: [
            { type: 'clusters', dataRef: 'blocks', outputColumnName: 'first' },
            { type: 'clusters', dataRef: 'blocks', outputColumnName: 'second' },
        ],
    });
    expect(await clustersOf('blocks', 'second')).toEqual(await clustersOf('blocks', 'first'));
    expect(await clustersOf('blocks', 'first')).toEqual(joined);

    // The buildings around Wall Street: walls shared along a block put many in one cluster.
    await runSpec(page, { ...boxSpec({ bbox: BOX }), compute: [{ type: 'clusters', dataRef: 'box_buildings', outputColumnName: 'block' }] });
    const ids = await page.evaluate(async () =>
        (await window.grammar.data.box_buildings).features.map((feature) => feature.properties?.compute?.block as number));
    const clusters = [...new Set(ids)].sort((a, b) => a - b);
    expect(ids.every((id) => Number.isInteger(id) && id >= 0), 'every building has a cluster').toBe(true);
    expect(clusters, 'the ids run from 0 with no gap').toEqual(clusters.map((_, i) => i));
    expect(clusters.length, 'buildings that share walls share a cluster').toBeLessThan(ids.length);
    expect(ids[0]).toBe(0);
});

// writeBack keeps a pass's result in autk-db too. window.dbRows and window.dbLayer read autk-db's own tables, apart from
// the grammar's caches, which maps, plots and grammar.data read first.

/** A square 0.001 degrees across, its south-west corner at (x, y), named `name`. */
function squareAt(name: string, x: number, y: number) {
    return {
        type: 'Feature' as const,
        properties: { name },
        geometry: { type: 'Polygon' as const, coordinates: [[[x, y], [x + 0.001, y], [x + 0.001, y + 0.001], [x, y + 0.001], [x, y]]] },
    };
}

/** Four squares inside `area`: a and b share an edge, c stands apart, and d touches c at a corner only. */
const fourSquares: DataSourceSpec = {
    type: 'geojson',
    outputTableName: 'squares',
    geojsonObject: {
        type: 'FeatureCollection',
        features: [squareAt('a', -73.99, 40.75), squareAt('b', -73.989, 40.75), squareAt('c', -73.985, 40.75), squareAt('d', -73.984, 40.751)],
    },
};

/** The cluster each square of `table` has in autk-db, in its compute column `column`, by the square's name. */
function clustersInDb(page: Page, table: string, column: string): Promise<Array<Record<string, unknown>>> {
    return page.evaluate(([name, key]) => window.dbRows(
        `SELECT properties->>'name' AS name, CAST(properties->'compute'->>'${key}' AS INTEGER) AS cluster FROM ${name} ORDER BY name`,
    ), [table, column] as const);
}

test('keeps a pass\'s result in autk-db with writeBack, in place and as a new table, and only with it', async ({ page }) => {
    const passes = (writeBack?: boolean): ComputeSpec[] => [
        { type: 'clusters', dataRef: 'squares', outputColumnName: 'cluster', ...(writeBack !== undefined && { writeBack }) },
        { type: 'clusters', dataRef: 'squares', outputColumnName: 'group', outputTableName: 'joined', ...(writeBack !== undefined && { writeBack }) },
    ];
    const tables = (name: string) => page.evaluate((table) => window.dbRows(`SELECT count(*) AS n FROM information_schema.tables WHERE table_name = '${table}'`), name);

    // Without it, the results are in the grammar's cache alone: autk-db's squares have no cluster, and autk-db holds no
    // table `joined`.
    for (const writeBack of [undefined, false]) {
        await runSpec(page, { data: [area, fourSquares], compute: passes(writeBack) });
        expect(await valuesOf(page, 'squares', 4, 'compute.cluster')).toEqual([0, 0, 1, 1]);
        expect(await clustersInDb(page, 'squares', 'cluster')).toEqual(['a', 'b', 'c', 'd'].map((name) => ({ name, cluster: null })));
        expect(await tables('joined')).toEqual([{ n: 0 }]);
    }

    // With it, autk-db holds what the cache holds: the squares, each in its cluster, and the new table, which the second
    // pass computed from the first's result, so it has both columns.
    await runSpec(page, { data: [area, fourSquares], compute: passes(true) });
    const clusters = [{ name: 'a', cluster: 0 }, { name: 'b', cluster: 0 }, { name: 'c', cluster: 1 }, { name: 'd', cluster: 1 }];
    expect(await valuesOf(page, 'squares', 4, 'compute.cluster')).toEqual([0, 0, 1, 1]);
    expect(await clustersInDb(page, 'squares', 'cluster')).toEqual(clusters);
    expect(await clustersInDb(page, 'joined', 'group')).toEqual(clusters);
    expect(await clustersInDb(page, 'joined', 'cluster')).toEqual(clusters);
    // The squares keep their rows and properties, and the new table is a layer of the squares' type.
    expect(await page.evaluate(() => window.dbRows("SELECT count(*) AS n, count(DISTINCT properties->>'name') AS names FROM squares"))).toEqual([{ n: 4, names: 4 }]);
    expect(await page.evaluate(() => window.dbRows("SELECT ST_GeometryType(geometry) AS type, count(*) AS n FROM joined GROUP BY type"))).toEqual([{ type: 'POLYGON', n: 4 }]);
});

test('writes every window of a windows pass back, each on the workspace grid, though autk-db cuts a loaded table to the workspace', async ({ page }) => {
    // A 1 m grid in Web Mercator. `site` is the first polygon table, so autk-db cuts each table a source loads after it
    // to it. The east building reaches past the site's east edge; autk-db keeps a building whole.
    const site: DataSourceSpec = {
        type: 'geojson',
        outputTableName: 'site',
        geojsonObject: {
            type: 'FeatureCollection',
            features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[-73.99, 40.75], [-73.985, 40.75], [-73.985, 40.753], [-73.99, 40.753], [-73.99, 40.75]]] } }],
        },
    };
    const building = (x: number) => ({
        type: 'Feature' as const,
        properties: { height: 12 },
        geometry: { type: 'Polygon' as const, coordinates: [[[x, 40.751], [x + 0.001, 40.751], [x + 0.001, 40.7515], [x, 40.7515], [x, 40.751]]] },
    });
    const buildings: DataSourceSpec = {
        type: 'geojson',
        outputTableName: 'buildings',
        layerType: 'buildings',
        geojsonObject: { type: 'FeatureCollection', features: [building(-73.989), building(-73.9855)] },
    };
    const workspaces = [{ coordinateFormat: 'EPSG:3857', precisionGrid: 1 }];
    await runSpec(page, {
        workspaces,
        data: [site, buildings],
        compute: [{ type: 'windows', dataRef: 'buildings', floors: 2, outputTableName: 'windows', writeBack: true }],
    });
    const windows = await page.evaluate(async () => await window.grammar.data.windows);
    const positions = windows.features.map((feature) => (feature.geometry as { coordinates: number[] }).coordinates);

    // autk-db holds every window, those outside the site too, each on the 1 m grid, where the pass placed many between.
    expect(await page.evaluate(() => window.dbRows('SELECT count(*) AS n FROM windows'))).toEqual([{ n: windows.features.length }]);
    const [{ outside }] = await page.evaluate(() =>
        window.dbRows('SELECT count(*) AS outside FROM windows WHERE NOT ST_Intersects(geometry, (SELECT ST_Union_Agg(geometry) FROM site))'));
    expect(outside, 'windows outside the site').toBeGreaterThan(0);
    expect(positions.some(([x, y]) => !Number.isInteger(x) || !Number.isInteger(y)), 'windows off the grid in the cache').toBe(true);
    expect(await page.evaluate(() =>
        window.dbRows('SELECT count(*) AS n FROM windows WHERE ST_X(geometry) <> round(ST_X(geometry)) OR ST_Y(geometry) <> round(ST_Y(geometry))')))
        .toEqual([{ n: 0 }]);

    // Loaded by a source into the same workspace, the same windows are cut to the site, which writeBack does not do.
    await runSpec(page, {
        workspaces,
        data: [site, buildings, { type: 'geojson', outputTableName: 'loaded', coordinateFormat: 'EPSG:3857', geojsonObject: windows as never }],
    });
    const [{ n: loaded }] = await page.evaluate(() => window.dbRows('SELECT count(*) AS n FROM loaded'));
    expect(loaded, 'windows a source keeps').toBeGreaterThan(0);
    expect(loaded, 'windows a source keeps').toBeLessThan(windows.features.length);
});

test('writes a pass back in place into an OSM table, which keeps its buildings, and whose element records autk-db clears', async ({ page }) => {
    const spec = (writeBack: boolean): UrbanSpec => ({
        ...boxSpec({ bbox: BOX }),
        compute: [{ type: 'clusters', dataRef: 'box_buildings', outputColumnName: 'block', writeBack }],
    });
    /** The rows autk-db exports, or with osmElements its OSM elements: their ids, and each row's parts and block. */
    const exported = (osmElements: boolean) => page.evaluate(async (elements) => (await window.dbLayer('box_buildings', elements)).features.map((feature) => ({
        id: feature.id,
        parts: feature.geometry?.type === 'GeometryCollection' ? feature.geometry.geometries.length : 1,
        block: feature.properties?.compute?.block ?? null,
    })), osmElements);

    // Without writeBack, autk-db's table is the one it loaded: osmElements exports one feature per OSM element.
    await runSpec(page, spec(false));
    const rows = await exported(false);
    expect(rows.every((row) => row.block === null)).toBe(true);
    expect((await exported(true)).length, 'OSM elements').toBeGreaterThan(rows.length);

    // With it, each building keeps its parts and gains the block the grammar's cache gives it.
    await runSpec(page, spec(true));
    const written = await exported(false);
    const cached = await page.evaluate(async () => (await window.grammar.data.box_buildings).features.map((feature) => feature.properties?.compute?.block));
    expect(written.map(({ id, parts }) => ({ id, parts }))).toEqual(rows.map(({ id, parts }) => ({ id, parts })));
    expect(written.map((row) => row.block)).toEqual(cached);
    // autk-db clears the records of the OSM elements on any update, so osmElements then exports the rows.
    expect(await exported(true)).toEqual(written);
});

test("writes a pass back in place into a CSV or JSON layer and a sql source's table, whose columns are plain, with or without a feature id", async ({ page }) => {
    // Three readings: p and q at one point, so in one cluster, and r apart.
    const readings = [['p', 1, 40.751, -73.985], ['q', 2, 40.751, -73.985], ['r', 3, 40.753, -73.983]];
    const layers: Array<[table: string, sources: DataSourceSpec[], rows: string[]]> = [
        // A CSV layer: its rows have no feature id.
        ['readings', [{ type: 'csv', outputTableName: 'readings', csvObject: [['name', 'v', 'Latitude', 'Longitude'], ...readings], geometryColumns: true }],
            ['p 1 0', 'q 2 0', 'r 3 1']],
        // A JSON layer with an id column, which autk-db's export gives each row as its feature id.
        ['stations', [{
            type: 'json', outputTableName: 'stations', geometryColumns: true,
            jsonObject: readings.map(([name, v, Latitude, Longitude], i) => ({ id: i + 1, name, v, Latitude, Longitude })),
        }], ['p 1 0', 'q 2 0', 'r 3 1']],
        // A sql source's table of plain columns, autk-db's row id among them.
        ['plain', [fourSquares, { type: 'sql', outputTableName: 'plain', query: "SELECT id, properties->>'name' AS name, geometry FROM squares", layerType: 'polygons' }],
            ['a 0', 'b 0', 'c 1', 'd 1']],
    ];
    /** Each row of `table` as its name, its value and its cluster, in the grammar's cache and in autk-db's export of it. */
    const written = (table: string) => page.evaluate(async (name) => {
        const [cached, kept] = [await window.grammar.data[name], await window.dbLayer(name)].map((collection) => collection.features
            .map((feature) => [feature.properties?.name, feature.properties?.v, feature.properties?.compute?.cluster].filter((value) => value !== undefined).join(' '))
            .sort());
        return { cached, kept };
    }, table);

    // autk-db holds the pass's cluster on every row of each table, as the cache does; a refused write-back gives its reason.
    const outcomes: Record<string, unknown> = {};
    const expected: Record<string, unknown> = {};
    for (const [table, sources, rows] of layers) {
        expected[table] = { cached: rows, kept: rows };
        outcomes[table] = await runSpec(page, { data: [area, ...sources], compute: [{ type: 'clusters', dataRef: table, outputColumnName: 'cluster', writeBack: true }] })
            .then(() => written(table), (error: Error) => error.message.split('\n')[0]);
    }
    expect(outcomes).toEqual(expected);
});

test('draws and plots the OSM elements of a table a pass changed in place with osmElements, as autk-db holds them', async ({ page }) => {
    // A pass in place keeps its result in the grammar's cache, which maps and plots read first, and leaves autk-db's
    // records of the table's elements as they were. osmElements read the pass's rows: a plot of the elements refused
    // its osm_type axis, and the layer drew the buildings by their blocks.
    await runSpec(page, {
        ...boxSpec({ bbox: BOX }),
        compute: [{ type: 'clusters', dataRef: 'box_buildings', outputColumnName: 'block' }],
        map: { layerRefs: [{ dataRef: 'box_buildings', title: 'Building parts', osmElements: true }] },
        plot: { dataRef: 'box_buildings', mark: 'table', axis: ['osm_type', 'osm_id'], osmElements: true },
    });
    // The pass ran: the grammar's copy of the table gives each building its block.
    const blocks = await page.evaluate(async () => (await window.grammar.data.box_buildings).features.map((feature) => feature.properties?.compute?.block));
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks.filter((block) => !Number.isInteger(block))).toEqual([]);
    // Each part the layer draws is an element that names its building, without a block.
    const parts = await page.evaluate(() => window.drawnRows('map0', 'Building parts'));
    expect(parts.length).toBeGreaterThan(0);
    expect(parts.filter((row) => !['way', 'relation'].includes(String(row?.osm_type)) || row?.building_id == null || row?.compute !== undefined)).toEqual([]);
    // The plot lists every element autk-db exports, more than the table's rows.
    const elements = await page.evaluate(async () => (await window.dbLayer('box_buildings', true)).features.map((feature) => feature.properties?.osm_id));
    expect(elements.length).toBeGreaterThan(blocks.length);
    const plotted = await page.evaluate(() => [...document.querySelectorAll('#plot tr.autkMark')]
        .map((row) => (row as Element & { __data__?: { osm_id?: number } }).__data__?.osm_id));
    const ascending = (ids: unknown[]) => ids.map(Number).sort((a, b) => a - b);
    expect(ascending(plotted)).toEqual(ascending(elements));
    await expectDrawn(page, 'map0');
});

test('reads a table a pass changed in place as without osmElements where autk-db gives no elements: after a write-back, a GeoJSON table, a table only a pass wrote', async ({ page }) => {
    // autk-db exports such a table row by row (a write-back in place clears its element records, as any update does),
    // or holds no table of its name, so the layer draws the pass's rows, as it does without osmElements.
    const drawn = (layerId: string, column: string) => page.evaluate(([id, key]) => window.drawnRows('map0', id)
        .map((row) => ({ value: (row?.compute as Record<string, unknown> | undefined)?.[key], element: row?.osm_id !== undefined })), [layerId, column] as const);
    const passRows = (rows: Array<{ value: unknown; element: boolean }>) => rows.length > 0 && rows.every(({ value, element }) => Number.isInteger(value) && !element);

    await runSpec(page, {
        ...boxSpec({ bbox: BOX }),
        compute: [{ type: 'clusters', dataRef: 'box_buildings', outputColumnName: 'block', writeBack: true }],
        map: { layerRefs: [{ dataRef: 'box_buildings', title: 'Buildings', osmElements: true }] },
    });
    expect(passRows(await drawn('Buildings', 'block')), 'an OSM table written back in place').toBe(true);

    await runSpec(page, {
        data: [area, fourSquares],
        compute: [{ type: 'clusters', dataRef: 'squares', outputColumnName: 'cluster' }],
        map: { layerRefs: [{ dataRef: 'squares', osmElements: true }] },
    });
    expect(passRows(await drawn('squares', 'cluster')), 'a GeoJSON table changed in place').toBe(true);

    await runSpec(page, {
        data: [area, fourSquares],
        compute: [{ type: 'clusters', dataRef: 'squares', outputColumnName: 'cluster', outputTableName: 'blocks' }],
        map: { layerRefs: [{ dataRef: 'blocks', osmElements: true }] },
    });
    expect(passRows(await drawn('blocks', 'cluster')), 'a table only a pass wrote').toBe(true);
});

// Sources with after: 'compute' run once every pass has run, and read what passes kept in autk-db with writeBack.

/** Pins: two in square a, one in square c, none in b or d. */
const pins: DataSourceSpec = {
    type: 'geojson',
    outputTableName: 'pins',
    geojsonObject: {
        type: 'FeatureCollection',
        features: [[-73.9895, 40.7505], [-73.9894, 40.7506], [-73.9845, 40.7505]].map(([x, y]) =>
            ({ type: 'Feature' as const, properties: {}, geometry: { type: 'Point' as const, coordinates: [x, y] } })),
    },
};

test("joins after compute into a table a pass wrote back, and from one by a compute column, and draws what the joins wrote", async ({ page }) => {
    await runSpec(page, {
        data: [
            // Listed before the sources they read, the joins run after them and after the pass, in this order.
            { type: 'join', dataRef: 'squares', joinDataRef: 'pins', groupBy: [{ column: '*', aggregateFn: 'count' }], after: 'compute' },
            { type: 'join', dataRef: 'zones', joinDataRef: 'squares', groupBy: [{ column: 'compute.cluster', aggregateFn: 'max' }], after: 'compute' },
            area, zones, fourSquares, pins,
        ],
        compute: [{ type: 'clusters', dataRef: 'squares', outputColumnName: 'cluster', writeBack: true }],
        map: [
            { layerRefs: [{ dataRef: 'squares', getFnv: 'sjoin.count.pins' }] },
            { layerRefs: [{ dataRef: 'zones', getFnv: 'sjoin.max.squares.compute.cluster' }] },
        ],
    });
    // The squares hold the pass's clusters and the join's counts together: grammar.data and the map read autk-db's
    // table, not the pass's result the join changed.
    const squares = await page.evaluate(async () => Object.fromEntries((await window.grammar.data.squares).features.map((feature) =>
        [feature.properties?.name, [feature.properties?.compute?.cluster, feature.properties?.sjoin?.count?.pins]])));
    expect(squares).toEqual({ a: [0, 2], b: [0, 0], c: [1, 1], d: [1, 0] });
    const drawn = await page.evaluate(() => window.drawnRows('map0', 'squares').map((row) =>
        `${row?.name} ${(row?.compute as { cluster?: number })?.cluster} ${(row?.sjoin as { count?: { pins?: number } })?.count?.pins}`));
    expect(drawn.sort()).toEqual(['a 0 2', 'b 0 0', 'c 1 1', 'd 1 0']);
    // Zone 0 covers a and b, zone 1 c and d: the greatest cluster among the squares each covers, under the key autk-db
    // writes, `<joinDataRef>.<column>`, which a layer's getFnv reads as a path.
    const zoneClusters = await page.evaluate(async () => (await window.grammar.data.zones).features.map((feature) =>
        [feature.properties?.id, feature.properties?.sjoin?.max?.['squares.compute.cluster'] ?? null]));
    expect(zoneClusters.sort()).toEqual([[0, 0], [1, 1], [2, null], [3, null]]);
    const zoneLayer = (await mapLayers(page, 'map1')).find((layer) => layer.id === 'zones');
    expect([zoneLayer?.isColorMap, zoneLayer?.domain]).toEqual([true, [0, 1]]);
});

test("joins after compute by the column of an earlier pass without writeBack, which a later pass in place keeps in autk-db with it", async ({ page }) => {
    // The second pass reads the first's result from the grammar's cache, and its write-back sets each zone's properties
    // whole, so autk-db holds both passes' columns.
    await runSpec(page, {
        data: [area, zones, { type: 'join', dataRef: 'area', joinDataRef: 'zones', groupBy: [{ column: 'compute.twice', aggregateFn: 'sum' }], after: 'compute' }],
        compute: [
            { dataRef: 'zones', attributes: { v: 'v' }, outputColumnName: 'twice', wgslFunction: 'return v * 2.0;' },
            { type: 'clusters', dataRef: 'zones', outputColumnName: 'block', writeBack: true },
        ],
    });
    const kept = await page.evaluate(async () => (await window.dbLayer('zones')).features
        .map((feature) => [feature.properties?.id, feature.properties?.compute?.twice, feature.properties?.compute?.block])
        .sort((a, b) => a[0] - b[0]));
    expect(kept).toEqual([[0, 0, 0], [1, 20, 1], [2, 40, 2], [3, 60, 3]]);
    // The join summed the first pass's column over the four zones: 0 + 20 + 40 + 60.
    expect(await page.evaluate(async () => (await window.dbLayer('area')).features[0]?.properties?.sjoin?.sum?.['zones.compute.twice'])).toBe(120);
});

test('builds a heatmap after compute from the windows a pass wrote back', async ({ page }) => {
    const buildings: DataSourceSpec = {
        type: 'geojson',
        outputTableName: 'buildings',
        layerType: 'buildings',
        geojsonObject: { type: 'FeatureCollection', features: [squareAt('north', -73.99, 40.76), squareAt('south', -73.98, 40.75)].map((feature) =>
            ({ ...feature, properties: { ...feature.properties, height: 15 } })) },
    };
    await runSpec(page, {
        data: [area, buildings, {
            type: 'heatmap', outputTableName: 'heat', joinDataRef: 'windows', near: { distance: 10000 }, grid: { rows: 1, columns: 1 },
            groupBy: [{ column: '*', aggregateFn: 'count' }], after: 'compute',
        }],
        compute: [{ type: 'windows', dataRef: 'buildings', floors: 2, outputTableName: 'windows', writeBack: true }],
        map: { layerRefs: [{ dataRef: 'area' }, { dataRef: 'heat' }] },
    });
    // One cell, within reach of every window: it counts them all.
    const windows = await page.evaluate(async () => (await window.grammar.data.windows).features.length);
    expect(windows).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.handedBand('map0', 'heat', 'band_1'))).toEqual([windows]);
});

test('queries a table a pass wrote back with a sql source after compute, and plots its rows', async ({ page }) => {
    await runSpec(page, {
        data: [area, fourSquares, {
            type: 'sql',
            outputTableName: 'sizes',
            query: "SELECT CAST(properties->'compute'->>'block' AS INTEGER) AS block, CAST(count(*) AS INTEGER) AS squares FROM blocks GROUP BY block ORDER BY block",
            after: 'compute',
        }],
        compute: [{ type: 'clusters', dataRef: 'squares', outputColumnName: 'block', outputTableName: 'blocks', writeBack: true }],
        plot: { dataRef: 'sizes', mark: 'bar', axis: ['block', 'squares'] },
    });
    const bars = await page.evaluate(() => [...document.querySelectorAll('#plot rect.autkMark')]
        .map((bar) => (bar as Element & { __data__?: { block?: number; squares?: number } }).__data__)
        .map((datum) => `${datum?.block} ${datum?.squares}`));
    expect(bars.sort()).toEqual(['0 2', '1 2']);
});

test('refuses a source after compute that reads a table a pass wrote without writeBack, and an after other than compute', async ({ page }) => {
    const join: DataSourceSpec = { type: 'join', dataRef: 'squares', joinDataRef: 'pins', after: 'compute' };
    await expect(runSpec(page, {
        data: [area, fourSquares, pins, join],
        compute: [{ type: 'clusters', dataRef: 'squares', outputColumnName: 'cluster' }],
    })).rejects.toThrow('Data source 3 (join) runs after compute and reads "squares", which compute pass 0 writes without writeBack, so autk-db holds "squares" without that pass\'s result. Set writeBack: true on the pass.');
    await expect(runSpec(page, { data: [area, { ...fourSquares, after: 'map' } as never] }))
        .rejects.toThrow(`Data source 1 (geojson): after must be 'compute', the one phase a source runs after, not "map".`);
});

// A host runs a spec's sources and passes on an autk-db database of its own with createComputeSteps, and reads each pass's
// result as the grammar holds it with computed. window.runOnHostDb runs the steps on a database the page makes, and
// window.hostRows reads that database.

test("runs passes written back and sources after compute on a database the host owns, with createComputeSteps, as a run does", async ({ page }) => {
    // Written in World Mercator meters, the default workspace's CRS, as a host that hands its own tables writes them.
    const [x0, y0] = [-8235000, 4946000];
    const square = (x: number, y: number, size: number) =>
        ({ type: 'Polygon', coordinates: [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]] });
    const point = (x: number, y: number) => ({ type: 'Point', coordinates: [x, y] });
    const inMeters = (outputTableName: string, features: Array<{ properties: Record<string, unknown>; geometry: unknown }>, layerType?: string) => ({
        type: 'geojson', outputTableName, coordinateFormat: 'EPSG:3395', ...(layerType && { layerType }),
        geojsonObject: { type: 'FeatureCollection', features: features.map((feature) => ({ type: 'Feature', ...feature })) },
    });
    const spec = {
        data: [
            // Listed first, the sources after compute run once both passes have, in this order.
            {
                type: 'sql', outputTableName: 'totals', after: 'compute',
                query: "SELECT CAST(count(*) AS INTEGER) AS spots, sum(CAST(properties->'compute'->>'width' AS DOUBLE)) AS width FROM widths",
            },
            { type: 'join', dataRef: 'squares', joinDataRef: 'pins', groupBy: [{ column: '*', aggregateFn: 'count' }], after: 'compute' },
            // autk-db cuts each table to the first polygon table it loads: a square kilometer around the others.
            inMeters('ground', [{ properties: {}, geometry: square(x0 - 500, y0 - 500, 1000) }]),
            // Three building parts, each 20 m wide, and four spots south of them.
            inMeters('parts', [0, 1, 2].map((i) => ({ properties: { height: 10 + i }, geometry: square(x0 + i * 50, y0, 20) })), 'buildings'),
            inMeters('spots', [0, 1, 2, 3].map((i) => ({ properties: { w: 1 }, geometry: point(x0 + i * 40, y0 - 100) }))),
            // Squares a and b share an edge, and c stands apart; two pins lie in a, and one in c.
            inMeters('squares', [0, 60, 300].map((dx, i) => ({ properties: { name: 'abc'[i] }, geometry: square(x0 + dx, y0 - 300, 60) }))),
            inMeters('pins', [[10, 10], [50, 50], [330, 30]].map(([dx, dy]) => ({ properties: {}, geometry: point(x0 + dx, y0 - 300 + dy) }))),
        ],
        compute: [
            {
                // Each spot sums the widths of the parts' outlines, read as the GeoJSON source gave them: autk-db keeps
                // each part in its building model, where geometry.coordinates.0 finds no outline, so its copy gives 0.
                dataRef: 'spots',
                attributes: { w: 'w' },
                uniformMatrices: { o: { fromFeature: { layer: 'parts', path: 'geometry.coordinates.0', iterate: 'batched' }, cols: 2 } },
                outputColumnName: 'width',
                outputTableName: 'widths',
                layerType: 'points',
                writeBack: true,
                wgslFunction: [
                    'var total = 0.0;',
                    'for (var i = 0u; i < u32(num_features); i++) { total += o[i * 8u + 2u] - o[i * 8u]; }',
                    'return total * w;',
                ],
            },
            { type: 'clusters', dataRef: 'squares', outputColumnName: 'cluster', writeBack: true },
        ],
    } as unknown as UrbanSpec;
    const { afterPasses, atEnd } = await page.evaluate(({ s, names }) => window.runOnHostDb(s, names), { s: spec, names: ['widths', 'squares', 'totals'] });

    // Once the passes have run: each spot read the three parts, 3 x 20 m, into a new table of points, and the squares
    // hold their clusters, in place, with no layer type of their own.
    expect(afterPasses.widths?.layerType).toBe('points');
    const widths = (afterPasses.widths?.rows ?? []).map((row) => (row?.compute as { width?: number } | undefined)?.width);
    expect(widths).toHaveLength(4);
    for (const width of widths) expect(width as number).toBeCloseTo(60, 3);
    expect(afterPasses.squares?.layerType).toBeNull();
    expect(Object.fromEntries((afterPasses.squares?.rows ?? []).map((row) => [row?.name, (row?.compute as { cluster?: number } | undefined)?.cluster])))
        .toEqual({ a: 0, b: 0, c: 1 });
    expect(afterPasses.totals).toBeNull();

    // The host's database holds both results, written back: every spot with its width, and each square with its cluster.
    const [kept] = await page.evaluate(() => window.hostRows(
        "SELECT CAST(count(*) AS INTEGER) AS n, min(CAST(properties->'compute'->>'width' AS DOUBLE)) AS low, max(CAST(properties->'compute'->>'width' AS DOUBLE)) AS high FROM widths"));
    expect(kept.n).toBe(4);
    expect(kept.low as number).toBeCloseTo(60, 3);
    expect(kept.high as number).toBeCloseTo(60, 3);

    // The sources after compute ran on it, over what the passes kept there: the widths summed, and the pins of each
    // square beside its cluster.
    const [totals] = await page.evaluate(() => window.hostRows('SELECT spots, width FROM totals'));
    expect(totals.spots).toBe(4);
    expect(totals.width as number).toBeCloseTo(240, 2);
    const squaresQuery = "SELECT properties->>'name' AS name, CAST(properties->'compute'->>'cluster' AS INTEGER) AS cluster, "
        + "CAST(properties->'sjoin'->'count'->>'pins' AS INTEGER) AS pins FROM squares ORDER BY name";
    const squares = [{ name: 'a', cluster: 0, pins: 2 }, { name: 'b', cluster: 0, pins: 0 }, { name: 'c', cluster: 1, pins: 1 }];
    expect(await page.evaluate((query) => window.hostRows(query), squaresQuery)).toEqual(squares);

    // The join wrote the squares, so the steps hold no result of a pass for them now: autk-db's table, with the clusters
    // and the counts, is the one maps and plots read. The widths, which the sql source only read, stay as the pass left them.
    expect(atEnd.squares).toBeNull();
    expect(atEnd.widths).toEqual(afterPasses.widths);
    expect(atEnd.totals).toBeNull();

    // AutkGrammar's own run of the spec leaves the same tables in its database, and the same widths in grammar.data.
    await runSpec(page, spec);
    expect(await page.evaluate((query) => window.dbRows(query), squaresQuery)).toEqual(squares);
    const [ran] = await page.evaluate(() => window.dbRows('SELECT spots, width FROM totals'));
    expect(ran.spots).toBe(4);
    expect(ran.width as number).toBeCloseTo(totals.width as number, 3);
    const ranWidths = await page.evaluate(async () => (await window.grammar.data.widths).features.map((feature) => feature.properties?.compute?.width));
    expect(ranWidths).toHaveLength(4);
    ranWidths.forEach((width, i) => expect(width as number).toBeCloseTo(widths[i] as number, 3));
});

// A pass writes back a new table `scored`, which the host's database may already hold. window.runOnHostDb runs the steps
// on a database the page makes, which window.hostRows reads, after a refusal too.

/** Three readings with the ids `ids`, which autk-db's export gives each row as its feature id, valued 1, 2 and 3. */
function readingsWithIds(ids: [number, number, number]): DataSourceSpec {
    return {
        type: 'csv', outputTableName: 'readings', geometryColumns: true,
        csvObject: [['id', 'v', 'Latitude', 'Longitude'], [ids[0], 1, 40.751, -73.985], [ids[1], 2, 40.752, -73.984], [ids[2], 3, 40.753, -73.983]],
    };
}

/** A table of the name the pass writes, which the host's database already holds: two points. */
const hostScored: DataSourceSpec = {
    type: 'csv', outputTableName: 'scored', geometryColumns: true,
    csvObject: [['name', 'Latitude', 'Longitude'], ['first', 40.754, -73.982], ['second', 40.755, -73.981]],
};

const scoredPass: ComputeSpec = { type: 'clusters', dataRef: 'readings', outputColumnName: 'cluster', outputTableName: 'scored', writeBack: true };

/** The tables of the host's database whose names hold `scored`: the table itself, and any table aside. */
function scoredTables(page: Page): Promise<Array<Record<string, unknown>>> {
    return page.evaluate(() => window.hostRows("SELECT table_name AS name FROM information_schema.tables WHERE table_name LIKE '%scored%' ORDER BY name"));
}

test("leaves the host's table as it was, and no empty table, when autk-db refuses the rows a pass writes back as a new table", async ({ page }) => {
    // Readings whose id column repeats: autk-db keeps no two rows of a layer with one feature id.
    const readings = readingsWithIds([3, 3, 4]);
    /** Runs a spec's steps on a database the page makes, and gives the refusal of the step that failed. */
    const refusal = (spec: UrbanSpec) => page.evaluate((s) => window.runOnHostDb(s, []), spec).then(() => 'no refusal', (error: Error) => error.message);
    const refused = /Clusters pass over "readings": autk-db could not keep "scored": Duplicate GeoJSON feature ID: "?3"?/;

    // Without a table of that name, the refusal leaves none: neither an empty one nor any other.
    const alone = await refusal({ data: [area, readings], compute: [scoredPass] });
    expect(await scoredTables(page)).toEqual([]);
    expect(alone).toMatch(refused);

    // With one, the refusal leaves it as it was.
    const over = await refusal({ data: [area, hostScored, readings], compute: [scoredPass] });
    expect(await page.evaluate(() => window.hostRows('SELECT count(*) AS n FROM scored'))).toEqual([{ n: 2 }]);
    expect(await scoredTables(page)).toEqual([{ name: 'scored' }]);
    expect(over).toMatch(refused);
    expect(await page.evaluate(() => window.hostRows('SELECT name FROM scored ORDER BY name'))).toEqual([{ name: 'first' }, { name: 'second' }]);
});

test("puts the rows a pass writes back as a new table in place of the host's table of that name, and leaves no table aside", async ({ page }) => {
    await page.evaluate((spec) => window.runOnHostDb(spec, []), { data: [area, hostScored, readingsWithIds([3, 4, 5])], compute: [scoredPass] } as UrbanSpec);
    expect(await scoredTables(page)).toEqual([{ name: 'scored' }]);
    // The pass's three readings, each at a point of its own, so in a cluster of its own; the host's two rows are gone.
    expect(await page.evaluate(() => window.hostRows(
        "SELECT CAST(properties->>'v' AS INTEGER) AS v, CAST(properties->'compute'->>'cluster' AS INTEGER) AS cluster FROM scored ORDER BY v")))
        .toEqual([{ v: 1, cluster: 0 }, { v: 2, cluster: 1 }, { v: 3, cluster: 2 }]);
});

// A host made AutkGrammar with adapters of its own around the grammar's (wrapDataAdapter and wrapComputeAdapter), which
// every run calls instead. window.runWrapped makes them: they record what goes through them and hand it on, the data
// adapter handing the grammar's a database the page made, as the README's example does. window.runWrappedAgain runs
// that grammar again.

test("sends a run's workspaces, every source and every pass through a host's own adapters around the grammar's, on the host's database", async ({ page }) => {
    const spec: UrbanSpec = {
        // autk-db's own CRS and grid for the default workspace, so the run sets up its workspaces and draws as without them.
        workspaces: [{ coordinateFormat: 'EPSG:3395', precisionGrid: 0.01 }],
        data: [
            // Listed first, the sources after compute run once both passes have, in this order.
            { type: 'join', dataRef: 'squares', joinDataRef: 'pins', groupBy: [{ column: '*', aggregateFn: 'count' }], after: 'compute' },
            area, fourSquares, pins,
            {
                type: 'sql', outputTableName: 'sizes', after: 'compute',
                query: "SELECT CAST(properties->'compute'->>'block' AS INTEGER) AS block, CAST(count(*) AS INTEGER) AS squares FROM blocks GROUP BY block ORDER BY block",
            },
        ],
        compute: [
            { type: 'clusters', dataRef: 'squares', outputColumnName: 'cluster', writeBack: true },
            { type: 'clusters', dataRef: 'squares', outputColumnName: 'block', outputTableName: 'blocks', writeBack: true },
        ],
        map: { layerRefs: [{ dataRef: 'area' }, { dataRef: 'squares', getFnv: 'sjoin.count.pins' }] },
    };
    const seen = await page.evaluate((s) => window.runWrapped(s), spec);

    // Each wrap function was called once, as the grammar was made.
    expect([...seen.wrapped].sort()).toEqual(['compute', 'data']);
    // The workspaces, every source and every pass went through the host's adapters once each, in the order the engine
    // runs them: the sources before compute in the order of data, the passes, then the sources after compute.
    expect(seen.steps).toEqual([
        'workspaces',
        'source geojson area', 'source geojson squares', 'source geojson pins',
        'pass clusters squares', 'pass clusters blocks',
        'source join squares', 'source sql sizes',
    ]);
    // The run went on with the database the host's data adapter handed the grammar's, which holds the run's tables.
    expect(seen.onHostDb).toBe(true);
    expect(await page.evaluate(() => window.hostRows('SELECT block, squares FROM sizes ORDER BY block')))
        .toEqual([{ block: 0, squares: 2 }, { block: 1, squares: 2 }]);
    // The grammar's own adapters ran inside the host's: the map draws each square with the pass's cluster and the join's
    // count of pins, as a run without the host's adapters draws them.
    const drawn = await page.evaluate(() => window.drawnRows('map0', 'squares').map((row) =>
        `${row?.name} ${(row?.compute as { cluster?: number } | undefined)?.cluster} ${(row?.sjoin as { count?: { pins?: number } } | undefined)?.count?.pins}`));
    expect(drawn.sort()).toEqual(['a 0 2', 'b 0 0', 'c 1 1', 'd 1 0']);
    await runSpec(page, spec);
    const unwrapped = await page.evaluate(() => window.drawnRows('map0', 'squares').map((row) =>
        `${row?.name} ${(row?.compute as { cluster?: number } | undefined)?.cluster} ${(row?.sjoin as { count?: { pins?: number } } | undefined)?.count?.pins}`));
    expect(unwrapped.sort()).toEqual(drawn);
});

test("runs the README's after example twice on one grammar, each run on a database of the host's own that wrapDataAdapter hands it", async ({ page }) => {
    // The README's example of a source after compute: an OpenStreetMap area, a clusters pass written back, and a sql
    // source that counts the buildings of each block the pass kept in autk-db, plotted.
    const spec: UrbanSpec = {
        data: [
            { type: 'osm', outputTableName: 'fidi', pbfFileUrl: '/data/lower_mnt.osm.pbf', queryArea: { bbox: [-74.0132, 40.7032, -74.0072, 40.7088] }, autoLoadLayers: { layers: ['buildings'] } },
            {
                type: 'sql',
                outputTableName: 'largest_blocks',
                query: "SELECT CAST(properties->'compute'->>'block' AS INTEGER) AS block, CAST(count(*) AS INTEGER) AS buildings FROM fidi_blocks GROUP BY block ORDER BY buildings DESC, block LIMIT 10",
                after: 'compute',
            },
        ],
        compute: [{ type: 'clusters', dataRef: 'fidi_buildings', outputColumnName: 'block', outputTableName: 'fidi_blocks', writeBack: true }],
        plot: { dataRef: 'largest_blocks', mark: 'bar', axis: ['block', 'buildings'], tickFormats: [',~f', ',~f'] },
    };
    const largest = 'SELECT block, buildings FROM largest_blocks ORDER BY buildings DESC, block';
    const bars = () => page.evaluate(() => document.querySelectorAll('#plot rect.autkMark').length);

    const first = await page.evaluate((s) => window.runWrapped(s), spec);
    expect([first.onHostDb, first.databases]).toEqual([true, 1]);
    const blocks = await page.evaluate((query) => window.hostRows(query), largest);
    expect(blocks.length).toBeGreaterThan(0);
    expect(await bars()).toBe(blocks.length);

    // The same grammar runs the spec again, as a host that keeps one grammar does. autk-db keeps a database's tables, its
    // workspace's extent and crop, and its grid: it refuses an OpenStreetMap source once the workspace holds another
    // table, such as the blocks the first run's pass wrote back.
    const second = await page.evaluate((s) => window.runWrappedAgain(s), spec);
    // The wrap functions were called once, as the grammar was made, and the run went through them as the first did.
    expect([...second.wrapped].sort()).toEqual(['compute', 'data']);
    expect(second.steps).toEqual(first.steps);
    // The run went on a database of its own, the second the host made, which holds this run's tables: the same blocks.
    expect([second.onHostDb, second.databases]).toEqual([true, 2]);
    expect(await page.evaluate((query) => window.hostRows(query), largest)).toEqual(blocks);
    expect(await bars()).toBe(blocks.length);
});

// What a run handed each view, which a host reads with the collection of each layer mapLayers gives and with
// plotCollection.

test("gives the collection a run handed each view: the one autk-map was handed for each layer, and every row for a plot", async ({ page }) => {
    // Five sites, c without a geometry, and a heatmap of the nine spots, drawn on one map; a plot of the sites.
    const sites = ['a', 'b', 'c', 'd', 'e'].map((name, i) => ({
        type: 'Feature' as const,
        properties: { name, v: i * 10, w: 40 - i * 10 },
        geometry: name === 'c' ? null : { type: 'Point' as const, coordinates: [-73.985 + i * 0.002, 40.75 + i * 0.001] },
    }));
    await runSpec(page, {
        data: [
            { type: 'geojson', outputTableName: 'sites', geojsonObject: { type: 'FeatureCollection', features: sites } },
            spots,
            { type: 'heatmap', outputTableName: 'heat', joinDataRef: 'spots', near: { distance: 1000 }, grid: { rows: 2, columns: 2 } },
        ],
        map: { id: 'm', layerRefs: [{ dataRef: 'heat' }, { dataRef: 'sites', title: 'Sites' }] },
        plot: { id: 'p', dataRef: 'sites', mark: 'scatter', axis: ['v', 'w'] },
    } as unknown as UrbanSpec);

    // Each layer's collection is the very one autk-map was handed for it: the raster's, of one feature, and the sites'.
    expect(await page.evaluate(() => [window.handedToLayer('map0', 'heat', 'heat'), window.handedToLayer('map0', 'sites', 'Sites')]))
        .toEqual([true, true]);
    expect(await page.evaluate(() => window.grammar.mapLayer('heat', 'm')?.collection.features.length)).toBe(1);
    // The layer of the sites draws those of its features that have a shape: c has none.
    expect((await page.evaluate(() => window.drawnRows('map0', 'Sites'))).map((row) => row?.name).sort()).toEqual(['a', 'b', 'd', 'e']);
    // The plot's collection is every row of the sites, c among them, in their order, which its marks draw.
    const plotted = await page.evaluate(() => window.grammar.plotCollection('p')?.features.map((feature) => [feature.properties?.name, feature.geometry === null]));
    expect(plotted).toEqual([['a', false], ['b', false], ['c', true], ['d', false], ['e', false]]);
    expect((await page.evaluate(() => window.plotMarks())).map((mark) => mark.datum?.name).sort()).toEqual(['a', 'b', 'c', 'd', 'e']);

    // destroy(), which each run calls first, lets the last run's views go.
    await page.evaluate(() => window.grammar.destroy());
    expect(await page.evaluate(() => [window.grammar.mapLayers('sites').length, window.grammar.plotCollection('p') ?? null])).toEqual([0, null]);
});

test('refuses a points layer in a render pass, and names the layer', async ({ page }) => {
    // autk-compute would skip it with only a warning. The schema refuses the type too.
    await expect(runSpec(page, {
        data: [area, zones, spots],
        compute: [{
            type: 'render',
            outputTableName: 'seen',
            layers: [{ id: 'zones', dataRef: 'zones', type: 'polygons' }, { id: 'spots', dataRef: 'spots', type: 'points' as never }],
            viewpoints: { dataRef: 'spots' },
            aggregation: { type: 'classes' },
        }],
    })).rejects.toThrow('Render pass "seen": layer "spots" has the type "points", which a render pass cannot draw.');
});

test('refuses a compute pass of an unknown type, which ran as a GPGPU pass', async ({ page }) => {
    // A misspelt type ran the pass as a GPGPU pass, which failed on the shader fields it lacks, with no word of the type.
    await expect(runSpec(page, {
        data: [area, zones],
        compute: [{ type: 'window', dataRef: 'zones', floors: 1, outputTableName: 'w' } as unknown as ComputeSpec],
    })).rejects.toThrow('Unknown compute pass type "window".');
});

test('refuses collect in a heatmap groupBy, naming the heatmap, and builds the heatmap with count', async ({ page }) => {
    // collect lists the rows near a cell, and a cell holds one value. The schema refuses it, but a spec the schema never
    // checked reaches the adapter, which passed it on to autk-db.
    const heatmap = (aggregateFn: string) => ({
        type: 'heatmap', outputTableName: 'heat', joinDataRef: 'spots', near: { distance: 500 }, grid: { rows: 2, columns: 2 },
        groupBy: [{ column: 'id', aggregateFn }],
    }) as unknown as DataSourceSpec;
    await expect(runSpec(page, { data: [area, spots, heatmap('collect')] }))
        .rejects.toThrow('Heatmap "heat": aggregateFn "collect" lists the rows near a cell, and a cell holds one value; use sum, avg, count, min, max or weighted.');
    await runSpec(page, { data: [area, spots, heatmap('count')], map: { layerRefs: [{ dataRef: 'heat', getFnv: 'count.spots' }] } });
    expect((await mapLayers(page)).map((layer) => [layer.id, layer.type])).toEqual([['heat', 'raster']]);
});

test('refuses a heatmap groupBy entry with no aggregateFn, naming the heatmap and its column, which autk-db 4.1.1 drew as 0', async ({ page }) => {
    // A cell holds one value, and nothing combines the rows near it without an aggregate. The schema refuses such an
    // entry, but a spec it never checked reaches the adapter, which passed it on to autk-db, which lists the column's
    // values near each cell for it: on 4.1.1 its band read 0 in every cell, with no error.
    const heatmap = (groupBy: HeatmapSourceSpec['groupBy']): DataSourceSpec => ({
        type: 'heatmap', outputTableName: 'heat', joinDataRef: 'spots', near: { distance: 10000 }, grid: { rows: 2, columns: 2 }, groupBy,
    });
    const refusal = 'Heatmap "heat": the groupBy entry for column "id" has no aggregateFn to combine the rows near a cell, and a cell holds one value; use sum, avg, count, min, max or weighted.';
    await expect(runSpec(page, { data: [area, spots, heatmap([{ column: 'id' }])] })).rejects.toThrow(refusal);
    // Behind an entry that has one, it is still the entry named. A JSON spec's null is no aggregateFn, as autk-db reads it.
    await expect(runSpec(page, { data: [area, spots, heatmap([{ column: '*', aggregateFn: 'count' }, { column: 'id' }])] })).rejects.toThrow(refusal);
    await expect(runSpec(page, { data: [area, spots, heatmap([{ column: 'id', aggregateFn: null as never }])] })).rejects.toThrow(refusal);
    // With an aggregateFn, the same entry builds the heatmap: each of the four cells is within 10 km of all nine spots.
    await runSpec(page, { data: [area, spots, heatmap([{ column: 'id', aggregateFn: 'count' }])], map: { layerRefs: [{ dataRef: 'area' }, { dataRef: 'heat' }] } });
    expect(await page.evaluate(() => window.handedBand('map0', 'heat', 'band_1'))).toEqual([9, 9, 9, 9]);
});

test('counts the rows near each cell of a heatmap without groupBy, as with a count, which autk-db 4.1.1 drew as 0', async ({ page }) => {
    // Each of the four cells is within 10 km of all nine spots.
    const heatmap = (fields: object): DataSourceSpec => ({
        type: 'heatmap', outputTableName: 'heat', joinDataRef: 'spots', near: { distance: 10000 }, grid: { rows: 2, columns: 2 }, ...fields,
    }) as DataSourceSpec;
    const cells = async (fields: object) => {
        await runSpec(page, { data: [area, spots, heatmap(fields)], map: { layerRefs: [{ dataRef: 'area' }, { dataRef: 'heat' }] } });
        return page.evaluate(() => window.handedBand('map0', 'heat', 'band_1'));
    };
    expect(await cells({ groupBy: [{ column: '*', aggregateFn: 'count' }] })).toEqual([9, 9, 9, 9]);
    expect(await cells({})).toEqual([9, 9, 9, 9]);
});

test('smooths heatmap bands only for a positive smoothingSigma', async ({ page }) => {
    const [neighborhoods, noise, source] = heatmapGeojson.data!;
    const cells = async (options: Pick<HeatmapSourceSpec, 'smoothingSigma'>) => {
        await runSpec(page, {
            ...heatmapGeojson,
            data: [neighborhoods, noise, { ...source as HeatmapSourceSpec, ...options }],
        });
        return (await heatmapLayer(page)).finite;
    };
    const raw = await cells({});
    expect(await cells({ smoothingSigma: 0 })).toEqual(raw);
    const smooth = await cells({ smoothingSigma: 1.5 });
    expect(smooth).toHaveLength(raw.length);
    expect(Math.max(...smooth)).toBeLessThan(Math.max(...raw));
    expect(smooth.some(value => !Number.isInteger(value))).toBe(true);
    await expect(cells({ smoothingSigma: 33 })).rejects.toThrow('smoothingSigma');
});

test('accepts useCentroid on a heatmap', async ({ page }) => {
    const [neighborhoods, noise, heatmap] = heatmapGeojson.data!;
    const withNear = (near: object): UrbanSpec => ({
        ...heatmapGeojson,
        data: [neighborhoods, noise, { ...heatmap, near } as DataSourceSpec],
    });
    await runSpec(page, withNear({ distance: 1000 }));
    const byDefault = await heatmapLayer(page);
    await runSpec(page, withNear({ distance: 1000, useCentroid: true }));
    expect((await heatmapLayer(page)).finite).toEqual(byDefault.finite);
    await runSpec(page, withNear({ distance: 1000, useCentroid: false }));
    // Point rows have no extent, so the result matches; this checks that the option is accepted.
    expect((await heatmapLayer(page)).finite).toEqual(byDefault.finite);
});

test('builds a heatmap band with normalize: from the raw counts on autk-db 4.1.1, rescaled from 0 to 1 with autark#132', async ({ page }) => {
    // autk-db 4.1.1 builds a normalized band from the values as they are, under the label it has without normalize.
    // urban-toolkit/autark#132, on Autark's main, rescales it from 0 to 1 across the cells and adds _norm to its label.
    // The label tells which of the two built the band. Autark 5.0.0 holds #132, so both E2E legs check the rescaled
    // one.
    const [neighborhoods, noise, source] = heatmapGeojson.data!;
    const heatmap = source as HeatmapSourceSpec;
    await runSpec(page, heatmapGeojson);
    const raw = (await heatmapLayer(page)).finite;
    expect(Math.max(...raw), 'the busiest cell counts many complaints').toBeGreaterThan(1);
    await runSpec(page, {
        ...heatmapGeojson,
        data: [neighborhoods, noise, { ...heatmap, groupBy: heatmap.groupBy!.map((group) => ({ ...group, normalize: true })) }],
    });
    const normalized = (await heatmapLayer(page)).finite;
    const bands = await page.evaluate(() => window.dbBands('heatmap'));
    expect(bands.map((band) => band.id)).toEqual(['band_1']);
    if (bands[0].label === 'count_noise') {
        expect(normalized).toEqual(raw);
    } else {
        expect(bands[0].label).toBe('count_noise_norm');
        const low = Math.min(...raw);
        const high = Math.max(...raw);
        expect(normalized).toHaveLength(raw.length);
        normalized.forEach((value, cell) => expect(value, `cell ${cell}`).toBeCloseTo((raw[cell] - low) / (high - low), 5));
    }
});

test('saves the rows of a sql source as a table, drawn as its layerType says, or plotted without one', async ({ page }) => {
    const { tables } = await runSpec(page, {
        data: [
            area,
            zones,
            { type: 'sql', outputTableName: 'high', query: "SELECT * FROM zones WHERE CAST(properties->>'v' AS INTEGER) >= 20", layerType: 'polygons' },
            { type: 'sql', outputTableName: 'zone_values', query: "SELECT CAST(properties->>'id' AS INTEGER) AS id, CAST(properties->>'v' AS INTEGER) AS v FROM zones" },
        ],
        map: { layerRefs: [{ dataRef: 'zones' }, { dataRef: 'high', title: 'High', color: '#d62728' }] },
        plot: { dataRef: 'zone_values', mark: 'bar', axis: ['id', 'v'] },
    });
    // The two zones the query keeps, drawn as polygons on the map.
    expect(tables.high.features).toBe(2);
    expect((await page.evaluate(() => window.drawnRows('map0', 'High'))).map((row) => Number(row?.v)).sort((a, b) => a - b)).toEqual([20, 30]);
    expect((await layerById(page)).High.type).toBe('polygons');
    // A table without a layer type is not listed in data, and a plot draws its rows.
    expect(tables.zone_values).toBeUndefined();
    const bars = await page.evaluate(() => [...document.querySelectorAll('#plot rect.autkMark')]
        .map((bar) => (bar as Element & { __data__?: { id?: number; v?: number } }).__data__)
        .map((datum) => `${datum?.id} ${datum?.v}`));
    expect(bars.sort()).toEqual(['0 0', '1 10', '2 20', '3 30']);

    // autk-db runs a SELECT only, and the run names the source it refused.
    await expect(runSpec(page, { data: [area, zones, { type: 'sql', outputTableName: 'gone', query: 'DROP TABLE zones' }] }))
        .rejects.toThrow('SQL source "gone": Only SELECT queries are allowed for raw queries.');
});

test('saves a sql source whose query returns its geometry as geometry, and tells one that DuckDB finds no geometry column for to name a geometry it returns so', async ({ page }) => {
    // autk-db puts the geometry of a table a query saves on the workspace's grid, read from a column named geometry, with
    // a layerType or without one. DuckDB's error for a geometry under another name is the one for a query that reads a
    // geometry column its table lacks, so the advice holds for both.
    const centers = (name: string): DataSourceSpec => ({
        type: 'sql', outputTableName: 'centers', query: `SELECT CAST(properties->>'id' AS INTEGER) AS id, ST_Centroid(geometry) AS ${name} FROM zones`,
    });
    await runSpec(page, { data: [area, zones, centers('geometry')] });
    expect(await page.evaluate(() => window.dbRows('SELECT id FROM centers ORDER BY id'))).toEqual([{ id: 0 }, { id: 1 }, { id: 2 }, { id: 3 }]);
    const counts: DataSourceSpec = { type: 'csv', outputTableName: 'counts', csvObject: [['zone', 'count'], [1, 10]] };
    /** The run's message when it was refused. */
    const refusal = (spec: UrbanSpec) => runSpec(page, spec).then(() => 'ran', (error: Error) => error.message);
    const advice = (table: string) => expect.stringContaining(
        `SQL source "${table}": if the query returns a geometry, name it geometry, for example ST_Centroid(geometry) AS geometry. autk-db: Binder Error: Referenced column "geometry" not found`,
    );
    expect([
        await refusal({ data: [area, zones, centers('center')] }),
        // A table of plain columns has no geometry to read.
        await refusal({ data: [counts, { type: 'sql', outputTableName: 'placed', query: 'SELECT zone, geometry FROM counts' }] }),
    ]).toEqual([advice('centers'), advice('placed')]);
});

test('replaces and updates the rows of a table with an update source, and the map and the plot draw them as they are now', async ({ page }) => {
    /** Each bar of the plot, as its two axes' values. */
    const bars = (axes: [string, string]) => page.evaluate((axes) => [...document.querySelectorAll('#plot rect.autkMark')]
        .map((bar) => (bar as Element & { __data__?: Record<string, unknown> }).__data__ ?? {})
        .map((datum) => `${datum[axes[0]]} ${datum[axes[1]]}`)
        .sort(), axes);

    // A table without a geometry, updated by month: February changes, and April, which matches no row, is added.
    const sales: DataSourceSpec = { type: 'csv', outputTableName: 'sales', csvObject: [['month', 'total'], ['Jan', 3], ['Feb', 5], ['Mar', 2]] };
    const salesPlot: PlotSpec = { dataRef: 'sales', mark: 'bar', axis: ['month', 'total'] };
    await runSpec(page, {
        data: [sales, { type: 'update', dataRef: 'sales', strategy: 'update', idColumn: 'month', jsonObject: [{ month: 'Feb', total: 9 }, { month: 'Apr', total: 4 }] }],
        plot: salesPlot,
    });
    expect(await bars(['month', 'total'])).toEqual(['Apr 4', 'Feb 9', 'Jan 3', 'Mar 2']);
    await runSpec(page, { data: [sales, { type: 'update', dataRef: 'sales', strategy: 'replace', jsonObject: [{ month: 'May', total: 7 }] }], plot: salesPlot });
    expect(await bars(['month', 'total'])).toEqual(['May 7']);

    // A table with a geometry, updated by a property with a feature of its own export, whose coordinates are the
    // workspace's: zone 2 takes the value 99.
    await runSpec(page, { data: [area, zones] });
    const exported = await page.evaluate(async () => (await window.grammar.data.zones).features);
    const changed = exported.filter((feature) => feature.properties?.id === 2).map((feature) => ({ ...feature, properties: { ...feature.properties, v: 99 } }));
    expect(changed).toHaveLength(1);
    await runSpec(page, {
        data: [area, zones, { type: 'update', dataRef: 'zones', strategy: 'update', idColumn: 'properties.id', geojsonObject: { type: 'FeatureCollection', features: changed } } as DataSourceSpec],
        map: { layerRefs: [{ dataRef: 'zones' }] },
        plot: { dataRef: 'zones', mark: 'bar', axis: ['id', 'v'] },
    });
    // The map draws the new value, and so does the plot, which no longer reads the rows the GeoJSON source loaded.
    expect((await page.evaluate(() => window.drawnRows('map0', 'zones'))).map((row) => `${row?.id} ${row?.v}`).sort()).toEqual(['0 0', '1 10', '2 99', '3 30']);
    expect(await bars(['id', 'v'])).toEqual(['0 0', '1 10', '2 99', '3 30']);

    // autk-db's refusal names the table.
    await expect(runSpec(page, { data: [area, zones, { type: 'update', dataRef: 'nowhere', strategy: 'replace', jsonObject: [{ v: 1 }] }] }))
        .rejects.toThrow('Update of "nowhere": Table nowhere not found.');
});

test("updates a table without a geometry by the names of its columns, whatever the order of a given row's keys", async ({ page }) => {
    // autk-db stages the given rows with their columns in the order of their keys, then inserts them by position: on 4.1.1
    // { count: 25, zone: 2 } wrote 25 in zone and 2 in count, and { total: 9, month: 'Feb' } was refused for its total.
    const zoneCounts: DataSourceSpec = { type: 'csv', outputTableName: 'zones', csvObject: [['zone', 'count'], [1, 10], [2, 20]] };
    const sales: DataSourceSpec = { type: 'csv', outputTableName: 'sales', csvObject: [['month', 'total'], ['Jan', 3], ['Feb', 5]] };
    /** The table's rows in autk-db once the update ran, or the run's message when it was refused. */
    const updated = (source: DataSourceSpec, dataRef: string, idColumn: string, jsonObject: Array<Record<string, unknown>>) =>
        runSpec(page, { data: [source, { type: 'update', dataRef, strategy: 'update', idColumn, jsonObject }] })
            .then(() => page.evaluate((table) => window.dbRows(`SELECT * FROM ${table} ORDER BY 1`), dataRef), (error: Error) => error.message);
    expect([
        await updated(zoneCounts, 'zones', 'zone', [{ count: 25, zone: 2 }]),
        await updated(sales, 'sales', 'month', [{ total: 9, month: 'Feb' }]),
        // A column a row leaves out is null in it, and a key the table lacks is refused.
        await updated(sales, 'sales', 'month', [{ month: 'Feb' }]),
        await updated(sales, 'sales', 'month', [{ month: 'Feb', total: 9, note: 'late' }]),
    ]).toEqual([
        [{ zone: 1, count: 10 }, { zone: 2, count: 25 }],
        [{ month: 'Feb', total: 9 }, { month: 'Jan', total: 3 }],
        [{ month: 'Feb', total: null }, { month: 'Jan', total: 3 }],
        expect.stringContaining('Update of "sales": jsonObject[0] has "note", which is not a column of the table: "month", "total".'),
    ]);
});

test('autk-db 4.1.1, handed the jsonObject rows of an update as 5.6.0 handed them, writes a key a row leaves out as null and matches names without regard to case', async ({ page }) => {
    // This test encodes autk-db 4.1.1, run as 5.6.0's data adapter ran it: an update of a table without a geometry handed
    // its jsonObject to updateTable unchanged (window.dbUpdate). autk-db stages the rows with DuckDB's read_json_auto,
    // deletes the table's rows whose idColumn value a staged row has, then inserts every staged row by position. The
    // grammar writes such rows as autk-db wrote these, each with its keys in the table's column order (the next test).
    // Both E2E legs run autk-db 5.0.0, which writes them as 4.1.1 did, so a later autk-db that writes them
    // otherwise fails here.
    const zoneCounts = (zone: string, count: string): DataSourceSpec => ({ type: 'csv', outputTableName: 'zones', csvObject: [[zone, count], [1, 10], [2, 20]] });
    const sales: DataSourceSpec = { type: 'csv', outputTableName: 'sales', csvObject: [['month', 'total'], ['Jan', 3], ['Feb', 5]] };
    /** The table's rows once autk-db's update ran on the rows as given, or autk-db's refusal. */
    const written = async (source: DataSourceSpec, table: string, idColumn: string, data: Array<Record<string, unknown>>) => {
        await runSpec(page, { data: [source] });
        return page.evaluate(async ([table, idColumn, data]) => {
            try {
                await window.dbUpdate({ tableName: table, data, strategy: 'update', idColumn });
            } catch (error) {
                return `refused: ${error instanceof Error ? error.message : String(error)}`;
            }
            return window.dbRows(`SELECT * FROM ${table} ORDER BY 1`);
        }, [table, idColumn, data] as const);
    };
    const refused = expect.stringMatching(/^refused: /);
    expect([
        // A key one row gives and another leaves out: null in the row that leaves it out.
        await written(zoneCounts('zone', 'count'), 'zones', 'zone', [{ zone: 2, count: 25 }, { zone: 3 }]),
        // Keys in another case than the table's columns.
        await written(zoneCounts('Zone', 'Count'), 'zones', 'zone', [{ zone: 2, count: 25 }]),
        // A null in a column no row gives a value, as the grammar hands autk-db a key a row leaves out.
        await written(sales, 'sales', 'month', [{ month: 'Feb', total: null }]),
        // A column no row gives: the staged rows have one column fewer than the table.
        await written(sales, 'sales', 'month', [{ month: 'Feb' }]),
        // A key the table lacks, in place of one of its columns: its value goes into that column.
        await written(zoneCounts('zone', 'count'), 'zones', 'zone', [{ zone: 2, note: 5 }]),
        // A key the table lacks, beside all of its columns: the staged rows have one column more than the table.
        await written(zoneCounts('zone', 'count'), 'zones', 'zone', [{ zone: 2, count: 25, note: 'late' }]),
        // Two keys that name one column, in two cases.
        await written(zoneCounts('zone', 'count'), 'zones', 'zone', [{ zone: 2, Zone: 3, count: 25 }]),
    ]).toEqual([
        [{ zone: 1, count: 10 }, { zone: 2, count: 25 }, { zone: 3, count: null }],
        [{ Zone: 1, Count: 10 }, { Zone: 2, Count: 25 }],
        [{ month: 'Feb', total: null }, { month: 'Jan', total: 3 }],
        refused,
        [{ zone: 1, count: 10 }, { zone: 2, count: 5 }],
        refused,
        refused,
    ]);
});

test('updates a table without a geometry as autk-db 4.1.1 wrote the rows 5.6.0 handed it, each value in the column its key names, and refuses a key the table lacks', async ({ page }) => {
    // The rows of the test before this one, through the grammar: a column a row leaves out is null in it, and a key names
    // its column without regard to case. A key the table lacks, which 4.1.1 wrote into another column or refused, is
    // refused, naming it.
    const zoneCounts = (zone: string, count: string): DataSourceSpec => ({ type: 'csv', outputTableName: 'zones', csvObject: [[zone, count], [1, 10], [2, 20]] });
    const lower = zoneCounts('zone', 'count');
    const upper = zoneCounts('Zone', 'Count');
    /** The table's rows in autk-db once the update ran, or the run's message when it was refused. */
    const updated = (source: DataSourceSpec, jsonObject: Array<Record<string, unknown>>) =>
        runSpec(page, { data: [source, { type: 'update', dataRef: 'zones', strategy: 'update', idColumn: 'zone', jsonObject }] })
            .then(() => page.evaluate(() => window.dbRows('SELECT * FROM zones ORDER BY 1')), (error: Error) => error.message);
    const notAColumn = expect.stringContaining('Update of "zones": jsonObject[0] has "note", which is not a column of the table: "zone", "count".');
    expect([
        await updated(lower, [{ zone: 2, count: 25 }, { zone: 3 }]),
        await updated(lower, [{ count: 25, zone: 2 }, { zone: 3 }]),
        await updated(upper, [{ zone: 2, count: 25 }]),
        await updated(upper, [{ count: 25, zone: 2 }]),
        await updated(lower, [{ zone: 2, note: 5 }]),
        await updated(lower, [{ zone: 2, count: 25, note: 'late' }]),
        await updated(lower, [{ zone: 2, Zone: 3, count: 25 }]),
    ]).toEqual([
        [{ zone: 1, count: 10 }, { zone: 2, count: 25 }, { zone: 3, count: null }],
        [{ zone: 1, count: 10 }, { zone: 2, count: 25 }, { zone: 3, count: null }],
        [{ Zone: 1, Count: 10 }, { Zone: 2, Count: 25 }],
        [{ Zone: 1, Count: 10 }, { Zone: 2, Count: 25 }],
        notAColumn,
        notAColumn,
        expect.stringContaining('Update of "zones": jsonObject[0] has "zone" and "Zone", which name one column of the table, "zone".'),
    ]);
});

test('refuses the update strategy on a table whose column named as a whole number comes after another, and leaves its rows as they were', async ({ page }) => {
    // The rows of an update reach autk-db as JSON objects, which put a key named as a whole number, such as "2020", before
    // the others, and autk-db 4.1.1 inserts them by position: zone 2's row below wrote 25 in zone and 2 in "2020". The run
    // refuses such an update before autk-db runs. A refused run leaves the grammar no database to read, so the run goes
    // through runWrapped, whose database hostRows reads back.
    const zones: DataSourceSpec = { type: 'csv', outputTableName: 'zones', csvObject: [['zone', '2020'], [1, 10], [2, 20]] };
    const spec = { data: [zones, { type: 'update', dataRef: 'zones', strategy: 'update', idColumn: 'zone', jsonObject: [{ zone: 2, '2020': 25 }] }] } as UrbanSpec;
    const outcome = await page.evaluate((spec) => window.runWrapped(spec), spec).then(() => 'ran', (error: Error) => error.message);
    expect(await page.evaluate(() => window.hostRows('SELECT * FROM zones ORDER BY 1'))).toEqual([{ zone: 1, '2020': 10 }, { zone: 2, '2020': 20 }]);
    expect(outcome).toContain(`Update of "zones": the update strategy cannot change a table whose column "2020", named as a whole number, comes after "zone". Use strategy 'replace' with every row of the table, or rename the column.`);
});

test('replaces the rows of a layer of plain columns, and refuses the update strategy on it, which autk-db 4.1.1 cannot run there', async ({ page }) => {
    // A CSV table of points keeps each value in a column of its own beside its geometry: it has no properties column,
    // which autk-db's update of a layer sets, and no feature id.
    const noise: DataSourceSpec = {
        type: 'csv', outputTableName: 'noise', geometryColumns: true,
        csvObject: [['key', 'level', 'Latitude', 'Longitude'], [1, 50, 40.75, -73.98], [2, 70, 40.76, -73.97]],
    };
    await runSpec(page, { data: [noise] });
    const exported = await page.evaluate(async () => (await window.grammar.data.noise).features);
    expect(exported).toHaveLength(2);
    const edited = {
        type: 'FeatureCollection',
        features: exported.map((feature) => ({ ...feature, properties: { ...feature.properties, level: feature.properties?.key === 2 ? 75 : feature.properties?.level } })),
    };
    // replace swaps its rows for its own export, edited.
    await runSpec(page, { data: [noise, { type: 'update', dataRef: 'noise', strategy: 'replace', geojsonObject: edited } as DataSourceSpec] });
    expect(await page.evaluate(async () => (await window.grammar.data.noise).features.map((feature) => Number(feature.properties?.level)).sort((a, b) => a - b)))
        .toEqual([50, 75]);

    // The update strategy is refused, by a property, by a column or with rows without a geometry, before autk-db runs; so
    // is an update of a sql source's table of plain columns drawn as a layer.
    const outcome = (spec: UrbanSpec) => runSpec(page, spec).then(() => 'ran', (error: Error) => error.message);
    const update = (dataRef: string, fields: object) => ({ type: 'update', dataRef, strategy: 'update', ...fields }) as DataSourceSpec;
    const zoneValues: DataSourceSpec = {
        type: 'sql', outputTableName: 'zone_values', layerType: 'polygons',
        query: "SELECT CAST(properties->>'id' AS INTEGER) AS zone, CAST(properties->>'v' AS INTEGER) AS v, geometry FROM zones",
    };
    const zoneTwo = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: null, properties: { zone: 2, v: 99 } }] };
    const refused = (table: string) => expect.stringContaining(`Update of "${table}": on a layer, the update strategy sets the properties column of each row it matches, and this layer has none`);
    expect([
        await outcome({ data: [noise, update('noise', { idColumn: 'properties.key', geojsonObject: edited })] }),
        await outcome({ data: [noise, update('noise', { idColumn: 'key', geojsonObject: edited })] }),
        await outcome({ data: [noise, update('noise', { idColumn: 'key', jsonObject: [{ key: 2, level: 75 }] })] }),
        await outcome({ data: [area, zones, zoneValues, update('zone_values', { idColumn: 'properties.zone', geojsonObject: zoneTwo })] }),
    ]).toEqual([refused('noise'), refused('noise'), refused('noise'), refused('zone_values')]);
});

test('drops a table with a drop source, so data no longer lists it and a map no longer finds it', async ({ page }) => {
    const dropped: UrbanSpec = { data: [area, zones, blocks, { type: 'drop', dataRef: 'blocks' }] };
    const { tables } = await runSpec(page, { ...dropped, map: { layerRefs: [{ dataRef: 'zones' }] } });
    expect(Object.keys(tables).sort()).toEqual(['area', 'zones']);
    await expect(runSpec(page, { ...dropped, map: { layerRefs: [{ dataRef: 'blocks' }] } })).rejects.toThrow('Table blocks not found.');
    // A drop of a table the workspace does not hold is refused, rather than passed over.
    await expect(runSpec(page, { data: [area, zones, { type: 'drop', dataRef: 'block' }] }))
        .rejects.toThrow('Drop of "block": the default workspace holds no table of that name.');
});

test('sets the radius of a points layer with pointSize', async ({ page }) => {
    const points = { type: 'MultiPoint' as const, coordinates: [[-74.0, 40.7], [-73.99, 40.71]] };
    await runSpec(page, {
        data: [{ type: 'geojson', outputTableName: 'p', geojsonObject: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: points, properties: {} }] } }],
        map: { layerRefs: [{ dataRef: 'p', pointSize: 30 }] },
    });
    const [layer] = await page.evaluate(() => window.mapLayers('map0'));
    // 30 m on the ground, in planar units at the middle of the points, 40.705 degrees north.
    expect(layer.type).toBe('points');
    expect(layer.pointSize).toBeCloseTo(30 * worldMercatorScale(40.705), 3);
});

// Distance for the Mercator fixtures, measured in projected meters at the actual test viewport.
function mercatorDistance(page: Page, zoom: number): Promise<number> {
    return page.evaluate(level => {
        const map = window.grammar.maps[0];
        const span = 2 * Math.PI * 6378137 * map.canvas.clientHeight / (256 * 2 ** level);
        return span / (2 * Math.tan(map.camera.getFovyRadians() / 2));
    }, zoom);
}

test('camera zoom matches AutkMap.setView across viewport heights and coordinate systems', async ({ page }) => {
    const center: [number, number] = [-73.982, 40.7515];
    for (const coordinateFormat of ['EPSG:3395', 'EPSG:3857', 'EPSG:4326', 'EPSG:32618']) {
        await runSpec(page, {
            workspaces: [{ coordinateFormat, precisionGrid: coordinateFormat === 'EPSG:4326' ? 1e-7 : 0.01 }],
            data: [area, zones], map: { layerRefs: [{ dataRef: 'zones' }], camera: { center } },
        });
        for (const [height, zoom] of [[400, 13], [760, 13], [760, 11.5], [600, 2]]) {
            const [actual, expected] = await page.evaluate(({ center, height, zoom }) => {
                const map = window.grammar.maps[0];
                map.canvas.style.height = height + 'px';
                window.turnCamera('map0', { center, zoom });
                const read = () => [map.camera.getEye()[2], map.camera.getNear(), map.camera.getFar()];
                const actual = read();
                map.setView({ center: { longitude: center[0], latitude: center[1] }, zoom });
                return [actual, read()];
            }, { center, height, zoom });
            actual.forEach((value, i) => expect(value / expected[i], coordinateFormat).toBeCloseTo(1, 5));
        }
    }
    await expect(page.evaluate(() => window.turnCamera('map0', { fitBounds: true, zoom: 11 })))
        .rejects.toThrow('camera.fitBounds');
    await expect(page.evaluate(() => window.turnCamera('map0', { zoom: 31 }))).rejects.toThrow('camera.zoom');
});

test('skips camera.zoom on a hidden canvas, which frames as a visible one once shown and turned again', async ({ page }) => {
    const spec: UrbanSpec = { data: [area, zones], map: { camera: { zoom: 17 }, layerRefs: [{ dataRef: 'zones' }] } };
    const view = () => page.evaluate(() => {
        const { camera } = window.grammar.maps[0];
        return { ...window.cameraView('map0'), near: camera.getNear(), far: camera.getFar() };
    });
    type View = Awaited<ReturnType<typeof view>>;
    const expectView = (actual: View, expected: View, name: string) => {
        for (const key of ['eye', 'lookAt', 'up'] as const)
            actual[key].forEach((value, i) => expect(value, `${name}: ${key}[${i}]`).toBeCloseTo(expected[key][i], 3));
        expect(actual.near / expected.near, `${name}: near`).toBeCloseTo(1, 5);
        expect(actual.far / expected.far, `${name}: far`).toBeCloseTo(1, 5);
    };
    await runSpec(page, spec);
    const visible = await view();

    // A host can run a spec in a container hidden with display: none, as Curio does for a collapsed node, where the
    // canvas has no CSS height and so the zoom no scale. The run draws the map, which keeps the view that fits its
    // layers, as a camera without zoom does; it was refused with "camera.zoom requires a nonempty viewport."
    await page.evaluate(() => { document.getElementById('stage')!.style.display = 'none'; });
    await runSpec(page, { ...spec, map: { layerRefs: [{ dataRef: 'zones' }] } });
    const fitted = await view();
    await runSpec(page, spec);
    expect(await page.evaluate(() => window.grammar.maps[0].canvas.clientHeight)).toBe(0);
    expectView(await view(), fitted, 'hidden');

    // Once the container shows, the host turns the map again, and the zoom frames it as on the visible canvas.
    await page.evaluate(() => { document.getElementById('stage')!.style.display = ''; });
    await page.evaluate(() => window.turnCamera('map0', { zoom: 17 }));
    expectView(await view(), visible, 'shown and turned again');
});

test('keeps the view of a map without layers on a hidden canvas, which its center and zoom frame once shown and turned again', async ({ page }) => {
    await page.route('https://tiles.example.test/**', route => route.fulfill({
        contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: tileOf([255, 0, 255]),
    }));
    const basemap = { source: { urlTemplate: 'https://tiles.example.test/{z}/{x}/{y}.png', attribution: 'Example tiles' } };
    const center: [number, number] = [-43.1, -22.9];
    const spec = (zoom: number): UrbanSpec => ({ map: { layerRefs: [], camera: { center, zoom }, basemap } });
    const view = () => page.evaluate(() => {
        const { camera } = window.grammar.maps[0];
        return { ...window.cameraView('map0'), near: camera.getNear(), far: camera.getFar() };
    });
    type View = Awaited<ReturnType<typeof view>>;
    const expectView = (actual: View, expected: View, name: string) => {
        for (const key of ['eye', 'lookAt', 'up', 'origin'] as const)
            actual[key].forEach((value, i) => expect(value, `${name}: ${key}[${i}]`).toBeCloseTo(expected[key][i], 3));
        expect(actual.near / expected.near, `${name}: near`).toBeCloseTo(1, 5);
        expect(actual.far / expected.far, `${name}: far`).toBeCloseTo(1, 5);
    };
    await runSpec(page, spec(13));
    const visible = await view();

    // In a container hidden with display: none the canvas has no CSS height, and so the zoom no scale. The run puts the
    // map's origin, which the basemap's tiles are placed from, at the center, as on the visible canvas, and the map keeps
    // its view, looking straight down at the center at any zoom: autk-map's setView refused the run with "View requires
    // a nonempty viewport."
    await page.evaluate(() => { document.getElementById('stage')!.style.display = 'none'; });
    await runSpec(page, spec(13));
    expect(await page.evaluate(() => window.grammar.maps[0].canvas.clientHeight)).toBe(0);
    const hidden = await view();
    for (const key of ['origin', 'lookAt'] as const)
        hidden[key].forEach((value, i) => expect(value, `hidden: ${key}[${i}]`).toBeCloseTo(visible[key][i], 3));
    [0, 1].forEach((i) => expect(hidden.eye[i], `hidden: eye[${i}]`).toBeCloseTo(hidden.lookAt[i], 3));
    expect(hidden.eye[2]).toBeGreaterThan(hidden.lookAt[2]);
    await runSpec(page, spec(15));
    expectView(await view(), hidden, 'hidden at another zoom');

    // Once the container shows, the host turns the map again, and the center and zoom frame it as on the visible canvas.
    await page.evaluate(() => { document.getElementById('stage')!.style.display = ''; });
    await page.evaluate((center) => window.turnCamera('map0', { center, zoom: 13 }), center);
    expectView(await view(), visible, 'shown and turned again');
});

test('turns the camera around the point it looks at', async ({ page }) => {
    const spec = (camera?: object): UrbanSpec => ({
        data: [{ type: 'geojson', geojsonFileUrl: '/data/mnt_neighs.geojson', outputTableName: 'n' }],
        map: { layerRefs: [{ dataRef: 'n' }], ...(camera && { camera }) },
    });
    await runSpec(page, spec());
    const before = await page.evaluate(() => window.cameraState('map0'));

    await runSpec(page, spec({ zoom: 12, pitch: 60, bearing: 90 }));
    const after = await page.evaluate(() => window.cameraState('map0'));
    const distance = await mercatorDistance(page, 12);
    // The same point is looked at, and the eye is `distance` away from it, tilted 60 degrees from the vertical.
    expect(after.lookAt[0]).toBeCloseTo(before.lookAt[0], 3);
    expect(after.lookAt[1]).toBeCloseTo(before.lookAt[1], 3);
    expect(after.eye[2]).toBeCloseTo(distance * Math.cos(Math.PI / 3), 3);
    // Bearing 90 looks east, so the eye is west of the point.
    expect(after.eye[0] - after.lookAt[0]).toBeCloseTo(-distance * Math.sin(Math.PI / 3), 3);
    expect(after.eye[1]).toBeCloseTo(after.lookAt[1], 3);
});

test("keeps the camera's up direction across its line of sight at any pitch below 90, and refuses a pitch of 90", async ({ page }) => {
    const spec = (camera: CameraSpec): UrbanSpec => ({ data: [area, zones], map: { camera, layerRefs: [{ dataRef: 'zones' }] } });
    const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const unit = (a: number[]) => a.map((value) => value / Math.sqrt(dot(a, a)));
    for (const pitch of [0, 55, 89.9]) {
        await runSpec(page, spec({ zoom: 12, pitch, bearing: 30 }));
        const view = await page.evaluate(() => {
            const camera = window.grammar.maps[0].camera;
            return {
                eye: camera.getEye(), lookAt: camera.getLookAt(), up: camera.getUp(), fovy: camera.getFovyRadians(),
                center: camera.getWorldRayDirection(0.5, 0.5), top: camera.getWorldRayDirection(0.5, 1),
            };
        });
        // autk-map's tilt, pan and zoom at the cursor move along the up direction, and take it to be across the line of
        // sight. Up to 5.0.0 it lay flat, along the bearing, so at a pitch of 55 it leaned 55 degrees into the line of sight.
        const sight = unit(view.lookAt.map((value, i) => value - view.eye[i]));
        expect(Math.abs(dot(unit(view.up), sight)), `pitch ${pitch}: up across the line of sight`).toBeLessThan(1e-5);
        expect(view.up[2], `pitch ${pitch}: up toward the sky`).toBeGreaterThanOrEqual(0);
        // So the ray through the top of the view, which a zoom there follows, leaves half the field of view above the
        // ray through its center (about 10 degrees rather than 22.5 at a pitch of 55 with the up lying flat).
        expect(Math.acos(Math.min(1, dot(unit(view.top), unit(view.center)))), `pitch ${pitch}: the top ray`).toBeCloseTo(view.fovy / 2, 4);
    }
    // At 90 the eye would sit on the ground, edge-on to the flat layers, and the map could not pan.
    await expect(runSpec(page, spec({ zoom: 12, pitch: 90 })))
        .rejects.toThrow('Map 0: camera.pitch must be at least 0 and less than 90 degrees, not 90');
});

test("looks at camera.center, put in the CRS of the map's workspace, and turns the view around it", async ({ page }) => {
    // A point of zones about 220 m west and 510 m south of the middle of area, the map's origin, which the view without
    // a center looks at.
    const center: [number, number] = [-73.982, 40.7515];
    const spec = (camera: CameraSpec, workspaces?: UrbanSpec['workspaces']): UrbanSpec => ({
        ...(workspaces && { workspaces }), data: [area, zones], map: { camera, layerRefs: [{ dataRef: 'zones' }] },
    });
    const view = () => page.evaluate(() => window.cameraView('map0'));
    const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const unit = (a: number[]) => a.map((value) => value / Math.sqrt(dot(a, a)));
    // The point looked at, back in the workspace's CRS: the world is relative to the map's origin.
    const lookedAt = ({ lookAt, origin }: { lookAt: number[]; origin: number[] }) => [lookAt[0] + origin[0], lookAt[1] + origin[1]];

    await runSpec(page, { data: [area, zones], map: { layerRefs: [{ dataRef: 'zones' }] } });
    const fitted = await view();

    // A center alone: the eye goes straight above it, as high as the view without a center has it.
    await runSpec(page, spec({ center }));
    const above = await view();
    const [x, y] = worldMercator(...center);
    const [atX, atY] = lookedAt(above);
    expect(Math.abs(atX - x), 'x of the point looked at, in World Mercator meters').toBeLessThan(0.01);
    expect(Math.abs(atY - y), 'y of the point looked at, in World Mercator meters').toBeLessThan(0.01);
    expect(above.eye[0]).toBeCloseTo(above.lookAt[0], 2);
    expect(above.eye[1]).toBeCloseTo(above.lookAt[1], 2);
    expect(above.eye[2]).toBeCloseTo(fitted.eye[2], 2);

    // With zoom, pitch and bearing, the eye turns around the center, with its up across the line of sight.
    await runSpec(page, spec({ center, zoom: 13, pitch: 55, bearing: 30 }));
    const turned = await view();
    const [turnedX, turnedY] = lookedAt(turned);
    expect(Math.abs(turnedX - x)).toBeLessThan(0.01);
    expect(Math.abs(turnedY - y)).toBeLessThan(0.01);
    const distance = await mercatorDistance(page, 13);
    const [tilt, heading] = [55, 30].map((degrees) => (degrees * Math.PI) / 180);
    expect(turned.eye[0] - turned.lookAt[0]).toBeCloseTo(-distance * Math.sin(tilt) * Math.sin(heading), 2);
    expect(turned.eye[1] - turned.lookAt[1]).toBeCloseTo(-distance * Math.sin(tilt) * Math.cos(heading), 2);
    expect(turned.eye[2] - turned.lookAt[2]).toBeCloseTo(distance * Math.cos(tilt), 2);
    const sight = unit(turned.lookAt.map((value, i) => value - turned.eye[i]));
    expect(Math.abs(dot(unit(turned.up), sight)), 'up across the line of sight').toBeLessThan(1e-5);
    expect(turned.up[2], 'up toward the sky').toBeGreaterThan(0);

    // A host's later turn of the map, by the same camera, looks at the same center; one the run never put on the map
    // is refused.
    await page.evaluate((camera) => window.turnCamera('map0', camera), { center, pitch: 40 } as CameraSpec);
    const again = lookedAt(await view());
    expect(Math.abs(again[0] - x)).toBeLessThan(0.01);
    expect(Math.abs(again[1] - y)).toBeLessThan(0.01);
    await expect(page.evaluate(() => window.turnCamera('map0', { center: [-73.97, 40.76] })))
        .rejects.toThrow('camera.center [-73.97, 40.76] has no point on this map yet');

    // In a workspace in Web Mercator, the center is a point of Web Mercator, about 33 km from World Mercator's here.
    await runSpec(page, spec({ center }, [{ coordinateFormat: 'EPSG:3857', precisionGrid: 0.01 }]));
    const [webX, webY] = lookedAt(await view());
    const [wx, wy] = webMercator(...center);
    expect(Math.abs(webX - wx), 'x of the point looked at, in Web Mercator meters').toBeLessThan(0.01);
    expect(Math.abs(webY - wy), 'y of the point looked at, in Web Mercator meters').toBeLessThan(0.01);

    // A center that is not [longitude, latitude] is refused before anything draws, and leaves no map on the page.
    await expect(runSpec(page, spec({ center: [-73.98, 40.75, 0] as unknown as [number, number] })))
        .rejects.toThrow('Map 0: camera.center must be [longitude, latitude] in degrees');
    expect(await page.evaluate(() => window.grammar.maps.length)).toBe(0);
});

/**
 * A view as a camera tour leaves it, in a map's world: tilted `tilt` degrees from straight down, facing `heading`
 * clockwise from north and banked `bank` degrees, `distance` from the point `[x, y]` of the ground it looks at.
 */
type TourView = { tilt: number; heading: number; distance: number; x: number; y: number; bank?: number };

/**
 * Checks a map's camera, as window.cameraView reads it, against `expected`: its eye, the point of the ground its line of
 * sight meets, and its up direction, which a bank turns around the line of sight, clockwise as the viewer sees it.
 */
function expectTourView(name: string, view: CameraView, expected: TourView): void {
    const radians = (degrees: number) => (degrees * Math.PI) / 180;
    const [t, h, k] = [radians(expected.tilt), radians(expected.heading), radians(expected.bank ?? 0)];
    const eye = [
        expected.x - expected.distance * Math.sin(t) * Math.sin(h),
        expected.y - expected.distance * Math.sin(t) * Math.cos(h),
        expected.distance * Math.cos(t),
    ];
    const sight = [Math.sin(t) * Math.sin(h), Math.sin(t) * Math.cos(h), -Math.cos(t)];
    const level = [Math.cos(t) * Math.sin(h), Math.cos(t) * Math.cos(h), Math.sin(t)];
    const side = [sight[1] * level[2] - sight[2] * level[1], sight[2] * level[0] - sight[0] * level[2], sight[0] * level[1] - sight[1] * level[0]];
    const up = level.map((value, i) => value * Math.cos(k) + side[i] * Math.sin(k));
    const reach = -view.eye[2] / view.sight[2];
    const ground = [view.eye[0] + view.sight[0] * reach, view.eye[1] + view.sight[1] * reach];
    const length = Math.hypot(view.up[0], view.up[1], view.up[2]);
    eye.forEach((value, i) => expect(Math.abs(view.eye[i] - value), `${name}: eye ${i}`).toBeLessThan(0.05));
    [expected.x, expected.y].forEach((value, i) => expect(Math.abs(ground[i] - value), `${name}: ground point ${i}`).toBeLessThan(0.05));
    up.forEach((value, i) => expect(Math.abs(view.up[i] / length - value), `${name}: up ${i}`).toBeLessThan(1e-4));
}

// A street 20 m wide between two rows of houses, 40 m high to the west and 20 m to the east.
const street = scene('street', [[block(-60, -10, -100, 100), { height: 40 }], [block(10, 60, -100, 100), { height: 20 }]], 'buildings');

test("stands at a row of a table with camera.standAt, looking its way through its lens, though autk-db cut the row from its own copy", async ({ page }) => {
    // Two places beyond both ends of the houses. The houses are the first table, so autk-db drops the places as it loads
    // them, and only the rows the source gave have them.
    const places = scene('places', [
        [eye(0, -300, 1.6), { view_id: 'v1', bearing: 0, pitch: 10, along: [3, 4, 0] }],
        [eye(-400, 0, 90), { view_id: 'v2', bearing: 90, pitch: -5, along: [0, 0, 2] }],
    ]);
    const direction = { bearing: 'bearing', pitch: 'pitch' };
    const stand = (fields: Record<string, unknown>) => ({ standAt: { dataRef: 'places', direction, ...fields } }) as unknown as CameraSpec;
    const view = () => page.evaluate(() => {
        const { eye: at, sight, up, origin } = window.cameraView('map0');
        return { eye: at.map((value, axis) => value + (origin[axis] ?? 0)), sight, up, fov: window.grammar.maps[0].camera.getFovyRadians() * 180 / Math.PI };
    });
    const opened = async (camera: CameraSpec) => {
        await runSpec(page, { workspaces: inMeters, data: [street, places], map: { camera, layerRefs: [{ dataRef: 'street' }] } });
        return view();
    };
    const [rise, slope] = [10 * Math.PI / 180, 5 * Math.PI / 180];
    const expectView = (shown: Awaited<ReturnType<typeof view>>, at: number[], sight: number[], fov: number) => {
        at.forEach((value, axis) => expect(shown.eye[axis], `the eye, ${axis}`).toBeCloseTo(value, 3));
        sight.forEach((value, axis) => expect(shown.sight[axis], `the line of sight, ${axis}`).toBeCloseTo(value, 5));
        expect(shown.fov).toBeCloseTo(fov, 4);
    };

    // Nothing picked, and an empty selection: the first row, 1.6 m up, looking north and 10 degrees up, through autk-map's
    // own lens of 45 degrees.
    for (const fields of [{}, { key: 'view_id', picked: [] }])
        expectView(await opened(stand(fields)), [583330, 4507040, 1.6], [0, Math.cos(rise), Math.sin(rise)], 45);
    // Another pick, another place: 90 m up, looking east and 5 degrees down, through a lens of 35.
    const second = stand({ key: 'view_id', picked: ['v2', 'v1'], fov: 35 });
    const there = [[582930, 4507340, 90], [Math.cos(slope), 0, -Math.sin(slope)]];
    expectView(await opened(second), there[0], there[1], 35);
    await expectDrawn(page, 'map0');
    // The map moves on from there, and a host turns it back by the same camera, as a key would.
    await page.evaluate(() => window.grammar.maps[0].resetCamera());
    expect((await view()).eye[2]).toBe(10000);
    await page.evaluate((camera) => window.turnCamera('map0', camera), second);
    expectView(await view(), there[0], there[1], 35);
    // A direction as a vector of any length.
    expectView(await opened(stand({ direction: { vector: 'along' } })), [583330, 4507040, 1.6], [0.6, 0.8, 0], 45);

    // Refused before the map is made, so nothing is left on the page.
    const refused = async (camera: CameraSpec, message: string, more: Partial<MapSpec> = {}, data: DataSourceSpec[] = [street, places]) => {
        await expect(runSpec(page, { workspaces: inMeters, data, map: { camera, layerRefs: [{ dataRef: 'street' }], ...more } })).rejects.toThrow(message);
        expect(await page.evaluate(() => window.grammar.maps.length)).toBe(0);
    };
    await refused(stand({ key: 'view_id', picked: ['v12'] }), 'Map 0: camera.standAt: "places" has no row whose view_id is "v12".');
    await refused({ ...second, zoom: 15 }, 'Map 0: camera.standAt defines the entire view and cannot be combined with other camera fields.');
    await refused(second, 'Map 0: camera.standAt needs a flat map', { terrain: { tileSource: 'awsTerrarium' } });
    await refused(stand({}), "Map 0: camera.standAt: the point of the first row of \"places\" has no height: its third coordinate is the eye's.", {},
        [street, scene('places', [[{ type: 'Point', coordinates: at(0, 0) }, { bearing: 0, pitch: 0 }]])]);

    // Heights are in meters, so a workspace in feet or in degrees shows a street in no true proportions. Any other map draws there.
    const mapIn = (coordinateFormat: string, precisionGrid: number, camera?: CameraSpec) =>
        runSpec(page, { workspaces: [{ coordinateFormat, precisionGrid }], data: [street, places], map: { ...(camera && { camera }), layerRefs: [{ dataRef: 'street' }] } });
    for (const [format, grid, unit] of [['EPSG:2263', 0.01, 'a foot, 0.304 m on the ground'], ['EPSG:4326', 1e-7, 'a degree']] as const) {
        await expect(mapIn(format, grid, stand({}))).rejects.toThrow(`Map 0: camera.standAt: heights are in meters, and the workspace is in ${format}, whose unit is ${unit}: set its coordinateFormat in workspaces to a CRS in meters, such as EPSG:32618, the UTM zone of the place.`);
        expect(await page.evaluate(() => window.grammar.maps.length)).toBe(0);
        await mapIn(format, grid);
        expect(Object.keys(await layerById(page))).toEqual(['street']);
    }
});

test('shows from a place, in the square in the middle of the map, what a render pass counts there through the same lens', async ({ page }) => {
    // An eye in the street, 1.6 m up, looking 20 degrees east of north and 15 up through a lens of 50 degrees: 70 degrees
    // counterclockwise from east, as a pass's sampling measures it.
    const places = scene('places', [[eye(2, -80, 1.6), { bearing: 20, pitch: 15 }]]);
    const [sky, wall] = ['#00ff00', '#ff0000'];
    await runSpec(page, {
        workspaces: inMeters,
        data: [ground, street, places],
        compute: [{
            type: 'render', outputTableName: 'seen', layers: [{ id: 'street', dataRef: 'street', type: 'buildings' }],
            viewpoints: { dataRef: 'places', sampling: { azimuthOffsetDeg: 70, pitchDeg: 15 } }, camera: { fov: 50 }, tileSize: 512,
            aggregation: { type: 'classes', includeBackground: true, backgroundLayerType: 'sky' },
        }],
        map: {
            style: { background: sky, surface: wall, parks: wall, water: wall, roads: wall, buildings: wall, points: wall, polylines: wall, polygons: wall },
            camera: { standAt: { dataRef: 'places', direction: { bearing: 'bearing', pitch: 'pitch' }, fov: 50 } },
            layerRefs: [{ dataRef: 'street' }],
        },
    });
    const [counted] = await valuesOf(page, 'seen', 1, 'compute.render.classes.sky') as number[];
    expect(counted).toBeGreaterThan(0.2);
    expect(counted).toBeLessThan(0.8);
    await page.waitForTimeout(1500);
    const dataUrl = await page.evaluate(() => window.readMap('map0'));
    const image = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
    await test.info().attach('from the place.png', { body: image, contentType: 'image/png' });
    const png = PNG.sync.read(image);
    const margin = (png.width - png.height) / 2;
    let shown = 0;
    for (let y = 0; y < png.height; y++) {
        for (let x = margin; x < png.width - margin; x++) if (png.data[4 * (y * png.width + x) + 1] > png.data[4 * (y * png.width + x)]) shown++;
    }
    expect(Math.abs(shown / png.height ** 2 - counted), `the map shows ${shown / png.height ** 2} of sky, and the pass counts ${counted}`).toBeLessThan(0.01);
});

test("plays camera.motion once the map is drawn, from the view its camera sets, and ends where the steps add up to", async ({ page }) => {
    const camera = { zoom: 15.5, pitch: 30 };
    const motion: CameraMotionStep[] = [
        { type: 'zoom', amount: 1, seconds: 0.25 },
        { type: 'pitch', amount: 20, seconds: 0.25, pan: 200 },
        { type: 'bearing', amount: 90, seconds: 0.25 },
        { type: 'roll', amount: 30, seconds: 0.25 },
    ];
    const spec = (withMotion: boolean): UrbanSpec => ({
        data: [area, zones], map: { camera: { ...camera, ...(withMotion && { motion }) }, layerRefs: [{ dataRef: 'zones' }] },
    });
    // The view the camera sets, which the tour starts from: tilted 30 degrees.
    await runSpec(page, spec(false));
    const start = await page.evaluate(() => window.cameraView('map0'));
    const distance = await mercatorDistance(page, camera.zoom);
    expectTourView('the view before the tour', start, { tilt: 30, heading: 0, distance, x: start.lookAt[0], y: start.lookAt[1] });
    expect(await page.evaluate(() => window.grammar.tours.map((tour) => tour === undefined))).toEqual([true]);

    // The run does not wait for the tour; its done settles once the last step ends. One level in halves the distance,
    // the pitch step tilts 20 degrees further and moves the point it turns around 200 units north, the top of the view,
    // the bearing turns the heading clockwise to east, and the roll banks the view 30 degrees.
    await runSpec(page, spec(true));
    expect(await page.evaluate(async () => {
        const tours = window.grammar.tours;
        await tours[0]?.done;
        return tours.map((tour) => tour === undefined);
    })).toEqual([false]);
    const end = await page.evaluate(() => window.cameraView('map0'));
    expectTourView('the end of the tour', end, { tilt: 50, heading: 90, distance: distance / 2, x: start.lookAt[0], y: start.lookAt[1] + 200, bank: 30 });
    await expectDrawn(page, 'map0');
});

test('camera route stops on input, replays and stops on destroy', async ({ page }) => {
    await runSpec(page, { data: [area, zones], map: {
        camera: { route: { path: [[0, 0], [0, 0], [0.01, 0.01]], eyeHeight: 9 } },
        layerRefs: [{ dataRef: 'zones' }],
    } });
    const heights = await page.evaluate(async () => {
        const grammar = window.grammar;
        const tour = grammar.tours[0]!;
        const camera = grammar.maps[0].camera;
        const first = camera.getEye()[2];
        document.getElementById('map0')!.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
        await tour.done;
        const replay = tour.replay!();
        const second = camera.getEye()[2];
        grammar.destroy();
        await replay.done;
        let refused = false;
        try { replay.replay!(); } catch { refused = true; }
        return [first, second, refused];
    });
    expect(heights).toEqual([9, 9, true]);
});

test('turns the view of a camera tour at the times a clock the test controls says', async ({ page }) => {
    // The clock runs the page's time from here: CameraMotion reads performance.now() and turns the camera in animation
    // frames, which this clock draws every 16 ms of its time, each called with that time.
    await page.clock.install();
    await runSpec(page, { data: [area, zones], map: { camera: { zoom: 12, pitch: 30 }, layerRefs: [{ dataRef: 'zones' }] } });
    const start = await page.evaluate(() => window.cameraView('map0'));
    const [x, y] = start.lookAt;
    const distance = await mercatorDistance(page, 12);

    // Stop the clock, on a frame's time, then play a tour from the view the camera set, with the grammar's player.
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
    const ticks = await page.evaluate(() => performance.now());
    await page.clock.runFor((16 - (ticks % 16)) % 16);
    await page.evaluate((motion) => window.playTour('map0', motion), [
        { type: 'zoom', amount: 1, seconds: 0.512 },
        { type: 'bearing', amount: -90, seconds: 0.512 },
    ] as CameraMotionStep[]);

    // Each step eases in and out over its 512 ms: an eighth of the way at a quarter of it, half at half.
    const after = async (ms: number, name: string, expected: TourView) => {
        await page.clock.runFor(ms);
        expectTourView(name, await page.evaluate(() => window.cameraView('map0')), expected);
    };
    await after(128, 'a quarter of the zoom', { tilt: 30, heading: 0, distance: distance * 2 ** -0.125, x, y });
    await after(128, 'half the zoom', { tilt: 30, heading: 0, distance: distance * 2 ** -0.5, x, y });
    await after(256, 'the end of the zoom', { tilt: 30, heading: 0, distance: distance / 2, x, y });
    await after(256, 'half the bearing, turning counterclockwise', { tilt: 30, heading: -45, distance: distance / 2, x, y });
    expect(await page.evaluate(() => window.tourEnded), 'the tour plays on until its last step ends').toBe(false);
    await after(256, 'the end of the bearing', { tilt: 30, heading: -90, distance: distance / 2, x, y });
    expect(await page.evaluate(() => window.tourEnded), 'done settles as the last step ends').toBe(true);
});

test('stops a camera tour when the grammar is destroyed, and refuses a tour that would tilt the view to 90 or take no time', async ({ page }) => {
    await runSpec(page, {
        data: [area, zones],
        map: { camera: { zoom: 12, pitch: 30, motion: [{ type: 'bearing', amount: 360, seconds: 60 }] }, layerRefs: [{ dataRef: 'zones' }] },
    });
    // destroy() stops the tour, whose done settles at once, and its steps no longer turn the map's camera.
    expect(await page.evaluate(async () => {
        const map = window.grammar.maps[0];
        const tour = window.grammar.tours[0]!;
        window.grammar.destroy();
        const settled = await Promise.race([
            tour.done.then(() => 'stopped'),
            new Promise((resolve) => setTimeout(() => resolve('still playing'), 5000)),
        ]);
        const eye = [...map.camera.getEye()];
        await new Promise((resolve) => setTimeout(resolve, 500));
        return { settled, still: map.camera.getEye().every((value, i) => value === eye[i]) };
    })).toEqual({ settled: 'stopped', still: true });

    // The camera's pitch and the pitch steps add up to a tilt below 90, and a step takes some time; a tour that breaks
    // either is refused before the map is made.
    const run = (motion: CameraMotionStep[]) => runSpec(page, {
        data: [area, zones], map: { camera: { pitch: 30, motion }, layerRefs: [{ dataRef: 'zones' }] },
    });
    await expect(run([{ type: 'zoom', amount: 1, seconds: 1 }, { type: 'pitch', amount: 60, seconds: 1 }]))
        .rejects.toThrow('Map 0: camera.motion[1]: this pitch step would tilt the view 90 degrees from straight down.');
    expect(await page.evaluate(() => window.grammar.maps.length)).toBe(0);
    await expect(run([{ type: 'zoom', amount: 1, seconds: 0 }]))
        .rejects.toThrow('Map 0: camera.motion[0]: seconds must be a number greater than 0, not 0.');
});

test('stops a camera tour when the user drags, scrolls or presses a key on the map', async ({ page }) => {
    // Each frame of a tour sets the camera, so a tour that played on would undo every drag and zoom the user made.
    await runSpec(page, { data: [area, zones], map: { camera: { zoom: 12, pitch: 30 }, layerRefs: [{ dataRef: 'zones' }] } });
    for (const kind of ['drag', 'scroll', 'key']) {
        expect(await page.evaluate(async (input) => {
            window.playTour('map0', [{ type: 'bearing', amount: 360, seconds: 60 }]);
            const tour = window.tour!;
            const { camera, canvas } = window.grammar.maps[0];
            await new Promise((resolve) => setTimeout(resolve, 200));
            if (input === 'drag') {
                canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
                document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
            } else if (input === 'scroll') {
                canvas.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 1, clientX: 10, clientY: 10 }));
            } else {
                canvas.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'x' }));
            }
            const settled = await Promise.race([
                tour.done.then(() => 'stopped'),
                new Promise((resolve) => setTimeout(() => resolve('still playing'), 5000)),
            ]);
            const eye = [...camera.getEye()];
            await new Promise((resolve) => setTimeout(resolve, 500));
            return { settled, still: camera.getEye().every((value, i) => value === eye[i]) };
        }, kind), kind).toEqual({ settled: 'stopped', still: true });
    }
});

test('raises a map on the heights of the raster band its terrain names, and refuses a terrain that is not a raster band', async ({ page }) => {
    // The 24 yearly bands of the Niteroi temperature GeoTIFF, from 2001 to 2024, as heights: each band is another ground.
    // 2024's temperatures are draped over it in viridis, so the frame shows the ground the raster covers, cell by cell.
    const area = { type: 'Polygon' as const, coordinates: [[[-43.2, -22.95], [-43.0, -22.95], [-43.0, -22.8], [-43.2, -22.8], [-43.2, -22.95]]] };
    const withTerrain = (terrain?: TerrainSpec): UrbanSpec => ({
        data: [
            { type: 'geojson', outputTableName: 'area', geojsonObject: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: area, properties: {} }] } },
            { type: 'geotiff', outputTableName: 'lst', geotiffFileUrl: '/data/niteroi_lst_verao_2001_2024.tif' },
        ],
        map: {
            layerRefs: [
                { dataRef: 'area' },
                {
                    dataRef: 'lst', title: 'Temperature 2024', getFnv: 'band_24', colorMapInterpolator: scheme('interpolateViridis'),
                    transferFunction: { opacityMin: 1, opacityMax: 1 },
                },
            ],
            ...(terrain && { terrain }),
        },
    });
    const terrainOf = () => page.evaluate(() => window.terrain('map0'));

    // Without a terrain the map is flat.
    await runSpec(page, withTerrain());
    expect(await terrainOf()).toBeNull();

    // The first band by default: the ground's heights run over that band's values. autk-map is handed validation: false,
    // so they are the band's own, as the grammar's camera reads them: its validation, on by default, fills a cell without
    // a value from its nearest valid cell and rewrites the heights it takes for outliers.
    await runSpec(page, withTerrain({ dataRef: 'lst' }));
    const first = await terrainOf();
    expect(first).toMatchObject({ band: 'band_1', validation: false, width: 22, height: 15 });
    expect(first!.minHeight).toBeCloseTo(first!.bandMin, 4);
    expect(first!.maxHeight).toBeCloseTo(first!.bandMax, 4);
    // autk-map fits the view to the ground: it looks at the middle of the raster.
    const [minX, minY, maxX, maxY] = first!.bounds;
    const { lookAt } = await page.evaluate(() => window.cameraState('map0'));
    expect(lookAt[0]).toBeCloseTo((minX + maxX) / 2, 0);
    expect(lookAt[1]).toBeCloseTo((minY + maxY) / 2, 0);
    await expectDrawn(page, 'map0');

    // A band by its id: 2024's ground, not 2001's.
    await runSpec(page, withTerrain({ dataRef: 'lst', band: 'band_24' }));
    const last = await terrainOf();
    expect(last).toMatchObject({ band: 'band_24' });
    expect(last!.minHeight).toBeCloseTo(last!.bandMin, 4);
    expect(last!.maxHeight).toBeCloseTo(last!.bandMax, 4);
    expect(last!.maxHeight).not.toBeCloseTo(first!.maxHeight, 1);

    // A band that names none of the 24, a table that is not a raster, and a name that is no table.
    await expect(runSpec(page, withTerrain({ dataRef: 'lst', band: 'band_25' })))
        .rejects.toThrow('Map 0: terrain band "band_25" names none of its 24 bands: band_1, band_2,');
    await expect(runSpec(page, withTerrain({ dataRef: 'area' })))
        .rejects.toThrow('Map 0: terrain dataRef "area" names a polygons table, and a terrain takes its heights from a raster table');
    await expect(runSpec(page, withTerrain({ dataRef: 'elevation' })))
        .rejects.toThrow(`Map 0: terrain dataRef "elevation" names no table of the map's workspace.`);
});

/**
 * A GeoTIFF made by the test, as a data URL a geotiff source loads: one band of 32-bit floats, `columns` cells across and
 * `rows` down over `[west, south, east, north]` in degrees, the value of each cell `valueAt(column, row)` with its row
 * counted from the south, as autk-db lays out a raster's band. Uncompressed, in one strip, placed by its pixel scale and
 * its tie point.
 */
function geotiffUrl(columns: number, rows: number, [west, south, east, north]: number[], valueAt: (column: number, row: number) => number): string {
    const [SHORT, LONG, DOUBLE] = [3, 4, 12];
    const entries: Array<[tag: number, type: number, values: number[]]> = [
        [256, LONG, [columns]], [257, LONG, [rows]], [258, SHORT, [32]], [259, SHORT, [1]], [262, SHORT, [1]],
        [273, LONG, [0]], [277, SHORT, [1]], [278, LONG, [rows]], [279, LONG, [columns * rows * 4]], [284, SHORT, [1]],
        [339, SHORT, [3]], [33550, DOUBLE, [(east - west) / columns, (north - south) / rows, 0]], [33922, DOUBLE, [0, 0, 0, west, north, 0]],
    ];
    // The header, then the one directory of entries; the doubles, too long for an entry, after it; then the cells.
    const align = (offset: number) => Math.ceil(offset / 8) * 8;
    let extra = align(8 + 2 + entries.length * 12 + 4);
    const cells = align(extra + 8 * entries.reduce((count, [, type, values]) => count + (type === DOUBLE ? values.length : 0), 0));
    entries[5][2] = [cells];
    const view = new DataView(new ArrayBuffer(cells + columns * rows * 4));
    view.setUint16(0, 0x4949, true);
    view.setUint16(2, 42, true);
    view.setUint32(4, 8, true);
    view.setUint16(8, entries.length, true);
    entries.forEach(([tag, type, values], i) => {
        const at = 10 + i * 12;
        view.setUint16(at, tag, true);
        view.setUint16(at + 2, type, true);
        view.setUint32(at + 4, values.length, true);
        if (type === SHORT) view.setUint16(at + 8, values[0], true);
        else if (type === LONG) view.setUint32(at + 8, values[0], true);
        else {
            view.setUint32(at + 8, extra, true);
            values.forEach((value, k) => view.setFloat64(extra + 8 * k, value, true));
            extra += 8 * values.length;
        }
    });
    view.setUint32(10 + entries.length * 12, 0, true);
    // A GeoTIFF's rows run from the north.
    for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++)
            view.setFloat32(cells + 4 * (row * columns + column), valueAt(column, rows - 1 - row), true);
    }
    return `data:image/tiff;base64,${Buffer.from(view.buffer).toString('base64')}`;
}

/**
 * An RGB GeoTIFF made by the test, as a data URL a geotiff source loads: three bands of bytes, red, green and blue,
 * `columns` cells across and `rows` down over `[west, south, east, north]` in degrees, each cell's three bytes
 * `rgbAt(column, row)` with its row counted from the south, as autk-db lays out a raster's bands. Uncompressed, in one
 * strip with each cell's bytes together, placed by its pixel scale and its tie point, and with no nodata value.
 */
function rgbGeotiffUrl(columns: number, rows: number, [west, south, east, north]: number[], rgbAt: (column: number, row: number) => number[]): string {
    const [SHORT, LONG, DOUBLE] = [3, 4, 12];
    const size: Record<number, number> = { [SHORT]: 2, [LONG]: 4, [DOUBLE]: 8 };
    const entries: Array<[tag: number, type: number, values: number[]]> = [
        [256, LONG, [columns]], [257, LONG, [rows]], [258, SHORT, [8, 8, 8]], [259, SHORT, [1]], [262, SHORT, [2]],
        [273, LONG, [0]], [277, SHORT, [3]], [278, LONG, [rows]], [279, LONG, [columns * rows * 3]], [284, SHORT, [1]],
        [33550, DOUBLE, [(east - west) / columns, (north - south) / rows, 0]], [33922, DOUBLE, [0, 0, 0, west, north, 0]],
    ];
    // An entry holds values of up to 4 bytes itself, and points to longer ones, which follow the directory.
    const inline = ([, type, values]: [number, number, number[]]) => size[type] * values.length <= 4;
    const align = (offset: number) => Math.ceil(offset / 8) * 8;
    let extra = align(8 + 2 + entries.length * 12 + 4);
    const cells = entries.reduce((offset, entry) => (inline(entry) ? offset : align(offset + size[entry[1]] * entry[2].length)), extra);
    entries[5][2] = [cells];
    const view = new DataView(new ArrayBuffer(cells + columns * rows * 3));
    const write = (at: number, type: number, value: number) => {
        if (type === SHORT) view.setUint16(at, value, true);
        else if (type === LONG) view.setUint32(at, value, true);
        else view.setFloat64(at, value, true);
    };
    view.setUint16(0, 0x4949, true);
    view.setUint16(2, 42, true);
    view.setUint32(4, 8, true);
    view.setUint16(8, entries.length, true);
    entries.forEach((entry, i) => {
        const [tag, type, values] = entry;
        const at = 10 + i * 12;
        view.setUint16(at, tag, true);
        view.setUint16(at + 2, type, true);
        view.setUint32(at + 4, values.length, true);
        if (inline(entry)) values.forEach((value, k) => write(at + 8 + size[type] * k, type, value));
        else {
            view.setUint32(at + 8, extra, true);
            values.forEach((value, k) => write(extra + size[type] * k, type, value));
            extra = align(extra + size[type] * values.length);
        }
    });
    view.setUint32(10 + entries.length * 12, 0, true);
    // A GeoTIFF's rows run from the north.
    for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++)
            rgbAt(column, rows - 1 - row).forEach((value, band) => view.setUint8(cells + 3 * (row * columns + column) + band, value));
    }
    return `data:image/tiff;base64,${Buffer.from(view.buffer).toString('base64')}`;
}

test("looks at a terrain map's ground at its height, keeps the eye and the camera's tour above that ground, and keeps the fitted view's distance without zoom", async ({ page }) => {
    // Ground about 2 km high, as in Denver, made here: 41 by 41 heights over about 860 by 890 m, rising 60 m from west to
    // east and 40 m from south to north. The camera looked at z = 0 and set the eye's distance from there, so at zoom 15
    // the eye stood about 1.7 km under the ground, and the map showed only its background.
    const [columns, rows] = [41, 41];
    const heightAt = (column: number, row: number) => 1950 + (60 * column) / (columns - 1) + (40 * row) / (rows - 1);
    const dem: DataSourceSpec = {
        type: 'geotiff', outputTableName: 'dem', geotiffFileUrl: geotiffUrl(columns, rows, [-104.995, 39.736, -104.985, 39.744], heightAt),
    };
    const onDem = (camera: CameraSpec): UrbanSpec => ({
        data: [dem],
        map: {
            terrain: { dataRef: 'dem' },
            camera,
            layerRefs: [{ dataRef: 'dem', colorMapInterpolator: scheme('interpolateViridis'), transferFunction: { opacityMin: 1, opacityMax: 1 } }],
        },
    });
    const view = () => page.evaluate(() => window.cameraView('map0'));
    const terrainOf = async () => (await page.evaluate(() => window.terrain('map0')))!;
    // The ground's height at a point of the map's world, as autk-map raises it: between the band's cells, which stand
    // from the first corner of the terrain's bounds to the last.
    const groundAt = (terrain: TerrainState, x: number, y: number) => {
        const [minX, minY, maxX, maxY] = terrain.bounds;
        return heightAt(((x - minX) * (columns - 1)) / (maxX - minX), ((y - minY) * (rows - 1)) / (maxY - minY));
    };
    // Checks that the eye is above the ground under it, and that the camera looks at the ground, `distance` from the eye
    // and `tilt` degrees from straight down.
    const expectOnGround = (name: string, terrain: TerrainState, at: CameraView, distance: number, tilt: number) => {
        const under = groundAt(terrain, at.eye[0], at.eye[1]);
        expect(at.eye[2], `${name}: the eye's height, over ground ${under.toFixed(1)} m high`).toBeGreaterThan(under);
        const ground = groundAt(terrain, at.lookAt[0], at.lookAt[1]);
        expect(Math.abs(at.lookAt[2] - ground), `${name}: the point looked at, ${at.lookAt[2]} m high, on ground ${ground.toFixed(1)} m high`).toBeLessThan(0.05);
        const offset = at.eye.map((value, i) => value - at.lookAt[i]);
        expect(Math.hypot(offset[0], offset[1], offset[2]), `${name}: the eye's distance from the point looked at`).toBeCloseTo(distance, 1);
        expect(offset[2], `${name}: the eye's height above the point looked at`).toBeCloseTo(distance * Math.cos((tilt * Math.PI) / 180), 1);
    };

    // From the view that fits the ground, tilted 20 degrees.
    await runSpec(page, onDem({ zoom: 15, pitch: 20 }));
    const terrain = await terrainOf();
    expect(terrain.minHeight).toBeCloseTo(1950, 1);
    expect(terrain.maxHeight).toBeCloseTo(2050, 1);
    const distance = await mercatorDistance(page, 15);
    expectOnGround('zoom 15, pitch 20', terrain, await view(), distance, 20);
    await expectDrawn(page, 'map0');

    // A tour turns the view around the ground its line of sight meets: a zoom level in halves the eye's distance from it.
    await page.evaluate(async () => {
        window.playTour('map0', [{ type: 'zoom', amount: 1, seconds: 0.25 }]);
        await window.tour?.done;
    });
    expectOnGround('a tour of a zoom level in', terrain, await view(), distance / 2, 20);
    await expectDrawn(page, 'map0');

    // The README's camera, around a center of the ground about 2017 m high: the center is the point looked at.
    const center: [number, number] = [-104.988, 39.741];
    await runSpec(page, onDem({ center, zoom: 15, pitch: 50, bearing: 30 }));
    const turned = await view();
    const [x, y] = worldMercator(...center);
    expect(Math.abs(turned.lookAt[0] + turned.origin[0] - x), 'x of the point looked at, in World Mercator meters').toBeLessThan(0.01);
    expect(Math.abs(turned.lookAt[1] + turned.origin[1] - y), 'y of the point looked at, in World Mercator meters').toBeLessThan(0.01);
    expectOnGround('the README camera at a center', await terrainOf(), turned, distance, 50);

    // Without zoom, the eye keeps the distance of the view that fits the ground, from the point it looks at on the
    // ground. autk-map measures that view from z = 0, so the eye's height above z = 0 less the ground's, about 2 km, set
    // the distance.
    await runSpec(page, onDem({}));
    const fitted = await view();
    const fit = Math.hypot(...fitted.eye.map((value, i) => value - fitted.lookAt[i]));
    await runSpec(page, onDem({ pitch: 50 }));
    expectOnGround('pitch 50 without zoom', await terrainOf(), await view(), fit, 50);
});

test('draws the second run of a reused grammar from its own table, though the first run loaded a GeoJSON table of that name', async ({ page }) => {
    // The grammar kept each GeoJSON table it loaded, which its plots read before the database, until the instance went
    // away: run again with a table of the same name from a CSV, a plot drew the first run's GeoJSON rows.
    const plot: PlotSpec = { id: 'tp', dataRef: 't', mark: 'scatter', axis: ['id', 'v'] };
    const values = () => page.evaluate(() => [...document.querySelectorAll('#plot .autkMark')]
        .map((mark) => Number((mark as Element & { __data__?: { v?: number } }).__data__?.v))
        .sort((a, b) => a - b));
    await runSpec(page, { data: [area, squares('t', 40.75)], plot });
    expect(await values()).toEqual([0, 10, 20, 30]);

    // The same AutkGrammar, now with t from a CSV of three points.
    await page.evaluate((spec) => window.runAgain(spec), {
        data: [{
            type: 'csv',
            outputTableName: 't',
            csvObject: [['id', 'v', 'Latitude', 'Longitude'], [7, 70, 40.751, -73.985], [8, 80, 40.752, -73.984], [9, 90, 40.753, -73.983]],
            geometryColumns: true,
        }],
        plot,
    } as UrbanSpec);
    expect(await values()).toEqual([70, 80, 90]);
});

test('destroy releases the maps and the registries of a run', async ({ page }) => {
    await runSpec(page, {
        data: [{ type: 'geojson', geojsonFileUrl: '/data/mnt_neighs.geojson', outputTableName: 'n' }],
        map: { layerRefs: [{ dataRef: 'n' }] },
    });
    const result = await page.evaluate(() => {
        const map = window.grammar.maps[0] as unknown as { _isDestroyed: boolean };
        const before = map._isDestroyed;
        window.grammar.destroy();
        return { before, after: map._isDestroyed, maps: window.grammar.maps.length, layer: window.grammar.mapLayer('n') ?? null };
    });
    expect(result).toEqual({ before: false, after: true, maps: 0, layer: null });
});

test('destroys a map whose layers fail to load, so none of its controls stay on the page', async ({ page }) => {
    // A map joined the grammar's list, which destroy() empties, only once its layers loaded. A map whose layers failed was
    // never destroyed: its menu, legend and watermark stayed on the page, with its event handlers and GPU buffers.
    await expect(runSpec(page, {
        data: [area, zones],
        map: { layerRefs: [{ dataRef: 'zones' }, { dataRef: 'nowhere' }] },
    })).rejects.toThrow('nowhere');
    expect(await page.evaluate(() => ({
        maps: window.grammar.maps.length,
        controls: document.querySelectorAll('#stage .autk-map-branding, #stage [id^="autkMapUi-"], #stage [id^="autkMapSubMenu-"], #stage [id^="autkMapLegend-"]').length,
    }))).toEqual({ maps: 0, controls: 0 });

    // The same map with its layers loaded leaves its controls in place.
    await runSpec(page, { data: [area, zones], map: { layerRefs: [{ dataRef: 'zones' }] } });
    expect(await page.evaluate(() => document.querySelectorAll('#stage .autk-map-branding, #stage [id^="autkMapUi-"]').length)).toBe(2);
});

test('keeps two areas in two workspaces, each with its own extent and its own map', async ({ page }) => {
    // The same table name in each workspace: without workspaces the second area's tables would replace the first one's.
    const area = (workspace: string, bbox: number[]) => ({
        type: 'osm', outputTableName: 'osm', workspace, pbfFileUrl: '/data/lower_mnt.osm.pbf',
        queryArea: { bbox }, autoLoadLayers: { layers: ['roads'] },
    }) as DataSourceSpec;
    const west = [-74.0155, 40.703, -74.0105, 40.7075];
    const east = [-74.0020, 40.7125, -73.9975, 40.7170];
    await runSpec(page, {
        data: [area('west', west), area('east', east)],
        map: [
            { workspace: 'west', layerRefs: [{ dataRef: 'osm_roads', title: 'west roads' }] },
            { workspace: 'east', layerRefs: [{ dataRef: 'osm_roads', title: 'east roads' }] },
        ],
    });
    expect((await mapLayers(page, 'map0')).map((layer) => layer.id)).toEqual(['west roads']);
    expect((await mapLayers(page, 'map1')).map((layer) => layer.id)).toEqual(['east roads']);
    // Thin roads on a flat background give few colors, so count the pixels that differ from the background instead.
    const images: string[] = [];
    for (const canvasId of ['map0', 'map1']) {
        const url = await page.evaluate((id) => window.readMap(id), canvasId);
        images.push(url);
        const png = PNG.sync.read(Buffer.from(url.split(',')[1], 'base64'));
        let painted = 0;
        for (let i = 4; i < png.data.length; i += 4) {
            if (png.data[i] !== png.data[0] || png.data[i + 1] !== png.data[1] || png.data[i + 2] !== png.data[2]) painted++;
        }
        expect(painted, `#${canvasId} draws its roads`).toBeGreaterThan(200);
    }
    // Two different areas, two different pictures.
    expect(images[0]).not.toEqual(images[1]);

    // `data` lists the default workspace's tables, which are none here.
    expect(await page.evaluate(() => Object.keys(window.grammar.data))).toEqual([]);
});

/** A point given in degrees, in Web Mercator (EPSG:3857) meters, on its sphere. */
function webMercator(lon: number, lat: number): [number, number] {
    const a = 6378137;
    return [(a * lon * Math.PI) / 180, a * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))];
}

test('stores the tables of each workspace in the CRS and on the grid its workspaces entry sets', async ({ page }) => {
    // The default workspace in Web Mercator on a 10 m grid, "web" in Web Mercator on autk-db's 1 cm grid, and "plain",
    // which has no entry, as autk-db keeps a workspace: in World Mercator.
    const into = (workspace: string, source: DataSourceSpec) => ({ ...source, workspace }) as DataSourceSpec;
    await runSpec(page, {
        workspaces: [
            { coordinateFormat: 'EPSG:3857', precisionGrid: 10 },
            { name: 'web', coordinateFormat: 'EPSG:3857', precisionGrid: 0.01 },
        ],
        data: [area, zones, into('web', area), into('plain', area)],
        map: [
            { layerRefs: [{ dataRef: 'zones' }] },
            { workspace: 'web', layerRefs: [{ dataRef: 'area' }] },
            { workspace: 'plain', layerRefs: [{ dataRef: 'area' }] },
        ],
    });

    // The default workspace's zones, in Web Mercator meters, each coordinate on the 10 m grid (autk-db's default grid,
    // 1 cm, would leave them up to 5 m off it).
    const extents = await page.evaluate(() => window.featureExtents('zones'));
    expect(extents).toHaveLength(4);
    expect(extents.flat().filter((value) => Math.abs(value - 10 * Math.round(value / 10)) > 1e-6), 'coordinates off the 10 m grid').toEqual([]);
    const side = (i: number, pick: (...values: number[]) => number) => pick(...extents.map((extent) => extent[i]));
    const [west, south] = webMercator(-73.99, 40.75);
    const [east, north] = webMercator(-73.975, 40.753);
    [[side(0, Math.min), west], [side(1, Math.min), south], [side(2, Math.max), east], [side(3, Math.max), north]]
        .forEach(([actual, expected], i) => expect(Math.abs(actual - expected), `zones extent ${i}, in meters`).toBeLessThan(6));

    // A map's origin is the middle of its first layer's extent: area's, in Web Mercator in "web" and in World Mercator,
    // autk-db's default, in "plain". The two lie about 33 km apart at this latitude.
    const middle = (project: (lon: number, lat: number) => [number, number]) => {
        const [x0, y0] = project(-74.0, 40.735);
        const [x1, y1] = project(-73.96, 40.775);
        return [(x0 + x1) / 2, (y0 + y1) / 2];
    };
    const origins = await page.evaluate(() => window.grammar.maps.map((map) => [...map.layerManager.origin]));
    expect(origins).toHaveLength(3);
    const expected: Array<[string, number[], number[]]> = [['web', origins[1], middle(webMercator)], ['plain', origins[2], middle(worldMercator)]];
    for (const [name, origin, [x, y]] of expected) {
        expect(Math.abs(origin[0] - x), `${name} origin x`).toBeLessThan(2);
        expect(Math.abs(origin[1] - y), `${name} origin y`).toBeLessThan(2);
    }
    // Each map is made in the CRS of its workspace, which autk-core knows here.
    expect(await page.evaluate(() => window.grammar.maps.map((map) => map.workspaceCrs))).toEqual(['EPSG:3857', 'EPSG:3857', 'EPSG:3395']);
});

test('draws the layers of a map in a workspace whose CRS autk-core does not know, EPSG:2263, as autk-db stores them', async ({ page }) => {
    // autk-map throws on a CRS autk-core's proj4 does not know, and the grammar handed it every workspace's CRS, so a map
    // in EPSG:2263, New York's state plane in US survey feet, which autk-db transforms tables to through DuckDB, was
    // refused. autk-map is handed none such: it keeps its default, which a map without a terrain does not read.
    await runSpec(page, {
        workspaces: [{ coordinateFormat: 'EPSG:2263', precisionGrid: 0.01 }],
        data: [area, zones],
        map: { layerRefs: [{ dataRef: 'zones', color: '#d62728' }] },
    });
    // autk-db stores the zones in feet of the state plane, from about 987,000 to 991,200 east and 212,500 to 213,600
    // north: far from the meters of World Mercator, about -8,236,000 east and 4,975,000 north.
    const extents = await page.evaluate(() => window.featureExtents('zones'));
    expect(extents).toHaveLength(4);
    for (const [west, south, east, north] of extents) {
        expect(west, 'west, in feet').toBeGreaterThan(985_000);
        expect(east, 'east, in feet').toBeLessThan(993_000);
        expect(south, 'south, in feet').toBeGreaterThan(211_000);
        expect(north, 'north, in feet').toBeLessThan(215_000);
    }
    // The map draws them as they are stored: its origin is the middle of the zones' extent, and they show in red.
    const side = (i: number, pick: (...values: number[]) => number) => pick(...extents.map((extent) => extent[i]));
    const [x, y] = [(side(0, Math.min) + side(2, Math.max)) / 2, (side(1, Math.min) + side(3, Math.max)) / 2];
    const origin = await page.evaluate(() => window.mapOrigin('map0'));
    expect(Math.abs(origin[0] - x), 'origin x, in feet').toBeLessThan(2);
    expect(Math.abs(origin[1] - y), 'origin y, in feet').toBeLessThan(2);
    expect(await page.evaluate(() => window.grammar.maps[0].workspaceCrs)).toBe('EPSG:3395');
    expect(await pixelsIn(page, '#d62728', 'zones in EPSG:2263')).toBeGreaterThan(400);
});

test("raises a terrain in a workspace whose CRS autk-core does not know on the band's own heights, and refuses one whose CRS is not projected, naming the map, before the map is made", async ({ page }) => {
    // autk-map raises a terrain in the CRS it was made with, and is made in no CRS autk-core does not know, such as
    // EPSG:2263: it keeps World Mercator, its default, in meters, which it reads for a raster's terrain only for its
    // meters to its unit, 1. So it raises the band's heights as they are, in the workspace's units, as the grammar's
    // camera reads them, under layers placed in those units too. In a CRS of degrees, such as EPSG:4326, autk-map
    // refuses a terrain with a message that names no map. In one autk-core does not know, such as EPSG:4258, ETRS89's
    // degrees, it would raise the heights as degrees over a raster a fraction of a degree across, a spike.
    const dem: DataSourceSpec = {
        type: 'geotiff', outputTableName: 'dem',
        geotiffFileUrl: geotiffUrl(4, 4, [-74.0, 40.735, -73.96, 40.775], (column, row) => 10 * (column + row)),
    };
    const inWorkspace = (coordinateFormat: string, precisionGrid: number, spec: UrbanSpec): UrbanSpec =>
        ({ workspaces: [{ coordinateFormat, precisionGrid }], ...spec });
    const underZones: UrbanSpec = { data: [area, zones, dem], map: { terrain: { dataRef: 'dem' }, layerRefs: [{ dataRef: 'zones' }] } };
    const leftOnPage = () => page.evaluate(() => ({
        maps: window.grammar.maps.length,
        controls: document.querySelectorAll('#stage .autk-map-branding, #stage [id^="autkMapUi-"], #stage [id^="autkMapSubMenu-"], #stage [id^="autkMapLegend-"]').length,
    }));
    // In degrees, the raster alone, which autk-db keeps as it comes: the refusal comes before any layer loads.
    await expect(runSpec(page, inWorkspace('EPSG:4326', 0.0000001, { data: [dem], map: { terrain: { dataRef: 'dem' }, layerRefs: [{ dataRef: 'dem' }] } })))
        .rejects.toThrow("Map 0: terrain needs the map's workspace in a projected CRS in meters, and EPSG:4326, its CRS, is not projected");
    expect(await leftOnPage()).toEqual({ maps: 0, controls: 0 });

    // In EPSG:4258's degrees, which autk-core does not know, the run measures the workspace's unit through autk-db at
    // the middle of the raster, about 84 km there, an angle, and refuses the terrain before any layer loads too. It was
    // taken, and the map raised the band's heights as degrees.
    await expect(runSpec(page, inWorkspace('EPSG:4258', 0.0000001, { data: [dem], map: { terrain: { dataRef: 'dem' }, layerRefs: [{ dataRef: 'dem' }] } })))
        .rejects.toThrow("Map 0: terrain needs the map's workspace in a projected CRS, and EPSG:4258, its CRS, is not projected");
    expect(await leftOnPage()).toEqual({ maps: 0, controls: 0 });

    // In EPSG:2263, New York's state plane in feet, the map is made in World Mercator, and the ground rises to the
    // band's own heights, 0 to 60, read in feet.
    await runSpec(page, inWorkspace('EPSG:2263', 0.01, underZones));
    const inFeet = await page.evaluate(() => window.terrain('map0'));
    expect(inFeet).toMatchObject({ band: 'band_1', bandMin: 0, bandMax: 60, validation: false, width: 4, height: 4 });
    expect(inFeet!.minHeight).toBeCloseTo(inFeet!.bandMin, 4);
    expect(inFeet!.maxHeight).toBeCloseTo(inFeet!.bandMax, 4);
    expect(await page.evaluate(() => window.grammar.maps[0].workspaceCrs)).toBe('EPSG:3395');

    // The same terrain in World Mercator, autk-db's default, raises the ground.
    await runSpec(page, inWorkspace('EPSG:3395', 0.01, underZones));
    expect(await page.evaluate(() => window.terrain('map0'))).toMatchObject({ band: 'band_1', width: 4, height: 4 });
});

test("gives in workspaceCrs the CRS of the last run's default workspace, the one the spec's workspaces set for it", async ({ page }) => {
    // workspaceCrs gave autk-db's default, EPSG:3395, whatever the spec's workspaces set.
    const webMercator = { coordinateFormat: 'EPSG:3857', precisionGrid: 1 };
    const runs: Array<UrbanSpec['workspaces']> = [
        undefined,
        [{ name: 'web', ...webMercator }], // another workspace only: the default one keeps autk-db's default
        [webMercator],
        [{ name: 'autk', ...webMercator }], // the default workspace, by the name autk-db gives it
    ];
    const seen: string[] = [];
    for (const workspaces of runs) {
        await runSpec(page, { ...(workspaces && { workspaces }), data: [area] });
        seen.push(await page.evaluate(() => window.grammar.workspaceCrs));
    }
    // The grammar run again, with a spec without workspaces.
    await page.evaluate((spec) => window.runAgain(spec), { data: [area] } as UrbanSpec);
    seen.push(await page.evaluate(() => window.grammar.workspaceCrs));
    expect(seen).toEqual(['EPSG:3395', 'EPSG:3395', 'EPSG:3857', 'EPSG:3857', 'EPSG:3395']);
});

// The gallery examples of the keys 5.0.0 adds, each run as the gallery runs it, and checked for what it draws or computes.

/** A gallery example's spec, loaded in the page (see window.exampleSpec), to run it changed. */
function exampleSpec(page: Page, name: string): Promise<UrbanSpec> {
    return page.evaluate((example) => window.exampleSpec(example), name);
}

/** A spec whose OSM sources read the gallery's lower Manhattan extract instead of the Overpass API. */
function withExtract(spec: UrbanSpec): UrbanSpec {
    return { ...spec, data: spec.data?.map((source) => (source.type === 'osm' ? { ...source, pbfFileUrl: '/data/lower_mnt.osm.pbf' } : source)) };
}

test('colors the buildings of property-func-map by the height_sq its compute pass writes', async ({ page }) => {
    // The pass writes compute.height_sq. The example named height_sq, which no feature has, so autk-map drew the
    // buildings in one color.
    await runSpec(page, withExtract(await exampleSpec(page, 'property-func-map')));
    const squares = await page.evaluate(async () =>
        (await window.grammar.data.table_osm_buildings).features.map((feature) => feature.properties?.compute?.height_sq));
    expect(squares.length).toBeGreaterThan(0);
    expect(squares.filter((square) => !Number.isFinite(square))).toEqual([]);
    const layer = (await layerById(page)).table_osm_buildings;
    expect(layer).toMatchObject({ isColorMap: true, interpolator: 'interpolateRdBu' });
    // Its scale runs over the squares, which pass 2500 (a building 50 m tall).
    const domain = (layer.domain ?? []).map(Number);
    expect(domain.length).toBeGreaterThan(1);
    expect(domain.every(Number.isFinite)).toBe(true);
    expect(Math.max(...domain)).toBeGreaterThan(2500);
    expect(Math.max(...domain)).toBeLessThanOrEqual(Math.max(...squares));
});

test('draws the second area of osm-layers-api-multi whole, as it draws alone, though both share one workspace', async ({ page }) => {
    // The first source sets the workspace's extent, which later CSV, JSON, GeoJSON and GeoTIFF sources are cut to. An OSM
    // source builds its layers inside its own area, so the Financial District, loaded second, keeps all of its own.
    const spec = withExtract(await exampleSpec(page, 'osm-layers-api-multi'));
    const tables = ['surface', 'parks', 'water', 'roads', 'buildings'].map((layer) => `table_osm_${layer}`);
    const summaries = () => page.evaluate(async (names) => {
        // A table's feature count, and its extent when it has features.
        const summary: Record<string, { features: number; extent: number[] }> = {};
        for (const name of names) {
            const boxes = await window.featureExtents(name);
            const side = (i: number, pick: (...values: number[]) => number) => pick(...boxes.map((box) => box[i]));
            summary[name] = { features: boxes.length, extent: boxes.length ? [side(0, Math.min), side(1, Math.min), side(2, Math.max), side(3, Math.max)] : [] };
        }
        return summary;
    }, tables);

    await runSpec(page, spec);
    const together = await summaries();
    await expectDrawn(page, 'map0');
    await expectDrawn(page, 'map1');

    await runSpec(page, { data: [spec.data![1]], map: (spec.map as MapSpec[])[1] });
    const alone = await summaries();
    for (const name of ['table_osm_surface', 'table_osm_roads', 'table_osm_buildings'])
        expect(alone[name].features, `${name} features`).toBeGreaterThan(0);
    for (const name of tables) {
        expect(together[name].features, `${name} features`).toBe(alone[name].features);
        together[name].extent.forEach((value, i) =>
            expect(Math.abs(value - alone[name].extent[i]), `${name} extent ${i}, in meters`).toBeLessThan(1));
    }
});

test('tilts the view of map-camera to its zoom, pitch and bearing around the point the map fits', async ({ page }) => {
    const spec = await exampleSpec(page, 'map-camera');
    const { camera, ...untilted } = spec.map as MapSpec;
    // The same map without a camera: the view that fits its layers, looking straight down.
    await runSpec(page, { ...spec, map: untilted });
    const fitted = await page.evaluate(() => window.cameraState('map0'));

    await run(page, 'map-camera');
    const view = await page.evaluate(() => window.cameraState('map0'));
    const { zoom, pitch, bearing } = camera as Required<CameraSpec>;
    const distance = await mercatorDistance(page, zoom);
    const [tilt, heading] = [pitch, bearing].map((degrees) => (degrees * Math.PI) / 180);
    // The map still looks at the point it fits, from `distance` away, tilted `pitch` from the vertical and facing `bearing`
    // clockwise from north, so the eye is south-west of that point.
    expect(view.lookAt[0]).toBeCloseTo(fitted.lookAt[0], 3);
    expect(view.lookAt[1]).toBeCloseTo(fitted.lookAt[1], 3);
    expect(view.eye[0] - view.lookAt[0]).toBeCloseTo(-distance * Math.sin(tilt) * Math.sin(heading), 3);
    expect(view.eye[1] - view.lookAt[1]).toBeCloseTo(-distance * Math.sin(tilt) * Math.cos(heading), 3);
    expect(view.eye[2] - view.lookAt[2]).toBeCloseTo(distance * Math.cos(tilt), 3);
    await expectDrawn(page, 'map0');
});

test('tours camera-tour around the Stock Exchange: in, tilted while moving north, then turned to face east', async ({ page }) => {
    const { center, zoom } = ((await exampleSpec(page, 'camera-tour')).map as MapSpec).camera as Required<Pick<CameraSpec, 'center' | 'zoom'>>;
    await run(page, 'camera-tour');
    // The run does not wait for the tour: read the view once it has ended, never on the way.
    await page.evaluate(() => window.grammar.tours[0]?.done);
    const end = await page.evaluate(() => window.cameraView('map0'));
    // From the initial zoom, straight above the Stock Exchange: 1.5 levels in, 55 degrees of tilt while the
    // point the view turns around moves 150 m north, the top of the view, then a quarter turn clockwise, to face east.
    const [x, y] = worldMercator(...center);
    expectTourView('the end of the tour', end, {
        tilt: 55, heading: 90, distance: (await mercatorDistance(page, zoom)) * 2 ** -1.5, x: x - end.origin[0], y: y - end.origin[1] + 150,
    });
    await expectDrawn(page, 'map0');
});

test('places the windows of building-windows along the facades around Wall Street, three rows a facade', async ({ page }) => {
    const { tables } = await run(page, 'building-windows');
    expect(tables.wall_st_windows.features).toBeGreaterThan(3 * tables.wall_st_buildings.features);
    const windows = await page.evaluate(async () => (await window.grammar.data.wall_st_windows).features.map((feature) => ({
        building: feature.properties?.sourceFeatureIndex as number,
        floor: feature.properties?.floorIndex as number,
        height: feature.properties?.buildingHeight as number,
    })));
    // Each window names a building of the table, and each building's facades hold as many windows on each of its three
    // rows.
    const rows = new Map<number, number[]>();
    for (const point of windows) {
        const counts = rows.get(point.building) ?? [0, 0, 0];
        counts[point.floor]++;
        rows.set(point.building, counts);
    }
    expect([...rows.keys()].every((building) => Number.isInteger(building) && building >= 0 && building < tables.wall_st_buildings.features)).toBe(true);
    expect([...rows.values()].filter(([first, second, third]) => !(first > 0 && second === first && third === first))).toEqual([]);
    expect(windows.every((point) => point.height > 0)).toBe(true);
    // The map draws them as points, in the color of their building's height.
    expect((await layerById(page))['Windows, by building height (m)']).toMatchObject({ type: 'points', isColorMap: true, interpolator: 'interpolateInferno' });
    await expectDrawn(page, 'map0');
});

test('colors the buildings of building-clusters by the block of touching buildings each is in', async ({ page }) => {
    const { tables } = await run(page, 'building-clusters');
    expect(tables.fidi_blocks.features).toBe(tables.fidi_buildings.features);
    const { blocks, sourceBlocks } = await page.evaluate(async () => ({
        blocks: (await window.grammar.data.fidi_blocks).features.map((feature) => feature.properties?.compute?.block as number),
        sourceBlocks: (await window.grammar.data.fidi_buildings).features.filter((feature) => feature.properties?.compute?.block !== undefined).length,
    }));
    // Each building is in a block, the blocks numbered from 0 with no gap, and buildings that share walls share one.
    const ids = [...new Set(blocks)].sort((a, b) => a - b);
    expect(blocks.every((block) => Number.isInteger(block)), 'every building is in a block').toBe(true);
    expect(ids).toEqual(ids.map((_, i) => i));
    expect(ids.length, 'blocks of more than one building').toBeLessThan(blocks.length);
    expect(sourceBlocks, 'buildings with a block column').toBe(0);
    // The new table is drawn as its buildings are, colored by block.
    expect((await layerById(page))['Buildings that share walls']).toMatchObject({ type: 'buildings', isColorMap: true, interpolator: 'interpolateTurbo' });
    await expectDrawn(page, 'map0');
});

test('charts the ten largest blocks of largest-blocks, counted in autk-db after its clusters pass, and maps every block', async ({ page }) => {
    await run(page, 'largest-blocks');
    // The ten largest blocks of the pass's result, as the grammar keeps it, most buildings first, then by block.
    const blocks = await page.evaluate(async () => (await window.grammar.data.fidi_blocks).features.map((feature) => feature.properties?.compute?.block as number));
    const sizes = new Map<number, number>();
    for (const block of blocks) sizes.set(block, (sizes.get(block) ?? 0) + 1);
    const largest = [...sizes].sort(([a, n], [b, m]) => m - n || a - b).slice(0, 10).map(([block, n]) => `block ${block} ${n}`);
    expect(largest).toHaveLength(10);
    expect(sizes.get(Number(largest[0].split(' ')[1])), 'a block of several buildings').toBeGreaterThan(1);
    // The chart draws the rows the sql source counted in autk-db's copy of that result: the same ten.
    const bars = await page.evaluate(() => [...document.querySelectorAll('#plot rect.autkMark')]
        .map((bar) => (bar as Element & { __data__?: { block?: string; buildings?: number } }).__data__)
        .map((datum) => `${datum?.block} ${datum?.buildings}`));
    expect(bars.sort()).toEqual([...largest].sort());
    expect(await page.evaluate(() => window.plotAxisTitles())).toEqual(['Block', 'Buildings']);
    expect((await layerById(page))['Blocks of touching buildings']).toMatchObject({ type: 'buildings', isColorMap: true });
    await expectDrawn(page, 'map0');
    // Its y axis counts buildings, and its tickFormats write them as plain numbers. autk-plot ticks a count axis at whole
    // numbers, which its own format writes alike, so the format the example gives is also read where autk-plot keeps it.
    expect(await page.evaluate(() => (window.grammar as any)._plotRegistry.get('largest_blocks').instance._ticks?.y?.format)).toBe(',~f');
    const [yTicks] = await page.evaluate(() => window.plotTicks('plot', 'g.y.axis'));
    expect(yTicks.length).toBeGreaterThan(1);
    for (const [value, text] of yTicks) expect(text).toBe(String(value));
});

test('opens the test page again when a request of its module fails, and runs largest-blocks on it', async ({ page }) => {
    // The page's request for its module fails once, so the page loads without running tests/app/main.ts and has none of
    // its helpers: the state in which first tries of the test above failed on its first line on the GPU runner, with
    // "window.runExample is not a function".
    await page.route((url) => url.pathname === '/main.ts', (route) => route.abort(), { times: 1 });
    await openTestPage(page);
    await run(page, 'largest-blocks');
    // The run drew its chart of the ten largest blocks, as the test above reads it.
    expect(await page.evaluate(() => document.querySelectorAll('#plot rect.autkMark').length)).toBe(10);
});

test('links the plot of linked-views to its map by their ids: a click in the plot highlights the layer, a pick selects in the plot', async ({ page }) => {
    const { tables, plotSvgs } = await run(page, 'linked-views');
    expect(plotSvgs).toBeGreaterThan(0);
    await expectDrawn(page, 'map0');
    const layer = async () => (await layerById(page))['Neighborhood area'];
    // The link makes the layer it names pickable, and nothing is highlighted yet.
    expect(await layer()).toMatchObject({ isPick: true, highlightedIds: [] });

    // A click on a mark of the plot highlights its feature on that layer.
    const clicked = await page.evaluate(() => {
        const mark = document.querySelector('#plot .autkMark') as Element & { __data__?: { autkIds?: number[] } };
        mark.dispatchEvent(new MouseEvent('click'));
        return mark.__data__?.autkIds;
    });
    expect(clicked).toEqual([expect.any(Number)]);
    expect((await layer()).highlightedIds).toEqual(clicked);

    // A pick on the layer selects the feature in the plot, which the grammar knows by its id.
    const picked = (clicked![0] + 1) % tables.neighborhoods.features;
    await page.evaluate((id) => window.grammar.maps[0].events.emit('click' as never, { selection: [id], layerId: 'Neighborhood area' } as never), picked);
    expect(await page.evaluate(() => [...(window.grammar as any)._plotRegistry.get('shapePlot').selection])).toEqual([picked]);
});

test('places the views of linked-views in the panes the hub builds: side by side, its gap apart, drawn and linked', async ({ page }) => {
    // The hub arranges a spec with a layout by arrangeViews, as autarkjs.org's playground and Curio do.
    const spec = await exampleSpec(page, 'linked-views');
    expect(spec.layout).toEqual({ type: 'horizontal', gap: 12 });
    const { targets, panes } = await page.evaluate((s) => window.runInPanes(s, 1212, 500), spec);
    expect(targets).toEqual({ map: 'map-0', plot: 'plot-0' });
    expect(panes.map(({ target, viewId }) => [target, viewId])).toEqual([['map-0', 'neighborhoodMap'], ['plot-0', 'shapePlot']]);
    // One row of two panes, each half of the stage less the gap: the map on the left, 12 px, then the plot.
    const [map, plot] = panes;
    for (const pane of panes) {
        expect(pane.width).toBeCloseTo(600, 0);
        expect(pane.height).toBeCloseTo(500, 0);
    }
    expect(plot.top).toBeCloseTo(map.top, 0);
    expect(plot.left - (map.left + map.width)).toBeCloseTo(12, 0);
    await expectDrawn(page, 'map-0');

    // The views draw and link in their panes: a click on a mark lights the neighborhood it stands for.
    const clicked = await page.evaluate(() => {
        const mark = document.querySelector('#plot-0 .autkMark') as Element & { __data__?: { ntaname?: string } };
        mark.dispatchEvent(new MouseEvent('click'));
        return mark.__data__?.ntaname;
    });
    expect(clicked).toEqual(expect.any(String));
    const drawn = await page.evaluate(() => window.drawnRows('map-0', 'Neighborhood area'));
    const lit = (await layerById(page, 'map-0'))['Neighborhood area'].highlightedIds ?? [];
    expect(lit.map((position) => drawn[position]?.ntaname)).toEqual([clicked]);
});

test('places views in a grid by its columns and gap, and stacks them without a layout, in the panes the hub builds', async ({ page }) => {
    const views: UrbanSpec = {
        data: [area, zones],
        map: [{ layerRefs: [{ dataRef: 'zones' }] }, { id: 'right', layerRefs: [{ dataRef: 'zones' }] }],
        plot: { id: 'sc', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'] },
    };
    const places = (panes: PaneBox[]) => panes.map((pane) => [
        pane.target, pane.viewId, Math.round(pane.left - panes[0].left), Math.round(pane.top - panes[0].top), Math.round(pane.width), Math.round(pane.height),
    ]);

    // Two columns by default: both maps on the first row, the plot under the first map, 400 by 300 px each, 10 px apart.
    const grid = await page.evaluate((s) => window.runInPanes(s, 810, 610), { ...views, layout: { type: 'grid', gap: 10 } } as UrbanSpec);
    expect(grid.targets).toEqual({ map: ['map-0', 'map-1'], plot: 'plot-0' });
    expect(places(grid.panes)).toEqual([['map-0', null, 0, 0, 400, 300], ['map-1', 'right', 410, 0, 400, 300], ['plot-0', 'sc', 0, 310, 400, 300]]);
    expect((await mapLayers(page, 'map-1')).map((layer) => layer.id)).toEqual(['zones']);

    // Without a layout the panes stack, with no gap.
    const stacked = await page.evaluate((s) => window.runInPanes(s, 400, 600), views);
    expect(places(stacked.panes)).toEqual([['map-0', null, 0, 0, 400, 200], ['map-1', 'right', 0, 200, 400, 200], ['plot-0', 'sc', 0, 400, 400, 200]]);
});

test("draws a plot's axis titles in the gallery hub, in the color of its text", async ({ page }) => {
    // autk-plot puts each axis title inside its axis group, which d3 gives fill="none", and leaves the title's fill to
    // the page: without a rule of the hub's own, the titles of plot-colors were drawn with no fill.
    const spec = await exampleSpec(page, 'plot-colors');
    await page.evaluate((s) => window.runInPanes(s, 1212, 500, 'hub'), spec);
    const titles = await page.evaluate(() => Array.from(document.querySelectorAll('#plot-0 .axis-label'), (title) => {
        const style = getComputedStyle(title);
        return { text: title.textContent, fill: style.fill, color: style.color };
    }));
    expect(titles.map((title) => title.text)).toEqual(['Neighborhood', 'Noise complaints']);
    for (const title of titles) {
        expect(title.fill, title.text ?? '').not.toBe('none');
        expect(title.fill, title.text ?? '').toBe(title.color);
    }
});

test('draws band 24 of geotiff-raster on its scheme, in at most maxRasterCells cells, each one a cell of the file', async ({ page }) => {
    const layerId = 'Summer surface temperature, 2024 (°C)';
    const spec = await exampleSpec(page, 'geotiff-raster');
    const [source, ...others] = spec.data!;
    const { maxRasterCells, resampleMethod, ...wholeFile } = source as GeoTiffDataSourceSpec;

    // The example draws the raster's extent as a polygon, its first layer, under the raster.
    await run(page, 'geotiff-raster');
    const layers = await mapLayers(page);
    expect(layers.map((layer) => [layer.id, layer.type])).toEqual([['Raster extent', 'polygons'], [layerId, 'raster']]);
    const cells = await page.evaluate((id) => window.rasterCells('map0', id).values, layerId);
    // The file holds 22 x 15 cells, more than maxRasterCells, so autk-db reads fewer, and every one holds a temperature.
    expect(cells.length).toBeGreaterThan(0);
    expect(cells.length).toBeLessThanOrEqual(maxRasterCells!);
    expect(cells.filter((value) => !Number.isFinite(value))).toEqual([]);
    // Colored on YlOrRd from its lowest cell to its highest.
    const [min, max] = [Math.min(...cells), Math.max(...cells)];
    expect(layers[1]).toMatchObject({ isColorMap: true, interpolator: 'interpolateYlOrRd', domain: [min, max] });
    expect((await cellsOffScheme(page, 'interpolateYlOrRd', [min, max], 'map0', layerId)).off).toBe(0);
    await expectDrawn(page, 'map0');

    // The same band of the whole file: 330 cells, from 26.765 to 34.577 degrees Celsius as rasterio reads them. Nearest
    // resampling keeps measured values, so every cell the example draws is one of these.
    expect(resampleMethod).toBe('nearest');
    await runSpec(page, { ...spec, data: [wholeFile as DataSourceSpec, ...others] });
    const file = await page.evaluate((id) => window.rasterCells('map0', id).values, layerId);
    expect(file.length).toBe(22 * 15);
    expect(Math.min(...file)).toBeCloseTo(26.76499, 4);
    expect(Math.max(...file)).toBeCloseTo(34.57745, 4);
    const measured = new Set(file);
    expect(cells.filter((value) => !measured.has(value))).toEqual([]);
});

test('writes the pass of compute-output-table into a new table drawn as polygons, and leaves the buildings as they were', async ({ page }) => {
    const { tables } = await run(page, 'compute-output-table');
    expect(tables.building_heights.features).toBeGreaterThan(0);
    expect(tables.building_heights.features).toBe(tables.fidi_buildings.features);
    const { computed, sourceComputed } = await page.evaluate(async () => {
        const heights = await window.grammar.data.building_heights;
        const buildings = await window.grammar.data.fidi_buildings;
        return {
            computed: heights.features.map((feature) => ({ height: feature.properties?.height ?? null, feet: feature.properties?.compute?.feet })),
            sourceComputed: buildings.features.filter((feature) => feature.properties?.compute !== undefined).length,
        };
    });
    // The pass reads `height` as autk-compute reads an attribute, as a number and 0 where OpenStreetMap gives none, and
    // multiplies it in float32.
    const wrong = computed.filter(({ height, feet }) => {
        const meters = Number(height);
        const expected = (Number.isFinite(meters) ? meters : 0) * 3.28084;
        return !(Math.abs(feet - expected) <= 1e-4 * Math.max(1, expected));
    });
    expect(wrong).toEqual([]);
    expect(computed.filter(({ feet }) => feet > 0).length).toBeGreaterThan(0);
    expect(sourceComputed, 'buildings with a compute column').toBe(0);
    // The map draws the new table flat, as its layerType says, though it was computed from a buildings table.
    expect((await layerById(page))['Building height (ft)']).toMatchObject({ type: 'polygons', isColorMap: true, interpolator: 'interpolateViridis' });
    await expectDrawn(page, 'map0');
});

test('renders the sky each street of compute-render sees into a new table, every pixel of its frames in one class', async ({ page }) => {
    const pass = (await exampleSpec(page, 'compute-render')).compute![0] as RenderComputeSpec;
    const directions = pass.viewpoints.sampling!.directions!;
    const { tables } = await run(page, 'compute-render');
    expect(tables.street_sky.features).toBeGreaterThan(0);
    expect(tables.street_sky.features).toBe(tables.wall_st_roads.features);
    const { renders, sourceRendered } = await page.evaluate(async () => ({
        renders: (await window.grammar.data.street_sky).features.map((feature) => feature.properties?.compute?.render),
        sourceRendered: (await window.grammar.data.wall_st_roads).features.filter((feature) => feature.properties?.compute?.render !== undefined).length,
    }));
    // Each street is seen from its middle once in every direction, and each pixel of a frame is a building or, as
    // includeBackground and backgroundLayerType say, the sky: the two shares of a street add up to 1.
    const wrong = renders.filter((render) => {
        const classes = Object.entries(render?.classes ?? {}) as Array<[string, number]>;
        const total = classes.reduce((sum, [, share]) => sum + share, 0);
        return render?.sampleCount !== directions
            || classes.map(([name]) => name).join() !== 'buildings,sky'
            || classes.some(([, share]) => !(share >= 0 && share <= 1))
            || Math.abs(total - 1) > 1e-6;
    });
    expect(wrong).toEqual([]);
    // Streets see buildings, some more sky than others.
    expect(renders.some((render) => render.classes.buildings > 0)).toBe(true);
    const sky = renders.map((render) => render.classes.sky as number);
    expect(Math.max(...sky)).toBeGreaterThan(Math.min(...sky));
    expect(sourceRendered, 'streets with a render result').toBe(0);
    // The new table is drawn as its viewpoints' table is, as roads, colored by its share of sky.
    expect((await layerById(page))['Share of sky seen from the street']).toMatchObject({ type: 'roads', isColorMap: true, interpolator: 'interpolateBlues' });
    await expectDrawn(page, 'map0');
});

test('keeps the two areas of workspaces apart, each map drawing its whole area', async ({ page }) => {
    await run(page, 'workspaces');
    expect((await mapLayers(page, 'map0')).map((layer) => layer.id)).toEqual(['Manhattan']);
    expect((await mapLayers(page, 'map1')).map((layer) => layer.id)).toEqual(['New York City by borough']);
    // A map's origin is the middle of its first layer's extent, in World Mercator meters. In one workspace, the city's
    // neighborhoods would be cut to Manhattan, the area loaded first, and both origins would lie in Manhattan.
    const middle = ([west, south, east, north]: number[]) => {
        const [x0, y0] = worldMercator(west, south);
        const [x1, y1] = worldMercator(east, north);
        return [(x0 + x1) / 2, (y0 + y1) / 2];
    };
    // The extents of mnt_neighs.geojson and nyc_neigs.csv, [west, south, east, north] in degrees.
    const expected = [
        middle([-74.04773, 40.682917, -73.910426, 40.878964]),
        middle([-74.255591, 40.496134, -73.700009, 40.915533]),
    ];
    const origins = await page.evaluate(() => window.grammar.maps.map((map) => [...map.layerManager.origin]));
    expect(origins).toHaveLength(2);
    origins.forEach((origin, i) => {
        expect(Math.abs(origin[0] - expected[i][0]), `map${i} origin x`).toBeLessThan(2);
        expect(Math.abs(origin[1] - expected[i][1]), `map${i} origin y`).toBeLessThan(2);
    });
    await expectDrawn(page, 'map0');
    await expectDrawn(page, 'map1');
    // `data` lists the default workspace's tables, which are none here.
    expect(await page.evaluate(() => Object.keys(window.grammar.data))).toEqual([]);
});

/** The latitude, in degrees, of a World Mercator (EPSG:3395) planar y: the inverse of worldMercator, by bisection. */
function worldMercatorLatitude(y: number): number {
    let [south, north] = [-85, 85];
    for (let i = 0; i < 60; i++) {
        const middle = (south + north) / 2;
        if (worldMercator(0, middle)[1] < y) south = middle;
        else north = middle;
    }
    return (south + north) / 2;
}

test('draws the points of points-true-size with a radius of pointSize meters on the ground', async ({ page }) => {
    const layerRef = ((await exampleSpec(page, 'points-true-size')).map as MapSpec).layerRefs.find((layer) => layer.dataRef === 'noise')!;
    const { tables } = await run(page, 'points-true-size');
    expect(tables.noise.features).toBeGreaterThan(0);
    // autk-map's radius is in planar units: the meters times World Mercator's scale at the middle of the points' extent,
    // about 1.32 here.
    const ys = (await page.evaluate(() => window.featureExtents('noise'))).flatMap(([, south, , north]) => [south, north]);
    const latitude = worldMercatorLatitude((Math.min(...ys) + Math.max(...ys)) / 2);
    const layer = (await layerById(page))[layerRef.title!];
    expect(layer.type).toBe('points');
    expect(layer.pointSize).toBeCloseTo(layerRef.pointSize! * worldMercatorScale(latitude), 3);
    expect(layer.pointSize, "a radius well below autk-map's default of 64 planar units").toBeLessThan(64);
    expect(await pixelsIn(page, layerRef.color!, 'noise discs')).toBeGreaterThan(0);
});

test('counts the parks near each cell of heatmap-centroids from their edges, as its useCentroid says', async ({ page }) => {
    const layerId = 'Parks within about 150 m';
    const spec = await exampleSpec(page, 'heatmap-centroids');
    const [osm, source] = spec.data!;
    const heatmap = source as HeatmapSourceSpec;
    expect(heatmap.near.useCentroid).toBe(false);
    await run(page, 'heatmap-centroids');
    const fromEdges = (await heatmapLayer(page, 'map0', layerId)).finite;
    await expectDrawn(page, 'map0');

    // The same heatmap measured from each park's centroid, autk-db's default. A cell by a park's edge can lie far from its
    // centroid, so the edges reach more parks. (Point rows have no extent: for them the two agree.)
    await runSpec(page, { ...spec, data: [osm, { ...heatmap, near: { ...heatmap.near, useCentroid: true } }] });
    const fromCentroids = (await heatmapLayer(page, 'map0', layerId)).finite;
    expect(fromEdges).toHaveLength(heatmap.grid.rows * heatmap.grid.columns);
    expect(fromCentroids).toHaveLength(fromEdges.length);
    const sum = (counts: number[]) => counts.reduce((total, count) => total + count, 0);
    expect(sum(fromEdges)).toBeGreaterThan(sum(fromCentroids));
    expect(fromEdges).not.toEqual(fromCentroids);
});

test('maps the ten neighborhoods of sql-source with the most noise complaints, which its query selects', async ({ page }) => {
    const { tables } = await run(page, 'sql-source');
    expect(tables.noisiest.features).toBe(10);
    const { all, top } = await page.evaluate(async () => ({
        all: (await window.grammar.data.neighborhoods).features.map((feature) => Number(feature.properties?.sjoin?.count?.noise ?? 0)),
        top: (await window.grammar.data.noisiest).features.map((feature) => Number(feature.properties?.complaints)),
    }));
    // The query's ten rows hold the ten greatest counts the join wrote, each under the name its SELECT gives it.
    const descending = (counts: number[]) => [...counts].sort((a, b) => b - a);
    expect(descending(top)).toEqual(descending(all).slice(0, 10));
    expect(top.every((count) => count > 0)).toBe(true);
    // The map colors them by that count, over the neighborhoods drawn in gray.
    expect((await layerById(page))['Noise complaints, the ten noisiest']).toMatchObject({ type: 'polygons', isColorMap: true, interpolator: 'interpolateReds' });
    await expectDrawn(page, 'map0');
});

// Plot keys: `zones` (above) holds four values, 0 to 30, and `trees` a kind of tree in each of four rows, oak, elm, ash
// and oak again, so its kinds are categories in that order.
const trees: DataSourceSpec = {
    type: 'csv',
    outputTableName: 'trees',
    csvObject: [['id', 'kind', 'n'], ['a', 'oak', 4], ['b', 'elm', 2], ['c', 'ash', 3], ['d', 'oak', 1]],
};

/** A plot spec with the fields given, typed as the grammar's (a scheme is written by its name). */
const plotOf = (fields: Record<string, unknown>) => fields as unknown as PlotSpec;

/** The marks the plots in #target draw, with the row each stands for and its colors (see window.plotMarks). */
function plotMarks(page: Page, target = 'plot'): Promise<DrawnMark[]> {
    return page.evaluate((id) => window.plotMarks(id), target);
}

/** autk-core's color for a value on a scheme over a domain, as autk-plot paints a mark: `rgb(r, g, b)`. */
async function schemeFill(page: Page, value: number, interpolator: string, domain: number[]): Promise<string> {
    const { r, g, b } = await page.evaluate(([v, i, d]) => window.schemeColor(v, i, d), [value, interpolator, domain] as [number, string, number[]]);
    return `rgb(${r}, ${g}, ${b})`;
}

test("colors a plot's marks by the scheme of numbers and the scheme of categories it names, and refuses one of the other kind", async ({ page }) => {
    // Numbers: each bar in the color of its value on viridis, rather than autk-plot's reds, from the lowest value, 0, to
    // the highest, 30.
    await runSpec(page, {
        data: [area, zones],
        plot: plotOf({ id: 'z', dataRef: 'zones', mark: 'bar', axis: ['id', 'v'], color: 'v', colorMapInterpolator: 'interpolateViridis' }),
    });
    const bars = await plotMarks(page);
    expect(bars).toHaveLength(4);
    for (const { datum, fill } of bars)
        expect(fill, `bar ${datum?.id}`).toBe(await schemeFill(page, Number(datum?.v), 'interpolateViridis', [0, 30]));

    // Categories: oak, elm and ash, in the order they first appear, take Set1's first three colors, rather than
    // autk-plot's Observable10.
    await runSpec(page, {
        data: [trees],
        plot: plotOf({ id: 't', dataRef: 'trees', mark: 'bar', axis: ['id', 'n'], color: 'kind', categoricalColorMapInterpolator: 'schemeSet1' }),
    });
    const set1: Record<string, string> = { oak: 'rgb(228, 26, 28)', elm: 'rgb(55, 126, 184)', ash: 'rgb(77, 175, 74)' };
    const kinds = await plotMarks(page);
    expect(kinds.map(({ datum }) => datum?.kind).sort()).toEqual(['ash', 'elm', 'oak', 'oak']);
    for (const { datum, fill } of kinds) expect(fill, `bar ${datum?.id}`).toBe(set1[String(datum?.kind)]);

    // A scheme of the other kind is refused before anything is drawn.
    await expect(runSpec(page, {
        data: [trees],
        plot: plotOf({ id: 't', dataRef: 'trees', mark: 'bar', axis: ['id', 'n'], color: 'kind', colorMapInterpolator: 'schemeSet1' }),
    })).rejects.toThrow('Plot "t": colorMapInterpolator "schemeSet1" is a categorical scheme');
});

test("colors a scatter plot's points by their color column from its first draw", async ({ page }) => {
    // autk-plot's scatter plot drew every point in its mark color, and colored the points by value only once a
    // selection restyled them.
    await runSpec(page, { data: [area, zones], plot: plotOf({ id: 's', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], color: 'v' }) });
    const points = await plotMarks(page);
    expect(points).toHaveLength(4);
    for (const { datum, fill } of points)
        expect(fill, `point ${datum?.id}`).toBe(await schemeFill(page, Number(datum?.v), 'interpolateReds', [0, 30]));
});

/** autk-plot's mark color: the fill of a mark that is neither colored by value nor selected. */
const markGray = 'rgb(191, 191, 191)';

test("colors a plot over its colorMapRange, colorMapDomain's categories or normalization's percentiles", async ({ page }) => {
    const bar = (fields: Record<string, unknown>) => plotOf({ id: 'z', dataRef: 'zones', mark: 'bar', axis: ['id', 'v'], color: 'v', ...fields });

    // One range on two plots: zones (0 to 30) and lots (0 to 60) color each value over [0, 60], so 20 has one color in
    // both, where each plot's own values would put it two thirds up the zones' scale and a third up the lots'.
    await runSpec(page, {
        data: [area, zones, lots],
        plot: [bar({ colorMapRange: [0, 60] }), bar({ id: 'l', dataRef: 'lots', colorMapRange: [0, 60] })],
    }, 'each');
    const ranged = [...(await plotMarks(page, 'plot0')), ...(await plotMarks(page, 'plot1'))].map(({ datum, fill }) => ({ v: Number(datum?.v), fill }));
    expect(ranged).toHaveLength(8);
    for (const { v, fill } of ranged) expect(fill, `bar of ${v}`).toBe(await schemeFill(page, v, 'interpolateReds', [0, 60]));
    expect(new Set(ranged.filter(({ v }) => v === 20).map(({ fill }) => fill)).size).toBe(1);

    // The 25th and 75th percentiles of the zones' values, 7.5 and 22.5, end the scale.
    await runSpec(page, { data: [area, zones], plot: bar({ normalization: { mode: 'percentile', lowerPercentile: 25, upperPercentile: 75 } }) });
    for (const { datum, fill } of await plotMarks(page))
        expect(fill, `bar ${datum?.id}`).toBe(await schemeFill(page, Number(datum?.v), 'interpolateReds', [7.5, 22.5]));

    // colorMapDomain reads the values as categories, in its order: 10 takes Observable10's first color and 20 its
    // second, and 0 and 30, which it does not name, take the mark color.
    await runSpec(page, { data: [area, zones], plot: bar({ colorMapDomain: ['10', '20'] }) });
    const byValue = Object.fromEntries((await plotMarks(page)).map(({ datum, fill }) => [String(datum?.v), fill]));
    expect(byValue).toEqual({
        '0': markGray,
        '10': await schemeFill(page, 0, 'schemeObservable10', [10, 20]),
        '20': await schemeFill(page, 1, 'schemeObservable10', [10, 20]),
        '30': markGray,
    });

    // A plot colored by categories ignores the range, as a layer with a categorical scheme does: each kind keeps its
    // color, where autk-core would read the range as two categories, 0 and 60, and draw every bar in the mark color.
    await runSpec(page, {
        data: [trees],
        plot: plotOf({ id: 't', dataRef: 'trees', mark: 'bar', axis: ['id', 'n'], color: 'kind', colorMapRange: [0, 60] }),
    });
    const kinds = ['oak', 'elm', 'ash'];
    for (const { datum, fill } of await plotMarks(page))
        expect(fill, `bar ${datum?.id}`).toBe(await schemeFill(page, kinds.indexOf(String(datum?.kind)) / 2, 'schemeObservable10', [0, 1, 2]));

    // A low above its high is refused when the spec runs, as on a layer, since JSON Schema cannot compare two values.
    await expect(runSpec(page, { data: [area, zones], plot: bar({ colorMapRange: [30, 0] }) }))
        .rejects.toThrow('Plot "z": colorMapRange low (30) must be less than high (0).');
});

test("formats the tick labels of a plot's axes with its tickFormats", async ({ page }) => {
    const ticks = (selector: string) => page.evaluate(([target, axes]) => window.plotTicks(target, axes), ['plot', selector] as [string, string]);
    const percent = (value: unknown) => `${(Number(value) * 100).toFixed(0)}%`;
    const zonesBy = (mark: string, tickFormats: unknown) =>
        runSpec(page, { data: [area, zones], plot: plotOf({ id: 'p', dataRef: 'zones', mark, axis: ['id', 'v'], tickFormats }) });

    // A scatter plot: the first formats the x axis, the zones' ids from 0 to 3, and the second the y axis, their values
    // from 0 to 30. autk-plot's own format would show 0.5 as "0.5".
    await zonesBy('scatter', ['.2f', '.0%']);
    const [[x], [y]] = [await ticks('g.x.axis'), await ticks('g.y.axis')];
    expect(x.length).toBeGreaterThan(2);
    expect(y.length).toBeGreaterThan(2);
    for (const [value, text] of x) expect(text).toBe(Number(value).toFixed(2));
    for (const [value, text] of y) expect(text).toBe(percent(value));

    // A bar chart: the first formats the x labels that read as numbers, the ids, and the second the y axis.
    await zonesBy('bar', ['.1f', '.0%']);
    expect((await ticks('g.x.axis'))[0].map(([, text]) => text)).toEqual(['0.0', '1.0', '2.0', '3.0']);
    for (const [value, text] of (await ticks('g.y.axis'))[0]) expect(text).toBe(percent(value));

    // Parallel coordinates: the first formats every axis of numbers, and the second none.
    await zonesBy('parallel-coordinates', ['.1f', '.0%']);
    const axes = await ticks('.autkBrush');
    expect(axes).toHaveLength(2);
    for (const axis of axes) {
        expect(axis.length).toBeGreaterThan(2);
        for (const [value, text] of axis) expect(text).toBe(Number(value).toFixed(1));
    }

    // A list d3-format cannot read is refused before anything is drawn.
    await expect(zonesBy('scatter', ['.2f'])).rejects.toThrow('Plot "p": tickFormats must hold two d3-format specifiers, [x, y].');
});

test("titles a plot's axes with its axisLabels, and the output of a transform value", async ({ page }) => {
    const titles = () => page.evaluate(() => window.plotAxisTitles());
    const zonesBy = (fields: Record<string, unknown>) =>
        runSpec(page, { data: [area, zones], plot: plotOf({ id: 'p', dataRef: 'zones', axis: ['id', 'v'], ...fields }) });

    // A scatter plot's x and y titles, and the axis titles of parallel coordinates, in the order of axis.
    await zonesBy({ mark: 'scatter', axisLabels: ['Zone', 'Value'] });
    expect(await titles()).toEqual(['Zone', 'Value']);
    await zonesBy({ mark: 'parallel-coordinates', axisLabels: ['Zone', 'Value'] });
    expect(await titles()).toEqual(['Zone', 'Value']);

    // A table's headers: a column without a title keeps its name, and each row has a cell under each header.
    await runSpec(page, {
        data: [trees],
        plot: plotOf({ id: 't', dataRef: 'trees', mark: 'table', axis: ['id', 'kind', 'n'], axisLabels: ['Tree', 'Kind'] }),
    });
    const table = await page.evaluate(() => ({
        headers: Array.from(document.querySelectorAll('#plot th'), (header) => header.textContent),
        cells: Array.from(document.querySelectorAll('#plot tr.autkMark'), (row) => row.querySelectorAll('td').length),
    }));
    expect(table).toEqual({ headers: ['Tree', 'Kind', 'n'], cells: [3, 3, 3, 3] });

    // A binned bar chart's count axis is titled value, autk-plot's own title for a transform's output, not "@transform".
    const binned = { mark: 'bar', axis: ['v', '@transform'], transform: { preset: 'binning-1d', options: { bins: 2 } } };
    await zonesBy(binned);
    expect(await titles()).toEqual(['v', 'value']);
    await zonesBy({ ...binned, axisLabels: ['Value', 'Zones'] });
    expect(await titles()).toEqual(['Value', 'Zones']);

    // More titles than columns are refused before anything is drawn.
    await expect(zonesBy({ mark: 'scatter', axisLabels: ['Zone', 'Value', 'Extra'] }))
        .rejects.toThrow('Plot "p": axisLabels has 3 titles for the 2 columns of axis.');
});

test("draws every column whose name starts with a text, for a group of columns in a plot's axis, one the data gains too", async ({ page }) => {
    const views = (...rows: Array<Record<string, unknown>>): DataSourceSpec => ({ type: 'json', outputTableName: 'views', jsonObject: rows });
    const two = [{ share_b: 0.2, share_a: 0.7, name: 'v1' }, { share_b: 0.4, share_a: 0.1, name: 'v2' }];
    const shares = plotOf({ id: 'shares', dataRef: 'views', mark: 'parallel-coordinates', axis: [{ startsWith: 'share_', domain: [0, 1] }] });
    const axes = async () => {
        const ticks = await page.evaluate(() => window.plotTicks('plot', '.autk-pcoords-axis'));
        const titles = await page.evaluate(() => window.plotAxisTitles());
        return titles.map((title, at) => [title, ticks[at][0][0], ticks[at].at(-1)?.[0]]);
    };

    // One axis for each column that starts with share_, in the table's order, titled by what follows, all from 0 to 1.
    await runSpec(page, { data: [views(...two)], plot: shares });
    expect(await axes()).toEqual([['b', 0, 1], ['a', 0, 1]]);
    expect(await plotMarks(page)).toHaveLength(2);

    // The same plot of a table with one column more has one axis more.
    await runSpec(page, { data: [views(...two.map((row) => ({ ...row, share_sky: 0.1 })))], plot: shares });
    expect(await axes()).toEqual([['b', 0, 1], ['a', 0, 1], ['sky', 0, 1]]);

    // A table's columns, beside one by name, and without the one except leaves out.
    await runSpec(page, { data: [views(...two)], plot: plotOf({ id: 'list', dataRef: 'views', mark: 'table', axis: ['name', { startsWith: 'share_', except: ['b', 'c'] }] }) });
    const cells = await page.evaluate(() => Array.from(document.querySelectorAll('#plot tr'), (row) => Array.from(row.children, (cell) => cell.textContent)));
    expect(cells).toEqual([['name', 'a'], ['v1', '0.7'], ['v2', '0.1']]);

    // A group no column is in is refused, and leaves no plot on the page.
    await expect(runSpec(page, { data: [views(...two)], plot: plotOf({ ...shares, axis: [{ startsWith: 'part_' }] }) }))
        .rejects.toThrow('Plot "shares": no column of "views" starts with "part_".');
    expect(await page.locator('#plot svg').count()).toBe(0);
});

/** autk-plot's highlight color: the fill of a selected mark. */
const highlightBlue = 'rgb(93, 173, 226)';

test('selects the rows a plot names in selection as it is drawn, and highlights them on the layers it is linked to', async ({ page }) => {
    const plotSelection = () => page.evaluate(() => [...(window.grammar as any)._plotRegistry.get('p').selection]);
    /** The ids of the zones a layer of map0 highlights, read from the rows it draws at its highlighted positions. */
    const litZones = async (layerId: string) => {
        const drawn = await page.evaluate((id) => window.drawnRows('map0', id), layerId);
        const lit = (await layerById(page))[layerId]?.highlightedIds ?? [];
        return lit.map((position) => drawn[position]?.id).sort();
    };

    // A scatter plot of the zones, linked by mapRef: rows 1 and 3 are selected as it is drawn, in the highlight color,
    // and the layer highlights the same zones.
    await runSpec(page, {
        data: [area, zones],
        map: { layerRefs: [{ dataRef: 'zones', title: 'Zones' }] },
        plot: plotOf({ id: 'p', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], events: ['click'], mapRef: 'zones', selection: [1, 3] }),
    });
    expect(await plotSelection()).toEqual([1, 3]);
    for (const { datum, fill } of await plotMarks(page))
        expect(fill, `point ${datum?.id}`).toBe([1, 3].includes(Number(datum?.id)) ? highlightBlue : markGray);
    expect(await litZones('Zones')).toEqual([1, 3]);

    // A bar chart without events, linked by links: its selected bar is lit, and so is the layer the link names.
    await runSpec(page, {
        data: [area, zones],
        map: { id: 'm', layerRefs: [{ dataRef: 'zones', title: 'Zones' }] },
        plot: plotOf({ id: 'p', dataRef: 'zones', mark: 'bar', axis: ['id', 'v'], selection: [2] }),
        links: [{ source: 'p', target: 'm', layer: 'Zones' }],
    });
    expect((await plotMarks(page)).map(({ datum, fill }) => [datum?.id, fill]).sort())
        .toEqual([[0, markGray], [1, markGray], [2, highlightBlue], [3, markGray]]);
    expect(await litZones('Zones')).toEqual([2]);

    // A binned bar chart lights the part of the bin that holds a selected row: autk-plot draws that bin again, as tall as
    // its selected rows count, in the highlight color, as an element of class autkPartial over the bin.
    await runSpec(page, {
        data: [area, zones],
        plot: plotOf({ id: 'p', dataRef: 'zones', mark: 'bar', axis: ['v', '@transform'], transform: { preset: 'binning-1d', options: { bins: 2 } }, selection: [3] }),
    });
    const bins = await page.evaluate(() => Array.from(document.querySelectorAll<SVGRectElement>('#plot rect.autkMark'), (bar) => ({
        x: bar.getAttribute('x'), ids: (bar as SVGRectElement & { __data__?: { autkIds?: number[] } }).__data__?.autkIds ?? [],
    })));
    const parts = await page.evaluate(() => Array.from(document.querySelectorAll<SVGRectElement>('#plot rect.autkPartial'), (part) => ({
        x: part.getAttribute('x'), units: part.getAttribute('data-autk-units'), fill: getComputedStyle(part).fill,
    })));
    expect(parts).toEqual([{ x: bins.find(({ ids }) => ids.includes(3))?.x, units: '1/2', fill: highlightBlue }]);

    // A row past the last is refused before the plot is drawn.
    await expect(runSpec(page, { data: [area, zones], plot: plotOf({ id: 'p', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], selection: [4] }) }))
        .rejects.toThrow('Plot "p": selection names row 4, but the plot draws 4 rows.');
});

test('draws the features pickedComps names as picked on the layer that picks, and selects them in the plots linked to it', async ({ page }) => {
    // The zones in one gray, so the picked ones show in autk-map's highlight color, #5dade2.
    const zonesWith = (options: Partial<MapLayerSpec>, rest: Partial<UrbanSpec> = {}): UrbanSpec => ({
        data: [area, zones, blocks],
        map: { id: 'm', layerRefs: [{ dataRef: 'zones', title: 'Zones', color: '#d9d9d9', isPick: true, ...options }, { dataRef: 'blocks' }] },
        ...rest,
    });
    const litZones = async () => {
        const drawn = await page.evaluate(() => window.drawnRows('map0', 'Zones'));
        return ((await layerById(page)).Zones.highlightedIds ?? []).map((position) => drawn[position]?.id).sort();
    };

    // Without pickedComps nothing is picked.
    await runSpec(page, zonesWith({}));
    expect((await layerById(page)).Zones).toMatchObject({ isPick: true, highlightedIds: [] });
    expect(await pixelsIn(page, '#5dade2', 'no zone picked')).toBe(0);

    // Two zones, by their positions among those the layer draws: the layer picks them as it is drawn.
    await runSpec(page, zonesWith({ pickedComps: [1, 3] }));
    expect((await layerById(page)).Zones).toMatchObject({ isPick: true, highlightedIds: [1, 3] });
    expect(await pixelsIn(page, '#5dade2', 'two zones picked')).toBeGreaterThan(400);

    // A plot linked to the layer selects the same zones, though it draws its rows in their own order.
    await runSpec(page, zonesWith({ pickedComps: [2] }, {
        plot: plotOf({ id: 'p', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'] }),
        links: [{ source: 'p', target: 'm', layer: 'Zones' }],
    }));
    const [zone] = await litZones();
    expect((await plotMarks(page)).filter(({ fill }) => fill === highlightBlue).map(({ datum }) => datum?.id)).toEqual([zone]);

    // Refused: a layer that does not pick, positions that are not features the layer draws, a raster, and a layer that
    // another of its map takes picking from, by isPick, a link or a plot's mapRef.
    await expect(runSpec(page, zonesWith({ isPick: undefined, pickedComps: [1] })))
        .rejects.toThrow('Layer "Zones": pickedComps draws features as picked, and only the layer that picks takes picks: set isPick: true.');
    await expect(runSpec(page, zonesWith({ pickedComps: [1.5] })))
        .rejects.toThrow('Layer "Zones": pickedComps must list the positions of features the layer draws, whole numbers from 0, not [1.5].');
    await expect(runSpec(page, zonesWith({ pickedComps: [4] })))
        .rejects.toThrow('Layer "Zones": pickedComps names position 4, past the 4 features the layer draws.');
    await expect(runSpec(page, heatmapWith({ title: 'Heat', isPick: true, pickedComps: [0] })))
        .rejects.toThrow('Layer "Heat": pickedComps names features, and a raster layer has none.');
    await expect(runSpec(page, {
        data: [area, zones, blocks],
        map: { layerRefs: [{ dataRef: 'zones', title: 'Zones', isPick: true, pickedComps: [1] }, { dataRef: 'blocks', isPick: true }] },
    })).rejects.toThrow('Layer "Zones": pickedComps draws features as picked on the layer that picks, but layer "blocks", after it, picks too: autk-map lets one layer of a map pick, the last.');
    await expect(runSpec(page, zonesWith({ pickedComps: [1] }, {
        plot: plotOf({ id: 'p', dataRef: 'blocks', mark: 'scatter', axis: ['id', 'v'] }),
        links: [{ source: 'p', target: 'm' }],
    }))).rejects.toThrow(`Layer "Zones": pickedComps draws features as picked on the layer that picks, but a link or a plot's mapRef made layer "blocks" of its map pick: autk-map lets one layer of a map pick.`);
    await expect(runSpec(page, zonesWith({ pickedComps: [1] }, {
        plot: plotOf({ id: 'p', dataRef: 'zones', mark: 'scatter', axis: ['id', 'v'], selection: [0] }),
        links: [{ source: 'p', target: 'm', layer: 'Zones' }],
    }))).rejects.toThrow('Layer "Zones": pickedComps and the selection of plot "p", which is linked to it, both set what the two show: set one of them.');
});

test('draws the marks of every plot of the page in one markColor, and the selected ones in one highlightColor', async ({ page }) => {
    const green = 'rgb(44, 160, 44)'; // #2ca02c
    const red = 'rgb(214, 39, 40)'; // #d62728
    const fills = async (target: string) => (await plotMarks(page, target)).map(({ datum, fill }) => [datum?.id, fill]).sort();
    const zonesPlot = (fields: Record<string, unknown>) => plotOf({ dataRef: 'zones', axis: ['id', 'v'], ...fields });
    const plotStyle = () => page.evaluate(() => window.plotStyle());

    // A bar chart that sets both colors, and a scatter plot of the spec that sets neither and takes them too: each draws
    // its marks in the mark color, and its selected one in the highlight color.
    await runSpec(page, {
        data: [area, zones],
        plot: [
            zonesPlot({ id: 'a', mark: 'bar', markColor: '#2ca02c', highlightColor: '#d62728', selection: [1] }),
            zonesPlot({ id: 'b', mark: 'scatter', selection: [2] }),
        ],
    }, 'each');
    expect(await fills('plot0')).toEqual([[0, green], [1, red], [2, green], [3, green]]);
    expect(await fills('plot1')).toEqual([[0, green], [1, green], [2, red], [3, green]]);

    // A table draws its selected rows on the highlight color.
    await runSpec(page, { data: [trees], plot: plotOf({ id: 't', dataRef: 'trees', mark: 'table', axis: ['id', 'kind'], highlightColor: '#d62728', selection: [0] }) });
    const rows = await page.evaluate(() => Array.from(document.querySelectorAll('#plot tr.autkMark'),
        (row) => [row.querySelector('td')?.textContent, getComputedStyle(row).backgroundColor]));
    expect(rows).toEqual([['a', red], ['b', 'rgba(0, 0, 0, 0)'], ['c', 'rgba(0, 0, 0, 0)'], ['d', 'rgba(0, 0, 0, 0)']]);

    // Two plots of one spec that set different mark colors are refused before anything is drawn.
    await expect(runSpec(page, {
        data: [area, zones],
        plot: [zonesPlot({ id: 'a', mark: 'bar', markColor: '#2ca02c' }), zonesPlot({ id: 'b', mark: 'bar', markColor: '#1f77b4' })],
    }, 'each')).rejects.toThrow('Plots "a" and "b" set different markColor values, "#2ca02c" and "#1f77b4": autk-plot draws every plot of a page in one mark color.');

    // The colors are the page's, and each run draws in its own spec's: a second grammar's run whose spec sets neither
    // draws in autk-plot's own colors, though the first grammar's still sets a mark color...
    await runSpec(page, { data: [area, zones], plot: zonesPlot({ id: 'a', mark: 'bar', markColor: '#2ca02c' }) });
    expect(await fills('plot')).toEqual([[0, green], [1, green], [2, green], [3, green]]);
    await page.evaluate((spec) => window.runBeside(spec), { data: [area, zones], plot: zonesPlot({ id: 'c', mark: 'bar', selection: [3] }) });
    expect(await fills('beside')).toEqual([[0, markGray], [1, markGray], [2, markGray], [3, highlightBlue]]);
    expect(await plotStyle()).toEqual({ markColor: '#bfbfbf', highlightColor: '#5dade2' });
    // ...which the first grammar's plot takes as it shows its next selection, since autk-plot keeps one of each for the
    // page. A later run that sets a mark color sets it for the page again.
    await page.evaluate(() => window.grammar.setPlotSelection('a', [1]));
    expect(await fills('plot')).toEqual([[0, markGray], [1, highlightBlue], [2, markGray], [3, markGray]]);
    await page.evaluate((spec) => window.runBeside(spec), { data: [area, zones], plot: zonesPlot({ id: 'c', mark: 'bar', markColor: '#1f77b4' }) });
    expect(await plotStyle()).toEqual({ markColor: '#1f77b4', highlightColor: '#5dade2' });
    expect(await fills('beside')).toEqual([[0, 'rgb(31, 119, 180)'], [1, 'rgb(31, 119, 180)'], [2, 'rgb(31, 119, 180)'], [3, 'rgb(31, 119, 180)']]);
    // A run that draws no plot, such as a page's data-only spec, leaves the page's colors as they are.
    await page.evaluate((spec) => window.runBeside(spec), { data: [area, zones] });
    expect(await plotStyle()).toEqual({ markColor: '#1f77b4', highlightColor: '#5dade2' });
});

test("sets the page's plot colors as a run's plots draw: a run that fails first leaves them, and one that loads its data while another draws keeps its own", async ({ page }) => {
    const green = 'rgb(44, 160, 44)'; // #2ca02c
    const zonesPlot = (fields: Record<string, unknown>) => plotOf({ dataRef: 'zones', axis: ['id', 'v'], ...fields });
    const fills = async (target: string) => (await plotMarks(page, target)).map(({ fill }) => fill);

    // A run that fails as it loads its data draws no plot, and leaves the page's colors as they were. It set them as it
    // started.
    await expect(runSpec(page, {
        data: [area, zones, { type: 'drop', dataRef: 'nothing' }],
        plot: zonesPlot({ id: 'a', mark: 'bar', markColor: '#2ca02c' }),
    })).rejects.toThrow('Drop of "nothing"');
    expect.soft(await page.evaluate(() => window.plotStyle()), 'the colors after a run that failed').toEqual({ markColor: '#bfbfbf', highlightColor: '#5dade2' });

    // A run that sets a mark color loads its zones, held back here, while a second grammar's run, which sets none, draws
    // its bars. The first run's bars are drawn in its own green: they were drawn in the gray the second run gave the page
    // as it started.
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/held/zones.geojson', async (route) => {
        await held;
        await route.fulfill({ json: (zones as unknown as { geojsonObject: unknown }).geojsonObject });
    });
    const heldZones = { type: 'geojson', outputTableName: 'zones', geojsonFileUrl: '/held/zones.geojson' } as DataSourceSpec;
    type Pending = { firstRun?: Promise<string | null> };
    await page.evaluate((spec) => {
        (window as unknown as Pending).firstRun = window.runSpec(spec).then(() => null, (error: Error) => error.message);
    }, { data: [area, heldZones], plot: zonesPlot({ id: 'a', mark: 'bar', markColor: '#2ca02c' }) } as UrbanSpec);
    try {
        await page.evaluate((spec) => window.runBeside(spec), { data: [area, zones], plot: zonesPlot({ id: 'c', mark: 'bar' }) } as UrbanSpec);
        expect(await fills('beside')).toEqual([markGray, markGray, markGray, markGray]);
    } finally {
        release();
    }
    expect(await page.evaluate(() => (window as unknown as Pending).firstRun)).toBeNull();
    expect.soft(await fills('plot'), "the bars of the run that loaded its data while the other drew").toEqual([green, green, green, green]);
});

test('colors the ten noisiest neighborhoods of plot-colors alike on its map and its chart, and selects the noisiest', async ({ page }) => {
    const spec = await exampleSpec(page, 'plot-colors');
    expect(spec.plot).toMatchObject({ colorMapInterpolator: 'interpolateReds', colorMapRange: [0, 80], selection: [0], highlightColor: '#1f77b4' });
    const { tables, plotSvgs } = await run(page, 'plot-colors');
    expect(tables.noisiest.features).toBe(10);
    expect(plotSvgs).toBe(1);
    await expectDrawn(page, 'map0');

    // The layer colors the counts over the range the chart colors them over.
    expect((await layerById(page))['Noise complaints']).toMatchObject({ isColorMap: true, interpolator: 'interpolateReds', domain: [0, 80] });
    const bars = await plotMarks(page);
    expect(bars).toHaveLength(10);
    const counts = bars.map(({ datum }) => Number(datum?.complaints));
    expect(counts.every((count) => count > 0)).toBe(true);
    // The first row, the noisiest neighborhood, is selected, in the chart's highlight color; each other bar is in the
    // color of its count over [0, 80].
    const [first, ...others] = bars;
    expect(Number(first.datum?.complaints)).toBe(Math.max(...counts));
    expect(first.fill).toBe('rgb(31, 119, 180)');
    for (const { datum, fill } of others)
        expect(fill, String(datum?.name)).toBe(await schemeFill(page, Number(datum?.complaints), 'interpolateReds', [0, 80]));
    // The link lights the same neighborhood on the map, and the chart titles its axes.
    const drawn = await page.evaluate(() => window.drawnRows('map0', 'Noise complaints'));
    const lit = (await layerById(page))['Noise complaints'].highlightedIds ?? [];
    expect(lit.map((position) => drawn[position]?.name)).toEqual([first.datum?.name]);
    expect(await page.evaluate(() => window.plotAxisTitles())).toEqual(['Neighborhood', 'Noise complaints']);
});

test("reads each building part's outline in a pass's fromFeature table, as a GeoJSON source in its workspace's CRS gave it", async ({ page }) => {
    // Three building parts, each 20 m wide, and four spots south of them, written in World Mercator meters, the
    // workspace's CRS, as a host that hands its own tables writes them. The pass reads them as the source gave them,
    // each part with its own outline, not as autk-db keeps them in its building model: read so before, they packed
    // three empty boxes, and every spot read a width of 0.
    const [x0, y0] = [-8235000, 4946000];
    const square = (x: number, y: number, size: number) =>
        ({ type: 'Polygon', coordinates: [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]] });
    const inMeters = (outputTableName: string, features: Array<{ properties: Record<string, unknown>; geometry: unknown }>, layerType?: string) => ({
        type: 'geojson', outputTableName, coordinateFormat: 'EPSG:3395', ...(layerType && { layerType }),
        geojsonObject: { type: 'FeatureCollection', features: features.map((feature) => ({ type: 'Feature', ...feature })) },
    });
    await runSpec(page, {
        data: [
            // autk-db cuts each table to the first polygon table it loads: a square kilometer around the others.
            inMeters('ground', [{ properties: {}, geometry: square(x0 - 500, y0 - 500, 1000) }]),
            inMeters('parts', [0, 1, 2].map((i) => ({ properties: { height: 10 + i }, geometry: square(x0 + i * 50, y0, 20) })), 'buildings'),
            inMeters('spots', [0, 1, 2, 3].map((i) => ({ properties: { w: 1 }, geometry: { type: 'Point', coordinates: [x0 + i * 40, y0 - 100] } }))),
        ],
        compute: [{
            dataRef: 'spots',
            attributes: { w: 'w' },
            uniformMatrices: { o: { fromFeature: { layer: 'parts', path: 'geometry.coordinates.0', iterate: 'batched' }, cols: 2 } },
            outputColumnName: 'width',
            // o packs [xmin,ymin, xmax,ymin, xmax,ymax, xmin,ymax] per part: sum the parts' widths.
            wgslFunction: [
                'var total = 0.0;',
                'for (var i = 0u; i < u32(num_features); i++) { total += o[i * 8u + 2u] - o[i * 8u]; }',
                'return total * w;',
            ],
        }],
    } as unknown as UrbanSpec);
    // Every spot reads the three parts' outlines in meters: 3 x 20 m.
    const widths = await page.evaluate(() => Promise.all([0, 1, 2, 3].map((i) => window.valueAt('spots', i, 'compute.width'))));
    expect(widths).toHaveLength(4);
    for (const width of widths) expect(width as number).toBeCloseTo(60, 3);
});

test("reads in a pass's fromFeature table only the parts autk-db kept, in the order grammar.data gives them", async ({ page }) => {
    // The test above's three parts, after a fourth 20 m part 2 km east of the ground, outside the workspace's box:
    // autk-db drops it, and the map and grammar.data hold three parts. A pass read the source as it was given, the
    // dropped part too: every spot added up four widths, 80 m, and the part at index 1 was the source's second, not the
    // second part grammar.data gives.
    const [x0, y0] = [-8235000, 4946000];
    const square = (x: number, y: number, size: number) =>
        ({ type: 'Polygon', coordinates: [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]] });
    const inMeters = (outputTableName: string, features: Array<{ properties: Record<string, unknown>; geometry: unknown }>, layerType?: string) => ({
        type: 'geojson', outputTableName, coordinateFormat: 'EPSG:3395', ...(layerType && { layerType }),
        geojsonObject: { type: 'FeatureCollection', features: features.map((feature) => ({ type: 'Feature', ...feature })) },
    });
    await runSpec(page, {
        data: [
            inMeters('ground', [{ properties: {}, geometry: square(x0 - 500, y0 - 500, 1000) }]),
            inMeters('parts', [
                { properties: { height: 99 }, geometry: square(x0 + 2000, y0, 20) },
                ...[0, 1, 2].map((i) => ({ properties: { height: 10 + i }, geometry: square(x0 + i * 50, y0, 20) })),
            ], 'buildings'),
            inMeters('spots', [0, 1, 2, 3].map((i) => ({ properties: { w: 1 }, geometry: { type: 'Point', coordinates: [x0 + i * 40, y0 - 100] } }))),
        ],
        compute: [
            {
                dataRef: 'spots',
                attributes: { w: 'w' },
                uniformMatrices: { o: { fromFeature: { layer: 'parts', path: 'geometry.coordinates.0', iterate: 'batched' }, cols: 2 } },
                outputColumnName: 'width',
                // o packs [xmin,ymin, xmax,ymin, xmax,ymax, xmin,ymax] per part: sum the parts' widths.
                wgslFunction: [
                    'var total = 0.0;',
                    'for (var i = 0u; i < u32(num_features); i++) { total += o[i * 8u + 2u] - o[i * 8u]; }',
                    'return total * w;',
                ],
            },
            // The height of the part at index 1, in a table of its own.
            {
                dataRef: 'spots',
                attributes: { w: 'w' },
                uniforms: { h: { fromFeature: { layer: 'parts', path: 'properties.height', index: 1 } } },
                outputColumnName: 'second',
                outputTableName: 'second_part',
                wgslFunction: 'return h * w;',
            },
        ],
    } as unknown as UrbanSpec);
    // autk-db kept the three parts inside the box, which grammar.data gives.
    expect(await page.evaluate(async () => (await window.grammar.data.parts).features.length)).toBe(3);
    const heights = await page.evaluate(() => Promise.all([0, 1, 2].map((i) => window.valueAt('parts', i, 'height'))));
    expect([...heights as number[]].sort((a, b) => a - b)).toEqual([10, 11, 12]);
    // Every spot reads the outlines of those three parts, 3 x 20 m, and the part at index 1 is grammar.data's.
    const read = await page.evaluate(() => Promise.all([0, 1, 2, 3].map(async (i) =>
        [await window.valueAt('spots', i, 'compute.width'), await window.valueAt('second_part', i, 'compute.second')])));
    expect(read).toHaveLength(4);
    for (const [width, second] of read) {
        expect.soft(width as number, 'the widths of the parts autk-db kept').toBeCloseTo(60, 3);
        expect.soft(second, "the height of grammar.data's part at index 1").toBe(heights[1]);
    }
});

// A noon shadow pass over roads: each building, packed as the box of its outline, casts its shadow north as far as it
// is tall, and a road whose first point lies in a shadow is shaded. Every coordinate is measured from the road's first
// point, since an f32 holds World Mercator's coordinates, near 1e7 m, only to about a meter.
const NOON_SHADOWS: ComputeSpec = {
    dataRef: 'roads',
    // autk-compute binds a feature's geometry as a node, its points in seg_points from the node's pointStart.
    attributes: { seg: 'geometry' },
    uniforms: { h: { fromFeature: { layer: 'parts', path: 'properties.height', iterate: 'batched', required: true } } },
    uniformMatrices: { o: { fromFeature: { layer: 'parts', path: 'geometry.coordinates.0', iterate: 'batched' }, cols: 2 } },
    outputColumnName: 'shaded',
    wgslFunction: [
        'let first = seg_points[seg.pointStart]; let ox = first.x; let oy = first.y;',
        'var shaded = 0.0;',
        'for (var i = 0u; i < u32(num_features); i++) {',
        '    let x0 = o[i * 8u] - ox; let y0 = o[i * 8u + 1u] - oy;',
        '    let x1 = o[i * 8u + 4u] - ox; let y1 = o[i * 8u + 5u] - oy;',
        '    if (x0 <= 0.0 && 0.0 <= x1 && y0 <= 0.0 && 0.0 <= y1 + h[i]) { shaded = 1.0; }',
        '}',
        'return shaded;',
    ],
} as unknown as ComputeSpec;

/**
 * A scene of the shadow pass, laid out in meters east and north of a corner: the ground first, since autk-db cuts each
 * table to the first polygon table it loads, then building parts 60 m tall and named roads. Written in World Mercator
 * meters, the workspace's CRS, a pass reads the parts as the source gave them; written in degrees, as autk-db keeps
 * them, one GeometryCollection per building with each part's tags in `properties.parts`.
 */
function shadowScene(crs: 'meters' | 'degrees', parts: Array<{ polygons: number[][]; height?: number }>,
    roads: Array<{ name: string; lines: number[][][] }>): DataSourceSpec[] {
    const [x0, y0, lon0, lat0] = [-8235000, 4946000, -71.1, 42.35];
    const at = ([dx, dy]: number[]) => (crs === 'meters'
        ? [x0 + dx, y0 + dy]
        : [lon0 + dx / (111320 * Math.cos((lat0 * Math.PI) / 180)), lat0 + dy / 110574]);
    // A rectangle `width` by `depth` meters with its south-west corner at (x, y), as a polygon's rings.
    const rectangle = (x: number, y: number, width: number, depth: number) =>
        [[[x, y], [x + width, y], [x + width, y + depth], [x, y + depth], [x, y]].map(at)];
    // A square of `side` meters at (x, 0).
    const square = ([x, side]: number[]) => rectangle(x, 0, side, side);
    const table = (outputTableName: string, features: Array<{ properties: Record<string, unknown>; geometry: unknown }>, layerType?: string) => ({
        type: 'geojson', outputTableName, ...(crs === 'meters' && { coordinateFormat: 'EPSG:3395' }), ...(layerType && { layerType }),
        geojsonObject: { type: 'FeatureCollection', features: features.map((feature) => ({ type: 'Feature', ...feature })) },
    });
    return [
        table('ground', [{ properties: {}, geometry: { type: 'Polygon', coordinates: rectangle(-500, -500, 2000, 1000) } }]),
        table('parts', parts.map(({ polygons, height = 60 }) => ({
            properties: { height },
            geometry: polygons.length === 1
                ? { type: 'Polygon', coordinates: square(polygons[0]) }
                : { type: 'MultiPolygon', coordinates: polygons.map(square) },
        })), 'buildings'),
        table('roads', roads.map(({ name, lines }) => ({
            properties: { name },
            geometry: lines.length === 1
                ? { type: 'LineString', coordinates: lines[0].map(at) }
                : { type: 'MultiLineString', coordinates: lines.map((line) => line.map(at)) },
        })), 'roads'),
    ] as unknown as DataSourceSpec[];
}

/** Each road's `compute.shaded`, by its name. */
async function shadedRoads(page: Page): Promise<Record<string, unknown>> {
    return page.evaluate(async () => {
        const roads = await window.grammar.data.roads;
        return Object.fromEntries(roads.features.map((feature) => [String(feature.properties?.name), (feature.properties?.compute as Record<string, unknown> | undefined)?.shaded]));
    });
}

for (const crs of ['meters', 'degrees'] as const) {
    test(`a building part of two polygons shades the road by each of them, as a part of one polygon does (written in ${crs})`, async ({ page }) => {
        // A part OpenStreetMap maps as one element of two polygons, 40 m squares 400 m apart, a tower of the same
        // square 400 m further east, a road 10 m north of each square, and a road in the open. Its MultiPolygon's
        // geometry.coordinates.0 is its first polygon, not a ring: the pass packed it as a box of zeros, and neither
        // road by it was shaded. Read as autk-db keeps it, every part packed one.
        await runSpec(page, {
            data: shadowScene(crs, [{ polygons: [[0, 40], [400, 40]] }, { polygons: [[800, 40]] }], [
                { name: 'by the first polygon', lines: [[[20, 50], [40, 50]]] },
                { name: 'by the second polygon', lines: [[[420, 50], [440, 50]]] },
                { name: 'by the tower', lines: [[[820, 50], [840, 50]]] },
                { name: 'in the open', lines: [[[1220, 50], [1240, 50]]] },
            ]),
            compute: [NOON_SHADOWS],
        } as unknown as UrbanSpec);
        expect(await shadedRoads(page)).toEqual({
            'by the first polygon': 1, 'by the second polygon': 1, 'by the tower': 1, 'in the open': 0,
        });
    });
}

test('a road of two lines is shaded by the building beside its first line, and keeps both lines', async ({ page }) => {
    // autk-compute 4.1.1 packed a matrix attribute row by row from geometry.coordinates, and a MultiLineString's rows
    // are lines, not points: it packed the road as zeros, a road at World Mercator's origin, which nothing shades.
    await runSpec(page, {
        data: shadowScene('meters', [{ polygons: [[0, 40]] }], [
            { name: 'two lines', lines: [[[20, 50], [40, 50]], [[300, 50], [320, 50]]] },
            { name: 'one line', lines: [[[10, 55], [30, 55]]] },
            { name: 'in the open', lines: [[[1220, 50], [1240, 50]]] },
        ]),
        compute: [NOON_SHADOWS],
    } as unknown as UrbanSpec);
    expect(await shadedRoads(page)).toEqual({ 'two lines': 1, 'one line': 1, 'in the open': 0 });
    // The pass's result keeps the road's two lines as autk-db keeps them, which a map draws.
    const geometries = await page.evaluate(async () => {
        const named = (collection: { features: Array<{ properties: Record<string, unknown> | null; geometry: unknown }> }) =>
            collection.features.find((feature) => feature.properties?.name === 'two lines')?.geometry;
        return { result: named(await window.grammar.data.roads), kept: named(await window.dbLayer('roads')) };
    });
    expect((geometries.result as { type: string }).type).toBe('MultiLineString');
    expect(geometries.result).toEqual(geometries.kept);
});

test('refuses a compute attribute that reads geometry.coordinates, with an error that names the geometry binding', async ({ page }) => {
    // autk-compute binds a feature's geometry by 'geometry', each line and ring with its own points, and refuses the
    // coordinates as a property path.
    await expect(runSpec(page, {
        data: shadowScene('meters', [{ polygons: [[0, 40]] }], [{ name: 'one line', lines: [[[10, 55], [30, 55]]] }]),
        compute: [{ ...NOON_SHADOWS, attributes: { seg: 'geometry.coordinates' } }],
    } as unknown as UrbanSpec)).rejects.toThrow('map "seg" to "geometry" to access GeoJSON coordinates and topology.');
});

test('draws the Financial District of map-style in the colors of its night style, without the floating menu and legend', async ({ page }) => {
    const { tables } = await run(page, 'map-style');
    expect(tables.fidi_buildings.features).toBeGreaterThan(50);
    expect((await mapLayers(page)).map((layer) => layer.type)).toEqual(expect.arrayContaining(['surface', 'roads', 'buildings']));
    expect(await page.evaluate(() => window.mapUi('map0'))).toEqual({ menu: false, legend: false, credit: true });
    // The ground and the roads in the style's colors, which no preset of autk-map has.
    expect(await pixelsIn(page, '#13263a', 'surface at night')).toBeGreaterThan(5000);
    expect(await pixelsIn(page, '#4a6584', 'roads at night')).toBeGreaterThan(100);
    await expectDrawn(page, 'map0');
});

test('raises Manhattan in map-terrain to the heights of its elevation model, under its neighborhoods and elevation colors', async ({ page }) => {
    await run(page, 'map-terrain');
    const terrain = await page.evaluate(() => window.terrain('map0'));
    expect(terrain).toMatchObject({ band: 'band_1' });
    expect(terrain!.minHeight).toBeCloseTo(terrain!.bandMin, 3);
    expect(terrain!.maxHeight).toBeCloseTo(terrain!.bandMax, 3);
    // The model's 30 m cells: the island rises to about 80 m in Inwood.
    expect(terrain!.width * terrain!.height).toBeGreaterThan(400_000);
    expect(terrain!.maxHeight).toBeGreaterThan(60);
    expect((await mapLayers(page)).map((layer) => [layer.id, layer.type])).toEqual([['Neighborhoods', 'polygons'], ['Elevation (m)', 'raster']]);
    await expectDrawn(page, 'map0');
});
