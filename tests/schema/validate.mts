// Validates every gallery spec against the generated JSON Schema, and checks that
// the schema refuses documents the runtime cannot draw. Run after `make build`:
//   npm run test:schema
import { Ajv } from 'ajv';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const schema = JSON.parse(readFileSync(join(root, 'adapters/autk/build/autk-grammar-schema.json'), 'utf8'));
// What Ajv says as it compiles the schema, which a host that does so by the README's recipe reads in its console.
const said: string[] = [];
const hear = (message: unknown) => said.push(String(message));
const validate = new Ajv({ allErrors: true, allowUnionTypes: true, logger: { log: hear, warn: hear, error: hear } }).compile(schema);

let failures = 0;
if (said.length > 0) {
    failures++;
    console.error(`FAIL the schema compiles without a word: Ajv said ${said.length}, the first of them ${said[0]}`);
}
function expect(name: string, doc: unknown, valid: boolean) {
    const ok = validate(doc);
    if (ok !== valid) {
        failures++;
        console.error(`FAIL ${name}: expected ${valid ? 'valid' : 'invalid'}`);
        if (!ok) console.error(JSON.stringify(validate.errors?.slice(0, 5), null, 2));
    }
}

const examplesDir = join(root, 'gallery/src/examples');
const modules = readdirSync(examplesDir).filter(f => f.endsWith('.ts'));
let checked = 0;
for (const file of modules) {
    const mod = await import(pathToFileURL(join(examplesDir, file)).href);
    if (!('spec' in mod)) continue;
    expect(`gallery/${file}`, JSON.parse(JSON.stringify(mod.spec)), true);
    checked++;
}

const osm = { type: 'osm', outputTableName: 't', queryArea: { geocodeArea: 'Boston', areas: ['Back Bay'] } };
const csv = { type: 'csv', outputTableName: 'c', csvFileUrl: 'rows.csv' };
const point = { type: 'Point', coordinates: [0, 0] };
const plot = { dataRef: 't', axis: ['a', 'b'] };
const layers = { layerRefs: [{ dataRef: 't' }] };
const compute = { dataRef: 't', attributes: { h: 'height' }, outputColumnName: 'out', wgslFunction: 'return h;' };

// Forms the runtime accepts.
expect('extra keys stay open', { data: [osm], map: layers, initialView: { zoom: 3 } }, true);
expect('$schema declaration', { $schema: schema.$id, map: layers }, true);
expect('wgslFunction as lines', { compute: [{ ...compute, wgslFunction: ['let x = h;', 'return x;'] }] }, true);
expect('fromFeature uniform', {
    compute: [{ ...compute, uniforms: { sunAz: { fromFeature: { layer: 'sun', path: 'properties.az', iterate: 'batched', required: true }, default: 0 } } }],
}, true);
expect('fromFeature matrix', {
    compute: [{ ...compute, uniformMatrices: { outline: { fromFeature: { layer: 'b', path: 'geometry.coordinates.0', iterate: 'all' }, cols: 2 } } }],
}, true);
expect('outputColumns instead of outputColumnName', { compute: [{ ...compute, outputColumnName: undefined, outputColumns: ['a', 'b'] }] }, true);
expect('osm layers without dropOsmTable', { data: [{ ...osm, autoLoadLayers: { layers: ['roads'] } }] }, true);
expect('csv geometryColumns true', { data: [{ ...csv, geometryColumns: true }] }, true);
expect('csv geometryColumns wkt', { data: [{ ...csv, geometryColumns: { wktColumnName: 'geom' } }] }, true);
expect('json inline with lat/long', { data: [{ type: 'json', outputTableName: 'j', jsonObject: [{}], geometryColumns: { latColumnName: 'y', longColumnName: 'x' } }] }, true);
expect('geojson with null geometry and no properties', {
    data: [{ type: 'geojson', outputTableName: 'g', geojsonObject: { type: 'FeatureCollection', features: [
        { type: 'Feature', geometry: point, properties: {} },
        { type: 'Feature', geometry: null, properties: null },
        { type: 'Feature', geometry: point },
    ] } }],
}, true);
expect('geojson with url and object', { data: [{ type: 'geojson', outputTableName: 'g', geojsonFileUrl: 'g.json', geojsonObject: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: point }] } }] }, true);
expect('color scheme autk-core added', { map: { layerRefs: [{ dataRef: 't', colorMapInterpolator: 'interpolateYlGnBu' }] } }, true);
expect('bar without transform', { plot: { ...plot, mark: 'bar' } }, true);
expect('bar with binning-1d', { plot: { ...plot, mark: 'bar', transform: { preset: 'binning-1d' } } }, true);
expect('linechart with reduce-series', { plot: { ...plot, mark: 'linechart', transform: { preset: 'reduce-series', options: { reducer: 'sum' } } } }, true);
expect('line with binning-events', { plot: { ...plot, mark: 'line', transform: { preset: 'binning-events' } } }, true);
expect('table with sort', { plot: { ...plot, mark: 'table', transform: { preset: 'sort' } } }, true);
expect('heatmatrix with binning-2d', { plot: { ...plot, mark: 'heatmatrix', transform: { preset: 'binning-2d' } } }, true);
expect('parallel coordinates with any preset', { plot: { ...plot, mark: 'parallel-coordinates', transform: { preset: 'binning-1d' } } }, true);
expect('fit flat map', { map: { ...layers, camera: { fitBounds: true } } }, true);
expect('map camera', { map: { ...layers, camera: { zoom: 14, pitch: 60, bearing: 90 } } }, true);
expect('map camera with one field', { map: { ...layers, camera: { pitch: 45 } } }, true);
expect('layout grid', { map: layers, layout: { type: 'grid', columns: 3, gap: 8 } }, true);
expect('layout without fields', { map: layers, layout: {} }, true);
expect('ids and a link', { map: { ...layers, id: 'm' }, plot: { ...plot, mark: 'scatter', id: 'p' }, links: [{ source: 'p', target: 'm' }] }, true);
expect('link naming a layer', { map: { ...layers, id: 'm' }, plot: { ...plot, mark: 'scatter', id: 'p' }, links: [{ source: 'p', target: 'm', layer: 'Roads' }] }, true);
expect('filter link', { map: layers, links: [{ source: 'a', target: 'b', action: 'filter' }] }, true);
expect('unknown link action', { map: layers, links: [{ source: 'a', target: 'b', action: 'hide' }] }, false);
expect('no links', { map: layers, links: [] }, true);
expect('layer selectFields', { map: { layerRefs: [{ dataRef: 't', isPick: true, selectFields: ['id'] }] } }, true);
expect('brush and hover', { plot: { ...plot, mark: 'scatter', events: ['brush', 'hover'] } }, true);
expect('unknown plot event', { plot: { ...plot, mark: 'scatter', events: ['mouseover'] } }, false);
expect('scatter selectFields', { plot: { ...plot, mark: 'scatter', events: ['click'], selectFields: ['city', 'id'] } }, true);
expect('bar selectFields', { plot: { ...plot, mark: 'bar', events: ['brushX'], selectFields: ['id'] } }, true);
expect('layer title, color, outline and width', { map: { layerRefs: [{ dataRef: 't', title: 'Trees', color: '#1f77b4', stroke: '#D62728', width: 2.5 }] } }, true);
expect('layer without an outline', { map: { layerRefs: [{ dataRef: 't', stroke: false }] } }, true);
expect('points layer pointSize in meters', { map: { layerRefs: [{ dataRef: 't', pointSize: 2 }] } }, true);
expect('points layer pointSize below a meter', { map: { layerRefs: [{ dataRef: 't', pointSize: 0.5 }] } }, true);
expect('raster scale centered and reversed', { map: { layerRefs: [{ dataRef: 'r', colorMapInterpolator: 'interpolateRdBu', colorMapCenter: -1.5, colorMapReverse: true }] } }, true);
expect('raster transfer function', { map: { layerRefs: [{ dataRef: 'r', transferFunction: { mode: 'linear', opacityMin: 0, opacityMax: 1, gamma: 2, zeroCenter: 5 } }] } }, true);
expect('RGB raster', { map: { layerRefs: [{ dataRef: 'r', rgbBands: ['r', 'g', 'b'] }] } }, true);
expect('missing blue band', { map: { layerRefs: [{ dataRef: 'r', rgbBands: ['r', 'g'] }] } }, false);
expect('raster cells opaque', { map: { layerRefs: [{ dataRef: 'r', transferFunction: { opacityMin: 1, opacityMax: 1 } }] } }, true);
expect('layer color range', { map: { layerRefs: [{ dataRef: 't', getFnv: 'v', colorMapRange: [0, 11] }] } }, true);
expect('raster color range centered and reversed', {
    map: { layerRefs: [{ dataRef: 'r', colorMapInterpolator: 'interpolateRdBu', colorMapRange: [-2.5, 4], colorMapCenter: 0, colorMapReverse: true }] },
}, true);
const box = [-87.66415, 41.858, -87.61232, 41.89966];
const osmIn = (queryArea: unknown) => ({ data: [{ ...osm, queryArea }] });
expect('osm with a bbox', osmIn({ bbox: box }), true);
expect('osm with a bbox and a pbf', { data: [{ ...osm, pbfFileUrl: 'downtown.osm.pbf', queryArea: { bbox: box } }] }, true);
// OSM tag sets, as autk-db's checkTagSets takes them: at most 8 sets, each a name, a geometry type and 1 to 64 tags.
// A field given as undefined is left out.
const tagSet = (fields: Record<string, unknown>) => Object.fromEntries(Object.entries({
    name: 'cafes', type: 'points', tags: [{ key: 'amenity', value: 'cafe' }], ...fields,
}).filter(([, value]) => value !== undefined));
const withTagSets = (tagSets: unknown, fields: Record<string, unknown> = {}) => ({ data: [{ ...osm, tagSets, ...fields }] });
expect('osm tag sets of each geometry type, without autoLoadLayers', withTagSets([
    tagSet({}),
    tagSet({ name: 'paths_2', type: 'polylines', tags: [{ key: 'highway' }] }),
    tagSet({ name: 'parks', type: 'polygons', tags: [{ key: 'leisure', value: 'park' }, { key: 'addr:street' }] }),
]), true);
expect('osm tag sets with layers', withTagSets([tagSet({})], { autoLoadLayers: { layers: ['roads'] } }), true);
expect('osm tag sets with a pbf', withTagSets([tagSet({})], { pbfFileUrl: 'downtown.osm.pbf' }), true);
expect('osm with a pbf and no tag sets', withTagSets([], { pbfFileUrl: 'downtown.osm.pbf' }), true);
expect('osm with forceRefresh', { data: [{ ...osm, forceRefresh: true }] }, true);
expect('osm with forceRefresh as a string', { data: [{ ...osm, forceRefresh: 'yes' }] }, false);
expect('osm layers with the CRS of their coordinates', { data: [{ ...osm, autoLoadLayers: { layers: ['roads'], coordinateFormat: 'EPSG:4269' } }] }, true);
expect('osm layers with a CRS as a number', { data: [{ ...osm, autoLoadLayers: { layers: ['roads'], coordinateFormat: 4269 } }] }, false);
expect('a layer and a plot of osm elements', { map: { layerRefs: [{ dataRef: 't', osmElements: true }] }, plot: { ...plot, mark: 'table', osmElements: true } }, true);
expect('a layer with osmElements as a string', { map: { layerRefs: [{ dataRef: 't', osmElements: 'yes' }] } }, false);
expect('a plot with osmElements as a string', { plot: { ...plot, mark: 'scatter', osmElements: 'yes' } }, false);

// Documents the runtime cannot draw.
expect('unknown data type', { data: [{ ...osm, type: 'shapefile' }] }, false);
expect('heatmap without grid', { data: [{ type: 'heatmap', outputTableName: 'h', joinDataRef: 't', near: { distance: 5 } }] }, false);
expect('heatmap is not a csv', { data: [{ type: 'heatmap', outputTableName: 'x' }] }, false);
expect('osm without queryArea', { data: [{ type: 'osm', outputTableName: 't' }] }, false);
expect('join without joinDataRef', { data: [{ type: 'join', dataRef: 't' }] }, false);
expect('map without layerRefs', { map: {} }, false);
expect('layer without dataRef', { map: { layerRefs: [{ opacity: 1 }] } }, false);
expect('unknown color scheme', { map: { layerRefs: [{ dataRef: 't', colorMapInterpolator: 'rainbow' }] } }, false);
expect('grouped bars', { plot: { ...plot, mark: 'bar', series: 'city', scales: { y: { domain: [0, 1] } },
    annotations: [{ id: 'mean', type: 'line', y: 'mean' }] } }, true);
expect('filtered top bars', { plot: { ...plot, mark: 'bar', filter: [{ attribute: 'x', op: 'in', value: ['a'] }],
    topK: { k: 2, others: 'Rest' } } }, true);
expect('negative k', { plot: { ...plot, mark: 'bar', topK: { k: -1 } } }, false);
expect('invalid operator', { plot: { ...plot, mark: 'bar', filter: { attribute: 'x', op: 'bad', value: 1 } } }, false);
expect('missing point coordinate', { plot: { ...plot, mark: 'bar', annotations: [{ id: 'p', type: 'point', x: 1 }] } }, false);
expect('box plot', { plot: { dataRef: 't', axis: ['group', 'value', '@transform'], mark: 'boxplot', transform: { preset: 'box-stats' } } }, true);
expect('box plot needs statistics', { plot: { dataRef: 't', axis: ['group', 'value', '@transform'], mark: 'boxplot' } }, false);
expect('hexbin', { plot: { dataRef: 't', axis: ['x', 'y'], mark: 'hexbin', transform: { preset: 'binning-hex' } } }, true);
expect('plot with unknown mark', { plot: { dataRef: 't', mark: 'unknown', axis: ['a'] } }, false);
expect('bubble', { plot: { dataRef: 't', mark: 'bubble', axis: ['x', 'y', 'size'] } }, true);
expect('missing size', { plot: { dataRef: 't', mark: 'bubble', axis: ['x', 'y'] } }, false);
const density = (points: number) => ({ plot: { dataRef: 't', mark: 'density', axis: ['x', '@transform'],
    transform: { preset: 'density', options: { points } } } });
expect('density', density(48), true);
expect('density with one point', density(1), false);
for (const mark of ['pie', 'donut']) {
    const slices = { dataRef: 't', mark, axis: ['group', '@transform'] };
    expect(mark, { plot: { ...slices, transform: { preset: 'binning-1d' } } }, true);
    expect(mark + ' with mean', { plot: { ...slices, transform: { preset: 'binning-1d', options: { reducer: 'avg' } } } }, false);
}
expect('plot with empty axis', { plot: { dataRef: 't', mark: 'bar', axis: [] } }, false);
expect('plot without axis', { plot: { dataRef: 't', mark: 'bar' } }, false);
expect('compute without an output', { compute: [{ dataRef: 't', attributes: {}, wgslFunction: 'return 1;' }] }, false);
expect('compute without wgslFunction', { compute: [{ dataRef: 't', attributes: {}, outputColumnName: 'o' }] }, false);
expect('compute with empty outputColumns', { compute: [{ ...compute, outputColumns: [] }] }, false);
expect('data source without type', { data: [{ outputTableName: 't', csvFileUrl: 'x.csv' }] }, false);
expect('csv without a source', { data: [{ type: 'csv', outputTableName: 'c' }] }, false);
expect('csv with both sources', { data: [{ ...csv, csvObject: [['a']] }] }, false);
expect('json without a source', { data: [{ type: 'json', outputTableName: 'j' }] }, false);
expect('geotiff', { data: [{ type: 'geotiff', outputTableName: 'r', geotiffFileUrl: 'r.tif', coordinateFormat: 'EPSG:3857', maxRasterCells: 5000, resampleMethod: 'nearest' }] }, true);
expect('geotiff without a url', { data: [{ type: 'geotiff', outputTableName: 'r' }] }, false);
expect('geotiff with a bad resample method', { data: [{ type: 'geotiff', outputTableName: 'r', geotiffFileUrl: 'r.tif', resampleMethod: 'cubic' }] }, false);
expect('geojson with a layer type', { data: [{ type: 'geojson', outputTableName: 'g', geojsonFileUrl: 'g.json', layerType: 'polylines' }] }, true);
expect('geojson with a bad layer type', { data: [{ type: 'geojson', outputTableName: 'g', geojsonFileUrl: 'g.json', layerType: 'rivers' }] }, false);
const gpgpu = { dataRef: 'g', attributes: { x: 'a' }, outputColumnName: 'r', wgslFunction: 'return x;' };
const render = { type: 'render', outputTableName: 'vis', layers: [{ id: 'b', dataRef: 'b', type: 'buildings' }], viewpoints: { dataRef: 'b', strategy: { type: 'building-windows', floors: 3 }, sampling: { directions: 8 } }, aggregation: { type: 'classes', includeBackground: true }, camera: { fov: 90, clip: { near: 1, far: 500 } }, tileSize: 64 };
expect('gpgpu pass into a new table', { compute: [{ ...gpgpu, type: 'gpgpu', outputTableName: 'g2', layerType: 'polygons' }] }, true);
expect('render pass', { compute: [render] }, true);
expect('render pass without outputTableName', { compute: [(({ outputTableName, ...rest }) => rest)(render)] }, false);
expect('render pass without layers', { compute: [{ ...render, layers: [] }] }, false);
expect('render pass with a tile size that is not a multiple of 8', { compute: [{ ...render, tileSize: 30 }] }, false);
expect('render pass with a bad aggregation', { compute: [{ ...render, aggregation: { type: 'sum' } }] }, false);
const drawnTypes = ['surface', 'parks', 'water', 'roads', 'buildings', 'polygons', 'polylines'];
expect('render pass with a layer of each type it draws', { compute: [{ ...render, layers: drawnTypes.map((type) => ({ id: type, dataRef: type, type })) }] }, true);
expect('render pass with a points layer, which it cannot draw', { compute: [{ ...render, layers: [{ id: 'p', dataRef: 'p', type: 'points' }] }] }, false);
const looking = (direction: unknown, viewpoints: Record<string, unknown> = {}) => ({ compute: [{ ...render, viewpoints: { dataRef: 'views', direction, ...viewpoints } }] });
expect('render pass, each row its own way', looking({ bearing: 'bearing', pitch: 'pitch' }), true);
expect('render pass, each row level', looking({ bearing: 'bearing' }, { strategy: { type: 'centroid' } }), true);
expect('render pass, each row along a vector and to both sides', looking({ vector: 'normal', turns: [-30, 0, 30] }), true);
expect('render pass, each row its own way and by sampling', looking({ bearing: 'bearing' }, { sampling: { directions: 8 } }), false);
expect('render pass, each row its own way and by windows', looking({ bearing: 'bearing' }, { strategy: { type: 'building-windows', floors: 3 } }), false);
expect('render pass with an empty direction', looking({}), false);
expect('render pass with a direction by bearing and vector', looking({ bearing: 'bearing', vector: 'normal' }), false);
expect('render pass with a direction by vector and pitch', looking({ vector: 'normal', pitch: 'pitch' }), false);
expect('render pass with a pitch alone', looking({ pitch: 'pitch' }), false);
expect('render pass with a bearing of its own', looking({ bearing: 90 }), false);
expect('render pass with a direction as a column', looking('bearing'), false);
expect('render pass with no turn', looking({ bearing: 'bearing', turns: [] }), false);
expect('render pass with a turn as a number', looking({ bearing: 'bearing', turns: 30 }), false);
expect('render pass with a turn as text', looking({ bearing: 'bearing', turns: ['30'] }), false);
expect('render pass with a direction of a misspelled key', looking({ bearing: 'bearing', turn: [0] }), false);
const byClass = (layer: Record<string, unknown> = {}, aggregation: Record<string, unknown> = {}) =>
    ({ compute: [{ ...render, layers: [{ id: 'b', dataRef: 'b', type: 'buildings', classProperty: 'use', ...layer }, { id: 'g', dataRef: 'g', type: 'polygons' }], aggregation: { type: 'classes', by: 'class', ...aggregation } }] });
expect('render pass by class', byClass(), true);
expect('render pass by class, with the sky', byClass({ classProperty: 'compute.use' }, { includeBackground: true, backgroundLayerType: 'sky' }), true);
expect('render pass by class, its layers under their ids', byClass({ classProperty: undefined }), true);
expect('render pass by type, said aloud', byClass({ classProperty: undefined }, { by: 'type' }), true);
expect('render pass by type, with a class column', byClass({}, { by: 'type' }), false);
expect('render pass with a class column, and no by', byClass({}, { by: undefined }), false);
expect('render pass by class, its column without a name', byClass({ classProperty: '' }), false);
expect('render pass by class, its column a number', byClass({ classProperty: 3 }), false);
expect('render pass by layer', byClass({ classProperty: undefined }, { by: 'layer' }), false);
expect('render pass of objects by class', byClass({ classProperty: undefined }, { type: 'objects' }), false);
expect('render pass of objects with a class column', byClass({}, { type: 'objects', by: undefined }), false);
expect('render pass with an afterRef, which only an impact pass compares', byClass({ classProperty: undefined, afterRef: 'later' }), false);
expect('render pass with a limit, which only an impact pass reads', { compute: [{ ...render, limit: { classes: 1 } }] }, false);
const city = { id: 'city', dataRef: 'city', afterRef: 'city_with_tower', type: 'buildings', objectIdProperty: 'building_id' };
const impactPass = (fields: Record<string, unknown> = {}) => ({ compute: [{ type: 'impact', outputTableName: 'change', layers: [city], viewpoints: { dataRef: 'eyes', sampling: { directions: 36 } }, aggregation: { type: 'classes', includeBackground: true }, ...fields }] });
const impactLayer = (fields: Record<string, unknown>, more: Record<string, unknown> = {}) => impactPass({ layers: [{ ...city, ...fields }], ...more });
const counting = { type: 'objects' };
expect('impact pass', impactPass(), true);
expect('impact pass with all a render pass takes', impactPass({ workspace: 'west', layerType: 'points', writeBack: true, camera: { fov: 45, clip: { near: 1, far: 1500 } }, tileSize: 96 }), true);
expect('impact pass of objects', impactPass({ aggregation: counting, limit: { looks: 1, pixels: 0 } }), true);
expect('impact pass by class, each row its own way', impactLayer({ classProperty: 'use' }, { aggregation: { type: 'classes', by: 'class' }, viewpoints: { dataRef: 'windows', direction: { vector: 'normal', turns: [-30, 0, 30] } }, limit: { classes: 2 } }), true);
expect('impact pass with a layer of the second city alone', impactLayer({ dataRef: null }), true);
expect('impact pass with a layer of the first city alone', impactLayer({ afterRef: null }), true);
expect('impact pass with a layer that stays', impactPass({ layers: [city, { id: 'ground', dataRef: 'ground', type: 'polygons' }] }), true);
expect('impact pass without a layer that changes', impactLayer({ afterRef: undefined }), false);
expect('impact pass with a layer in neither city', impactLayer({ dataRef: null, afterRef: null }), false);
expect('impact pass with a layer of no table that stays', impactPass({ layers: [city, { id: 'tower', dataRef: null, type: 'buildings' }] }), false);
expect('impact pass with a layer without a table', impactLayer({ dataRef: undefined }), false);
expect('impact pass with an afterRef without a name', impactLayer({ afterRef: '' }), false);
expect('impact pass with an afterRef as false', impactLayer({ afterRef: false }), false);
expect('impact pass with a misspelled key of a layer', impactLayer({ after: 'city_with_tower' }), false);
expect('impact pass with a layer of points', impactLayer({ type: 'points' }), false);
expect('impact pass without layers', impactPass({ layers: [] }), false);
expect('impact pass without a table to write', impactPass({ outputTableName: undefined }), false);
expect('impact pass without an aggregation', impactPass({ aggregation: undefined }), false);
expect('impact pass with a misspelled key', impactPass({ limits: { classes: 1 } }), false);
expect('impact pass with a misspelled key of its viewpoints', impactPass({ viewpoints: { dataRef: 'eyes', directions: 36 } }), false);
expect('impact pass with a misspelled key of its aggregation', impactPass({ aggregation: { type: 'classes', background: 'sky' } }), false);
expect('impact pass with a misspelled key of its camera', impactPass({ camera: { fovy: 45 } }), false);
expect('impact pass by type with a class column', impactLayer({ classProperty: 'use' }), false);
expect('impact pass of objects without the column of their ids', impactLayer({ objectIdProperty: undefined }, { aggregation: counting }), false);
expect('impact pass of classes with the limit of objects', impactPass({ limit: { looks: 1 } }), false);
expect('impact pass of objects with the limit of classes', impactPass({ aggregation: counting, limit: { classes: 1 } }), false);
expect('impact pass with a limit below 0', impactPass({ limit: { classes: -1 } }), false);
expect('impact pass with a limit as text', impactPass({ limit: { classes: '1' } }), false);
expect('impact pass with a limit as a number', impactPass({ limit: 1 }), false);
expect('impact pass with a limit of a misspelled measure', impactPass({ aggregation: counting, limit: { pixel: 1 } }), false);
expect('impact pass from the windows of buildings', impactPass({ viewpoints: { dataRef: 'homes', strategy: { type: 'building-windows', floors: 3 } } }), true);
expect('impact pass from the windows of buildings, by sampling', impactPass({ viewpoints: { dataRef: 'homes', strategy: { type: 'building-windows', floors: 3 }, sampling: { directions: 4 } } }), false);
expect('impact pass with a name for the background it counts', impactPass({ aggregation: { type: 'classes', includeBackground: true, backgroundLayerType: 'sky' } }), true);
expect('impact pass with a name for a background it does not count', impactPass({ aggregation: { type: 'classes', backgroundLayerType: 'sky' } }), false);
expect('impact pass, each row its own way and by sampling', impactPass({ viewpoints: { dataRef: 'eyes', direction: { bearing: 'bearing' }, sampling: { directions: 4 } } }), false);
const shadeLayer = { id: 'city', dataRef: 'city', type: 'buildings', objectIdProperty: 'building_id' };
const shadePass = (fields: Record<string, unknown> = {}) => ({ compute: [{ type: 'shade', outputTableName: 'shade', layers: [shadeLayer], sun: { dataRef: 'sun' }, receivers: { dataRef: 'area', strategy: { type: 'inside', spacing: 4 } }, ...fields }] });
const shadeOn = (strategy: unknown, receivers: Record<string, unknown> = {}, fields: Record<string, unknown> = {}) => shadePass({ receivers: { dataRef: 'area', strategy, ...receivers }, ...fields });
const shadeLayers = (fields: Record<string, unknown>, more: Record<string, unknown> = {}) => shadePass({ layers: [{ ...shadeLayer, ...fields }], ...more });
const shadeSun = (fields: Record<string, unknown>) => shadePass({ sun: { dataRef: 'sun', ...fields } });
const shadeCasters = (fields: Record<string, unknown> = {}, more: Record<string, unknown> = {}) => shadePass({ aggregation: { type: 'casters', ...fields }, ...more });
expect('shade pass', shadePass(), true);
expect('shade pass with all it takes', shadePass({ workspace: 'west', layerType: 'polygons', writeBack: true, by: 'month', measures: ['shade_minutes', 'longest_shade_minutes', 'sun_minutes', 'shade_share'], resolution: 1024 }), true);
expect('shade pass with a sun of other columns, in another workspace', shadeSun({ workspace: 'autk', tolerance: 2, azimuth: 'sun.bearing', elevation: 'sun.up', minutes: 'length', day: 'date' }), true);
for (const strategy of [{ type: 'cells', spacing: 4 }, { type: 'inside', spacing: 0.5 }, { type: 'along', spacing: 5 }, { type: 'points' }, { type: 'points', spacing: 4, normal: 'normal' }, { type: 'surfaces' }, { type: 'surfaces', spacing: 8 }])
    expect(`shade pass on ${JSON.stringify(strategy)}, with an id beside`, shadeOn(strategy, { objectIdProperty: 'building_id' }), true);
for (const strategy of [{ type: 'cells' }, { type: 'inside' }, { type: 'along' }, { type: 'cells', spacing: 0 }, { type: 'surfaces', spacing: '4' }, { type: 'cells', spacing: 4, normal: 'normal' }, { type: 'surfaces', normal: 'normal' }, { type: 'points', normal: '' }, { type: 'grid', spacing: 4 }, { type: 'cells', space: 4 }, 'cells', undefined])
    expect(`shade pass on ${JSON.stringify(strategy)}`, shadeOn(strategy, { objectIdProperty: 'building_id' }), false);
expect('shade pass on surfaces without the column of their ids', shadeOn({ type: 'surfaces' }), false);
expect('shade pass on receivers with a misspelled key', shadeOn({ type: 'points' }, { data: 'x' }), false);
expect('shade pass on receivers without a table', shadeOn({ type: 'points' }, { dataRef: undefined }), false);
expect('shade pass without receivers', shadePass({ receivers: undefined }), false);
expect('shade pass without a sun', shadePass({ sun: undefined }), false);
expect('shade pass with a sun as text', shadePass({ sun: 'sun' }), false);
expect('shade pass with a tolerance below 0', shadeSun({ tolerance: -1 }), false);
expect('shade pass with a bearing of its own', shadeSun({ azimuth: 180 }), false);
expect('shade pass with a misspelled key of its sun', shadeSun({ altitude: 'elevation' }), false);
expect('shade pass without layers', shadePass({ layers: [] }), false);
expect('shade pass with a layer of roads', shadeLayers({ type: 'roads' }), false);
expect('shade pass with a layer twice as tall', shadeLayers({ heightScale: 2 }), true);
expect('shade pass with a layer of no height', shadeLayers({ heightScale: 0 }), false);
expect('shade pass with a misspelled key of a layer', shadeLayers({ scale: 2 }), false);
expect('shade pass without a table to write', shadePass({ outputTableName: undefined }), false);
expect('shade pass with a misspelled key', shadePass({ groupBy: 'month' }), false);
expect('shade pass by a column without a name', shadePass({ by: '' }), false);
for (const measures of [[], ['shade'], ['shade_share', 'shade_share'], 'shade_share']) expect(`shade pass of measures ${JSON.stringify(measures)}`, shadePass({ measures }), false);
for (const resolution of [4, 8193, 512.5, '512']) expect(`shade pass with a resolution of ${JSON.stringify(resolution)}`, shadePass({ resolution }), false);
expect('shade pass of casters', shadeCasters({ rule: 'nearest', points: 500 }, { writeBack: true }), true);
expect('shade pass of casters by their defaults', shadeCasters(), true);
for (const fields of [{ rule: 'first' }, { points: 0 }, { points: 2.5 }, { rays: 5 }, { type: 'minutes' }]) expect(`shade pass of casters with ${JSON.stringify(fields)}`, shadeCasters(fields), false);
for (const more of [{ by: 'month' }, { measures: ['shade_share'] }, { resolution: 512 }]) expect(`shade pass of casters with ${Object.keys(more)}`, shadeCasters({}, more), false);
expect('shade pass of casters on cells', shadeOn({ type: 'cells', spacing: 4 }, {}, { aggregation: { type: 'casters' } }), false);
expect('shade pass of casters without the column of their ids', shadeLayers({ objectIdProperty: undefined }, { aggregation: { type: 'casters' } }), false);
const windowsPass = { type: 'windows', dataRef: 'b', floors: 3, outputTableName: 'w' };
expect('windows pass', { compute: [windowsPass] }, true);
expect('windows pass drawn as polygons, in a workspace', { compute: [{ ...windowsPass, layerType: 'polygons', workspace: 'west' }] }, true);
expect('windows pass without floors', { compute: [(({ floors, ...rest }) => rest)(windowsPass)] }, false);
expect('windows pass without outputTableName', { compute: [(({ outputTableName, ...rest }) => rest)(windowsPass)] }, false);
expect('windows pass without dataRef', { compute: [(({ dataRef, ...rest }) => rest)(windowsPass)] }, false);
expect('windows pass with floors as a string', { compute: [{ ...windowsPass, floors: '3' }] }, false);
expect('windows pass with an unknown layer type', { compute: [{ ...windowsPass, layerType: 'windows' }] }, false);
const byRowHeight = (fields: Record<string, unknown> = {}) => ({ compute: [{ type: 'windows', dataRef: 'b', rowHeight: 3.5, outputTableName: 'w', ...fields }] });
expect('windows pass by the height of a row', byRowHeight(), true);
expect('windows pass with a number and columns of the buildings', byRowHeight({ indexColumnName: 'window', columns: ['building_id', 'tags.name'] }), true);
expect('windows pass with floors and rowHeight', byRowHeight({ floors: 3 }), false);
expect('windows pass with a rowHeight of 0', byRowHeight({ rowHeight: 0 }), false);
expect('windows pass with rowHeight as a string', byRowHeight({ rowHeight: '3.5' }), false);
expect('windows pass with an empty indexColumnName', byRowHeight({ indexColumnName: '' }), false);
expect('windows pass with indexColumnName as true', byRowHeight({ indexColumnName: true }), false);
expect('windows pass with columns as a string', byRowHeight({ columns: 'building_id' }), false);
expect('windows pass with a number among columns', byRowHeight({ columns: ['building_id', 3] }), false);
const clustersPass = { type: 'clusters', dataRef: 'b', outputColumnName: 'cluster' };
expect('clusters pass in place', { compute: [clustersPass] }, true);
expect('clusters pass into a new table, drawn as polygons, in a workspace', { compute: [{ ...clustersPass, outputTableName: 'blocks', layerType: 'polygons', workspace: 'west' }] }, true);
expect('clusters pass without outputColumnName', { compute: [(({ outputColumnName, ...rest }) => rest)(clustersPass)] }, false);
expect('clusters pass without dataRef', { compute: [(({ dataRef, ...rest }) => rest)(clustersPass)] }, false);
expect('clusters pass with outputColumnName as a number', { compute: [{ ...clustersPass, outputColumnName: 3 }] }, false);
expect('clusters pass with an unknown layer type', { compute: [{ ...clustersPass, outputTableName: 'blocks', layerType: 'blocks' }] }, false);
// writeBack keeps a pass's result in autk-db. Keys the schema does not name are allowed, so each refused form is valid
// until the key is typed.
for (const [kind, pass] of [['gpgpu', gpgpu], ['render', render], ['impact', impactPass().compute[0]], ['shade', shadePass().compute[0]], ['windows', windowsPass], ['clusters', clustersPass]] as const) {
    expect(`${kind} pass with writeBack`, { compute: [{ ...pass, writeBack: true }] }, true);
    expect(`${kind} pass with writeBack false`, { compute: [{ ...pass, writeBack: false }] }, true);
    expect(`${kind} pass with writeBack as a string`, { compute: [{ ...pass, writeBack: 'yes' }] }, false);
    expect(`${kind} pass with writeBack as a number`, { compute: [{ ...pass, writeBack: 1 }] }, false);
}
expect('clusters pass into a new table with writeBack', { compute: [{ ...clustersPass, outputTableName: 'blocks', writeBack: true }] }, true);
const heat = { type: 'heatmap', outputTableName: 'h', joinDataRef: 'n', near: { distance: 500 }, grid: { rows: 10, columns: 10 } };
for (const smoothingSigma of [0, 1.5, 32])
    expect(`heatmap sigma ${smoothingSigma}`, { data: [{ ...heat, smoothingSigma }] }, true);
for (const smoothingSigma of [-0.1, 32.1, '1', true, null])
    expect(`invalid heatmap sigma ${smoothingSigma}`, { data: [{ ...heat, smoothingSigma }] }, false);
expect('heatmap with useCentroid', { data: [{ ...heat, near: { distance: 500, useCentroid: false } }] }, true);
expect('heatmap with a non-boolean useCentroid', { data: [{ ...heat, near: { distance: 500, useCentroid: 'no' } }] }, false);
expect('heatmap groupBy with count', { data: [{ ...heat, groupBy: [{ column: 'Unique Key', aggregateFn: 'count' }] }] }, true);
expect('heatmap groupBy with collect, which lists rows while a cell holds one value', { data: [{ ...heat, groupBy: [{ column: 'date', aggregateFn: 'collect' }] }] }, false);
expect('heatmap groupBy entry without aggregateFn, which every run refuses', { data: [{ ...heat, groupBy: [{ column: 'Unique Key' }] }] }, false);
expect('heatmap groupBy entry without aggregateFn behind one with it', { data: [{ ...heat, groupBy: [{ column: 'Unique Key', aggregateFn: 'count' }, { column: 'date' }] }] }, false);
expect('join groupBy with collect', { data: [{ type: 'join', dataRef: 't', joinDataRef: 'n', groupBy: [{ column: 'date', aggregateFn: 'collect' }] }] }, true);
expect('join groupBy entry without aggregateFn', { data: [{ type: 'join', dataRef: 't', joinDataRef: 'n', groupBy: [{ column: 'date' }] }] }, true);
expect('heatmap groupBy with normalize', { data: [{ ...heat, groupBy: [{ column: 'Unique Key', aggregateFn: 'count', normalize: true }] }] }, true);
expect('heatmap groupBy with normalize as a string', { data: [{ ...heat, groupBy: [{ column: 'Unique Key', aggregateFn: 'count', normalize: 'yes' }] }] }, false);
expect('workspaces on sources, a map, a plot and a compute pass', {
    data: [{ type: 'geojson', outputTableName: 'g', geojsonFileUrl: 'g.json', workspace: 'west' }, { type: 'join', dataRef: 'g', joinDataRef: 'g', workspace: 'west' }],
    compute: [{ dataRef: 'g', attributes: { x: 'a' }, outputColumnName: 'r', wgslFunction: 'return x;', workspace: 'west' }],
    map: { workspace: 'west', layerRefs: [{ dataRef: 'g' }] },
    plot: { workspace: 'west', dataRef: 'g', mark: 'scatter', axis: ['a', 'b'] },
}, true);
expect('an empty workspace name', { data: [{ type: 'geojson', outputTableName: 'g', geojsonFileUrl: 'g.json', workspace: '' }] }, false);
const crs = { coordinateFormat: 'EPSG:3857', precisionGrid: 1 };
expect('workspaces, the default one and a named one', { workspaces: [crs, { name: 'west', coordinateFormat: 'EPSG:32618', precisionGrid: 0.1 }], data: [csv] }, true);
expect('a workspace without a precision grid', { workspaces: [{ coordinateFormat: 'EPSG:3857' }] }, false);
expect('a workspace without a CRS', { workspaces: [{ precisionGrid: 1 }] }, false);
expect('a workspace with an empty CRS', { workspaces: [{ ...crs, coordinateFormat: '' }] }, false);
expect('a workspace with a precision grid of 0', { workspaces: [{ ...crs, precisionGrid: 0 }] }, false);
expect('a workspace with a negative precision grid', { workspaces: [{ ...crs, precisionGrid: -1 }] }, false);
expect('a workspace with a precision grid as a string', { workspaces: [{ ...crs, precisionGrid: '1' }] }, false);
expect('a workspaces entry with an empty name', { workspaces: [{ ...crs, name: '' }] }, false);
expect('workspaces as an object', { workspaces: crs }, false);
const sql = { type: 'sql', outputTableName: 's', query: "SELECT * FROM t WHERE properties->>'kind' = 'park'" };
expect('sql source', { data: [osm, sql] }, true);
expect('sql source drawn as polygons, in a workspace', { data: [osm, { ...sql, layerType: 'polygons', workspace: 'west' }] }, true);
expect('sql source without a query', { data: [{ type: 'sql', outputTableName: 's' }] }, false);
expect('sql source with an empty query', { data: [{ ...sql, query: '' }] }, false);
expect('sql source with a query as lines', { data: [{ ...sql, query: ['SELECT *', 'FROM t'] }] }, false);
expect('sql source without outputTableName', { data: [{ type: 'sql', query: sql.query }] }, false);
expect('sql source with an unknown layer type', { data: [{ ...sql, layerType: 'rivers' }] }, false);
const rows = { type: 'update', dataRef: 'sales', strategy: 'replace', jsonObject: [{ month: 'May', total: 7 }] };
const features = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: point, properties: { id: 2 } }] };
expect('update with rows replacing a table', { data: [csv, rows] }, true);
expect('update of rows by an id column, in a workspace', { data: [csv, { ...rows, strategy: 'update', idColumn: 'month', workspace: 'west' }] }, true);
expect('update of features by a property', { data: [{ type: 'update', dataRef: 'g', strategy: 'update', idColumn: 'properties.id', geojsonObject: features }] }, true);
expect('update with features replacing a table', { data: [{ type: 'update', dataRef: 'g', strategy: 'replace', geojsonObject: features }] }, true);
expect('update without rows', { data: [{ type: 'update', dataRef: 'sales', strategy: 'replace' }] }, false);
expect('update with rows and features', { data: [{ ...rows, geojsonObject: features }] }, false);
expect('update of rows without an id column', { data: [{ ...rows, strategy: 'update' }] }, false);
expect('update of features without an id column', { data: [{ type: 'update', dataRef: 'g', strategy: 'update', geojsonObject: features }] }, false);
expect('update without a strategy', { data: [{ type: 'update', dataRef: 'sales', jsonObject: rows.jsonObject }] }, false);
expect('update with an unknown strategy', { data: [{ ...rows, strategy: 'upsert' }] }, false);
expect('update without dataRef', { data: [{ type: 'update', strategy: 'replace', jsonObject: rows.jsonObject }] }, false);
expect('update with no rows in jsonObject', { data: [{ ...rows, jsonObject: [] }] }, false);
expect('update with an empty id column', { data: [{ ...rows, strategy: 'update', idColumn: '' }] }, false);
expect('update with a FeatureCollection of no features', { data: [{ type: 'update', dataRef: 'g', strategy: 'replace', geojsonObject: { type: 'FeatureCollection', features: [] } }] }, false);
const streets = { type: 'streets', dataRef: 'roads', outputTableName: 'pieces' };
const nearby = { type: 'nearby', dataRef: 'pieces', joinDataRef: 'labels', distance: 50, sum: ['n'] };
const corners = { type: 'corners', dataRef: 'pieces', outputTableName: 'corners' };
expect('streets', { data: [osm, streets] }, true);
expect('streets with every key', { data: [{ ...streets, at: 'bends', density: 15, lengths: 'exact', middle: 0.6, turnAt: 180, workspace: 'west' }] }, true);
for (const density of ['lanes', { column: 'lanes' }, { column: 'lanes', domain: [0, 4], range: [0, 20] }])
    expect(`streets with a density of ${JSON.stringify(density)}`, { data: [{ ...streets, density }] }, true);
for (const density of [true, {}, { range: [0, 20] }, { column: '' }, { column: 'lanes', range: [20] }, { column: 'lanes', rnage: [0, 20] }])
    expect(`streets with a density of ${JSON.stringify(density)}`, { data: [{ ...streets, density }] }, false);
for (const fields of [{ dataRef: undefined }, { outputTableName: undefined }, { at: 'ends' }, { lengths: 'equal' }, { middle: 0 }, { middle: 1.1 }, { turnAt: 'north' }])
    expect(`streets with ${Object.entries(fields)}`, { data: [JSON.parse(JSON.stringify({ ...streets, ...fields }))] }, false);
for (const fields of [{}, { distance: undefined, nearest: 3 }, { around: 'street', mean: ['m'], min: ['o'], max: ['p'], workspace: 'west' }, { sum: undefined, mean: ['m'] }])
    expect(`nearby with ${Object.entries(fields)}`, { data: [JSON.parse(JSON.stringify({ ...nearby, ...fields }))] }, true);
for (const fields of [{ nearest: 3 }, { distance: undefined }, { sum: undefined }, { sum: 'n' }, { distance: 0 }, { distance: '50' }, { distance: undefined, nearest: 0 }, { distance: undefined, nearest: 1.5 }, { around: 'corner' }, { joinDataRef: undefined }, { dataRef: undefined }])
    expect(`nearby with ${Object.entries(fields)}`, { data: [JSON.parse(JSON.stringify({ ...nearby, ...fields }))] }, false);
expect('corners', { data: [corners, { ...corners, mean: ['n'], workspace: 'west' }] }, true);
expect('corners with a mean of no list', { data: [{ ...corners, mean: 'n' }] }, false);
expect('corners without a table', { data: [{ type: 'corners', outputTableName: 'corners' }] }, false);
// after: 'compute' runs a source after the compute passes. Keys the schema does not name are allowed, so each refused
// form is valid until the key is typed.
const afterSources: Array<[string, Record<string, unknown>]> = [
    ['osm', osm], ['csv', csv], ['json', { type: 'json', outputTableName: 'j', jsonFileUrl: 'rows.json' }],
    ['geojson', { type: 'geojson', outputTableName: 'g', geojsonFileUrl: 'g.json' }],
    ['geotiff', { type: 'geotiff', outputTableName: 'r', geotiffFileUrl: 'r.tif' }],
    ['heatmap', heat], ['join', { type: 'join', dataRef: 't', joinDataRef: 'n' }], ['sql', sql],
    ['update', rows], ['drop', { type: 'drop', dataRef: 'c' }],
    ['streets', streets], ['nearby', nearby], ['corners', corners],
];
for (const [kind, source] of afterSources) {
    expect(`${kind} source after compute`, { data: [{ ...source, after: 'compute' }] }, true);
    expect(`${kind} source after the map`, { data: [{ ...source, after: 'map' }] }, false);
    expect(`${kind} source with after as a boolean`, { data: [{ ...source, after: true }] }, false);
}
expect('drop', { data: [csv, { type: 'drop', dataRef: 'c' }] }, true);
expect('drop in a workspace', { data: [{ type: 'drop', dataRef: 'c', workspace: 'west' }] }, true);
expect('drop without dataRef', { data: [{ type: 'drop' }] }, false);
expect('drop with dataRef as a number', { data: [{ type: 'drop', dataRef: 3 }] }, false);
expect('geojson without a source', { data: [{ type: 'geojson', outputTableName: 'g' }] }, false);
expect('geojson with no features', { data: [{ type: 'geojson', outputTableName: 'g', geojsonObject: { type: 'FeatureCollection', features: [] } }] }, false);
expect('linechart without transform', { plot: { ...plot, mark: 'linechart' } }, false);
expect('linechart with binning-1d', { plot: { ...plot, mark: 'linechart', transform: { preset: 'binning-1d' } } }, false);
expect('heatmatrix with sort', { plot: { ...plot, mark: 'heatmatrix', transform: { preset: 'sort' } } }, false);
expect('scatter with one axis', { plot: { dataRef: 't', mark: 'scatter', axis: ['a'] } }, false);
expect('table with binning', { plot: { ...plot, mark: 'table', transform: { preset: 'binning-1d' } } }, false);
expect('bar with sort', { plot: { ...plot, mark: 'bar', transform: { preset: 'sort' } } }, false);
expect('unknown transform preset', { plot: { ...plot, mark: 'scatter', transform: { preset: 'smooth' } } }, false);
// Keys the schema does not name are allowed, so each of these is valid unless selectFields is typed.
expect('layer selectFields as a string', { map: { layerRefs: [{ dataRef: 't', selectFields: 'id' }] } }, false);
expect('layer selectFields empty', { map: { layerRefs: [{ dataRef: 't', selectFields: [] }] } }, false);
expect('layer selectFields with a number', { map: { layerRefs: [{ dataRef: 't', selectFields: ['id', 3] }] } }, false);
for (const mark of ['scatter', 'bar']) {
    expect(`${mark} selectFields as a string`, { plot: { ...plot, mark, selectFields: 'id' } }, false);
    expect(`${mark} selectFields empty`, { plot: { ...plot, mark, selectFields: [] } }, false);
    expect(`${mark} selectFields with a number`, { plot: { ...plot, mark, selectFields: ['id', 3] } }, false);
}
// The same holds for the layer styling options.
const layer = (options: Record<string, unknown>) => ({ map: { layerRefs: [{ dataRef: 't', ...options }] } });
expect('layer title empty', layer({ title: '' }), false);
expect('layer title as a number', layer({ title: 3 }), false);
expect('layer color by name', layer({ color: 'red' }), false);
expect('layer color as short hex', layer({ color: '#f00' }), false);
expect('layer color without #', layer({ color: '1f77b4' }), false);
expect('layer stroke true', layer({ stroke: true }), false);
expect('layer stroke by name', layer({ stroke: 'blue' }), false);
expect('layer pointSize', layer({ pointSize: 30 }), true);
expect('planar point radius', layer({ pointSize: 160, pointSizeUnits: 'planar' }), true);
expect('unknown point units', layer({ pointSize: 2, pointSizeUnits: 'pixels' }), false);
expect('layer pointSize zero', layer({ pointSize: 0 }), false);
expect('layer width zero', layer({ width: 0 }), false);
expect('layer width negative', layer({ width: -2 }), false);
expect('layer width as a string', layer({ width: '2' }), false);
expect('layer pointSize of 0 m', layer({ pointSize: 0 }), false);
expect('layer pointSize negative', layer({ pointSize: -2 }), false);
expect('layer pointSize as a string', layer({ pointSize: '2' }), false);
expect('colorMapCenter as a string', layer({ colorMapCenter: '0' }), false);
expect('colorMapReverse as a string', layer({ colorMapReverse: 'yes' }), false);
expect('transferFunction as a number', layer({ transferFunction: 1 }), false);
expect('transferFunction with an unknown mode', layer({ transferFunction: { mode: 'log' } }), false);
expect('transferFunction opacity above 1', layer({ transferFunction: { opacityMin: 1.5 } }), false);
expect('transferFunction opacity below 0', layer({ transferFunction: { opacityMax: -0.1 } }), false);
expect('transferFunction gamma zero', layer({ transferFunction: { gamma: 0 } }), false);
expect('transferFunction zeroCenter as a string', layer({ transferFunction: { zeroCenter: '0' } }), false);
expect('colorMapRange with one number', layer({ colorMapRange: [0] }), false);
expect('colorMapRange with three numbers', layer({ colorMapRange: [0, 5, 10] }), false);
expect('colorMapRange with a string', layer({ colorMapRange: [0, '10'] }), false);
expect('colorMapRange as a number', layer({ colorMapRange: 10 }), false);
expect('colorMapRange as an object', layer({ colorMapRange: { low: 0, high: 10 } }), false);
expect('colorMapRange with low equal to high', layer({ colorMapRange: [5, 5] }), false);
expect('colorMapRange with colorMapDomain', layer({ colorMapRange: [0, 10], colorMapDomain: ['a', 'b'] }), false);
expect('colorMapRange with an empty colorMapDomain', layer({ colorMapRange: [0, 10], colorMapDomain: [] }), false);
// A range whose low is above its high is refused when the spec runs (tests/grammar.spec.ts): JSON Schema
// cannot compare two values of a document.
// An OSM queryArea is a bbox [west, south, east, north] in degrees, or geocodeArea with areas, never both.
// West < east and south < north are checked when the spec runs (tests/grammar.spec.ts).
expect('osm bbox with three numbers', osmIn({ bbox: box.slice(0, 3) }), false);
expect('osm bbox with five numbers', osmIn({ bbox: [...box, 0] }), false);
expect('osm bbox with a string', osmIn({ bbox: [...box.slice(0, 3), '41.9'] }), false);
expect('osm bbox as an object', osmIn({ bbox: { west: box[0], south: box[1], east: box[2], north: box[3] } }), false);
expect('osm bbox west below -180', osmIn({ bbox: [-180.5, box[1], box[2], box[3]] }), false);
expect('osm bbox east above 180', osmIn({ bbox: [box[0], box[1], 180.5, box[3]] }), false);
expect('osm bbox south below -90', osmIn({ bbox: [box[0], -90.5, box[2], box[3]] }), false);
expect('osm bbox north above 90', osmIn({ bbox: [box[0], box[1], box[2], 90.5] }), false);
expect('osm bbox with geocodeArea and areas', osmIn({ bbox: box, geocodeArea: 'Chicago', areas: ['Loop'] }), false);
expect('osm bbox with geocodeArea', osmIn({ bbox: box, geocodeArea: 'Chicago' }), false);
expect('osm bbox with areas', osmIn({ bbox: box, areas: ['Loop'] }), false);
expect('osm queryArea without bbox or geocodeArea', osmIn({}), false);

expect('osm tag sets as an object', withTagSets(tagSet({})), false);
expect('osm nine tag sets', withTagSets(Array.from({ length: 9 }, (_, i) => tagSet({ name: `set_${i}` }))), false);
expect('osm tag set of an unknown type', withTagSets([tagSet({ type: 'lines' })]), false);
expect('osm tag set without a type', withTagSets([tagSet({ type: undefined })]), false);
expect('osm tag set without a name', withTagSets([tagSet({ name: undefined })]), false);
expect('osm tag set name with a capital', withTagSets([tagSet({ name: 'Cafes' })]), false);
expect('osm tag set name starting with a digit', withTagSets([tagSet({ name: '1cafes' })]), false);
expect('osm tag set name of 33 characters', withTagSets([tagSet({ name: `c${'a'.repeat(32)}` })]), false);
expect('osm tag set without tags', withTagSets([tagSet({ tags: [] })]), false);
expect('osm tag set of 65 tags', withTagSets([tagSet({ tags: Array.from({ length: 65 }, (_, i) => ({ key: `k${i}` })) })]), false);
expect('osm tag without a key', withTagSets([tagSet({ tags: [{ value: 'cafe' }] })]), false);
expect('osm tag key with a space', withTagSets([tagSet({ tags: [{ key: 'amenity type' }] })]), false);
expect('osm tag key starting with a colon', withTagSets([tagSet({ tags: [{ key: ':amenity' }] })]), false);
expect('osm tag with an empty value', withTagSets([tagSet({ tags: [{ key: 'amenity', value: '' }] })]), false);
expect('osm tag value of 256 characters', withTagSets([tagSet({ tags: [{ key: 'name', value: 'x'.repeat(256) }] })]), false);
expect('camera pitch above 90', { map: { ...layers, camera: { pitch: 91 } } }, false);
expect('camera pitch of 90, which puts the eye on the ground', { map: { ...layers, camera: { pitch: 90 } } }, false);
expect('camera pitch just below 90', { map: { ...layers, camera: { pitch: 89.9 } } }, true);
expect('camera pitch below 0', { map: { ...layers, camera: { pitch: -1 } } }, false);
expect('camera bearing above 360', { map: { ...layers, camera: { bearing: 361 } } }, false);
expect('camera zoom at 30', { map: { ...layers, camera: { zoom: 30 } } }, true);
expect('camera zoom above 30', { map: { ...layers, camera: { zoom: 30.1 } } }, false);
expect('camera zoom below 0', { map: { ...layers, camera: { zoom: -1 } } }, false);
expect('camera zoom as a string', { map: { ...layers, camera: { zoom: '12' } } }, false);
// Camera keys, valid and refused. CameraSpec allows keys it does not name, so each refused form is valid until its key
// is typed.
const cameraWith = (camera: Record<string, unknown>) => ({ map: { ...layers, camera } });
expect('camera center', cameraWith({ center: [-73.98, 40.75] }), true);
expect('camera center with zoom, pitch and bearing', cameraWith({ center: [-73.98, 40.75], zoom: 15, pitch: 50, bearing: 30 }), true);
expect('camera center at the edges of the degrees', cameraWith({ center: [-180, 90] }), true);
expect('camera center with three numbers', cameraWith({ center: [-73.98, 40.75, 0] }), false);
expect('camera center with one number', cameraWith({ center: [-73.98] }), false);
expect('camera center longitude above 180', cameraWith({ center: [181, 40.75] }), false);
expect('camera center latitude below -90', cameraWith({ center: [-73.98, -90.5] }), false);
expect('camera center as strings', cameraWith({ center: ['-73.98', '40.75'] }), false);
expect('camera center as an object', cameraWith({ center: { lon: -73.98, lat: 40.75 } }), false);
const tourStep = (fields: Record<string, unknown>) => ({ type: 'zoom', amount: 1, seconds: 2, ...fields });
const route = { path: [[0, 0], [1, 1]], driveSeconds: 1 };
const controls = (params: unknown[]) => ({ map: { ...layers, params } });
expect('map controls', controls([{ name: 'Style', target: 'style', value: 'dark' },
    { name: 'Fill', target: 'opacity', layer: 't', value: 0 },
    { name: 'Edges', target: 'showBorders', layer: 't', value: false }]), true);
expect('missing control layer', controls([{ name: 'Fill', target: 'opacity', value: 0.5 }]), false);
expect('bad opacity', controls([{ name: 'Fill', target: 'opacity', layer: 't', value: 2 }]), false);
expect('bad preset', controls([{ name: 'Theme', target: 'style', value: 'unknown' }]), false);
expect('camera route', cameraWith({ route }), true);
expect('route with a motion', cameraWith({ route, motion: [] }), false);
expect('short route', cameraWith({ route: { path: [[0, 0]] } }), false);
expect('route latitude', cameraWith({ route: { path: [[0, 0], [0, 91]] } }), false);
expect('route duration', cameraWith({ route: { ...route, driveSeconds: 0 } }), false);
const standAt = (fields: Record<string, unknown> = {}) => cameraWith({ standAt: { dataRef: 'found', direction: { bearing: 'bearing', pitch: 'pitch' }, ...fields } });
expect('camera at the first row of a table', standAt(), true);
expect('camera at a row picked from a list, through a lens', standAt({ key: 'view', picked: ['v12', 3], fov: 35 }), true);
expect('camera at a row picked by its value', standAt({ key: 'view', picked: 'v12' }), true);
expect('camera at a row, nothing picked', standAt({ key: 'view', picked: [] }), true);
expect('camera at a row, looking along a vector', standAt({ direction: { vector: 'normal' } }), true);
expect('camera at a row, looking level', standAt({ direction: { bearing: 'bearing' } }), true);
expect('camera at a row picked without a key', standAt({ picked: 'v12' }), false);
expect('camera at a row picked by an object', standAt({ key: 'view', picked: { view: 'v12' } }), false);
expect('camera at a row without a direction', standAt({ direction: undefined }), false);
expect('camera at a row of no table', standAt({ dataRef: '' }), false);
expect('camera at a row, its direction empty', standAt({ direction: {} }), false);
expect('camera at a row, by bearing and vector', standAt({ direction: { bearing: 'bearing', vector: 'normal' } }), false);
expect('camera at a row, by vector and pitch', standAt({ direction: { vector: 'normal', pitch: 'pitch' } }), false);
expect('camera at a row, by a bearing of its own', standAt({ direction: { bearing: 40 } }), false);
expect('camera at a row, turned as a render pass', standAt({ direction: { bearing: 'bearing', turns: [-30, 0, 30] } }), false);
expect('camera at a row through a lens of 0 degrees', standAt({ fov: 0 }), false);
expect('camera at a row through a lens of 180 degrees', standAt({ fov: 180 }), false);
expect('camera at a row, with a key of another name', standAt({ pick: 'v12' }), false);
expect('camera at a row, with a zoom', { map: { ...layers, camera: { ...standAt().map.camera, zoom: 15 } } }, false);
expect('camera motion of each step type', cameraWith({
    pitch: 30,
    motion: [
        tourStep({}),
        tourStep({ type: 'pitch', amount: 20, pan: 500 }),
        tourStep({ type: 'bearing', amount: -90, seconds: 3 }),
        tourStep({ type: 'roll', amount: 15, seconds: 0.5 }),
    ],
}), true);
expect('camera motion with no steps', cameraWith({ motion: [] }), true);
expect('camera motion as one step', cameraWith({ motion: tourStep({}) }), false);
expect('camera motion step of an unknown type', cameraWith({ motion: [tourStep({ type: 'spin' })] }), false);
expect('camera motion step without an amount', cameraWith({ motion: [{ type: 'zoom', seconds: 2 }] }), false);
expect('camera motion step without seconds', cameraWith({ motion: [{ type: 'zoom', amount: 1 }] }), false);
expect('camera motion step of no time', cameraWith({ motion: [tourStep({ seconds: 0 })] }), false);
expect('camera motion step of negative seconds', cameraWith({ motion: [tourStep({ seconds: -1 })] }), false);
expect('camera motion step amount as a string', cameraWith({ motion: [tourStep({ amount: '1' })] }), false);
expect('camera motion zoom step with a pan', cameraWith({ motion: [tourStep({ pan: 100 })] }), false);
expect('camera motion bearing step with a pan', cameraWith({ motion: [tourStep({ type: 'bearing', pan: 100 })] }), false);
expect('camera motion pitch step pan as a string', cameraWith({ motion: [tourStep({ type: 'pitch', pan: '100' })] }), false);
expect('streaming terrain', { map: { ...layers, terrain: { tileSource: 'awsTerrarium' } } }, true);
expect('unknown elevation preset', { map: { ...layers, terrain: { tileSource: 'unknown' } } }, false);
expect('mixed terrain', { map: { ...layers, terrain: { tileSource: 'awsTerrarium', dataRef: 'dem' } } }, false);
// Map keys of 5.3.0. Keys the schema does not name are allowed, so each refused form is valid until its key is typed.
expect('map terrain', { map: { ...layers, terrain: { dataRef: 'dem' } } }, true);
expect('map terrain from a band', { map: { ...layers, terrain: { dataRef: 'lst', band: 'band_24' } } }, true);
expect('map terrain as a table name', { map: { ...layers, terrain: 'dem' } }, false);
expect('map terrain without dataRef', { map: { ...layers, terrain: { band: 'band_1' } } }, false);
expect('map terrain with an empty dataRef', { map: { ...layers, terrain: { dataRef: '' } } }, false);
expect('map terrain with an empty band', { map: { ...layers, terrain: { dataRef: 'dem', band: '' } } }, false);
expect('map terrain with a band as a number', { map: { ...layers, terrain: { dataRef: 'dem', band: 1 } } }, false);
expect('layer pickedComps on a layer that picks', layer({ isPick: true, pickedComps: [0, 4] }), true);
expect('layer pickedComps empty', layer({ isPick: true, pickedComps: [] }), true);
expect('layer pickedComps without isPick', layer({ pickedComps: [1] }), false);
expect('layer pickedComps with isPick false', layer({ isPick: false, pickedComps: [1] }), false);
expect('layer pickedComps of a negative position', layer({ isPick: true, pickedComps: [-1] }), false);
expect('layer pickedComps of a position between two', layer({ isPick: true, pickedComps: [1.5] }), false);
expect('layer pickedComps as strings', layer({ isPick: true, pickedComps: ['1'] }), false);
expect('layer pickedComps as a number', layer({ isPick: true, pickedComps: 1 }), false);
const basemap = (keys: object) => ({ map: { ...layers, basemap: { source: 'esriWorldImagery', ...keys } } });
expect('basemap that picks', basemap({ isPick: true }), true);
expect('basemap that does not pick', basemap({ isPick: false }), true);
expect('basemap isPick as a string', basemap({ isPick: 'yes' }), false);
expect('basemap pickZoom', basemap({ pickZoom: 17 }), true);
expect('basemap pickZoom of 0', basemap({ isPick: true, pickZoom: 0 }), true);
expect('basemap pickZoom of 26', basemap({ isPick: true, pickZoom: 26 }), true);
expect('basemap pickZoom below 0', basemap({ isPick: true, pickZoom: -1 }), false);
expect('basemap pickZoom past 26', basemap({ isPick: true, pickZoom: 27 }), false);
expect('basemap pickZoom between two zooms', basemap({ isPick: true, pickZoom: 17.5 }), false);
expect('basemap pickZoom as a string', basemap({ isPick: true, pickZoom: '19' }), false);
expect('basemap pickedComps on a basemap that picks', basemap({ isPick: true, pickZoom: 26, pickedComps: [0, 4 ** 26 - 1] }), true);
expect('basemap pickedComps empty', basemap({ isPick: true, pickedComps: [] }), true);
expect('basemap pickedComps without isPick', basemap({ pickedComps: [1] }), false);
expect('basemap pickedComps with isPick false', basemap({ isPick: false, pickedComps: [1] }), false);
expect('basemap pickedComps of a negative number', basemap({ isPick: true, pickedComps: [-1] }), false);
expect('basemap pickedComps of a number between two', basemap({ isPick: true, pickedComps: [1.5] }), false);
expect('basemap pickedComps as strings', basemap({ isPick: true, pickedComps: ['1'] }), false);
expect('basemap pickedComps as a number', basemap({ isPick: true, pickedComps: 1 }), false);
const lens = (value: unknown, inside: object = { isLens: true }) => ({ map: { layerRefs: [{ dataRef: 't' }, { dataRef: 'inside', ...inside }], lens: value } });
expect('lens at a box in degrees', lens({ bbox: [-71.09, 42.34, -71.06, 42.36] }), true);
expect('lens at the extent of a table', lens({ dataRef: 'region' }), true);
expect('lens left out', lens({ dataRef: 'region', isSkip: true }), true);
expect("lens of another map", lens('before'), true);
expect('lens without a layer in it', lens({ dataRef: 'region' }, {}), true);
expect('lens without a place', lens({}), false);
expect('lens left out without a place', lens({ isSkip: true }), false);
expect('lens at two places', lens({ bbox: [-71.09, 42.34, -71.06, 42.36], dataRef: 'region' }), false);
expect('lens of a map without a name', lens(''), false);
expect('lens at the extent of no table', lens({ dataRef: '' }), false);
expect('lens with a key of another name', lens({ dataRef: 'region', bounds: [0, 0, 1, 1] }), false);
expect('lens at three edges', lens({ bbox: [-71.09, 42.34, -71.06] }), false);
expect('lens past a pole', lens({ bbox: [-71.09, 42.34, -71.06, 95] }), false);
expect('lens isSkip as a string', lens({ dataRef: 'region', isSkip: 'yes' }), false);
expect('lens as true', lens(true), false);
expect('layer isLens as a string', lens({ dataRef: 'region' }, { isLens: 'yes' }), false);
expect('layer buildingsZeroHeight', layer({ buildingsZeroHeight: true }), true);
expect('layer buildingsZeroHeight as a string', layer({ buildingsZeroHeight: 'yes' }), false);
expect('layer skippedComps', layer({ skippedComps: [2, 5] }), true);
expect('layer skippedComps of a negative position', layer({ skippedComps: [-1] }), false);
expect('layer skippedComps of a position between two', layer({ skippedComps: [0.5] }), false);
expect('layer skippedComps as a number', layer({ skippedComps: 2 }), false);
expect('layer shown in the legend', layer({ getFnv: 'v', legend: true }), true);
expect('layer legend as a string', layer({ legend: 'yes' }), false);
expect('scaled road widths', layer({ widthScale: 2.5 }), true);
expect('zero width multiplier', layer({ widthScale: 0 }), false);
expect('scaled and fixed widths', layer({ widthScale: 2, width: 3 }), false);
expect('table formats', { plot: { ...plot, mark: 'table', columnFormats: { x: ',.0f' } } }, true);
expect('invalid table format', { plot: { ...plot, mark: 'table', columnFormats: { x: 'bad' } } }, false);
expect('layer widths by feature', layer({ layerType: 'roads', widthBy: 'compute.width' }), true);
expect('layer widthBy with width', layer({ widthBy: 'lanes', width: 4 }), false);
expect('layer widthBy empty', layer({ widthBy: '' }), false);
expect('layer widthBy as a number', layer({ widthBy: 3 }), false);
expect('layer drawn as another type', layer({ layerType: 'parks' }), true);
expect('layer drawn as a type autk-map does not know', layer({ layerType: 'rivers' }), false);
expect('layer drawn as windows', layer({ layerType: 'windows', getFnv: 'share' }), true);
expect('layer of windows that replaces buildings', layer({ layerType: 'windows', replaces: 'building_id' }), true);
expect('replaces on a layer of no type', layer({ replaces: 'building_id' }), false);
expect('replaces on a layer of points', layer({ layerType: 'points', replaces: 'building_id' }), false);
expect('replaces with an empty name', layer({ layerType: 'windows', replaces: '' }), false);
expect('replaces as true', layer({ layerType: 'windows', replaces: true }), false);
const marked = (mark: unknown, more: Record<string, unknown> = {}) => layer({ mark, ...more });
for (const mark of [
    {}, { width: 'n', alignment: 'left', offset: 6 }, { orientation: 'perpendicular', height: { column: 'n', domain: [0, 5], range: [0, 9] }, width: 1 },
    { method: 'rect', orientation: 'upright', height: 'n' }, { dash: 'n' }, { dash: { column: 'n', domain: [0, 5], patterns: [[1, 2], [3, 4]] } },
    { squiggle: 'n' }, { squiggle: { column: 'n', lengths: [20, 5], reach: 4 } }, { method: 'matrix', cells: ['a', 'b'], rows: 2, columns: 1, height: 11 },
    { chart: { type: 'ring', columns: ['a', 'b'], inner: 4, outer: 9, scale: 'each' } },
    { chart: { type: 'lines', series: { a: ['x', 'y'] }, length: 50, height: 10, domain: [0, 5], width: 1 } }, { chart: { type: 'dots', series: { a: ['x', 'y'] } } },
]) expect(`layer with the mark ${JSON.stringify(mark)}`, marked(mark), true);
for (const mark of [
    'bar', { heigth: 'n' }, { color: 'n' }, { method: 'bar' }, { orientation: 'vertical' }, { alignment: 'middle' }, { offset: '6' }, { height: true }, { height: { column: 'n', rnage: [0, 1] } },
    { width: { range: [0, 1] } }, { width: { column: 'n', domain: [1] } }, { dash: 3 }, { dash: { column: 'n', patterns: [[1]] } }, { dash: { column: 'n', range: [0, 1] } },
    { squiggle: { lengths: [20] } }, { squiggle: { column: 'n', lengths: [] } }, { cells: 'a' }, { cells: [] }, { rows: 0.5 }, { columns: 0 },
    { chart: 'ring' }, { chart: { type: 'pie', columns: ['a'] } }, { chart: { columns: ['a'] } }, { chart: { type: 'ring' } }, { chart: { type: 'ring', columns: ['a'], series: { a: ['b'] } } },
    { chart: { type: 'ring', columns: ['a'], scale: 'some' } }, { chart: { type: 'lines' } }, { chart: { type: 'dots', series: { a: 'b' } } }, { chart: { type: 'lines', series: { a: ['b', 'c'] }, inner: 4 } },
]) expect(`layer with the mark ${JSON.stringify(mark)}`, marked(mark), false);
for (const more of [{ width: 3 }, { widthBy: 'lanes' }, { widthScale: 2 }, { layerType: 'windows' }]) expect(`mark with ${JSON.stringify(more)}`, marked({}, more), false);
expect('mark on roads, colored by one of its columns', marked({ method: 'matrix', cells: ['a'] }, { layerType: 'roads', getFnv: 'level', legend: true, stroke: '#ffffff' }), true);
expect('flat mark in the lens', marked({ orientation: 'perpendicular' }, { isLens: true }), true);
expect('upright mark in the lens', marked({ orientation: 'upright' }, { isLens: true }), false);
expect('upright mark out of the lens', marked({ orientation: 'upright' }, { isLens: false }), true);
expect('a geojson source of windows, which only a layer draws', { data: [{ type: 'geojson', outputTableName: 'g', geojsonFileUrl: 'g.json', layerType: 'windows' }] }, false);
expect('map without its controls', { map: { ...layers, showUi: false } }, true);
expect('map showUi as a string', { map: { ...layers, showUi: 'no' } }, false);
expect('map without its legend, with its menu', { map: { ...layers, showUi: { legend: false } } }, true);
expect('map without its menu, with its legend', { map: { ...layers, showUi: { menu: false, legend: true } } }, true);
expect('map showUi as an empty object', { map: { ...layers, showUi: {} } }, true);
expect('building summary', { map: { ...layers, buildingAnalysis: { type: 'summary', buildings: 'city' } } }, true);
expect('building visibility', { map: { ...layers, buildingAnalysis: { type: 'visibility', buildings: 'city' } } }, true);
expect('view score without water', { map: { ...layers, buildingAnalysis: { type: 'viewScore', buildings: 'city', parks: 'p' } } }, false);
expect('map selection editor', { map: { ...layers, showUi: { legend: false, selection: true } } }, true);
expect('map showUi with another control', { map: { ...layers, showUi: { unknown: true } } }, false);
expect('short region', { map: { ...layers, regions: [{ name: 'r', color: '#123456', ring: [[0, 0]] }] } }, false);
const trips = { dataRef: 'rides', origin: ['x', 'y'], destination: ['u', 'v'] };
const withSummary = (tripSummary: object) => ({ map: { ...layers, flowData: { ...trips, tripSummary } } });
expect('trip summary', withSummary({ hour: 'h', durationSeconds: 'd', fareUsd: 'f' }), true);
expect('missing fare', withSummary({ hour: 'h', durationSeconds: 'd' }), false);
expect('missing endpoint', { map: { ...layers, flowData: { dataRef: 'trips', origin: ['x', 'y'] } } }, false);
expect('map showUi legend as a string', { map: { ...layers, showUi: { legend: 'no' } } }, false);
expect('map showUi menu as a number', { map: { ...layers, showUi: { menu: 0 } } }, false);
const styleColors = {
    background: '#102030', surface: '#203040', parks: '#2ca02c', water: '#1f77b4', roads: '#7f7f7f',
    buildings: '#8c564b', points: '#e377c2', polylines: '#bcbd22', polygons: '#D62728',
};
expect('map style by name', { map: { ...layers, style: 'light' } }, true);
expect('map style of its own colors', { map: { ...layers, style: styleColors } }, true);
expect('map style without a parks color', { map: { ...layers, style: Object.fromEntries(Object.entries(styleColors).filter(([key]) => key !== 'parks')) } }, false);
expect('map style with a color by name', { map: { ...layers, style: { ...styleColors, water: 'blue' } } }, false);
expect('map style with a short hex color', { map: { ...layers, style: { ...styleColors, roads: '#777' } } }, false);
expect('map style as a number', { map: { ...layers, style: 3 } }, false);
expect('map highlight and invalid-value colors', { map: { ...layers, highlightColor: '#ff7f0e', invalidValueColor: '#BFBFBF' } }, true);
expect('map highlightColor by name', { map: { ...layers, highlightColor: 'orange' } }, false);
expect('map invalidValueColor as short hex', { map: { ...layers, invalidValueColor: '#f0f' } }, false);
expect('layout with an unknown type', { map: layers, layout: { type: 'diagonal' } }, false);
expect('layout grid with zero columns', { map: layers, layout: { type: 'grid', columns: 0 } }, false);
expect('layout grid with columns that are not a whole number', { map: layers, layout: { type: 'grid', columns: 2.5 } }, false);
expect('layout with a negative gap', { map: layers, layout: { gap: -1 } }, false);
expect('map with an empty id', { map: { ...layers, id: '' } }, false);
expect('plot with an empty id', { plot: { ...plot, mark: 'scatter', id: '' } }, false);
expect('link without a source', { map: layers, links: [{ target: 'm' }] }, false);
expect('link without a target', { map: layers, links: [{ source: 'p' }] }, false);
expect('link with an empty layer', { map: layers, links: [{ source: 'p', target: 'm', layer: '' }] }, false);
expect('links as an object', { map: layers, links: { source: 'p', target: 'm' } }, false);

// Plot keys, valid and refused. Keys the schema does not name are allowed, so each refused form is valid until its
// key is typed.
const plotWith = (fields: Record<string, unknown>, mark = 'bar') => ({ plot: { ...plot, mark, color: 'b', ...fields } });
expect('plot color schemes', plotWith({ colorMapInterpolator: 'interpolateViridis', categoricalColorMapInterpolator: 'schemeTableau10' }), true);
expect('plot diverging scheme', plotWith({ colorMapInterpolator: 'interpolateRdBu' }, 'scatter'), true);
expect('plot colorMapInterpolator of categories', plotWith({ colorMapInterpolator: 'schemeSet1' }), false);
expect('plot categoricalColorMapInterpolator of numbers', plotWith({ categoricalColorMapInterpolator: 'interpolateBlues' }, 'scatter'), false);
expect('plot with an unknown color scheme', plotWith({ colorMapInterpolator: 'rainbow' }), false);
expect('plot color range', plotWith({ colorMapRange: [0, 60] }), true);
expect('plot color domain', plotWith({ colorMapDomain: ['oak', 'elm'] }, 'parallel-coordinates'), true);
expect('plot percentile normalization', plotWith({ normalization: { mode: 'percentile', lowerPercentile: 5, upperPercentile: 95 } }), true);
expect('plot min-max normalization with a range', plotWith({ normalization: { mode: 'minMax' }, colorMapRange: [-1, 1] }, 'scatter'), true);
expect('plot colorMapRange with one number', plotWith({ colorMapRange: [0] }), false);
expect('plot colorMapRange with three numbers', plotWith({ colorMapRange: [0, 5, 10] }), false);
expect('plot colorMapRange with a string', plotWith({ colorMapRange: [0, '10'] }), false);
expect('plot colorMapRange as a number', plotWith({ colorMapRange: 10 }), false);
expect('plot colorMapRange with low equal to high', plotWith({ colorMapRange: [5, 5] }), false);
expect('plot colorMapRange with colorMapDomain', plotWith({ colorMapRange: [0, 10], colorMapDomain: ['a', 'b'] }), false);
expect('plot colorMapRange with an empty colorMapDomain', plotWith({ colorMapRange: [0, 10], colorMapDomain: [] }, 'scatter'), false);
expect('plot colorMapDomain as a string', plotWith({ colorMapDomain: 'oak' }), false);
expect('plot colorMapDomain with a number', plotWith({ colorMapDomain: ['oak', 3] }), false);
expect('plot normalization of an unknown mode', plotWith({ normalization: { mode: 'log' } }), false);
expect('plot normalization without a mode', plotWith({ normalization: { lowerPercentile: 5 } }), false);
expect('plot normalization as a string', plotWith({ normalization: 'percentile' }), false);
expect('plot tick formats', plotWith({ tickFormats: ['.2f', '.0%'] }, 'scatter'), true);
expect('plot tick formats with fill, sign, symbol, width, comma, precision and trim', plotWith({ tickFormats: ['x^10', '+$,.2~f'] }), true);
expect('plot tick formats empty, as d3-format reads them', plotWith({ tickFormats: ['', ''] }, 'parallel-coordinates'), true);
expect('plot tick formats with one specifier', plotWith({ tickFormats: ['~s'] }, 'scatter'), false);
expect('plot tick formats with three specifiers', plotWith({ tickFormats: ['~s', '~s', '~s'] }), false);
expect('plot tick formats as a string', plotWith({ tickFormats: '~s' }), false);
expect('plot tick format d3-format cannot read', plotWith({ tickFormats: ['~s', '%%'] }), false);
expect('plot tick format as a number', plotWith({ tickFormats: [2, '~s'] }), false);
expect('plot axis titles', plotWith({ axisLabels: ['Area', 'Neighborhoods'] }), true);
expect('plot axis title for the first axis only', plotWith({ axisLabels: ['Area'] }, 'table'), true);
expect('plot axis titles as a string', plotWith({ axisLabels: 'Area' }), false);
expect('plot axis title as a number', plotWith({ axisLabels: ['Area', 3] }), false);
expect('plot axis titles alike', plotWith({ axisLabels: ['Area', 'Area'] }, 'scatter'), false);
const shares = { startsWith: 'share_', domain: [0, 1], except: ['water'] };
expect('parallel coordinates over a group of columns', plotWith({ axis: [shares] }, 'parallel-coordinates'), true);
expect('parallel coordinates over a column and a group without ends', plotWith({ axis: ['a', { startsWith: 'share_' }] }, 'parallel-coordinates'), true);
expect('table over a column and a group', plotWith({ axis: ['a', { startsWith: 'share_', except: [] }] }, 'table'), true);
expect('table over a group with ends', plotWith({ axis: [shares] }, 'table'), false);
for (const mark of ['scatter', 'bar'])
    expect(`${mark} over a group of columns`, plotWith({ axis: ['a', { startsWith: 'share_' }] }, mark), false);
expect('group of columns without its text', plotWith({ axis: [{ except: ['water'] }] }, 'parallel-coordinates'), false);
expect('group of columns with an empty text', plotWith({ axis: [{ startsWith: '' }] }, 'table'), false);
expect('group of columns with another key', plotWith({ axis: [{ startsWith: 'share_', exclude: ['water'] }] }, 'parallel-coordinates'), false);
expect('group of columns with one end', plotWith({ axis: [{ ...shares, domain: [0] }] }, 'parallel-coordinates'), false);
expect('group of columns with equal ends', plotWith({ axis: [{ ...shares, domain: [1, 1] }] }, 'parallel-coordinates'), false);
expect('group of columns with ends as strings', plotWith({ axis: [{ ...shares, domain: ['0', '1'] }] }, 'parallel-coordinates'), false);
expect('group of columns with except as a string', plotWith({ axis: [{ ...shares, except: 'water' }] }, 'parallel-coordinates'), false);
expect('plot selection', plotWith({ selection: [0, 3] }, 'scatter'), true);
expect('plot empty selection', plotWith({ selection: [] }), true);
expect('plot selection of a negative row', plotWith({ selection: [-1] }), false);
expect('plot selection of a row between two', plotWith({ selection: [1.5] }), false);
expect('plot selection as strings', plotWith({ selection: ['1'] }, 'table'), false);
expect('plot selection as a number', plotWith({ selection: 1 }), false);
expect('plot mark and highlight colors', plotWith({ markColor: '#2ca02c', highlightColor: '#D62728' }), true);
expect('plot mark color by name', plotWith({ markColor: 'red' }), false);
expect('plot highlight color as short hex', plotWith({ highlightColor: '#f00' }, 'table'), false);
expect('plot mark color as a number', plotWith({ markColor: 3 }, 'scatter'), false);
expect('plot width in pixels', plotWith({ width: 420, height: 300 }), true);
expect("plot width 'auto', the width of its element", plotWith({ width: 'auto', height: 300 }, 'scatter'), true);
expect('plot width of another word', plotWith({ width: 'full' }), false);
expect('plot width in pixels written as a string', plotWith({ width: '420' }, 'table'), false);
expect('plot width of 0', plotWith({ width: 0 }), false);
expect('plot width below 0', plotWith({ width: -120, height: 300 }, 'scatter'), false);
expect('plot height of 0', plotWith({ height: 0 }), false);
expect('plot height below 0', plotWith({ width: 'auto', height: -1 }, 'table'), false);
expect('plot height under a pixel, above 0', plotWith({ width: 'auto', height: 0.5 }), true);

// Each layer styling option is documented in the schema.
const layerProperties = schema.definitions?.MapLayerSpec?.properties ?? {};
for (const key of ['title', 'color', 'width', 'pointSize', 'stroke', 'colorMapCenter', 'colorMapReverse', 'colorMapRange', 'transferFunction']) {
    const description = layerProperties[key]?.description;
    if (typeof description !== 'string' || description.trim() === '') {
        failures++;
        console.error(`FAIL MapLayerSpec.${key} has no description in the schema`);
    }
}
// So is the OSM bbox.
const bboxDescription = schema.definitions?.OsmBoundingBoxArea?.properties?.bbox?.description;
if (typeof bboxDescription !== 'string' || bboxDescription.trim() === '') {
    failures++;
    console.error('FAIL OsmBoundingBoxArea.bbox has no description in the schema');
}
// So is every key 5.0.0 adds or renames, and every key added since. A path of keys from a definition is followed through `$ref`, each branch of
// `anyOf` and `allOf` (a discriminated union's `then`) and an array's `items`. The key must be reached at least once,
// and carry a description everywhere it is reached; an empty path checks the definition itself.
type SchemaNode = Record<string, any>;
function objectsOf(node: SchemaNode | SchemaNode[] | undefined): SchemaNode[] {
    if (Array.isArray(node)) return node.flatMap(objectsOf);
    if (!node || typeof node !== 'object') return [];
    if (typeof node.$ref === 'string')
        return objectsOf(schema.definitions?.[decodeURIComponent(node.$ref.replace('#/definitions/', ''))]);
    const branches = [...(node.anyOf ?? []), ...(node.allOf ?? []), node.then, node.else, node.items];
    return [...(node.properties ? [node] : []), ...branches.flatMap(objectsOf)];
}
function keysAt(definition: string, path: string): SchemaNode[] {
    let nodes: SchemaNode[] = [schema.definitions?.[definition]].filter((node) => node !== undefined);
    for (const key of path ? path.split('.') : [])
        nodes = objectsOf(nodes).map((node) => node.properties?.[key]).filter((node) => node !== undefined);
    return nodes;
}
const newKeys: Array<[string, string[]]> = [
    ['UrbanSpec', [
        'layout', 'layout.type', 'layout.columns', 'layout.gap',
        'links', 'links.source', 'links.target', 'links.layer',
        'map.id', 'map.workspace', 'map.camera', 'map.camera.zoom', 'map.camera.pitch', 'map.camera.bearing',
        'plot.id', 'plot.workspace', 'data.workspace', 'compute.workspace',
    ]],
    ['WorkspaceName', ['']],
    ['CustomDataSourceSpec', ['layerType']],
    ['GeoTiffDataSourceSpec', ['geotiffFileUrl', 'coordinateFormat', 'maxRasterCells', 'resampleMethod']],
    ['JoinSourceSpec', ['dataRef', 'joinDataRef', 'near.useCentroid']],
    ['HeatmapSourceSpec', ['joinDataRef', 'near.useCentroid']],
    ['GpgpuComputeSpec', ['type', 'wgslFunction', 'outputTableName', 'layerType']],
    ['RenderComputeSpec', [
        'type', 'outputTableName', 'layerType', 'tileSize',
        'layers', 'layers.id', 'layers.dataRef', 'layers.type', 'layers.objectIdProperty',
        'viewpoints', 'viewpoints.dataRef', 'viewpoints.strategy', 'viewpoints.strategy.floors',
        'viewpoints.sampling', 'viewpoints.sampling.directions', 'viewpoints.sampling.azimuthOffsetDeg',
        'viewpoints.sampling.pitchDeg',
        'aggregation', 'aggregation.includeBackground', 'aggregation.backgroundLayerType',
        'camera', 'camera.fov', 'camera.clip', 'camera.clip.near', 'camera.clip.far',
    ]],
    ['OsmDataSourceSpec', ['tagSets', 'tagSets.name', 'tagSets.type', 'tagSets.tags', 'tagSets.tags.key', 'tagSets.tags.value']],
    ['OsmTagSet', ['']],
    ['OsmTagFilter', ['']],
    ['UrbanSpec', ['workspaces', 'workspaces.name', 'workspaces.coordinateFormat', 'workspaces.precisionGrid']],
    ['WorkspaceSpec', ['']],
    ['SqlSourceSpec', ['', 'query', 'layerType']],
    ['HeatmapSourceSpec', ['groupBy.normalize']],
    ['OsmDataSourceSpec', ['forceRefresh', 'autoLoadLayers.coordinateFormat']],
    ['MapLayerSpec', ['osmElements']],
    ['UrbanSpec', ['plot.osmElements']],
    ['UpdateSourceSpec', ['', 'workspace', 'dataRef', 'strategy', 'idColumn', 'geojsonObject', 'jsonObject']],
    ['DropSourceSpec', ['', 'workspace', 'dataRef']],
    ['UrbanSpec', ['plot.color', 'plot.colorMapInterpolator', 'plot.categoricalColorMapInterpolator']],
    ['UrbanSpec', ['plot.normalization', 'plot.colorMapRange', 'plot.colorMapDomain']],
    ['UrbanSpec', ['plot.tickFormats']],
    ['UrbanSpec', ['plot.axisLabels']],
    ['UrbanSpec', ['plot.selection']],
    ['UrbanSpec', ['plot.markColor', 'plot.highlightColor']],
    ['UrbanSpec', ['plot.width', 'plot.height']],
    ['UrbanSpec', ['map.terrain', 'map.terrain.dataRef', 'map.terrain.band']],
    ['TerrainSpec', ['']],
    ['MapLayerSpec', ['pickedComps', 'isPick']],
    ['UrbanSpec', ['map.basemap.isPick', 'map.basemap.pickZoom', 'map.basemap.pickedComps']],
    ['BasemapSpec', ['']],
    ['MapLayerSpec', ['buildingsZeroHeight']],
    ['MapLayerSpec', ['layerType']],
    ['MapLayerSpec', ['skippedComps']],
    ['MapLayerSpec', ['widthBy']],
    ['MapLayerSpec', ['legend']],
    ['UrbanSpec', ['map.showUi']],
    ['UrbanSpec', ['map.showUi.menu', 'map.showUi.legend']],
    ['MapUiSpec', ['']],
    ['UrbanSpec', ['map.style', 'map.highlightColor', 'map.invalidValueColor']],
    ['MapStyleColors', ['', 'background', 'surface', 'parks', 'water', 'roads', 'buildings', 'points', 'polylines', 'polygons']],
    ['UrbanSpec', ['map.camera.center']],
    ['UrbanSpec', ['map.camera.motion', 'map.camera.motion.type', 'map.camera.motion.amount', 'map.camera.motion.seconds', 'map.camera.motion.pan']],
    ['CameraMotionStep', ['']],
    ['WindowsComputeSpec', ['', 'type', 'workspace', 'dataRef', 'floors', 'rowHeight', 'indexColumnName', 'columns', 'outputTableName', 'layerType']],
    ['MapLayerSpec', ['replaces']],
    ['ClustersComputeSpec', ['', 'type', 'workspace', 'dataRef', 'outputColumnName', 'outputTableName', 'layerType']],
    ['GpgpuComputeSpec', ['writeBack']],
    ['RenderComputeSpec', ['writeBack']],
    ['WindowsComputeSpec', ['writeBack']],
    ['ClustersComputeSpec', ['writeBack']],
    ['SourcePhase', ['']],
    ...['OsmDataSourceSpec', 'CsvDataSourceSpec', 'JsonDataSourceSpec', 'CustomDataSourceSpec', 'GeoTiffDataSourceSpec', 'HeatmapSourceSpec',
        'JoinSourceSpec', 'SqlSourceSpec', 'UpdateSourceSpec', 'DropSourceSpec', 'StreetsSourceSpec', 'NearbySourceSpec',
        'CornersSourceSpec'].map((definition): [string, string[]] => [definition, ['after']]),
    ['UrbanSpec', [
        'map.camera.fitBounds', 'map.camera.route', 'map.terrain.tileSource', 'map.showUi.selection', 'map.params',
        'map.regions', 'map.flows', 'map.flowData', 'map.buildingAnalysis', 'links.action',
        'plot.series', 'plot.scales', 'plot.scales.x', 'plot.scales.y', 'plot.scales.dimensions', 'plot.scales.x.domain',
        'plot.filter', 'plot.topK', 'plot.topK.k', 'plot.topK.others', 'plot.annotations',
    ]],
    ['MapLayerSpec', ['isLens']],
    ['UrbanSpec', ['map.lens', 'map.lens.bbox', 'map.lens.dataRef', 'map.lens.isSkip']],
    ['LensSpec', ['']],
    ['UrbanSpec', ['map.camera.standAt']],
    ['CameraStand', ['', 'dataRef', 'key', 'picked', 'direction', 'direction.bearing', 'direction.pitch', 'direction.vector', 'fov']],
    ['StandingDirection', ['']],
    ['RenderLayerSpec', ['classProperty']],
    ['RenderViewpointsSpec', ['', 'direction', 'direction.bearing', 'direction.pitch', 'direction.vector', 'direction.turns']],
    ['ViewDirection', ['']],
    ['RenderAggregationSpec', ['', 'by']],
    ['RenderCameraSpec', ['']],
    ['ImpactComputeSpec', [
        '', 'type', 'workspace', 'outputTableName', 'layerType', 'writeBack', 'layers', 'layers.id', 'layers.dataRef', 'layers.afterRef', 'layers.type',
        'layers.objectIdProperty', 'layers.classProperty', 'viewpoints', 'aggregation', 'limit', 'limit.classes', 'limit.looks', 'limit.pixels', 'camera', 'tileSize',
    ]],
    ['ImpactLayerSpec', ['']],
    ['ImpactLimitSpec', ['']],
    ['ShadeComputeSpec', ['', 'type', 'workspace', 'outputTableName', 'layerType', 'writeBack', 'layers', 'sun', 'receivers', 'by', 'measures', 'aggregation', 'resolution']],
    ['ShadeLayerSpec', ['', 'id', 'dataRef', 'type', 'objectIdProperty', 'heightScale']],
    ['SunStepsSpec', ['', 'dataRef', 'workspace', 'tolerance', 'azimuth', 'elevation', 'minutes', 'day']],
    ['ShadeReceiversSpec', ['', 'dataRef', 'objectIdProperty', 'strategy']],
    ['ShadeStrategySpec', ['', 'type', 'spacing', 'normal']],
    ['ShadeCastersSpec', ['', 'type', 'rule', 'points']],
    ['ShadeMeasure', ['']],
    ['CameraRoute', ['', 'path', 'bbox', 'driveSeconds', 'turnSeconds', 'riseSeconds', 'eyeHeight', 'lookAhead']],
    ['TerrainTileSpec', ['', 'tileSource']],
    ['MapLayerSpec', ['widthScale', 'pointSizeUnits', 'rgbBands']],
    ['HeatmapSourceSpec', ['smoothingSigma']],
    ['MapParam', ['', 'name', 'target', 'layer', 'value']],
    ['NamedRegionSpec', ['', 'name', 'color', 'ring']],
    ['NamedFlowSpec', ['', 'name', 'color', 'from', 'to', 'a', 'b']],
    ['FlowDataSpec', [
        '', 'dataRef', 'origin', 'destination', 'limit',
        'tripSummary', 'tripSummary.hour', 'tripSummary.durationSeconds', 'tripSummary.fareUsd',
    ]],
    ['BuildingAnalysisSpec', ['', 'type', 'buildings', 'parks', 'water']],
    ['PlotFilter', ['', 'attribute', 'op', 'value']],
    ['PlotAnnotation', ['', 'id', 'label', 'color', 'type', 'x', 'y', 'fit', 'series']],
    ['TablePlotSpec', ['columnFormats']],
    ['BubblePlotSpec', ['', 'mark', 'axis']],
    ['DensityPlotSpec', [
        '', 'mark', 'axis', 'transform', 'transform.preset', 'transform.options', 'transform.options.bandwidth',
        'transform.options.points',
    ]],
    ['SlicePlotSpec', [
        '', 'mark', 'axis', 'transform', 'transform.preset', 'transform.options', 'transform.options.reducer',
        'transform.options.value',
    ]],
    ['BoxPlotSpec', ['', 'mark', 'axis', 'transform']],
    ['HexbinPlotSpec', ['', 'mark', 'axis', 'transform']],
    ['AxisGroup', ['', 'startsWith', 'domain', 'except']],
    ['TableColumnGroup', ['', 'startsWith', 'except']],
    ['StreetsSourceSpec', ['', 'dataRef', 'at', 'density', 'lengths', 'middle', 'turnAt']],
    ['NearbySourceSpec', ['', 'workspace', 'dataRef', 'joinDataRef', 'distance', 'nearest', 'around', 'sum', 'mean', 'min', 'max']],
    ['CornersSourceSpec', ['', 'dataRef', 'mean']],
    ['ColumnScale', ['', 'column', 'domain', 'range']],
    ['MapLayerSpec', ['mark']],
    ['MarkSpec', [
        '', 'method', 'orientation', 'alignment', 'offset', 'width', 'width.column', 'height', 'dash', 'squiggle', 'cells', 'rows', 'columns',
        'chart', 'chart.columns', 'chart.series',
    ]],
    ['DashScale', ['', 'column', 'domain', 'patterns']],
    ['SquiggleScale', ['', 'column', 'domain', 'lengths', 'reach']],
    ['RingChart', ['', 'columns', 'inner', 'outer', 'scale']],
    ['SeriesChart', ['', 'series', 'length', 'height', 'domain', 'width']],
];
for (const [definition, paths] of newKeys) {
    for (const path of paths) {
        const name = path ? `${definition}.${path}` : definition;
        const nodes = keysAt(definition, path);
        if (nodes.length === 0) {
            failures++;
            console.error(`FAIL ${name} is not in the schema`);
        } else if (nodes.some((node) => typeof node.description !== 'string' || node.description.trim() === '')) {
            failures++;
            console.error(`FAIL ${name} has no description in the schema`);
        }
    }
}

// A heatmap's groupBy entry requires aggregateFn, which every run refuses an entry without, while a join's entry keeps it
// optional, as it was.
for (const [definition, required] of [['HeatmapSourceSpec', ['column', 'aggregateFn']], ['JoinSourceSpec', ['column']]] as const) {
    const entries = objectsOf(keysAt(definition, 'groupBy'));
    if (entries.length !== 1 || JSON.stringify(entries[0].required) !== JSON.stringify(required)) {
        failures++;
        console.error(`FAIL ${definition}.groupBy's entry requires ${JSON.stringify(entries.map((entry) => entry.required))}, not ${JSON.stringify(required)}`);
    }
}

if (checked === 0) {
    failures++;
    console.error('FAIL no gallery specs were found');
}
console.log(`${checked} gallery specs checked, ${failures} failure(s)`);
process.exit(failures ? 1 : 0);
