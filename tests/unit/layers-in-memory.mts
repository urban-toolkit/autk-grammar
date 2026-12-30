// Unit tests for the runs that need no database: which documents only draw their layers, which layers memory does not hold,
// how a run then goes on with autk-db, and what a run says of a layer that is too large. autk-db's own calls are replaced
// here by ones that record what a run asks, so no DuckDB starts. That a layer comes out of memory as autk-db gives it back
// is for tests/layers-in-memory.spec.ts, which loads each both ways. Run with
//   npm run test:unit
import assert from 'node:assert/strict';
import { AutkDb, DEFAULT_WORKSPACE_NAME } from '@urban-toolkit/autk-db';
import type { LoadGeojsonParams } from '@urban-toolkit/autk-db';
import type { AutkMap } from '@urban-toolkit/autk-map';
import type { Feature, Geometry, Position } from 'geojson';
import type { CustomDataSourceSpec, DataSourceSpec, MapSpec, UrbanSpec } from '@urban-toolkit/the-urban-grammar';
import { createDataAdapter } from '../../adapters/autk/src/adapters/data.ts';
import { centerOnMap, resolveCameraCenter } from '../../adapters/autk/src/camera.ts';
import { pastTheMap } from '../../adapters/autk/src/layer-size.ts';
import { LayersInMemory, whyDatabase } from '../../adapters/autk/src/layers-in-memory.ts';
import { AutkGrammar } from '../../adapters/autk/src/main.ts';
import type { AutkGrammarOptions } from '../../adapters/autk/src/types.ts';

/** Each autk-db database opened since the test's last run began, with the tables it was asked to load, in order. */
const opened: Array<{ db: AutkDb; loaded: LoadGeojsonParams[] }> = [];
/** What autk-db says of each GeoJSON layer from now on, when it refuses them. */
let refusal: string | undefined;
const loadedBy = (db: AutkDb) => opened.find((each) => each.db === db)!.loaded;
async function load(this: AutkDb, params: LoadGeojsonParams) {
    if (refusal) throw new Error(refusal);
    loadedBy(this).push(params);
}
Object.assign(AutkDb.prototype, {
    async init(this: AutkDb) { opened.push({ db: this, loaded: [] }); },
    loadGeojson: load,
    loadCsv: load,
    async setWorkspace() {},
    getWorkspaceConfiguration: () => ({ crs: 'EPSG:3395', precisionGrid: 0.01 }),
    getTablesMetadata(this: AutkDb) { return loadedBy(this).map(({ outputTableName: name }) => ({ name, type: 'points', source: 'geojson', columns: [] })); },
    getLayersMetadata(this: AutkDb) { return this.getTablesMetadata(); },
    getBoundingBoxFromLayer: async () => ({ minLon: 0, minLat: 0, maxLon: 1, maxLat: 1 }),
});

/** A place so many meters east and north of one in Chicago, about. */
const at = (east: number, north: number): Position => [-87.64 + east / 82800, 41.88 + north / 111100];
const point = (east: number, north: number): Geometry => ({ type: 'Point', coordinates: at(east, north) });
const line = (...corners: Array<[number, number]>): Geometry => ({ type: 'LineString', coordinates: corners.map(([x, y]) => at(x, y)) });
const square = (x: number, y: number, side: number): Geometry =>
    ({ type: 'Polygon', coordinates: [[at(x, y), at(x + side, y), at(x + side, y + side), at(x, y + side), at(x, y)]] });
const collection = (rows: Array<Partial<Feature<Geometry | null>>>) =>
    ({ type: 'FeatureCollection', features: rows.map((row, index) => ({ type: 'Feature', geometry: point(5, 5), properties: { index }, ...row })) }) as CustomDataSourceSpec['geojsonObject'];
const source = (outputTableName: string, shapes: Array<Geometry | null>, more: Partial<CustomDataSourceSpec> = {}): CustomDataSourceSpec =>
    ({ type: 'geojson', outputTableName, geojsonObject: collection(shapes.map((geometry) => ({ geometry }))), ...more });
/** A document that draws each of `data`. */
const drawing = (...data: DataSourceSpec[]): UrbanSpec => ({ data, map: { layerRefs: data.map((each) => ({ dataRef: (each as CustomDataSourceSpec).outputTableName })) } });

const streets = source('streets', [line([0, 0], [100, 100]), line([10, 0], [20, 50])]);
const trees = source('trees', [point(5, 5), point(50, 60)]);
/** A tree far from the streets, which autk-db would drop. */
const far = source('far', [point(5, 5), point(5000, 5000)]);
const csv: DataSourceSpec = { type: 'csv', outputTableName: 'sales', csvFileUrl: 'sales.csv' };

/** Runs a document on a new grammar, and gives it with the names of the tables each database it opened was asked to load. */
async function run(spec: UrbanSpec, options?: AutkGrammarOptions): Promise<{ grammar: AutkGrammar; loaded: string[][] }> {
    opened.length = 0;
    const grammar = new AutkGrammar(undefined, options);
    await grammar.run(spec);
    return { grammar, loaded: opened.map((each) => each.loaded.map(({ outputTableName }) => outputTableName)) };
}

const tests: Array<[string, () => void | Promise<void>]> = [];
const test = (name: string, fn: () => void | Promise<void>) => tests.push([name, fn]);

test('a run that only draws GeoJSON layers opens no database, and gives its layers and their CRS all the same', async () => {
    const tiles: MapSpec = { layerRefs: [], basemap: { source: 'openStreetMap' }, camera: { center: [-87.6, 41.8], zoom: 12 } };
    const inDefault = { workspace: DEFAULT_WORKSPACE_NAME };
    const documents: Record<string, [UrbanSpec, string[]]> = {
        'a map': [drawing(streets), ['streets']],
        'a map of two layers, the second within the first': [drawing(streets, trees), ['streets', 'trees']],
        'a plot': [{ data: [trees], plot: { dataRef: 'trees', mark: 'bar', axis: ['index', 'count'] } }, ['trees']],
        'nothing but tiles': [{ map: tiles }, []],
        'empty lists, and the default workspace by its name': [{ workspaces: [], compute: [], data: [{ ...streets, ...inDefault }], map: [{ layerRefs: [], ...inDefault }] }, ['streets']],
    };
    for (const [name, [spec, tables]] of Object.entries(documents)) {
        const { grammar, loaded } = await run(spec);
        assert.deepEqual(loaded, [], name);
        assert.deepEqual(Object.keys(grammar.data), tables, name);
        assert.equal(grammar.workspaceCrs, 'EPSG:3395', name);
    }
});

test('a document that asks more than to draw GeoJSON layers runs on autk-db from its start, and says why', async () => {
    const map = (more: object): UrbanSpec => ({ data: [streets], map: { layerRefs: [{ dataRef: 'streets' }], ...more } as MapSpec });
    const documents: Array<[why: string, spec: UrbanSpec]> = [
        ['the document draws no map and no plot', { data: [streets] }],
        ['the document has compute passes', { ...drawing(streets), compute: [{ type: 'clusters', dataRef: 'streets', outputColumnName: 'block' }] }],
        ['the document has a source of type "csv"', { ...drawing(streets), data: [streets, csv] }],
        ['the document has a source of type "join"', { ...drawing(streets), data: [streets, { type: 'join', dataRef: 'streets', joinDataRef: 'trees' }] }],
        ['autk-db cuts "streets" to its boundingBox', drawing({ ...streets, boundingBox: { minLon: 0, minLat: 0, maxLon: 1, maxLat: 1 } })],
        ['the document has workspaces of its own', { ...drawing(streets), workspaces: [{ coordinateFormat: 'EPSG:3857', precisionGrid: 1 }] }],
        ['the document has workspaces of its own', drawing({ ...streets, workspace: 'west' })],
        ['the document has workspaces of its own', map({ workspace: 'west' })],
        ['a map draws the trips of its flowData', map({ flowData: { dataRef: 'streets', origin: ['a', 'b'], destination: ['c', 'd'] } })],
        ['a map draws a layer of windows', map({ layerRefs: [{ dataRef: 'streets', layerType: 'windows' }] })],
        ["a map's camera stands at a row", map({ camera: { standAt: { dataRef: 'streets', direction: {} } } })],
        ["a map's camera looks at a pole", map({ camera: { center: [0, 90], zoom: 3 } })],
    ];
    for (const [why, spec] of documents) assert.equal(whyDatabase(spec), why);
    // A lens asks for the box of a layer, or for points to be moved, which memory answers (see lens.spec.ts).
    for (const lens of [{ dataRef: 'streets' }, { bbox: [-87.64, 41.88, -87.63, 41.89] }]) assert.equal(whyDatabase(map({ lens })), undefined);
    const { grammar, loaded } = await run({ data: [streets, trees] });
    assert.deepEqual(loaded, [['streets', 'trees']]);
    assert.deepEqual(Object.keys(grammar.data), ['streets', 'trees']);
});

/** Layers memory does not hold after the streets, each with why. */
const needing: Array<[why: string, layer: CustomDataSourceSpec]> = [
    ['autk-db cuts "far" to "streets", the first layer it loads', far],
    ['autk-core does not know EPSG:2263, the coordinateFormat of "feet"', source('feet', [{ type: 'Point', coordinates: [980000, 200000] }], { coordinateFormat: 'EPSG:2263' })],
    ['no row of "bare" has a shape', source('bare', [null, { type: 'GeometryCollection', geometries: [] }])],
    ['"cells" is a layer of type "raster"', source('cells', [point(5, 5)], { layerType: 'raster' })],
    ['two sources write "streets"', streets],
    ['the rows of "twins" do not each have an id of their own', source('twins', [], { geojsonObject: collection([{ id: 1 }, { id: 1 }]) })],
    ['the rows of "flags" do not each have an id of their own', source('flags', [], { geojsonObject: collection([{ id: true as never }]) })],
    ['a row of "poles" has no place in EPSG:3395 (CRS transformation produced non-finite coordinates.)', source('poles', [{ type: 'Point', coordinates: [0, 90] }])],
    ['a row of "gaps" has no place in EPSG:3395 (a position needs two numbers)', source('gaps', [point(5, 5), { type: 'Point', coordinates: [5, NaN] }])],
];

test('a run goes on with autk-db from the first layer memory does not hold, with the layers held so far loaded there first', async () => {
    for (const [why, layer] of needing)
        assert.deepEqual((await run(drawing(streets, layer, trees))).loaded, [['streets', layer.outputTableName, 'trees']], why);
    // Over a first layer of areas, autk-db cuts lines and areas to its outline, and drops a point or a building that touches none of them.
    const [blocks, lots] = [source('blocks', [square(0, 0, 100)]), source('lots', [square(10, 10, 20)])];
    for (const layer of [lots, streets, far]) assert.deepEqual((await run(drawing(blocks, layer))).loaded, [['blocks', layer.outputTableName]]);
    for (const layer of [trees, { ...lots, layerType: 'buildings' as const }]) assert.deepEqual((await run(drawing(blocks, layer))).loaded, []);
    // Points within an outline of 4,000 corners: 2,000 are held, and 4,000 are more than memory compares with it.
    const round = (steps: number, radius: number) => Array.from({ length: steps }, (_, i): [number, number] => [radius * Math.cos((i / steps) * 2 * Math.PI), radius * Math.sin((i / steps) * 2 * Math.PI)]);
    const outline = source('outline', [{ type: 'Polygon', coordinates: [[...round(4000, 900), [900, 0] as [number, number]].map(([x, y]) => at(x, y))] }]);
    const within = (count: number) => source('many', round(count, 500).map(([x, y]) => point(x, y)));
    assert.deepEqual((await run(drawing(outline, within(2000)))).loaded, []);
    assert.deepEqual((await run(drawing(outline, within(4000)))).loaded, [['outline', 'many']]);
    const withIds = ({ geojsonObject, ...more }: CustomDataSourceSpec) => ({ ...more, geojsonObject: collection(geojsonObject!.features.map((row, id) => ({ ...row, id }))) }) as LoadGeojsonParams;
    const held = new LayersInMemory();
    assert.equal(held.hold(withIds(outline)), undefined);
    assert.equal(held.hold(withIds(within(4000))), '"many" has too many corners to compare with "outline", the first layer');
});

test('a file is fetched once, and goes the same way as rows given inline, though the run turns to autk-db after it', async () => {
    const { fetch } = globalThis;
    const fetched: string[] = [];
    const files: Record<string, CustomDataSourceSpec> = { 'streets.geojson': streets, 'trees.geojson': trees, 'far.geojson': far };
    globalThis.fetch = (async (url: string) => { fetched.push(url); return new Response(JSON.stringify(files[url].geojsonObject)); }) as typeof fetch;
    const byUrl = (name: string): CustomDataSourceSpec => ({ type: 'geojson', outputTableName: name, geojsonFileUrl: `${name}.geojson` });
    try {
        const { grammar, loaded } = await run(drawing(byUrl('streets'), byUrl('trees')));
        assert.deepEqual(loaded, []);
        assert.deepEqual((await grammar.data.trees).features.map(({ id, properties }) => [id, properties]), [['autk-feature-0', { index: 0 }], ['autk-feature-1', { index: 1 }]]);
        assert.deepEqual(fetched.splice(0), ['streets.geojson', 'trees.geojson']);
        assert.deepEqual((await run(drawing(byUrl('streets'), byUrl('trees'), byUrl('far')))).loaded, [['streets', 'trees', 'far']]);
        assert.deepEqual(fetched, ['streets.geojson', 'trees.geojson', 'far.geojson']);
        // autk-db is handed the rows, never the file's address.
        assert.deepEqual(opened[0].loaded.map(({ geojsonFileUrl, geojsonObject }) => [geojsonFileUrl, geojsonObject?.features.length]), [[undefined, 2], [undefined, 2], [undefined, 2]]);
    } finally {
        globalThis.fetch = fetch;
    }
});

test('runs that overlap each keep the database their own document asks for', async () => {
    const { fetch } = globalThis;
    let answer = () => {};
    globalThis.fetch = (() => new Promise((resolve) => { answer = () => resolve(new Response(JSON.stringify(trees.geojsonObject))); })) as typeof fetch;
    try {
        opened.length = 0;
        const slow = drawing(streets, { type: 'geojson', outputTableName: 'trees', geojsonFileUrl: 'trees.geojson' });
        const [grammar, other] = [new AutkGrammar(), new AutkGrammar()];
        const first = grammar.run(slow);
        // A document run() refuses lets no run go, and another grammar's run needs autk-db meanwhile.
        await assert.rejects(grammar.run({ map: [{ id: 'm', layerRefs: [] }, { id: 'm', layerRefs: [] }] }), /Two maps or plots have the id "m"/);
        await other.run({ ...drawing(streets), data: [streets, csv] });
        answer();
        await first;
        assert.deepEqual(Object.keys(grammar.data), ['streets', 'trees']);
        assert.deepEqual(opened.map(({ loaded }) => loaded.map(({ outputTableName }) => outputTableName)), [['streets', 'sales']]);
        // The next run of the same grammar lets the slow one go, and is on autk-db itself.
        const letGo = grammar.run(slow);
        await grammar.run({ data: [streets] });
        answer();
        await letGo;
        assert.equal(opened.length, 2);
        assert.deepEqual(Object.keys(grammar.data), ['streets']);
    } finally {
        globalThis.fetch = fetch;
    }
});

test("a host's data adapter is handed no database first, and its own is the one used, as is one handed to createDataAdapter", async () => {
    const own = new AutkDb();
    const contexts: unknown[] = [];
    const wrapDataAdapter: AutkGrammarOptions['wrapDataAdapter'] = (adapter) => ({
        ...adapter,
        async resolveSource(context, each) {
            contexts.push(context);
            if (!context) await own.init();
            return adapter.resolveSource(context ?? own, each);
        },
    });
    const { loaded } = await run(drawing(streets, trees), { wrapDataAdapter });
    assert.deepEqual([contexts.length, contexts[0], contexts[1] === own], [2, undefined, true]);
    assert.deepEqual([opened.map(({ db }) => db === own), loaded], [[true], [['streets', 'trees']]]);
    // A host that wraps the adapter and makes no database gets autk-db, which it may ask anything, and so does one that calls the adapter itself.
    assert.deepEqual((await run(drawing(streets), { wrapDataAdapter: (adapter) => adapter })).loaded, [['streets']]);
    opened.length = 0;
    assert.ok(await createDataAdapter().resolveSource(undefined, streets) instanceof AutkDb);
    assert.equal(opened.length, 1);
});

test('a layer of more GeoJSON than autk-db takes says so, and why the run needs autk-db', async () => {
    const heavy: CustomDataSourceSpec = { ...streets, geojsonObject: collection([{ geometry: line([0, 0], [100, 100]) }, { geometry: line([10, 0], [20, 50]), properties: { text: 'x'.repeat(101 * 2 ** 20) } }]) };
    const said = (why: string) => `Failed to load GeoJSON layer "streets": its 2 rows are 102 MB of GeoJSON, and autk-db takes 100 MB a layer. ${why}Give it fewer rows, or fewer properties in each.`;
    // On its own it is drawn from memory.
    assert.deepEqual((await run(drawing(heavy))).loaded, []);
    refusal = 'TransactionContext Error: Current transaction is aborted (please ROLLBACK)';
    try {
        await assert.rejects(run({ ...drawing(heavy), data: [heavy, csv] }), { message: said('The run needs autk-db, since the document has a source of type "csv". ') });
        for (const [why, layer] of needing) await assert.rejects(run(drawing(heavy, layer)), { message: said(`The run needs autk-db, since ${why}. `) });
        await assert.rejects(run(drawing(heavy), { wrapDataAdapter: (adapter) => adapter }), { message: said('The run needs autk-db, since the page wraps the data adapter (wrapDataAdapter). ') });
        await assert.rejects(createDataAdapter().resolveSource(undefined, heavy), { message: said('') });
        // A layer autk-db refuses for another reason keeps autk-db's words, and so does one JSON cannot write.
        await assert.rejects(run({ data: [streets] }), { message: `Failed to load GeoJSON layer "streets": ${refusal}` });
        await assert.rejects(run({ data: [{ ...streets, geojsonObject: collection([{ properties: { n: 1n } }]) }] }), { message: `Failed to load GeoJSON layer "streets": ${refusal}` });
    } finally {
        refusal = undefined;
    }
});

test('a layer with more corners than a buffer of the map holds says so, by the type it is drawn as', () => {
    const rows = (corners: number) => [{ geometry: { type: 'LineString', coordinates: Array(corners - 1).fill([0, 0]) } as Geometry }, { geometry: point(0, 0) }, { geometry: null }];
    assert.equal(pastTheMap(rows(3_355_443), 'roads'), undefined);
    for (const type of ['polylines', 'roads', 'buildings'])
        assert.equal(pastTheMap(rows(3_355_444), type), `its rows have 3,355,444 corners, and a map draws at most 3,355,443 in a layer of ${type}. Give it fewer rows, or draw them as several layers.`);
    // A point, or a corner of an area, takes 12 bytes where one of a line takes 80. A graphics device may hold more, or less.
    assert.equal(pastTheMap(rows(3_355_444), 'polygons'), undefined);
    assert.equal(pastTheMap(rows(11), 'points', 120), 'its rows have 11 corners, and a map draws at most 10 in a layer of points. Give it fewer rows, or draw them as several layers.');
    assert.equal(pastTheMap(rows(10), 'points', 120), undefined);
});

test("the rows a run holds are its own: a change to grammar.data leaves the host's document as it was", async () => {
    const { grammar } = await run(drawing(trees));
    const [tree] = (await grammar.data.trees).features;
    tree.properties!.height = 12;
    assert.deepEqual(trees.geojsonObject!.features[0].properties, { index: 0 });
    assert.deepEqual(trees.geojsonObject!.features[0].geometry, point(5, 5));
});

test("a map's center goes to World Mercator as DuckDB puts it there, and a call only autk-db answers says where one is", async () => {
    const held = new LayersInMemory() as unknown as AutkDb;
    const map = { layerManager: { hasOrigin: false } } as unknown as AutkMap;
    await resolveCameraCenter(held, map, [-73.982, 40.7515]);
    const [x, y] = centerOnMap(map, [-73.982, 40.7515]);
    assert.ok(Math.abs(x + 8235638.567867965) < 1e-6 && Math.abs(y - 4947858.061870947) < 1e-3, `${x}, ${y}`);
    await assert.rejects(resolveCameraCenter(held, map, [0, 90]), { message: "camera.center [0, 90] has no point in EPSG:3395, the CRS of the map's workspace." });
    assert.throws(() => held.rawQuery({ query: 'SELECT 1', output: { type: 'RETURN_OBJECT' } }),
        { message: 'This run draws its layers from memory, and has no autk-db to call rawQuery on: a grammar made with wrapDataAdapter runs on one.' });
    await assert.rejects(held.getLayer('streets'), { message: 'Table streets not found.' });
});

let failed = 0;
for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok ${name}`); }
    catch (error) { failed++; console.error(`FAIL ${name}\n${(error as Error).stack}`); }
}
console.log(`${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
