// Unit tests for a map's flowData.tripSummary, which reads each trip's pickup hour, duration and fare before it draws
// its charts. Run with
//   npm run test:unit
import assert from 'node:assert/strict';
import { tripSummary } from '../../adapters/autk/src/trip-summary.ts';

const tests: Array<[string, () => void]> = [];
const test = (name: string, fn: () => void) => tests.push([name, fn]);

// loadFlows reads a trip's ends as c0 to c3, then the summary's hour, duration and fare as c4, c5 and c6.
const trip = ([hour, seconds, fare]: unknown[]) => ({ c0: -74, c1: 40.7, c2: -73.9, c3: 40.8, c4: hour, c5: seconds, c6: fare });
const draw = () => {};

test('takes whole hours from 0 to 23, durations of 0 seconds or more and numeric fares, as numbers or strings', () => {
    for (const values of [[0, 0, 0], [23, 5400, 52.5], ['7', '300', '12.25'], [12n, 60, 9]])
        assert.doesNotThrow(() => tripSummary([trip(values)], draw), String(values));
});

test('refuses a trip of another hour, duration or fare, with a sentence that writes the hours as 0 to 23', () => {
    const refusal = 'tripSummary expects hours 0 to 23, nonnegative duration seconds and numeric fares.';
    for (const values of [[24, 60, 10], [-1, 60, 10], [7.5, 60, 10], [null, 60, 10], [7, -1, 10], [7, null, 10], [7, 60, 'free'], [7, 60, '']])
        assert.throws(() => tripSummary([trip(values)], draw), { message: refusal }, String(values));
});

let failed = 0;
for (const [name, fn] of tests) {
    try { fn(); console.log(`ok ${name}`); }
    catch (error) { failed++; console.error(`FAIL ${name}\n${(error as Error).stack}`); }
}
console.log(`${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
