// Unit tests for what a run refuses of selecting the tiles of a map's basemap, before it makes the map. Run with
//   npm run test:unit
import assert from 'node:assert/strict';
import { basemapPickRefusal, type BasemapMap } from '../../adapters/autk/src/basemap-picks.ts';

const tests: Array<[string, () => void]> = [];
const test = (name: string, fn: () => void) => tests.push([name, fn]);

const flat: BasemapMap = { terrain: false };
/** The refusal of a basemap with `keys` on `map`. The keys are typed loosely, since a run checks what no compiler did. */
const refusal = (keys: object, map: BasemapMap = flat) => basemapPickRefusal({ source: 'esriWorldImagery', ...keys }, map);

test('takes a basemap whose tiles people do not select, on any map', () => {
    for (const map of [flat, { terrain: true }, { terrain: false, pickingLayer: 'zones' }]) {
        for (const keys of [{}, { isPick: false }, { pickZoom: 17 }, { isPick: undefined, pickZoom: undefined, pickedComps: undefined }])
            assert.equal(refusal(keys, map), undefined, JSON.stringify([keys, map]));
    }
});

test('takes isPick on a flat map, also beside a layer that picks, and refuses it on terrain', () => {
    assert.equal(refusal({ isPick: true }), undefined);
    assert.equal(refusal({ isPick: true }, { terrain: false, pickingLayer: 'zones' }), undefined);
    for (const keys of [{ isPick: true }, { isPick: true, pickZoom: 17, pickedComps: [1] }])
        assert.equal(refusal(keys, { terrain: true }),
            'Tiles cannot be selected on a map with terrain. Take out terrain, or isPick from the basemap.', JSON.stringify(keys));
});

test('takes a pickZoom that is a whole number from 0 to 26, and refuses another', () => {
    for (const pickZoom of [0, 19, 26]) assert.equal(refusal({ isPick: true, pickZoom }), undefined, String(pickZoom));
    const refused: Array<[unknown, string]> = [
        [-1, '-1'], [27, '27'], [17.5, '17.5'], ['19', '"19"'], [null, 'null'], [Number.NaN, 'NaN'], [Number.POSITIVE_INFINITY, 'Infinity'],
    ];
    for (const [pickZoom, shown] of refused) {
        const message = `the basemap's pickZoom must be a whole number from 0 to 26, not ${shown}.`;
        assert.equal(refusal({ isPick: true, pickZoom }), message);
        // The map's menu can turn Click on for a basemap without isPick, so its pickZoom is checked too.
        assert.equal(refusal({ pickZoom }), message);
    }
});

test('refuses pickedComps on a basemap that does not set isPick: true', () => {
    for (const isPick of [undefined, false, 'yes', 1])
        assert.equal(refusal({ isPick, pickedComps: [1] }),
            "the basemap's pickedComps draws tiles as selected, and only the layer that picks takes picks: set isPick: true on the basemap.", String(isPick));
});

test('refuses pickedComps on a map with a layer that sets isPick, naming it', () => {
    assert.equal(refusal({ isPick: true, pickedComps: [1] }, { terrain: false, pickingLayer: 'Zone value' }),
        'the basemap\'s pickedComps draws tiles as selected, but layer "Zone value" sets isPick too, and takes the picks from the basemap: autk-map lets one layer of a map pick.');
});

test('refuses pickedComps that is not a list of whole numbers from 0, naming the first entry that is wrong', () => {
    const refused: Array<[unknown, string]> = [
        [[-1], '-1'], [[3, 1.5, -2], '1.5'], [['4'], '"4"'], [[0, null], 'null'], [[Number.NaN], 'NaN'], [[[1]], '[1]'],
        [7, '7'], ['0', '"0"'], [null, 'null'], [{ 0: 1 }, '{"0":1}'],
    ];
    for (const [pickedComps, shown] of refused)
        assert.equal(refusal({ isPick: true, pickedComps }), `the basemap's pickedComps must list the numbers of tiles, whole numbers from 0, not ${shown}.`);
    assert.equal(refusal({ isPick: true, pickedComps: [] }), undefined);
});

test('refuses the number of no tile at pickZoom', () => {
    assert.equal(refusal({ isPick: true, pickZoom: 2, pickedComps: [0, 15] }), undefined);
    assert.equal(refusal({ isPick: true, pickZoom: 2, pickedComps: [15, 16, 17] }),
        "the basemap's pickedComps names tile 16, but the tiles of zoom 2, its pickZoom, are numbered from 0 to 15.");
    // Zoom 0 is one tile, and pickZoom counts, not the zoom of the source.
    assert.equal(refusal({ isPick: true, pickZoom: 0, pickedComps: [0] }), undefined);
    assert.equal(refusal({ isPick: true, pickZoom: 0, pickedComps: [1] }, { terrain: false, maxZoom: 5 }),
        "the basemap's pickedComps names tile 1, but the tiles of zoom 0, its pickZoom, are numbered from 0 to 0.");
    // Zoom 26, the finest, has the last number.
    assert.equal(refusal({ isPick: true, pickZoom: 26, pickedComps: [4 ** 26 - 1] }), undefined);
    assert.equal(refusal({ isPick: true, pickZoom: 26, pickedComps: [4 ** 26] }),
        "the basemap's pickedComps names tile 4503599627370496, but the tiles of zoom 26, its pickZoom, are numbered from 0 to 4503599627370495.");
});

test("counts in the source's finest zoom without a pickZoom: its maxZoom, 19 when it names none, 26 at most", () => {
    const at = (maxZoom: number | undefined, tile: number) => refusal({ isPick: true, pickedComps: [tile] }, { terrain: false, maxZoom });
    for (const [maxZoom, zoom] of [[3, 3], [undefined, 19], [19, 19], [26, 26], [30, 26]] as const) {
        assert.equal(at(maxZoom, 4 ** zoom - 1), undefined, `maxZoom ${maxZoom}`);
        assert.equal(at(maxZoom, 4 ** zoom),
            `the basemap's pickedComps names tile ${4 ** zoom}, but the tiles of zoom ${zoom}, its source's finest, used without a pickZoom, are numbered from 0 to ${4 ** zoom - 1}.`);
    }
    // A maxZoom that is no zoom is autk-map's to refuse, as it loads the source.
    for (const maxZoom of [-1, 2.5, Number.NaN]) assert.equal(at(maxZoom, 4 ** 19), undefined, String(maxZoom));
});

test('takes as many tiles as autk-map selects, 1,048,576, and refuses one more', () => {
    const tiles = (length: number) => Array.from({ length }, (_, tile) => tile);
    assert.equal(refusal({ isPick: true, pickZoom: 10, pickedComps: tiles(1_048_576) }), undefined);
    assert.equal(refusal({ isPick: true, pickZoom: 11, pickedComps: tiles(1_048_577) }),
        "the basemap's pickedComps lists 1048577 tiles, and autk-map selects at most 1048576.");
});

let failed = 0;
for (const [name, fn] of tests) {
    try { fn(); console.log(`ok ${name}`); }
    catch (error) { failed++; console.error(`FAIL ${name}\n${(error as Error).stack}`); }
}
console.log(`${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
