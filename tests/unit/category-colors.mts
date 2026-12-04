// Unit tests for a layer's colorMapCategoryColors, which pair one to one with colorMapDomain and take the place of a
// scheme. Run with
//   npm run test:unit
import assert from 'node:assert/strict';
import { categoryColorsRefusal } from '../../adapters/autk/src/color-keys.ts';

const tests: Array<[string, () => void]> = [];
const test = (name: string, fn: () => void) => tests.push([name, fn]);

const colors = ['#e15759', '#4e79a7', '#59a14f'];
const domain = ['residential', 'commercial', 'park'];

test('takes one #rrggbb color per colorMapDomain entry, and no colors at all', () => {
    assert.equal(categoryColorsRefusal(colors, domain, undefined), undefined);
    assert.equal(categoryColorsRefusal(['#ABCDEF'], ['a'], undefined), undefined);
    assert.equal(categoryColorsRefusal(undefined, domain, 'schemeCategory10'), undefined);
    assert.equal(categoryColorsRefusal(undefined, undefined, undefined), undefined);
});

test('refuses colors that are not a list of #rrggbb', () => {
    const shape = 'colorMapCategoryColors must be a list of #rrggbb colors.';
    for (const bad of [[], ['red', 'green', 'blue'], ['#fff', '#000', '#888'], ['#e15759', 4, '#59a14f'], '#e15759', { 0: '#e15759' }, null])
        assert.equal(categoryColorsRefusal(bad, domain, undefined), shape, JSON.stringify(bad));
});

test('refuses colors without a colorMapDomain to pair them with', () => {
    const missing = 'colorMapCategoryColors needs colorMapDomain, which names the category each color marks.';
    assert.equal(categoryColorsRefusal(colors, undefined, undefined), missing);
    assert.equal(categoryColorsRefusal(colors, [], undefined), missing);
});

test('refuses colors that do not pair one to one with colorMapDomain', () => {
    assert.equal(categoryColorsRefusal(colors.slice(0, 2), domain, undefined),
        'colorMapCategoryColors has 2 colors for 3 colorMapDomain entries; they pair one to one.');
    assert.equal(categoryColorsRefusal([...colors, '#f28e2b'], domain, undefined),
        'colorMapCategoryColors has 4 colors for 3 colorMapDomain entries; they pair one to one.');
});

test('refuses colors beside a colorMapInterpolator, categorical or not', () => {
    for (const interpolator of ['schemeCategory10', 'interpolateViridis'])
        assert.equal(categoryColorsRefusal(colors, domain, interpolator), 'set colorMapInterpolator or colorMapCategoryColors, not both.');
});

let failed = 0;
for (const [name, fn] of tests) {
    try { fn(); console.log(`ok ${name}`); }
    catch (error) { failed++; console.error(`FAIL ${name}\n${(error as Error).stack}`); }
}
console.log(`${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
