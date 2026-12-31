// Unit tests for the groups of columns of a plot's axis: the columns each opens to on the rows of its table, their titles
// and ends, and what a run refuses. Run with
//   npm run test:unit
import assert from 'node:assert/strict';
import type { PlotSpec } from '@urban-toolkit/the-urban-grammar';
import { checkPlotKeys, openAxis, plotOptions } from '../../adapters/autk/src/plot-options.ts';

type Rows = Parameters<typeof openAxis>[1];
const rowsOf = (...rows: Array<Record<string, unknown>>) =>
    rows.map((properties) => ({ type: 'Feature', geometry: null, properties })) as unknown as Rows;

/** Parallel coordinates of the table `views`, or a plot of another mark, with the fields given. */
const plot = (fields: Record<string, unknown>) =>
    ({ id: 'shares', dataRef: 'views', mark: 'parallel-coordinates', ...fields }) as unknown as PlotSpec;

/** What autk-plot is handed for the plot on `rows`: its columns, their titles and the domains of its axes. */
function handed(fields: Record<string, unknown>, rows: Rows) {
    const spec = plot(fields);
    checkPlotKeys(spec);
    const opened = openAxis(spec, rows);
    return { axis: opened.axis, titles: plotOptions(opened, rows).labels?.axis, dimensions: opened.scales?.dimensions };
}

/** Asserts that a run refuses the plot with this sentence, before its rows are known. */
const refused = (fields: Record<string, unknown>, message: string) =>
    assert.throws(() => checkPlotKeys(plot(fields)), { message: `Plot "shares": ${message}` });

const views = rowsOf({ share_b: 0.2, share_a: 0.7, name: 'v1' }, { share_b: 0.4, share_a: 0.1, name: 'v2' });

// Every column whose name starts with the text, in the table's order, titled by what follows, all from 0 to 1.
{
    const group = { startsWith: 'share_', domain: [0, 1] };
    assert.deepEqual(handed({ axis: [group] }, views), {
        axis: ['share_b', 'share_a'], titles: ['b', 'a'], dimensions: { share_b: { domain: [0, 1] }, share_a: { domain: [0, 1] } },
    });
    // A table with one class more has one axis more, though only its second row holds it, and nothing else changes.
    const more = rowsOf({ share_b: 0.2, share_a: 0.7, name: 'v1' }, { share_b: 0.4, share_a: 0.1, share_sky: 0.5, name: 'v2' });
    assert.deepEqual(handed({ axis: [group] }, more).axis, ['share_b', 'share_a', 'share_sky']);
    // Without a domain each axis has its own ends, so no scales are handed over.
    assert.equal(handed({ axis: [{ startsWith: 'share_' }] }, views).dimensions, undefined);
    // An axis the spec gives a domain of its own keeps it, and the plot's other scales stay.
    const own = openAxis(plot({ axis: [group], scales: { x: { domain: [0, 9] }, dimensions: { share_a: { domain: [0, 5] } } } }), views);
    assert.deepEqual(own.scales, { x: { domain: [0, 9] }, dimensions: { share_b: { domain: [0, 1] }, share_a: { domain: [0, 5] } } });
}

// A group stands beside columns by name, in the order of axis: a table's columns, and their headers.
{
    const found = { mark: 'table', axis: ['name', { startsWith: 'share_' }] };
    assert.deepEqual(handed(found, views), { axis: ['name', 'share_b', 'share_a'], titles: ['name', 'b', 'a'], dimensions: undefined });
    // A column that axis names itself, before the group or after it, is not drawn twice, and nor is one two groups hold.
    assert.deepEqual(handed({ axis: ['share_a', { startsWith: 'share_' }] }, views).axis, ['share_a', 'share_b']);
    assert.deepEqual(handed({ axis: [{ startsWith: 'share_' }, 'share_b'] }, views).axis, ['share_a', 'share_b']);
    assert.deepEqual(handed({ axis: [{ startsWith: 'share_a' }, { startsWith: 'share_' }] }, views), {
        axis: ['share_a', 'share_b'], titles: ['share_a', 'b'], dimensions: undefined,
    });
}

// A name is a dot path: a compute pass's columns lie under compute, and a list is one value.
{
    const nested = rowsOf(
        { compute: { before_sky: 0.5, after_sky: 0.25, render: { classes: { 'a.b': 1 } } }, center: [1, 2], none: null },
        { compute: { before_sky: 0.5, after_sky: 0.5, after_tree: 0.1 } },
    );
    assert.deepEqual(handed({ axis: [{ startsWith: 'compute.after_' }] }, nested), {
        axis: ['compute.after_sky', 'compute.after_tree'], titles: ['sky', 'tree'], dimensions: undefined,
    });
    assert.deepEqual(handed({ axis: [{ startsWith: 'compute.render.' }] }, nested).axis, ['compute.render.classes.a.b']);
    assert.deepEqual(handed({ axis: [{ startsWith: 'center' }, { startsWith: 'none' }] }, nested).axis, ['center', 'none']);
    // The two groups would title two axes sky, so each is titled by its whole name.
    assert.deepEqual(handed({ axis: [{ startsWith: 'compute.before_' }, { startsWith: 'compute.after_' }] }, nested).titles,
        ['compute.before_sky', 'compute.after_sky', 'compute.after_tree']);
}

// except leaves columns out by what follows the text, and a name the table lacks is no error.
{
    assert.deepEqual(handed({ axis: [{ startsWith: 'share_', except: ['b', 'water'] }] }, views).axis, ['share_a']);
    assert.deepEqual(handed({ axis: ['name', { startsWith: 'share_', except: ['a', 'b'] }] }, views).axis, ['name']);
    assert.throws(() => openAxis(plot({ axis: [{ startsWith: 'share_', except: ['a', 'b'] }] }), views),
        { message: 'Plot "shares": except leaves no column of "views" to draw.' });
}

// The columns of a group are known with the rows, so what names them is checked then.
{
    assert.throws(() => openAxis(plot({ axis: [{ startsWith: 'part_' }] }), views), { message: 'Plot "shares": no column of "views" starts with "part_".' });
    assert.throws(() => openAxis(plot({ axis: [{ startsWith: 'share_' }] }), rowsOf()), { message: 'Plot "shares": no column of "views" starts with "share_".' });
    const formatted = (column: string) => plot({ mark: 'table', axis: [{ startsWith: 'share_' }], columnFormats: { [column]: '.0%' } });
    checkPlotKeys(formatted('share_a'));
    assert.deepEqual(plotOptions(openAxis(formatted('share_a'), views), views).style?.columnFormats, { share_a: '.0%' });
    assert.throws(() => openAxis(formatted('name'), views), /columnFormats needs a D3 format for each named table column/);
    // The first tick format goes to each axis of the group.
    assert.deepEqual(plotOptions(openAxis(plot({ axis: [{ startsWith: 'share_' }], tickFormats: ['.0%', ''] }), views), views).ticks?.dimensions,
        { share_b: { format: '.0%' }, share_a: { format: '.0%' } });
}

// What a run refuses before it draws a view.
{
    for (const mark of ['scatter', 'bar', 'linechart', 'heatmatrix', 'bubble'])
        refused({ mark, axis: ['name', { startsWith: 'share_' }] }, 'axis takes a group of columns on parallel coordinates and tables only.');
    refused({ axis: [{ startsWith: 'share_' }], axisLabels: ['B', 'A'] }, 'axisLabels cannot be set beside a group of columns in axis, which titles its own.');
    refused({ axis: [{ startsWith: 'share_', exclude: ['b'] }] }, 'a group of columns in axis has no key "exclude": it takes startsWith, domain and except.');
    refused({ axis: [{ except: ['b'] }] }, "a group of columns in axis needs startsWith, the text the names of its columns start with, not undefined.");
    refused({ axis: [{ startsWith: '' }] }, 'a group of columns in axis needs startsWith, the text the names of its columns start with, not "".');
    refused({ axis: [{ startsWith: 'share_', except: 'b' }] },
        'except of the group of columns "share_" must list what follows "share_" in the names of the columns it leaves out, not "b".');
    for (const domain of [[1, 0], [0, 0], [0], [0, '1'], [0, NaN], 1])
        refused({ axis: [{ startsWith: 'share_', domain }] },
            `domain of the group of columns "share_" must hold two numbers, [low, high], with low less than high, not ${JSON.stringify(domain)}.`);
    refused({ mark: 'table', axis: [{ startsWith: 'share_', domain: [0, 1] }] },
        'domain gives axes their ends, and the columns of a table have none: take it out of the group of columns "share_".');
}

// A plot that names each of its columns is handed over as it is.
{
    for (const spec of [plot({ axis: ['share_b', 'name'] }), plot({ mark: 'table', axis: ['name'], axisLabels: ['Name'] }), plot({ mark: 'bar', axis: ['name', 'share_a'] })]) {
        checkPlotKeys(spec);
        assert.equal(openAxis(spec, views), spec);
    }
}

console.log('axis-columns: all cases passed');
