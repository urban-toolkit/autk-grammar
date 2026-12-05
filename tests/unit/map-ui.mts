// Unit tests for a map's showUi as the floating controls autk-map shows on the map, what the adapter hands autk-map for
// it, and what a run refuses of it. Run with
//   npm run test:unit
import assert from 'node:assert/strict';
import { handedShowUi, hiddenLegendRefusal, mapUiOf, showUiRefusal } from '../../adapters/autk/src/map-ui.ts';

const tests: Array<[string, () => void]> = [];
const test = (name: string, fn: () => void) => tests.push([name, fn]);

const both = { menu: true, legend: true, selection: false };
const neither = { menu: false, legend: false, selection: false };

test('shows the menu and the legend without a showUi or with true, and neither with false', () => {
    assert.deepEqual(mapUiOf(undefined), both);
    assert.deepEqual(mapUiOf(true), both);
    assert.deepEqual(mapUiOf(false), neither);
});

test('hides each control an object sets to false, and shows each it leaves out', () => {
    assert.deepEqual(mapUiOf({ legend: false }), { menu: true, legend: false, selection: false });
    assert.deepEqual(mapUiOf({ menu: false }), { menu: false, legend: true, selection: false });
    assert.deepEqual(mapUiOf({ menu: false, legend: true }), { menu: false, legend: true, selection: false });
    assert.deepEqual(mapUiOf({ menu: false, legend: false }), neither);
    assert.deepEqual(mapUiOf({ menu: true, legend: true }), both);
    assert.deepEqual(mapUiOf({}), both);
    assert.deepEqual(mapUiOf({ legend: undefined }), both);
});

test('takes a showUi that is neither false nor an object as true, as before the object form', () => {
    for (const showUi of [null, 'no', 0, []]) {
        assert.deepEqual(mapUiOf(showUi), both, JSON.stringify(showUi));
        assert.equal(showUiRefusal(showUi), undefined, JSON.stringify(showUi));
    }
});

test('hands autk-map false for false, true for any other value that is not an object, and an object with each control named', () => {
    // A value that is not an object goes as before the object form, so autk-map shows its own controls for true.
    for (const showUi of [undefined, true, null, 'no', [], 0])
        assert.equal(handedShowUi(showUi), true, JSON.stringify(showUi));
    assert.equal(handedShowUi(false), false);
    assert.deepEqual(handedShowUi({ legend: false }), { menu: true, legend: false, selection: false });
});

test('takes an object of menu and legend, each true or false', () => {
    for (const showUi of [undefined, true, false, {}, { legend: false }, { menu: false, legend: true }, { legend: undefined }])
        assert.equal(showUiRefusal(showUi), undefined, JSON.stringify(showUi));
});

test('refuses an object that sets another control, or sets one to a value that is not true or false', () => {
    assert.equal(showUiRefusal({ legend: false, selection: true }), 'showUi sets menu and legend, not "selection".');
    assert.equal(showUiRefusal({ legends: false }), 'showUi sets menu and legend, not "legends".');
    assert.equal(showUiRefusal({ legend: 'no' }), 'showUi.legend must be true or false, not "no".');
    assert.equal(showUiRefusal({ menu: 0 }), 'showUi.menu must be true or false, not 0.');
    assert.equal(showUiRefusal({ menu: null }), 'showUi.menu must be true or false, not null.');
});

test("refuses a layer's legend on a map whose showUi hides the legend, naming which showUi", () => {
    assert.equal(hiddenLegendRefusal(false, 'Zones'),
        `Layer "Zones": legend shows the layer in the map's legend, and the map's showUi is false, which hides the legend.`);
    for (const showUi of [{ legend: false }, { menu: true, legend: false }, { menu: false, legend: false }])
        assert.equal(hiddenLegendRefusal(showUi, 'Zones'),
            `Layer "Zones": legend shows the layer in the map's legend, and the map's showUi.legend is false, which hides the legend.`,
            JSON.stringify(showUi));
});

test("takes a layer's legend on a map that shows its legend, with its menu or without", () => {
    for (const showUi of [undefined, true, {}, { menu: false }, { legend: true }, { menu: false, legend: true }])
        assert.equal(hiddenLegendRefusal(showUi, 'Zones'), undefined, JSON.stringify(showUi));
});

let failed = 0;
for (const [name, fn] of tests) {
    try { fn(); console.log(`ok ${name}`); }
    catch (error) { failed++; console.error(`FAIL ${name}\n${(error as Error).stack}`); }
}
console.log(`${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
