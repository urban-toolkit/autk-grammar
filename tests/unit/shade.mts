// Unit tests for shade passes: the sun's steps, their directions and their runs, where a pass measures, in which system, the
// rows and the raster it gives, and what is refused. In place of the graphics card stand rays through the same triangles. Run with
//   npm run test:unit
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Feature, FeatureCollection, Geometry, GeometryCollection, Point, Position } from 'geojson';
import { createCoordinateTransform } from '@urban-toolkit/autk-core';
import type { AutkDb } from '@urban-toolkit/autk-db';
import type { ShadeComputeSpec, SunStepsSpec } from '@urban-toolkit/the-urban-grammar';
import { movedRows, pointMover } from '../../adapters/autk/src/given-rows.ts';
import type { PlanPoint, PointMover } from '../../adapters/autk/src/given-rows.ts';
import { metricAt, shadeOf, shadeRefusal, shadeType } from '../../adapters/autk/src/shade.ts';
import type { ShadeTools } from '../../adapters/autk/src/shade.ts';
import { addCells, addFaces, addLines, gridOver, meshOf, MOST_POINTS, Points, raised } from '../../adapters/autk/src/shade-receivers.ts';
import type { Mesh } from '../../adapters/autk/src/shade-receivers.ts';
import { mergedDirections, northOf, sunGroups, sunSteps, towardSun } from '../../adapters/autk/src/sun-directions.ts';
import type { Direction } from '../../adapters/autk/src/sun-directions.ts';

type Row = [geometry: Geometry | null, properties?: Record<string, unknown>, id?: string | number];
const table = (...rows: Row[]): FeatureCollection =>
    ({ type: 'FeatureCollection', features: rows.map(([geometry, properties = {}, id]) => ({ type: 'Feature', ...(id !== undefined && { id }), geometry, properties })) }) as FeatureCollection;
/** Asserts that numbers lie within `most` of the wanted ones. */
function near(actual: ArrayLike<number>, wanted: ArrayLike<number>, most: number, what: string): void {
    assert.equal(actual.length, wanted.length, `${what}: how many`);
    Array.from(wanted).forEach((value, at) => assert.ok(Math.abs(actual[at] - value) <= most, `${what}, ${at}: ${actual[at]} is not ${value}`));
}
const rounded = (value: number, digits = 6) => Number(value.toFixed(digits));
const DEGREE = Math.PI / 180;

/** UTM zone 18N, and a place in it, `[x, y]` meters east and north of the middle of the scenes. */
const UTM = 'EPSG:32618';
const at = (x: number, y: number): PlanPoint => [583330 + x, 4507340 + y];
const block = (west: number, east: number, south: number, north: number): Geometry => ({ type: 'Polygon', coordinates: [[at(west, south), at(east, south), at(east, north), at(west, north), at(west, south)]] });

/** Moves points as autk-core does, which knows neither of two systems of one projection, in feet and in meters, unless it is told of them. */
const STATE_PLANE = '+proj=lcc +lat_0=40.1666666666667 +lon_0=-74 +lat_1=41.0333333333333 +lat_2=40.6666666666667 +x_0=300000 +y_0=0 +datum=NAD83 +no_defs';
const TOLD: Record<string, string> = { 'EPSG:2263': `${STATE_PLANE} +units=us-ft`, 'EPSG:32118': `${STATE_PLANE} +units=m` };
const move: PointMover = async (points, from, to) => {
    const transform = createCoordinateTransform(TOLD[from] ?? from, TOLD[to] ?? to);
    return points.map((point) => transform(point) as PlanPoint);
};

// The sun ------------------------------------------------------------------------------------------------------------

type Step = Record<string, unknown>;
const step = (azimuth: unknown, elevation: unknown, minutes: unknown = 60, day: unknown = 'mon', more: Step = {}): Step => ({ azimuth, elevation, minutes, day, ...more });
const sunTable = (...steps: Step[]) => table(...steps.map((properties): Row => [null, properties]));

// The table of steps: its columns by their names or by others, in the order of its rows, and what a row lacks.
{
    const read = (steps: Step[], spec: Partial<SunStepsSpec> = {}) => sunSteps(sunTable(...steps), { dataRef: 'sun', ...spec });
    assert.deepEqual(read([step(180, 40, 15, '2026-11-03', { clock: 'noon' })]), [{ azimuth: 180, elevation: 40, minutes: 15, day: '2026-11-03', columns: step(180, 40, 15, '2026-11-03', { clock: 'noon' }) }]);
    const named = read([{ sun: { bearing: 90, up: 5 }, length: 7, date: 3 }], { azimuth: 'sun.bearing', elevation: 'sun.up', minutes: 'length', day: 'date' });
    assert.deepEqual([named[0].azimuth, named[0].elevation, named[0].minutes, named[0].day], [90, 5, 7, 3]);
    const refused = (steps: Step[], message: string) => assert.throws(() => read(steps), { message });
    refused([step(180, 40), step(180, null), step(180, '40')], '2 of the 3 rows of "sun" have no number in "elevation".');
    refused([step(undefined, 40), step(180, 40)], '1 of the 2 rows of "sun" has no number in "azimuth".');
    refused([step(180, 40, 0), step(180, 40, -5), step(180, 40, 5)], '2 of the 3 rows of "sun" have no number above 0 in "minutes".');
    refused([step(180, 40, 5, ''), step(180, 40, 5, null), step(180, 40, 5, 0)], '2 of the 3 rows of "sun" have no day in "day".');
    refused([step(180, 40, 5, '2026-11-03'), step(180, 40, 5, '2026-11-04'), step(180, 40, 5, '2026-11-03')], 'the rows of "sun" are not in the order of time: "2026-11-03" comes back after "2026-11-04".');
    refused([step(180, 0), step(180, -10)], 'the sun is never up in "sun".');
    refused([], 'the sun is never up in "sun".');
}

// North, and the way to the sun on a grid that is turned from it. East of its zone's middle, a UTM grid's north lies clockwise
// from true north, and west of it, or south of the equator, the other way.
{
    const north = async (crs: string, place: PlanPoint) => rounded(await northOf(crs, place, move) / DEGREE, 3);
    assert.deepEqual([await north(UTM, [-74.0134, 40.7128]), await north(UTM, [-75.5, 40.7128]), await north('EPSG:32756', [154, -33.87])], [-0.644, 0.326, 0.557]);
    assert.deepEqual([await north('EPSG:4326', [-74, 40.7]), await north('EPSG:3395', [-74, 40.7])], [0, 0]);
    near(towardSun({ azimuth: 90, elevation: 0 }, 0), [1, 0, 0], 1e-12, 'east');
    near(towardSun({ azimuth: 180, elevation: 30 }, 0), [0, -Math.sqrt(0.75), 0.5], 1e-12, 'south, 30 degrees up');
    near(towardSun({ azimuth: 0, elevation: 0 }, 10 * DEGREE), [Math.sin(10 * DEGREE), Math.cos(10 * DEGREE), 0], 1e-12, 'true north, clockwise from the grid by the angle');
}

/** Where the sun stands over `[longitude, latitude]` at an instant, by Meeus's formulas, as the library that Autark's page of shadows asks has them. */
function sunAt(instant: number, [lon, lat]: PlanPoint): { azimuth: number; elevation: number } {
    const { sin, cos, tan, asin, atan2 } = Math;
    const days = instant / 86_400_000 - 10957.5;
    const years = days / 365.2425;
    const t = (days + (62.92 + years * (0.32217 + years * 0.005589)) / 86400) / 36525;
    const [anomaly, node, phi] = [357.52911 + t * (35999.05029 - t * 0.0001537), 125.04 - 1934.136 * t, lat].map((angle) => angle * DEGREE);
    const center = (1.914602 - t * (0.004817 + t * 0.000014)) * sin(anomaly) + (0.019993 - 0.000101 * t) * sin(2 * anomaly) + 0.000289 * sin(3 * anomaly);
    const longitude = (280.46646 + t * (36000.76983 + t * 0.0003032) + center - 0.00569 - 0.00478 * sin(node)) * DEGREE;
    const tilt = (23.439291 - t * (0.0130042 + t * (0.00000016 - t * 0.000000504)) + 0.00256 * cos(node)) * DEGREE;
    const declination = asin(sin(tilt) * sin(longitude));
    const hour = (280.46061837 + 360.98564736629 * days + lon) * DEGREE - atan2(cos(tilt) * sin(longitude), cos(longitude));
    const rise = asin(sin(phi) * sin(declination) + cos(phi) * cos(declination) * cos(hour));
    return {
        azimuth: (atan2(sin(hour), cos(hour) * sin(phi) - tan(declination) * cos(phi)) / DEGREE + 540) % 360,
        elevation: (rise + 0.0002967 / tan(rise + 0.00312536 / (rise + 0.08901179))) / DEGREE,
    };
}

// The suns of the recorded run (tests/data/recorded-shade.json), from the dates it was made for: 16 on an afternoon of June,
// none merged, and 2,880 over the 90 days of a winter, merged within 5 degrees into 98. Each step finds the recorded one.
{
    const recorded = JSON.parse(readFileSync(new URL('../data/recorded-shade.json', import.meta.url), 'utf8')) as Record<'june' | 'winter', { sun: PlanPoint[]; days: string[] }> & { corner: PlanPoint; side: number };
    const center: PlanPoint = [-73.9712, 40.7831];
    const [middle] = await move([[recorded.corner[0] + recorded.side / 2, recorded.corner[1] + recorded.side / 2]], UTM, 'EPSG:4326');
    const [asked, told] = [await northOf(UTM, center, move), await northOf(UTM, middle, move)];
    // Summer time begins on the 79th day of the winter, March 9.
    const suns = (days: number, steps: number, start: (day: number) => number) => Array.from({ length: days * steps }, (_, i) =>
        towardSun(sunAt(start(Math.floor(i / steps)) + ((i % steps) + 0.5) * 15 * 60_000, center), asked));
    const [june, winter] = [mergedDirections(suns(1, 16, () => Date.UTC(2024, 5, 21, 17)), 0), mergedDirections(suns(90, 32, (day) => Date.UTC(2024, 11, 21 + day, day < 78 ? 13 : 12)), 5)];
    assert.deepEqual([june.directions.length, winter.directions.length], [16, 98]);
    for (const [name, { directions, of }] of [['june', june], ['winter', winter]] as const) {
        const { sun, days } = recorded[name];
        assert.deepEqual([...of], days.flatMap((runs) => runs.split(' ').flatMap((run) => { const [value, times = 1] = run.split('*').map(Number); return Array(times).fill(value); })), `${name}: the direction of each step`);
        directions.forEach((direction, i) => near(direction, towardSun({ azimuth: sun[i][0], elevation: sun[i][1] }, told), 2e-6, `${name}: direction ${i}`));
    }
}

// The rule of the merging by the angles themselves, over random suns: a sun joins the nearest first sun of a group within the
// tolerance, and else begins a group. A group's direction is the mean of its suns, and the sun below the horizon is in none.
{
    let seed = 7;
    const chance = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (const tolerance of [0, 0.5, 3, 12]) {
        const suns = Array.from({ length: 400 }, () => towardSun({ azimuth: 360 * chance(), elevation: -10 + 100 * chance() }, 0));
        suns.push(suns[suns.findIndex(([, , up]) => up > 0)]);
        const angle = (a: Direction, b: Direction) => Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) / DEGREE;
        const groups: Direction[][] = [];
        const wanted = suns.map((sun) => {
            if (sun[2] <= 0) return -1;
            const [nearest] = groups.map(([first], group) => ({ group, apart: angle(sun, first) })).filter(({ apart }) => apart <= Math.max(tolerance, 1e-6 / DEGREE)).sort((a, b) => a.apart - b.apart);
            if (nearest) groups[nearest.group].push(sun);
            return nearest ? nearest.group : groups.push([sun]) - 1;
        });
        const { directions, of } = mergedDirections(suns, tolerance);
        assert.deepEqual([...of], wanted, `within ${tolerance} degrees`);
        directions.forEach((direction, group) => {
            const sum = [0, 1, 2].map((axis) => groups[group].reduce((total, sun) => total + sun[axis], 0));
            near(direction, sum.map((value) => value / Math.hypot(...sum)), 1e-12, `the mean of group ${group}`);
        });
    }
}

// The steps measured together: a run of shade ends with its day, where the sun is down, and where the group skips a step.
{
    const [a, b] = [{ month: 1, hour: 9, period: 'p' }, { month: 1, hour: 10, period: 'p' }];
    const steps = sunSteps(sunTable(step(100, 20, 10, 'mon', a), step(120, 30, 15, 'mon', a), step(130, -1, 30, 'mon', b), step(140, 30, 20, 'mon', b), step(100, 20, 7, 'tue', { ...a, month: 2 })), { dataRef: 'sun' });
    const of = [0, 1, -1, 2, 0];
    const all = sunGroups(steps, of, 'sun');
    assert.deepEqual(all, [{ value: undefined, order: [0, 1, -1, 2, -1, 0], minutes: [10, 15, 0, 20, 0, 7], days: 2, up: 26, columns: { period: 'p' } }]);
    const byHour = sunGroups(steps, of, 'sun', 'hour');
    assert.deepEqual(byHour.map(({ value, order, minutes, days, up }) => ({ value, order, minutes, days, up })), [
        { value: 9, order: [0, 1, -1, 0], minutes: [10, 15, 0, 7], days: 2, up: 16 }, { value: 10, order: [-1, 2], minutes: [0, 20], days: 1, up: 20 },
    ]);
    // Each column with one value over the group goes with it, so that a chart finds a step's time and a month's name.
    assert.deepEqual(byHour.map(({ columns }) => columns), [{ hour: 9, period: 'p' }, { day: 'mon', ...b }]);
    // Clouds from 10 to 11 part the clear hours of one day.
    const sky = ['clear', 'cloud', 'clear'].map((over, i) => step(100 + i, 20, 60, 'mon', { over }));
    assert.deepEqual(sunGroups(sunSteps(sunTable(...sky), { dataRef: 'sun' }), [0, 1, 2], 'sun', 'over').map(({ order, days }) => [order, days]), [[[0, -1, 2], 1], [[1], 1]]);
    assert.throws(() => sunGroups(steps, of, 'sun', 'season'), { message: 'by "season": "sun" has no such column.' });
    steps[3].columns = { ...steps[3].columns, hour: null };
    assert.throws(() => sunGroups(steps, of, 'sun', 'hour'), { message: '1 of the 5 rows of "sun" has no value in "hour".' });
}

// Systems ------------------------------------------------------------------------------------------------------------

// A pass measures in a system whose unit is a meter on the ground there, and else in the UTM zone of the place.
{
    const measuredIn = async (crs: string, place: PlanPoint) => (await metricAt(crs, (await move([place], 'EPSG:4326', crs))[0], move)).crs;
    const [here, south]: PlanPoint[] = [[-74.01, 40.71], [151.21, -33.87]];
    assert.deepEqual([await measuredIn(UTM, here), await measuredIn('EPSG:32118', here)], [UTM, 'EPSG:32118']);
    for (const crs of ['EPSG:4326', 'EPSG:3395', 'EPSG:3857', 'EPSG:2263']) assert.equal(await measuredIn(crs, here), UTM, crs);
    assert.deepEqual([await measuredIn('EPSG:4326', south), await measuredIn('EPSG:4326', [180, 10])], ['EPSG:32756', 'EPSG:32660']);
    // A Mercator keeps its meters at the equator, and a UTM zone loses them far from its middle.
    assert.deepEqual([await measuredIn('EPSG:3395', [10, 2]), await measuredIn(UTM, [-61, 40.7])], ['EPSG:3395', 'EPSG:32620']);
    const { place } = await metricAt(UTM, at(0, 0), move);
    near(place, [-74.0134516, 40.7127649], 1e-6, 'the place in degrees');
    const lost: PointMover = async () => { throw new Error('crs not found'); };
    await assert.rejects(metricAt('EPSG:9999', [0, 0], lost), { message: "cannot tell a meter in EPSG:9999, the workspace's system: set its coordinateFormat to one autk-core knows, such as a UTM zone's." });
}

// autk-core moves what it knows, with no database. What it does not know, autk-db moves.
{
    const asked: string[] = [];
    const moving = pointMover({ rawQuery: async ({ query }: { query: string }) => { asked.push(query); return [{ i: 0, x: 1, y: 2 }, { i: 1, x: 3, y: 4 }]; } } as unknown as AutkDb);
    near((await moving([[-74.0134516, 40.7127649]], 'EPSG:4326', UTM))[0], at(0, 0), 0.02, 'by autk-core');
    const before = asked.length;
    assert.deepEqual(await moving([[10, 10], [20, 20], [10, 10]], 'EPSG:2263', UTM), [[1, 2], [3, 4], [1, 2]]);
    assert.deepEqual([before, asked.length, asked[0].includes("'EPSG:2263', 'EPSG:32618'")], [0, 1, true]);
    await assert.rejects(moving([[10, 10], [20, 20], [30, 30]], 'EPSG:2263', UTM), { message: 'a point in EPSG:2263 has no place in EPSG:32618.' });
    // Rows keep their columns and their heights, and the ones they came from their shapes.
    const rows = table([{ type: 'Point', coordinates: [5, 6, 70] }, { name: 'a' }, 1], [null, { name: 'b' }], [{ type: 'GeometryCollection', geometries: [{ type: 'LineString', coordinates: [[1, 1], [2, 2, 9]] }] }]);
    const copy = structuredClone(rows);
    const doubled: PointMover = async (points) => points.map(([x, y]) => [2 * x, 2 * y]);
    assert.deepEqual((await movedRows(rows.features, 'a', 'b', doubled)).map(({ id, geometry, properties }) => [id, geometry, properties]), [
        [1, { type: 'Point', coordinates: [10, 12, 70] }, { name: 'a' }], [undefined, null, { name: 'b' }], [undefined, { type: 'GeometryCollection', geometries: [{ type: 'LineString', coordinates: [[2, 2], [4, 4, 9]] }] }, {}],
    ]);
    assert.deepEqual(rows, copy);
}

// Where a pass measures ----------------------------------------------------------------------------------------------

const square = (west: number, south: number, size: number): Position[] => [[west, south], [west + size, south], [west + size, south + size], [west, south + size], [west, south]];
const pieceOf = (rings: Position[][], base = 0, top = 10) => raised({ type: 'Feature', geometry: { type: 'GeometryCollection', geometries: [{ type: 'Polygon', coordinates: rings }] }, properties: { parts: [{ min_height: base, height: top }] } } as Feature).pieces;

// Cells: the middles that lie in an area, once however its polygons overlap, not in its holes. One under a building counts for
// 0, but under a piece that is held up for all of it.
{
    assert.deepEqual(gridOver([0, 0, 10, 6], 4), { west: 0, south: 0, size: 4, cols: 3, rows: 2 });
    assert.deepEqual(gridOver([0, 0, 0.6, 0.3], 0.1), { west: 0, south: 0, size: 0.1, cols: 6, rows: 3 });
    const cells = (areas: Position[][][][], pieces = [] as ReturnType<typeof pieceOf>, size = 1) => {
        const points = new Points('');
        addCells(points, gridOver([0, 0, 6, 6], size), areas, pieces, [100, 0], (area, cell) => 1000 * area + cell);
        return points;
    };
    const whole = cells([[[square(0, 0, 6)]]]);
    assert.deepEqual([whole.count, whole.row.slice(0, 7), whole.xyz.slice(3, 6), whole.normals.slice(0, 3), new Set(whole.weight)], [36, [0, 1, 2, 3, 4, 5, 6], [-98.5, 0.5, 0], [0, 0, 1], new Set([1])]);
    assert.deepEqual(cells([[[square(0, 0, 3)], [square(1, 1, 3)]]]).count, 9 + 9 - 4);
    assert.deepEqual(cells([[[square(0, 0, 6), square(2, 2, 2)]]]).count, 36 - 4);
    assert.deepEqual(cells([[[square(0, 0, 2)]], [[square(1, 0, 2)]]]).row, [0, 1, 6, 7, 1001, 1002, 1007, 1008]);
    assert.deepEqual(new Set(cells([[[square(0, 0, 6)]]], [], 2).weight), new Set([4]));
    const built = cells([[[square(0, 0, 6)]]], [...pieceOf([square(1, 1, 2)]), ...pieceOf([square(2, 2, 2)]), ...pieceOf([square(0, 4, 2)], 3)]);
    assert.deepEqual(built.row.filter((_, i) => built.weight[i] === 0), [7, 8, 13, 14, 15, 20, 21]);
    assert.equal(built.count, 36, 'each cell is measured');
}

// Lines: the middles of equal pieces of each straight stretch, none longer than the spacing. Together they are as long as the line.
{
    const points = new Points('');
    addLines(points, [[[[0, 0], [10, 0], [10, 3], [10, 3]]], [], [[[0, 0], [0, 4]], [[5, 5], [5, 7]]]], 4, [0, 0]);
    assert.deepEqual([points.row, points.weight.map((length) => rounded(length))], [[0, 0, 0, 0, 2, 2], [3.333333, 3.333333, 3.333333, 3, 4, 2]]);
    assert.deepEqual(points.xyz.slice(0, 3).map((value) => rounded(value)), [1.666667, 0, 0]);
    assert.deepEqual(points.xyz.slice(9), [10, 1.5, 0, 0, 2, 0, 5, 6, 0]);
}

// No more points than a pass takes, with their number, counted no further than there is a use in it.
{
    const points = new Points('take fewer');
    points.expect(MOST_POINTS + 1);
    points.expect(MOST_POINTS, true);
    assert.throws(() => points.expect(5_200_000, true), { message: '5,200,000 points to measure, and a pass takes 4,194,240: take fewer.' });
    assert.throws(() => points.expect(16 * MOST_POINTS + 1), { message: 'more than 67,107,841 points to measure, and a pass takes 4,194,240: take fewer.' });
}

/** The parts of a building, each `[ring, tags]`, as `joined-objects.ts` joins them. */
const building = (...parts: Array<[ring: Position[], tags: Record<string, unknown>]>): Feature =>
    ({ type: 'Feature', geometry: { type: 'GeometryCollection', geometries: parts.map(([ring]) => ({ type: 'Polygon', coordinates: ring.length > 0 ? [ring] : [] })) }, properties: { parts: parts.map(([, tags], geometryIndex) => ({ geometryIndex, ...tags })) } });

// Heights and bases as autk-core reads them: the first tag that is there, a number or not, a level as 3.4 m. A base is not
// scaled, and one below the ground is the ground. A part that does not stand stays in the building, and adds nothing.
{
    const stands = (tags: Record<string, unknown>, scale?: number) => raised(building([square(0, 0, 5), tags]), scale).pieces.map(({ base, top }) => [rounded(base), rounded(top)]);
    for (const [tags, wanted] of [
        [{ height: 12 }, [[0, 12]]], [{ height: '12 m' }, [[0, 12]]], [{ 'building:levels': 5 }, [[0, 17]]], [{ levels: '2', 'building:levels': 5 }, [[0, 6.8]]],
        [{ height: '', 'building:levels': 5 }, []], [{ height: null, levels: 5 }, []], [{ height: 'tall', levels: 5 }, []], [{}, []], [{ height: 12, min_height: 12 }, []],
        [{ height: 12, min_height: 4 }, [[4, 12]]], [{ height: 12, min_height: null, 'building:min_level': 2 }, [[0, 12]]], [{ height: 12, min_level: 1 }, [[3.4, 12]]],
        [{ height: 12, min_level: -1, 'building:min_level': 2 }, [[6.8, 12]]], [{ height: 12, min_height: -5 }, [[0, 12]]],
    ] as Array<[Record<string, unknown>, number[][]]>) assert.deepEqual(stands(tags), wanted, JSON.stringify(tags));
    assert.deepEqual(stands({ height: 12, min_height: 4 }, 2), [[4, 24]]);
    assert.deepEqual(stands({ height: 12, min_height: 15 }, 2), [[15, 24]]);
    const { row, pieces } = raised(building([square(0, 0, 5), { height: 9, 'roof:shape': 'pyramidal', 'roof:height': 3 }], [[], { height: 9 }], [square(9, 0, 5), {}]));
    assert.deepEqual(row.properties!.parts, [{ geometryIndex: 0, min_height: 0, height: 9, 'roof:shape': 'pyramidal', 'roof:height': 3 }, { geometryIndex: 1, min_height: 0, height: 0 }, { geometryIndex: 2, min_height: 0, height: 0 }]);
    assert.deepEqual([pieces.length, meshOf([row], [0, 0]).owners.length > 0], [1, true]);
}

// Faces: the walls and the roofs of a building, less what the building covers itself: the undersides, which autk-core turns
// up, the walls between two parts, and the roof under a tower. Halving changes no face's size.
{
    const faces = (longest: number, ...buildings: Feature[]) => {
        const all = buildings.map((one) => raised(one));
        const points = new Points('');
        addFaces(points, meshOf(all.map(({ row }) => row), [50, 60]), all.map(({ pieces }) => pieces), longest, [50, 60]);
        // The square meters of each building's faces by the way they look, those of a roof by its height too.
        const sizes = new Map<string, number>();
        points.weight.forEach((size, i) => {
            const [normal, up] = [points.normals.slice(3 * i, 3 * i + 3).map(Math.round), points.xyz[3 * i + 2]];
            const key = `${points.row[i]} ${normal.join()}${normal[2] === 1 ? ` at ${Math.round(up)}` : ''}`;
            sizes.set(key, (sizes.get(key) ?? 0) + size);
        });
        return { points, sizes: Object.fromEntries([...sizes].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, size]) => [key, rounded(size, 3)])) };
    };
    const box = building([square(60, 60, 10), { height: 10 }]);
    const walls = { '0 -1,0,0': 100, '0 0,-1,0': 100, '0 0,0,1 at 10': 100, '0 0,1,0': 100, '0 1,0,0': 100 };
    assert.deepEqual(faces(Infinity, box).sizes, walls);
    assert.equal(faces(Infinity, box).points.count, 10, 'a point for each triangle');
    const fine = faces(3, box);
    assert.deepEqual(fine.sizes, walls);
    assert.ok(fine.points.count > 200);
    // A middle lies on its own face, around the origin: the west wall at 60 - 50 east.
    fine.points.normals.forEach((value, i) => { if (i % 3 === 0 && value < -0.5) assert.equal(rounded(fine.points.xyz[i]), 10); });
    // A tower of 5 by 5 m, 10 m higher, on the same box: its walls and roof, and the box's roof less what it stands on. Its
    // outline lies along the halved triangles, each of which counts by its middle.
    const plinth = building([square(60, 60, 10), { height: 10 }], [square(62.5, 62.5, 5), { min_height: 10, height: 20 }]);
    assert.deepEqual(faces(2, plinth).sizes, { '0 -1,0,0': 150, '0 0,-1,0': 150, '0 0,0,1 at 10': 75, '0 0,0,1 at 20': 25, '0 0,1,0': 150, '0 1,0,0': 150 });
    // Two halves of a box share a wall, which is in it and not on it. Held up, it has no underside.
    const halves = building([[[60, 60], [65, 60], [65, 70], [60, 70], [60, 60]], { min_height: 10, height: 20 }], [[[65, 60], [70, 60], [70, 70], [65, 70], [65, 60]], { min_height: 10, height: 20 }]);
    assert.deepEqual(faces(1, halves).sizes, { '0 -1,0,0': 100, '0 0,-1,0': 100, '0 0,0,1 at 20': 100, '0 0,1,0': 100, '0 1,0,0': 100 });
    // A wall that stands against another building's stays.
    const neighbor = building([square(70, 60, 10), { height: 10 }]);
    assert.deepEqual(Object.keys(faces(1, box, neighbor).sizes).length, 10);
}

// Whole passes -------------------------------------------------------------------------------------------------------

/** The buildings a ray from a point crosses more than `least` meters along it, the nearest one first. */
function crossed({ positions, owners }: Mesh, point: ArrayLike<number>, way: Direction, least: number): number[] {
    const [cross, dot] = [(u: number[], v: number[]) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], (u: ArrayLike<number>, v: ArrayLike<number>) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2]];
    const found = new Map<number, number>();
    owners.forEach((owner, triangle) => {
        const [a, b, c] = [0, 3, 6].map((corner) => [...positions.subarray(triangle * 9 + corner, triangle * 9 + corner + 3)]);
        const [u, v, from] = [b.map((value, i) => value - a[i]), c.map((value, i) => value - a[i]), a.map((value, i) => point[i] - value)];
        const p = cross([...way], v);
        const size = dot(u, p);
        if (Math.abs(size) < 1e-12) return;
        const [s, q] = [dot(from, p) / size, cross(from, u)];
        const [t, along] = [dot(way, q) / size, dot(v, q) / size];
        if (s >= 0 && t >= 0 && s + t <= 1 && along > least) found.set(owner, Math.min(found.get(owner) ?? Infinity, along));
    });
    return [...found].sort(([, one], [, other]) => one - other).map(([owner]) => owner);
}

/** Runs a pass on `tables`, by rays, and keeps what the graphics card was handed. */
async function run(fields: Partial<ShadeComputeSpec>, tables: Record<string, FeatureCollection>, crs = UTM) {
    const handed: Array<{ mesh: Mesh; points: Points; directions: readonly Direction[]; resolution: number }> = [];
    const asked: Array<{ origins: number; directions: number; rule: string }> = [];
    const minutes: ShadeTools['minutes'] = async (mesh, points, directions, groups, resolution) => {
        handed.push({ mesh, points, directions, resolution });
        const [shade, longest] = [0, 1].map(() => new Float32Array(points.row.length * groups.length));
        points.row.forEach((_, point) => {
            const [place, normal] = [points.xyz, points.normals].map((values) => values.slice(3 * point, 3 * point + 3));
            const dark = directions.map((way) => way[0] * normal[0] + way[1] * normal[1] + way[2] * normal[2] <= 0 || crossed(mesh, place, way, 1).length > 0);
            groups.forEach(({ order, minutes: lengths, days }, group) => {
                const own = point * groups.length + group;
                let stretch = 0;
                order.forEach((direction, i) => {
                    stretch = direction >= 0 && dark[direction] ? stretch + lengths[i] : 0;
                    if (stretch > 0) shade[own] += lengths[i] / days;
                    longest[own] = Math.max(longest[own], stretch);
                });
            });
        });
        return { shade, longest };
    };
    const casters: ShadeTools['casters'] = async (mesh, buildings, origins, directions, lengths, rule) => {
        asked.push({ origins: origins.length / 3, directions: directions.length, rule });
        const by = new Float64Array(buildings);
        let all = 0;
        for (let point = 0; point < origins.length; point += 3) {
            directions.forEach((way, i) => {
                const owners = crossed(mesh, origins.subarray(point, point + 3), way, 1e-7);
                if (owners.length > 0) all += lengths[i];
                for (const owner of rule === 'nearest' ? owners.slice(0, 1) : owners) by[owner] += lengths[i];
            });
        }
        return { by, all };
    };
    const read = async (name: string) => { if (!tables[name]) throw new Error(`no table ${name}`); return tables[name]; };
    const result = await shadeOf(spec(fields), { crs, move, layer: read, receivers: read, sun: ({ dataRef }) => read(dataRef), minutes, casters });
    return { handed, asked, result, rows: result.features, computed: result.features.map((row) => row.properties!.compute as Record<string, number | null>) };
}
const layer = { id: 'city', dataRef: 'city', type: 'buildings', objectIdProperty: 'building_id' } as const;
const spec = (fields: Partial<ShadeComputeSpec> = {}): ShadeComputeSpec => ({
    type: 'shade', outputTableName: 'shade', layers: [layer], sun: { dataRef: 'sun' }, receivers: { dataRef: 'area', strategy: { type: 'inside', spacing: 2 } }, ...fields,
});
const measuring = (dataRef: string, strategy: ShadeComputeSpec['receivers']['strategy'], more: Partial<ShadeComputeSpec> = {}): Partial<ShadeComputeSpec> => ({ receivers: { dataRef, strategy, ...(strategy.type === 'surfaces' && { objectIdProperty: 'building_id' }) }, ...more });
/** A sun over the scenes, by its bearing from the grid's north, which lies 0.6435 degrees clockwise from true north there. */
const sun = (bearing: number, elevation: number, minutes = 60, day: unknown = 'mon', more: Step = {}) => step(bearing + 0.6435, elevation, minutes, day, more);

// A tower 60 m tall, whose shadow is 60 m long under a sun 45 degrees up in the south, and 30 m where its slope is 2.
const tower = (fields: Record<string, unknown> = {}): Row => [block(-20, 20, -10, 10), { building_id: 'tower', height: 60, name: 'T', ...fields }];
const city = table(tower());
const [low, high] = [45, Math.atan(2) / DEGREE];

// An area, with the mean of its open ground: 60 of its 90 m behind the tower, for 25 and then 20 of the 52 minutes of a day.
{
    const steps = sunTable(sun(180, low, 10), sun(180, low, 15), sun(180, -2, 30), sun(180, low, 20), sun(0, low, 7));
    const area = table([block(-20, 20, 10, 100), { name: 'yard', compute: { earlier: 1 } }, 'y'], [block(-20, 20, -10, 10), { name: 'under the tower' }]);
    const { rows, computed, handed } = await run({}, { city, sun: steps, area });
    assert.deepEqual(rows.map(({ id, geometry, properties }) => [id, geometry, properties!.name]), [['y', area.features[0].geometry, 'yard'], [undefined, area.features[1].geometry, 'under the tower']]);
    const { earlier, open_ground, sun_tolerance, ...measures } = computed[0];
    assert.deepEqual([earlier, open_ground, sun_tolerance], [1, 3600, 0]);
    near(Object.values(measures) as number[], [30, 25 * 2 / 3, 22, 30 / 52], 1e-4, 'in all, at a stretch, in the sun, and the part');
    assert.deepEqual(Object.keys(measures), ['shade_minutes', 'longest_shade_minutes', 'sun_minutes', 'shade_share']);
    assert.deepEqual(computed[1], { shade_minutes: null, longest_shade_minutes: null, sun_minutes: null, shade_share: null, open_ground: 0, sun_tolerance: 0 });
    // Three steps share a direction, and get one picture.
    assert.deepEqual([handed[0].directions.length, handed[0].points.count], [2, 20 * 45 + 20 * 10]);
    const some = await run({ measures: ['shade_share'] }, { city, sun: steps, area });
    assert.deepEqual(Object.keys(some.computed[0]), ['earlier', 'shade_share', 'open_ground', 'sun_tolerance']);
}

// A raster over the box of the areas, its rows from the south, in the system it was measured in: no value in a cell outside
// them or under a building. By a column, a band for each measure and value.
{
    const area = table([block(-30, 30, -20, 40)], [block(30, 50, 40, 60)]);
    const steps = sunTable(sun(180, low, 60, 'a', { month: 1.5 }), sun(180, high, 60, 'b', { month: 2 }));
    const { result } = await run(measuring('area', { type: 'cells', spacing: 10 }), { city, sun: steps, area });
    const [{ geometry, properties }] = result.features;
    const { bands, band_1, band_2, ...grid } = properties as Record<string, unknown> & { band_1: Float32Array; band_2: Float32Array };
    assert.deepEqual([geometry, grid], [null, { rasterResX: 8, rasterResY: 8, originalRasterResX: 8, originalRasterResY: 8, sun_tolerance: 0 }]);
    assert.deepEqual([result.bbox, (result as { crs?: unknown }).crs], [[...at(-30, -20), ...at(50, 60)], { type: 'name', properties: { name: UTM } }]);
    assert.deepEqual(bands, [{ id: 'band_1', label: 'shade_minutes' }, { id: 'band_2', label: 'longest_shade_minutes' }]);
    const picture = (band: Float32Array) => Array.from({ length: 8 }, (_, row) => [...band.subarray(row * 8, row * 8 + 8)].map((value) => (Number.isNaN(value) ? '.' : String(value))).join(' '));
    assert.deepEqual(picture(band_1), ['0 0 0 0 0 0 . .', '0 . . . . 0 . .', '0 . . . . 0 . .', '0 60 60 60 60 0 . .', '0 60 60 60 60 0 . .', '0 60 60 60 60 0 . .', '. . . . . . 0 0', '. . . . . . 0 0']);
    const byMonth = await run(measuring('area', { type: 'cells', spacing: 10 }, { by: 'month', measures: ['sun_minutes', 'shade_share'] }), { city, sun: steps, area: table([block(-30, 30, -20, 60)]) });
    const raster = byMonth.result.features[0].properties as Record<string, unknown> & { bands: Array<{ label: string }> };
    assert.deepEqual(raster.bands.map(({ label }) => label), ['sun_minutes_1_5', 'sun_minutes_2', 'shade_share_1_5', 'shade_share_2'], 'a dot of a value is an underscore, as a layer asks for a band');
    // 45 m behind the middle, in the shadow of the lower sun alone.
    assert.deepEqual([1, 2, 3, 4].map((band) => (raster[`band_${band}`] as Float32Array)[6 * 6 + 2]), [0, 60, 1, 0]);
    const once = await run(measuring('area', { type: 'cells', spacing: 10 }, { by: 'period', measures: ['shade_minutes'] }), { city, sun: sunTable(sun(180, low, 60, 'a', { period: 'spring' })), area });
    assert.deepEqual((once.result.features[0].properties as { bands: unknown }).bands, [{ id: 'band_1', label: 'shade_minutes' }], 'one value leaves the plain label');
}

// Lines, weighted by their length, and points at their own height, each facing up or its own way.
{
    const steps = sunTable(sun(180, low));
    const streets = table([{ type: 'LineString', coordinates: [at(0, 20), at(0, 120)] }, { name: 'away' }], [{ type: 'MultiLineString', coordinates: [[at(-60, 40), at(-20, 40)], [at(-20, 40), at(20, 40)]] }, { name: 'across' }], [null, { name: 'lost' }]);
    const { computed } = await run(measuring('streets', { type: 'along', spacing: 5 }), { city, sun: steps, streets });
    near(computed.slice(0, 2).map((row) => row.shade_share!), [0.5, 0.5], 1e-6, 'half of each street');
    assert.deepEqual([computed[2].shade_minutes, computed[2].sun_tolerance], [null, 0]);
    const eye = (y: number, z: number | undefined, normal: unknown): Row => [{ type: 'Point', coordinates: z === undefined ? at(0, y) : [...at(0, y), z] }, { normal }];
    const eyes = table(eye(40, undefined, [0, 0, 1]), eye(40, 25, [0, -2, 0]), eye(40, 35, '[0, -1, 0]'), eye(40, 35, [0, 1, 0]));
    const facing = await run(measuring('eyes', { type: 'points', spacing: 4, normal: 'normal' }), { city, sun: steps, eyes });
    // The shadow is 30 m high there. The last one looks away from the sun, and needs no picture.
    assert.deepEqual(facing.computed.map((row) => row.shade_minutes), [60, 60, 0, 60]);
    assert.deepEqual((await run(measuring('eyes', { type: 'points' }), { city, sun: steps, eyes })).computed.map((row) => row.shade_minutes), [60, 60, 0, 0]);
}

// Walls and roofs, a row for each building, its rows joined, with its columns. A box alone turns two of its walls from the sun.
{
    const homes = table([block(100, 120, 0, 20), { building_id: 7, height: 30, name: 'box' }], [block(200, 210, 0, 10), { building_id: 'split', height: 10, floors: 3 }], [block(210, 220, 0, 10), { building_id: 'split', height: 10 }], [block(300, 310, 0, 10), { building_id: 'flat' }]);
    const steps = sunTable(sun(225, low));
    const { rows, computed } = await run(measuring('homes', { type: 'surfaces', spacing: 4 }), { city: homes, sun: steps, homes });
    assert.deepEqual(rows.map(({ id, geometry, properties }) => [id, (geometry as GeometryCollection).geometries.length, properties!.name, properties!.floors, properties!.parts]), [
        ['7', 1, 'box', undefined, [{ geometryIndex: 0, height: 30 }]], ['split', 2, undefined, 3, [{ geometryIndex: 0, height: 10 }, { geometryIndex: 1, height: 10 }]], ['flat', 1, undefined, undefined, [{ geometryIndex: 0, height: 0 }]],
    ]);
    assert.deepEqual((rows[0].geometry as GeometryCollection).geometries, [homes.features[0].geometry]);
    near(computed.slice(0, 2).flatMap((row) => [row.faces!, row.shade_share!]), [2800, 1200 / 2800, 800, 300 / 800], 1e-3, 'the walls to the north and the east');
    assert.deepEqual([computed[2].faces, computed[2].shade_share], [0, null]);
    // A building stands as high as in the layer that has it, on its base, whatever else it is measured beside.
    const doubled = await run(measuring('homes', { type: 'surfaces' }, { layers: [{ ...layer, heightScale: 2 }] }), { city: homes, sun: steps, homes });
    assert.deepEqual(doubled.computed.map((row) => rounded(row.faces!, 3)), [4 * 1200 + 400, 60 * 20 + 200, 0]);
    // It keeps the columns and the height it came with.
    assert.deepEqual(doubled.rows[0].properties!.parts, [{ geometryIndex: 0, height: 30 }]);
}

// By a column of the sun's table: a row for each receiver and value, with the value and the columns that have one value there.
// Several values leave no shape, since they would lie over one another on a map.
{
    const steps = sunTable(sun(180, low, 60, 'a', { month: 1, season: 'winter', time: '9:00' }), sun(180, high, 30, 'b', { month: 6, season: 'summer', time: '9:00' }), sun(180, high, 30, 'b', { month: 6, season: 'summer', time: '9:30' }));
    const eyes = table([{ type: 'Point', coordinates: at(0, 50) }, { name: 'behind', season: 'its own' }, 'e'], [{ type: 'Point', coordinates: at(0, 20) }, { name: 'near' }]);
    const { rows } = await run(measuring('eyes', { type: 'points' }, { by: 'month', measures: ['shade_minutes'] }), { city, sun: steps, eyes });
    assert.deepEqual(rows.map(({ id, geometry, properties }) => { const { compute, ...columns } = properties!; return [id, geometry, columns, compute.shade_minutes]; }), [
        ['e:1', null, { ...steps.features[0].properties, name: 'behind', season: 'its own' }, 60],
        ['e:6', null, { azimuth: 180.6435, elevation: high, minutes: 30, day: 'b', month: 6, season: 'its own', name: 'behind' }, 0],
        ['autk-feature-1:1', null, { ...steps.features[0].properties, name: 'near' }, 60],
        ['autk-feature-1:6', null, { azimuth: 180.6435, elevation: high, minutes: 30, day: 'b', month: 6, season: 'summer', name: 'near' }, 60],
    ]);
    const nested = await run(measuring('eyes', { type: 'points' }, { by: 'of.hour', measures: ['shade_minutes'] }), { city, sun: sunTable(sun(180, low, 60, 'a', { of: { hour: 9 } })), eyes });
    assert.deepEqual([nested.rows[0].id, nested.rows[0].geometry, nested.rows[0].properties!.of], ['e', eyes.features[0].geometry, { hour: 9 }], 'one value leaves the shape');
}

// Who casts the shade on the open ground, the most first: every building between a cell and the sun, or the nearest alone.
{
    const homes = table(tower(), [block(-20, 20, 30, 40), { building_id: 'low', height: 10, name: 'L' }], [block(500, 510, 0, 10), { building_id: 'far', height: 5 }]);
    const steps = sunTable(sun(180, low, 60), sun(0, low, 20));
    // Behind the tower 70 m of 80, of which the low one stands on 10 and shades another 10. By the northern sun it shades the 10 before it.
    const area = table([block(-20, 20, 10, 60), { name: 'near' }], [block(-20, 20, 50, 90), { name: 'far' }]);
    const casting = (more: Partial<ShadeComputeSpec['aggregation'] & object> = {}, layers: ShadeComputeSpec['layers'] = [layer]) => run({ layers, aggregation: { type: 'casters', ...more } }, { city: homes, sun: steps, area });
    const { rows, computed, asked } = await casting({ points: 5000 });
    assert.deepEqual(rows.map(({ id, geometry, properties }) => [id, geometry.type, properties!.name, properties!.parts.length]), [['tower', 'GeometryCollection', 'T', 1], ['low', 'GeometryCollection', 'L', 1]]);
    // The ground is 70 m by 40, less what the low one stands on. Two areas hold 10 m of it, which count once.
    const ground = 70 * 40;
    near(computed.flatMap((row) => [row.shade_area!, row.shade_minutes!, row.share!]), [
        ground * (50 / 70 * 60) / 80, 50 / 70 * 60, 50 * 60 / (50 * 60 + 10 * 20), ground * (10 / 70 * 80) / 80, 10 / 70 * 80, 10 * 80 / (50 * 60 + 10 * 20),
    ], 1e-6, 'overlap');
    assert.deepEqual(computed.map((row) => [row.rank, row.sun_tolerance]), [[1, 0], [2, 0]]);
    assert.deepEqual(asked, [{ origins: 700, directions: 2, rule: 'overlap' }]);
    const nearest = await casting({ rule: 'nearest', points: 5000 });
    near(nearest.computed.map((row) => row.share!), [40 * 60 / 3200, 10 * 80 / 3200], 1e-9, 'nearest: what lies behind both is the low one\'s');
    // Every k-th open cell of all of them, so that no more are asked, and buildings of two layers under names of their own.
    const some = await casting({ points: 200 });
    assert.equal(some.asked[0].origins, Math.ceil(700 / 4));
    near(some.computed.map((row) => row.shade_area!), computed.map((row) => row.shade_area!), 1e-6, 'from a quarter of the cells');
    assert.deepEqual((await casting({}, [layer, { ...layer, id: 'again' }])).rows.map((row) => row.id), ['again:tower', 'city:tower', 'again:low', 'city:low']);
}

// The pictures: one size for the points alone, whatever stands around them, so that two cities over one area are measured in
// the same places.
{
    const steps = sunTable(sun(180, low));
    const taller = table(tower({ height: 200 }), [block(-400, -300, 0, 90), { building_id: 'new', height: 90 }]);
    const area = table([block(-20, 20, -40, 60)]);
    const [first, second] = [await run({}, { city, sun: steps, area }), await run({}, { city: taller, sun: steps, area })];
    assert.deepEqual([first.handed[0].points.xyz, first.handed[0].directions, first.handed[0].resolution], [second.handed[0].points.xyz, second.handed[0].directions, second.handed[0].resolution]);
    assert.notEqual(first.handed[0].mesh.owners.length, second.handed[0].mesh.owners.length);
    const sizeFor = async (side: number, more: Partial<ShadeComputeSpec> = {}) => (await run(measuring('area', { type: 'inside', spacing: side / 4 }, more), { city, sun: steps, area: table([block(0, side, 100, 100 + side)]) })).handed[0].resolution;
    assert.deepEqual([await sizeFor(100), await sizeFor(200), await sizeFor(400), await sizeFor(2000), await sizeFor(100, { resolution: 64 })], [512, 1024, 2048, 4096, 64]);
}

// A table without ids counts each row as a building, and a city can stand twice as tall, on its bases.
{
    const steps = sunTable(sun(180, low));
    const area = table([block(-20, 20, 10, 130)]);
    const rows = table([block(-20, 20, -10, 10), { height: 30 }], [block(-20, 20, -10, 10), { height: 60, min_height: 30 }]);
    const shaded = async (fields: Partial<ShadeComputeSpec>, buildings = rows) => rounded((await run(fields, { city: buildings, sun: steps, area })).computed[0].shade_share!, 4);
    const unnamed = { id: 'city', dataRef: 'city', type: 'buildings' } as const;
    assert.deepEqual([await shaded({ layers: [unnamed] }), await shaded({ layers: [{ ...unnamed, heightScale: 2 }] })], [0.5, 1]);
    // Held 30 m up, the lit ground before it stays lit where it is twice as tall.
    const held = table([block(-20, 20, -10, 10), { height: 60, min_height: 30 }]);
    assert.deepEqual([await shaded({ layers: [unnamed] }, held), await shaded({ layers: [{ ...unnamed, heightScale: 1.5 }] }, held)], [rounded(50 / 120, 4), rounded(80 / 120, 4)]);
}

// The same scene in meters, in degrees, in World Mercator and in feet, its buildings and its windows' ways said in each. The
// rows go out with the shapes they came with.
{
    const steps = sunTable(sun(150, 35, 60, 'a'), sun(200, 50, 45, 'a'), sun(243.9, 20, 30, 'a'));
    // A point that faces 90 degrees from the last sun, less a tenth of a degree, just sees it, and a tenth more, it does not.
    const bearings = [333.8, 334, 153.8, 154];
    const scene = {
        city: table([block(-20, 0, -10, 10), { building_id: 'b', height: 30 }], [block(0, 20, -10, 10), { building_id: 'b', height: 60, min_height: 8 }]),
        area: table([block(-60, 60, 12, 80), { name: 'yard' }]), eyes: table(...bearings.map((): Row => [{ type: 'Point', coordinates: [...at(200, 0), 12] }])),
    };
    const [place] = await move([at(0, 0)], UTM, 'EPSG:4326');
    const measured: number[][] = [];
    for (const crs of [UTM, 'EPSG:4326', 'EPSG:3395', 'EPSG:2263']) {
        const turned = await northOf(crs, place, move) - await northOf(UTM, place, move);
        const tables = Object.fromEntries(await Promise.all(Object.entries(scene).map(async ([name, { features }]) => [name, { type: 'FeatureCollection', features: crs === UTM ? features : await movedRows(features, UTM, crs, move) } as FeatureCollection] as const)));
        tables.eyes.features.forEach((row, i) => { row.properties = { normal: [Math.sin(bearings[i] * DEGREE + turned), Math.cos(bearings[i] * DEGREE + turned), 0] }; });
        const yard = await run(measuring('area', { type: 'inside', spacing: 4 }), { ...tables, sun: steps }, crs);
        const walls = await run(measuring('city', { type: 'surfaces', spacing: 4 }), { ...tables, sun: steps }, crs);
        const eyes = await run(measuring('eyes', { type: 'points', normal: 'normal' }), { ...tables, sun: steps }, crs);
        const raster = await run(measuring('area', { type: 'cells', spacing: 4 }), { ...tables, sun: steps }, crs);
        assert.deepEqual((raster.result as { crs?: unknown }).crs, { type: 'name', properties: { name: UTM } }, crs);
        assert.equal(yard.rows[0].geometry, tables.area.features[0].geometry);
        assert.deepEqual((walls.rows[0].geometry as GeometryCollection).geometries, tables.city.features.map((row) => row.geometry));
        assert.deepEqual((eyes.rows[0].geometry as Point).coordinates, (tables.eyes.features[0].geometry as Point).coordinates);
        measured.push([...yard.computed, ...eyes.computed].map((row) => row.shade_minutes!), [walls.computed[0].shade_minutes!, walls.computed[0].faces!]);
    }
    assert.deepEqual(measured[0].slice(1), [105, 135, 30, 0]);
    for (const [i, crs] of ['degrees', 'World Mercator', 'feet'].entries()) {
        near(measured[2 * i + 2], measured[0], 0.4, `${crs}: the yard and the eyes`);
        near(measured[2 * i + 3], measured[1], 0.6, `${crs}: the walls`);
    }
}

// Refused on the tables' rows, before anything is drawn.
{
    const steps = sunTable(sun(180, low));
    const area = table([block(0, 9, 20, 29)], [block(10, 19, 20, 29)]);
    const tables = { city, sun: steps, area, eyes: table([{ type: 'Point', coordinates: at(0, 40) }], [{ type: 'Point', coordinates: [] }], [null]), lines: table([{ type: 'LineString', coordinates: [at(0, 0), at(9, 9)] }]) };
    const refused = async (fields: Partial<ShadeComputeSpec>, message: string, more: Record<string, FeatureCollection> = {}) => assert.rejects(run(fields, { ...tables, ...more }), { message });
    await refused(measuring('lines', { type: 'cells', spacing: 1 }), '"lines" holds no areas, which strategy "cells" covers.');
    await refused(measuring('lines', { type: 'inside', spacing: 1 }), '"lines" holds no areas, which strategy "inside" measures.');
    await refused(measuring('area', { type: 'along', spacing: 1 }), '"area" holds no lines, which strategy "along" follows.');
    await refused(measuring('area', { type: 'points' }), '"area" holds no points, which strategy "points" measures.');
    await refused(measuring('eyes', { type: 'surfaces' }), '"eyes" holds no buildings, which strategy "surfaces" measures.');
    // A null shape and an empty point are no place, and an empty polygon is no area.
    await refused(measuring('eyes', { type: 'points' }), '2 of the 3 rows of "eyes" have no point to measure.');
    for (const type of ['cells', 'inside'] as const) await refused(measuring('area', { type, spacing: 1 }), '2 of the 3 rows of "area" have no area to measure.', { area: table([block(0, 9, 0, 9)], [{ type: 'Polygon', coordinates: [] }], [null]) });
    await refused(measuring('eyes', { type: 'points', normal: 'n' }), '1 of the 1 rows of "eyes" has no direction [x, y, z] in "n".', { eyes: table([{ type: 'Point', coordinates: at(0, 0) }, { n: [0, 0] }]) });
    await refused({ by: 'month' }, 'by "month": "sun" has no such column.');
    const days = sunTable(...Array.from({ length: 365 }, (_, day) => sun(180, low, 60, day)));
    await refused(measuring('area', { type: 'cells', spacing: 1 }, { by: 'day' }), 'by "day" gives 365 values, and a raster holds bands for 31: use strategy "inside", or a column with fewer.', { sun: days });
    await refused({ by: 'day', writeBack: true }, 'by "day" gives 365 values, whose rows have no shape, and autk-db keeps no row without one: take out writeBack.', { sun: days });
    const some = table(tower(), [block(30, 40, 0, 10), { height: 5 }], [block(50, 60, 0, 10), { building_id: null, height: 5 }], [block(70, 80, 0, 10), { building_id: '', height: 5 }]);
    await refused({}, '3 of the 4 rows of "city" have no "building_id": give each building an id, or take out objectIdProperty to count each row as a building.', { city: some });
    await refused({ aggregation: { type: 'casters' } }, '3 of the 4 rows of "city" have no "building_id": give each building an id.', { city: some });
    await refused(measuring('homes', { type: 'surfaces' }), '3 of the 4 rows of "homes" have no "building_id": give each building an id.', { homes: some });
    await refused(measuring('homes', { type: 'surfaces' }), 'no building of "homes" has a height, so none has a wall or a roof to measure.', { homes: table([block(0, 9, 0, 9), { building_id: 1 }]) });
    await refused(measuring('area', { type: 'inside', spacing: 100 }), 'strategy "inside" finds no point to measure on "area": take a smaller spacing.');
    await refused({ aggregation: { type: 'casters' } }, 'buildings stand on all the ground of "area".', { area: table([block(-5, 5, -5, 5)]) });
    const lot = { area: table([block(0, 30, 0, 20)]) };
    await refused(measuring('area', { type: 'cells', spacing: 0.01 }), '6,000,000 cells over the box of "area", and a pass takes 4,194,240: take a larger spacing or a smaller area.', lot);
    await refused(measuring('area', { type: 'inside', spacing: 0.01 }), '6,000,000 points to measure, and a pass takes 4,194,240: take a larger spacing or a smaller area.', lot);
    await refused(measuring('lines', { type: 'along', spacing: 0.000002 }), '6,363,962 points to measure, and a pass takes 4,194,240: take a larger spacing or fewer lines.');
}

// Refused by the keys alone, before a table is read.
{
    const refusal = (fields: Record<string, unknown>) => shadeRefusal(spec(fields as Partial<ShadeComputeSpec>));
    const withLayer = (fields: Record<string, unknown>, more: Record<string, unknown> = {}) => refusal({ layers: [{ ...layer, ...fields }], ...more });
    const withSun = (fields: Record<string, unknown>) => refusal({ sun: { dataRef: 'sun', ...fields } });
    const measured = (strategy: unknown, more: Record<string, unknown> = {}, fields: Record<string, unknown> = {}) => refusal({ receivers: { dataRef: 'area', strategy, ...more }, ...fields });
    const casting = (more: Record<string, unknown> = {}, fields: Record<string, unknown> = {}) => refusal({ aggregation: { type: 'casters', ...more }, ...fields });
    assert.equal(refusal({}), undefined);
    assert.equal(refusal({ workspace: 'west', layerType: 'polygons', writeBack: true, by: 'month', measures: ['shade_share'], resolution: 8192, sun: { dataRef: 'sun', workspace: 'autk', tolerance: 2, day: 'date' } }), undefined);
    // One document can take any strategy: a spacing beside points and an id beside any other are let be.
    for (const strategy of [{ type: 'cells', spacing: 1 }, { type: 'inside', spacing: 1 }, { type: 'along', spacing: 1 }, { type: 'points', spacing: 0 }, { type: 'points', normal: 'n' }, { type: 'surfaces' }, { type: 'surfaces', spacing: 1 }]) assert.equal(measured(strategy, { objectIdProperty: 'building_id' }), undefined, JSON.stringify(strategy));

    assert.equal(refusal({ measure: 'x' }), 'the pass has no key "measure": it takes type, workspace, outputTableName, layerType, writeBack, layers, sun, receivers, by, measures, aggregation and resolution.');
    assert.equal(refusal({ outputTableName: '' }), 'outputTableName must name the new table, not "".');
    for (const layers of [[], undefined, 'city']) assert.equal(refusal({ layers }), 'layers must list the buildings that cast shade.');
    assert.equal(withLayer({ id: 'roads', type: 'roads' }), 'layer "roads" has the type "roads", and only buildings cast shade.');
    assert.equal(withLayer({ scale: 2 }), 'layer "city" has no key "scale": it takes id, dataRef, type, objectIdProperty and heightScale.');
    assert.equal(withLayer({ dataRef: undefined }), 'layer "city": dataRef must name a table, not undefined.');
    assert.equal(withLayer({ objectIdProperty: '' }), 'layer "city": objectIdProperty must name a column, not "".');
    for (const heightScale of [0, -1, '2', null]) assert.equal(withLayer({ heightScale }), `layer "city": heightScale must be a number above 0, not ${JSON.stringify(heightScale)}.`);
    assert.equal(refusal({ sun: 'sun' }), 'sun must name the table of the sun\'s steps, not "sun".');
    assert.equal(withSun({ dataRef: 3 }), 'sun.dataRef must name a table, not 3.');
    assert.equal(withSun({ bearing: 'a' }), 'sun has no key "bearing": it takes dataRef, workspace, tolerance, azimuth, elevation, minutes and day.');
    assert.equal(withSun({ azimuth: 180 }), 'sun.azimuth must name a column, not 180.');
    for (const tolerance of [-1, '2', null]) assert.equal(withSun({ tolerance }), `sun.tolerance must be a number of degrees, 0 or more, not ${JSON.stringify(tolerance)}.`);
    assert.equal(refusal({ receivers: undefined }), 'receivers.dataRef must name a table, not undefined.');
    assert.equal(measured({ type: 'cells', spacing: 1 }, { id: 'x' }), 'receivers has no key "id": it takes dataRef, objectIdProperty and strategy.');
    for (const strategy of [undefined, { type: 'grid' }]) assert.equal(measured(strategy), `receivers.strategy.type must be one of cells, inside, along, points, surfaces, not ${JSON.stringify(strategy?.type)}.`);
    assert.equal(measured({ type: 'cells', space: 1 }), 'strategy "cells" has no key "space": it takes type and spacing.');
    assert.equal(measured({ type: 'cells', spacing: 1, normal: 'n' }), 'strategy "cells" has no key "normal": it takes type and spacing.');
    assert.equal(measured({ type: 'points', normal: 3 }), 'receivers.strategy.normal must name a column, not 3.');
    for (const type of ['cells', 'inside', 'along']) for (const spacing of [undefined, 0, '4']) assert.equal(measured({ type, spacing }), `strategy "${type}" needs a spacing in meters, above 0.`);
    assert.equal(measured({ type: 'surfaces', spacing: 0 }, { objectIdProperty: 'id' }), 'strategy "surfaces" needs a spacing in meters, above 0.');
    assert.equal(measured({ type: 'surfaces' }), 'strategy "surfaces" gives a row for each building: set objectIdProperty.');
    assert.equal(measured({ type: 'surfaces' }, { objectIdProperty: 'id' }, { layers: [{ ...layer, objectIdProperty: undefined, heightScale: 2 }] }), 'layer "city" has a heightScale, and strategy "surfaces" finds the buildings it raises by their ids: set the layer\'s objectIdProperty.');
    assert.equal(measured({ type: 'cells', spacing: 1 }, {}, { layerType: 'polygons' }), 'strategy "cells" gives a raster, which no map draws as polygons: take out layerType.');
    assert.equal(measured({ type: 'cells', spacing: 1 }, {}, { layerType: 'raster' }), undefined);
    assert.equal(measured({ type: 'cells', spacing: 1 }, {}, { writeBack: true }), 'strategy "cells" gives a raster, and writeBack keeps tables of features: take it out.');
    assert.equal(refusal({ by: '' }), 'by must name a column, not "".');
    for (const measures of [[], 'shade_minutes', ['shade'], ['shade_share', 'shade_share']]) assert.equal(refusal({ measures }), `measures must list some of shade_minutes, longest_shade_minutes, sun_minutes, shade_share, each once, not ${JSON.stringify(measures)}.`);
    for (const resolution of [4, 8193, 512.5, '512']) assert.equal(refusal({ resolution }), `resolution must be a whole number of pixels from 8 to 8192, not ${JSON.stringify(resolution)}.`);

    assert.equal(casting({ rule: 'nearest', points: 10 }, { writeBack: true, layerType: 'buildings' }), undefined);
    assert.equal(refusal({ aggregation: { type: 'minutes' } }), 'aggregation.type must be "casters", not "minutes".');
    assert.equal(casting({ rays: 5 }), 'aggregation has no key "rays": it takes type, rule and points.');
    assert.equal(casting({ rule: 'first' }), 'aggregation.rule must be "overlap" or "nearest", not "first".');
    for (const points of [0, 2.5, '9']) assert.equal(casting({ points }), `aggregation.points must be a whole number of points, 1 or more, not ${JSON.stringify(points)}.`);
    assert.equal(casting({}, { receivers: { dataRef: 'area', strategy: { type: 'cells', spacing: 2 } } }), 'aggregation "casters" counts ground: set strategy to "inside".');
    assert.equal(casting({}, { by: 'month' }), 'aggregation "casters" counts all steps together: take out by.');
    assert.equal(casting({}, { layers: [{ ...layer, objectIdProperty: undefined }] }), 'aggregation "casters" gives a row for each building: set objectIdProperty.');
    for (const key of ['measures', 'resolution']) assert.equal(casting({}, { [key]: key === 'measures' ? ['shade_share'] : 512 }), `a pass of casters has no key "${key}": it takes type, workspace, outputTableName, layerType, writeBack, layers, sun, receivers and aggregation.`);

    // A map draws cells as a raster, buildings as buildings, and the others as their own table.
    assert.deepEqual([shadeType(spec(measuring('a', { type: 'cells', spacing: 1 }))), shadeType(spec(measuring('a', { type: 'surfaces' }))), shadeType(spec({ aggregation: { type: 'casters' } })), shadeType(spec()), shadeType(spec(measuring('a', { type: 'points' })))], ['raster', 'buildings', 'buildings', undefined, undefined]);
}

console.log('shade: all cases passed');
