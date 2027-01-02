// Unit tests for a layer with a `mark`: what a run refuses of it by its keys alone, which tables it is drawn of, and the marks
// that take the place of the table's rows, which the package autk-streets shapes. Run with
//   npm run test:unit
import assert from 'node:assert/strict';
import type { Feature, Geometry } from 'geojson';
import type { MapLayerSpec, MapSpec, MarkSpec } from '@urban-toolkit/the-urban-grammar';
import { markedTableRefusal, markRefusal, marksOf } from '../../adapters/autk/src/street-marks.ts';
import { createMapAdapter as createDeckGlMapAdapter } from '../../adapters/deckgl/src/adapters/map.ts';

const tests: Array<[string, () => void | Promise<void>]> = [];
const test = (name: string, fn: () => void | Promise<void>) => tests.push([name, fn]);

/** Why a run refuses a layer of pieces of street with `mark`, and with `layer` beside it. */
const refusal = (mark: unknown, layer: Partial<MapLayerSpec> = {}) => markRefusal({ dataRef: 'pieces', mark: mark as MarkSpec, ...layer });

test('takes every mark the grammar names, and a layer without one', () => {
    assert.equal(markRefusal({ dataRef: 'pieces', width: 3, isLens: true }), undefined);
    for (const mark of [
        {}, { width: 'n', alignment: 'left', offset: 6 }, { orientation: 'perpendicular', height: { column: 'n', domain: [0, 5], range: [0, 9] } }, { method: 'rect', orientation: 'upright', height: 20 },
        { dash: 'n' }, { dash: { column: 'n', patterns: [[1, 2], [3, 4]] } }, { squiggle: { column: 'n', domain: [0, 9], lengths: [20, 5], reach: 4 } }, { method: 'matrix', cells: ['a', 'b'], rows: 2, columns: 1 },
        { chart: { type: 'ring', columns: ['a', 'b'], inner: 4, outer: 9, scale: 'each' } }, { chart: { type: 'lines', series: { a: ['x', 'y'] }, length: 50, height: 10, domain: [0, 5], width: 1 } }, { chart: { type: 'dots', series: {} } },
    ]) assert.equal(refusal(mark), undefined, JSON.stringify(mark));
});

test('refuses a key a mark does not know, and a value its key does not take, saying what it takes', () => {
    const refused = (mark: unknown, message: string) => assert.equal(refusal(mark), message);
    refused('bar', 'mark must say what the marks look like, as in { "method": "rect" }, not "bar".');
    refused({ heigth: 'n' }, 'mark has no key "heigth": it takes method, orientation, alignment, offset, width, height, dash, squiggle, cells, rows, columns and chart.');
    refused({ color: 'n' }, 'mark has no key "color": it takes method, orientation, alignment, offset, width, height, dash, squiggle, cells, rows, columns and chart.');
    refused({ method: 'bar' }, 'mark.method must be one of line, rect, matrix, not "bar".');
    refused({ orientation: 'vertical' }, 'mark.orientation must be one of parallel, perpendicular, upright, not "vertical".');
    refused({ offset: '6' }, 'mark.offset must be a number of meters, not "6".');
    refused({ width: '' }, 'mark.width must be a number of meters, a column or { column, domain, range }, not "".');
    refused({ height: { column: 'n', rnage: [0, 1] } }, 'mark.height has no key "rnage": it takes column, domain and range.');
    refused({ height: { range: [0, 1] } }, 'mark.height.column must be the name of a column, not undefined.');
    refused({ width: { column: 'n', domain: [1] } }, 'mark.width.domain must be two numbers, not [1].');
    refused({ dash: 3 }, 'mark.dash must be a column or { column, domain, patterns }, not 3.');
    refused({ dash: { column: 'n', patterns: [[1]] } }, 'mark.dash.patterns must be a list of pairs, a dash and its gap, not [[1]].');
    refused({ squiggle: { column: 'n', range: [0, 1] } }, 'mark.squiggle has no key "range": it takes column, domain, lengths and reach.');
    refused({ method: 'matrix', cells: 'a' }, 'mark.cells must be a list of columns, not "a".');
    refused({ method: 'matrix', cells: ['a'], rows: 0.5 }, 'mark.rows must be a whole number above 0, not 0.5.');
    refused({ chart: { type: 'pie', columns: ['a'] } }, 'mark.chart must be a chart whose type is one of ring, lines, dots, not {"type":"pie","columns":["a"]}.');
    refused({ chart: { type: 'ring' } }, 'mark.chart.columns must be a list of columns, not undefined.');
    refused({ chart: { type: 'ring', columns: ['a'], series: {} } }, 'mark.chart has no key "series": it takes type, columns, inner, outer and scale.');
    refused({ chart: { type: 'lines', columns: ['a'] } }, 'mark.chart has no key "columns": it takes type, series, length, height, domain and width.');
    refused({ chart: { type: 'dots', series: { a: 'b' } } }, 'mark.chart.series must be a list of columns for the name of each series, not {"a":"b"}.');
});

test('refuses a mark beside what draws the rows themselves, and an upright one in the lens', () => {
    for (const [key, value] of [['width', 3], ['widthBy', 'lanes'], ['widthScale', 2]] as const)
        assert.equal(refusal({}, { [key]: value }), `${key} is for the lines of a table, and the layer draws marks in their place: set mark.width instead.`);
    assert.equal(refusal({}, { layerType: 'windows' }), 'layerType "windows" and mark each draw something in place of the table\'s rows: take one of them out.');
    assert.equal(refusal({ orientation: 'upright' }, { isLens: true }), 'the lens cuts what lies flat, and an upright mark stands up: take isLens out of the layer, or give the mark another orientation.');
    assert.equal(refusal({ orientation: 'upright' }, { isLens: false }), undefined);
    assert.equal(refusal({ orientation: 'perpendicular' }, { isLens: true }), undefined);
});

const noMarks = (why: string) => `marks are drawn along lines and at points, and ${why}: give the layer pieces of street, which a source of type "streets" makes, or their corners, which one of type "corners" does.`;

test('draws marks of a table of lines or of points, and refuses any other by its type', () => {
    for (const type of ['polylines', 'roads', 'points', undefined] as const) assert.equal(markedTableRefusal('pieces', type), undefined, type);
    for (const type of ['polygons', 'surface', 'buildings', 'raster', 'windows'] as const) assert.equal(markedTableRefusal('blocks', type), noMarks(`"blocks" is a ${type} table`));
});

/** Rows in a UTM zone, whose meter is one on the ground but for a part in three thousand. */
const at = (x: number, y: number) => [583330 + x, 4507340 + y];
const row = (geometry: Geometry, properties: Record<string, unknown>): Feature => ({ type: 'Feature', geometry, properties });
const street = (x: number, properties: Record<string, unknown>) => row({ type: 'LineString', coordinates: [at(x, 0), at(x, 60)] }, properties);
const corner = (x: number, properties: Record<string, unknown>) => row({ type: 'Point', coordinates: at(x, 0) }, properties);
const pieces = [street(0, { n: 0, m: 2 }), street(40, { n: 10, m: 3 }), street(80, { n: 20, m: 6 })];
const corners = [corner(0, { n: 0, a: 0, b: 0 }), corner(40, { n: 4, a: 1, b: 3 })];
/** The type and the rows of the marks that `mark` draws of `rows`, and the marks themselves. */
const marks = (mark: MarkSpec, rows = pieces) => marksOf('pieces', mark, rows, 'EPSG:32618');

test('types lines as roads, which have a width each, areas as polygons and what stands as buildings, with the row of each mark', () => {
    const drawn: Array<[string, MarkSpec, Feature[], string, number[]]> = [
        ['lines', {}, pieces, 'roads', [0, 1, 2]],
        ['bristles, none for a value of 0', { orientation: 'perpendicular', height: 'n' }, pieces, 'roads', [1, 2]],
        ['bars', { method: 'rect', orientation: 'perpendicular', height: 'n' }, pieces, 'polygons', [1, 2]],
        ['dashes', { dash: 'n' }, pieces, 'roads', [0, 1, 2]],
        ['waves', { squiggle: 'n' }, pieces, 'roads', [0, 1, 2]],
        ['grids', { method: 'matrix', cells: ['n', 'm'], rows: 2 }, pieces, 'polygons', [0, 0, 1, 1, 2, 2]],
        ['charts of lines', { chart: { type: 'lines', series: { one: ['n', 'm'], two: ['m', 'n'] } } }, pieces, 'roads', [0, 0, 1, 1, 2, 2]],
        ['charts of dots', { chart: { type: 'dots', series: { one: ['n', 'm'] } } }, pieces, 'polygons', [0, 0, 1, 1, 2, 2]],
        ['upright bars', { method: 'rect', orientation: 'upright', height: 'n' }, pieces, 'buildings', [1, 2]],
        ['posts', { orientation: 'upright', height: 'n' }, pieces, 'buildings', [1, 2]],
        ['circles', { width: 'n' }, corners, 'polygons', [0, 1]],
        ['rings, none for values of 0', { chart: { type: 'ring', columns: ['a', 'b'] } }, corners, 'polygons', [1, 1]],
    ];
    for (const [what, mark, rows, type, of] of drawn) {
        const made = marks(mark, rows);
        assert.deepEqual([made.type, made.rows], [type, of], what);
        made.features.forEach(({ properties }, i) => { for (const key of ['n', 'm']) assert.equal(properties?.[key], rows[of[i]].properties?.[key], what); });
    }
});

test('gives each mark the columns it adds, and sizes in meters on the ground', () => {
    const added = (mark: MarkSpec, rows: Feature[], ...names: string[]) => marks(mark, rows).features.map(({ properties }) => names.map((name) => properties?.[name]));
    assert.deepEqual(added({ chart: { type: 'ring', columns: ['a', 'b'] } }, corners, 'column', 'value'), [['a', 1], ['b', 3]]);
    assert.deepEqual(added({ chart: { type: 'lines', series: { one: ['n', 'm'] } } }, pieces, 'series'), [['one'], ['one'], ['one']]);
    assert.deepEqual(added({ chart: { type: 'dots', series: { one: ['n', 'm'] } } }, pieces.slice(2), 'series', 'column', 'value'), [['one', 'n', 20], ['one', 'm', 6]]);
    assert.deepEqual(added({ method: 'matrix', cells: ['n', 'm'] }, pieces.slice(1), 'column', 'value', 'level'), [['n', 10, 0.5], ['m', 3, 0.5], ['n', 20, 1], ['m', 6, 1]]);
    assert.deepEqual(added({ orientation: 'upright', height: { column: 'n', range: [0, 30] } }, pieces, 'height', 'min_height'), [[15, 0], [30, 0]]);
    // World Mercator, autk-db's default, stretches a meter to 1.32 units there.
    const mercator = { type: 'LineString' as const, coordinates: [[-8238000, 4942000], [-8238000, 4942080]] };
    const [{ properties }] = marksOf('pieces', { width: 2 }, [row(mercator, {})], 'EPSG:3395').features;
    assert.ok(Math.abs(properties?.mark_width - 2 * 1.316) < 0.01, `${properties?.mark_width} units for 2 m`);
});

test("refuses a corner's mark on streets, a street's at corners, lines of several parts, and a system of degrees", () => {
    const refused = (mark: MarkSpec, rows: Feature[], message: string, crs = 'EPSG:32618') => assert.throws(() => marksOf('pieces', mark, rows, crs), { message });
    refused({ chart: { type: 'ring', columns: ['n'] } }, pieces, 'A ring is a mark for corners, and these are pieces of street: give it the table of their corners.');
    refused({ dash: 'n' }, corners, 'A corner takes a circle, by its "width", or a ring: "dash" is for pieces of street.');
    refused({ orientation: 'upright' }, corners, 'A corner takes a circle, by its "width", or a ring: "orientation" is for pieces of street.');
    refused({ orientation: 'upright', dash: 'n' }, pieces, 'Only a bristle or a bar stands upright: "dash" lies on the ground.');
    refused({ height: 'o', orientation: 'perpendicular' }, pieces, 'No row has a number in "o". The first row has: n, m.');
    refused({}, [row({ type: 'MultiLineString', coordinates: [[at(0, 0), at(0, 60)]] }, {})], noMarks('"pieces" has MultiLineString rows'));
    refused({}, [...pieces, ...corners], noMarks('"pieces" has LineString and Point rows'));
    refused({}, [row({ type: 'LineString', coordinates: [[-74, 40.7], [-74, 40.701]] }, {})],
        "Streets and marks are measured in meters, and in EPSG:4326 a meter has no one length. Use a projected system, such as the area's UTM zone.", 'EPSG:4326');
});

test('the deck.gl adapter refuses a layer with a mark, in place of drawing its plain rows, and takes one without', async () => {
    const draw = (layerRefs: MapLayerSpec[]) => createDeckGlMapAdapter().resolveMap(undefined, { layerRefs } as MapSpec);
    await assert.rejects(draw([{ dataRef: 'roads' }, { dataRef: 'pieces', mark: {} }]), { message: 'Layer "pieces": mark is read by the Autark adapter only; the deck.gl adapter does not support it.' });
    await draw([{ dataRef: 'roads' }]);
});

let failed = 0;
for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok ${name}`); }
    catch (error) { failed++; console.error(`FAIL ${name}\n${(error as Error).stack}`); }
}
console.log(`${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
