import { valueAtPath } from '@urban-toolkit/autk-core';
import type { SunStepsSpec } from '@urban-toolkit/the-urban-grammar';
import type { FeatureCollection } from 'geojson';
import type { PlanPoint, PointMover } from './given-rows';
import { someRows } from './render-layers';

/**
 * The steps of a shade pass's sun: read from their table, turned to the grid's north, and merged into the directions the
 * pictures are taken from. Nothing here needs a page or a GPU, so the unit tests run it in Node.
 */

/** A direction as a unit vector along east, north and up. */
export type Direction = [number, number, number];

/** A step of the sun: its bearing from true north and its angle above the horizon, in degrees, its minutes, its day, and its row's columns. */
export type SunStep = { azimuth: number; elevation: number; minutes: number; day: string | number; columns: Record<string, unknown> };

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * The steps of `table`, in the order of its rows. It throws when rows lack a number or a day, saying how many, when a day
 * comes back after another, and when the sun is up in none.
 */
export function sunSteps(table: FeatureCollection, spec: SunStepsSpec): SunStep[] {
    const { dataRef, azimuth = 'azimuth', elevation = 'elevation', minutes = 'minutes', day = 'day' } = spec;
    const columns = table.features.map((row) => (row.properties ?? {}) as Record<string, unknown>);
    const read = (column: string, valid: (value: unknown) => boolean, lack: string): unknown[] => {
        const values = columns.map((row) => valueAtPath(row, column));
        const without = values.filter((value) => !valid(value)).length;
        if (without > 0) throw new Error(`${someRows(without, values.length, dataRef)} no ${lack} in "${column}".`);
        return values;
    };
    const azimuths = read(azimuth, isNumber, 'number') as number[];
    const elevations = read(elevation, isNumber, 'number') as number[];
    const lengths = read(minutes, (value) => isNumber(value) && value > 0, 'number above 0') as number[];
    const days = read(day, (value) => value !== undefined && value !== null && value !== '', 'day') as Array<string | number>;
    const past = new Set<string | number>();
    days.forEach((value, at) => {
        if (at === 0 || value === days[at - 1]) return;
        past.add(days[at - 1]);
        if (past.has(value)) throw new Error(`the rows of "${dataRef}" are not in the order of time: ${JSON.stringify(value)} comes back after ${JSON.stringify(days[at - 1])}.`);
    });
    if (!elevations.some((angle) => angle > 0)) throw new Error(`the sun is never up in "${dataRef}".`);
    return columns.map((row, at) => ({ azimuth: azimuths[at], elevation: elevations[at], minutes: lengths[at], day: days[at], columns: row }));
}

/** The angle, in radians and clockwise, from the y axis of `crs` to true north at a place in degrees. */
export async function northOf(crs: string, [lon, lat]: PlanPoint, move: PointMover): Promise<number> {
    const [[x, y], [nx, ny]] = await move([[lon, lat], [lon, lat + 0.00001]], 'EPSG:4326', crs);
    return Math.atan2(nx - x, ny - y);
}

/** The way to the sun at a step, on a grid whose y axis lies `north` radians counterclockwise from true north. */
export function towardSun({ azimuth, elevation }: Pick<SunStep, 'azimuth' | 'elevation'>, north: number): Direction {
    const [turn, rise] = [azimuth * Math.PI / 180 + north, elevation * Math.PI / 180];
    return [Math.sin(turn) * Math.cos(rise), Math.cos(turn) * Math.cos(rise), Math.sin(rise)];
}

/**
 * The directions pictures are taken from, and which of them each of `suns` is, or -1 for one that is not above the horizon.
 * A sun within `tolerance` degrees of the first of a group joins the nearest such group, whose direction is the mean of its
 * suns. So does Autark's own page of shadows (`buildDirectionGraph` in usecases/src/shadows/src/compute-temporal.ts).
 */
export function mergedDirections(suns: readonly Direction[], tolerance: number): { directions: Direction[]; of: Int32Array } {
    const firsts: Direction[] = [];
    const sums: Direction[] = [];
    const of = new Int32Array(suns.length).fill(-1);
    // Two suns lie within an angle when the cosine between them is no less than the angle's.
    const near = Math.cos(Math.max(1e-6, tolerance * Math.PI / 180));
    suns.forEach((sun, at) => {
        if (sun[2] <= 0) return;
        let nearest = -1;
        let closest = near;
        for (let i = 0; i < firsts.length; i++) {
            const cosine = sun[0] * firsts[i][0] + sun[1] * firsts[i][1] + sun[2] * firsts[i][2];
            if (cosine >= closest) [closest, nearest] = [cosine, i];
        }
        if (nearest < 0) {
            nearest = firsts.push(sun) - 1;
            sums.push([0, 0, 0]);
        }
        for (const axis of [0, 1, 2]) sums[nearest][axis] += sun[axis];
        of[at] = nearest;
    });
    return { directions: sums.map((sum) => { const length = Math.hypot(...sum); return sum.map((value) => value / length) as Direction; }), of };
}

/**
 * The steps that are measured together: the directions of its steps in the order of time, each with its minutes, where -1
 * ends a run of shade; how many days they are on; the minutes a day the sun is up; and the columns that have one value over
 * all of them.
 */
export type SunGroup = { value: unknown; order: number[]; minutes: number[]; days: number; up: number; columns: Record<string, unknown> };

/**
 * `steps` in groups by the value of the column `by`, in the order the values first come, or all in one without it. `of` is
 * the direction of each step, as {@link mergedDirections} gives it. A run ends with its day, where the sun is down, and where
 * the next step of the group is not the table's next. It throws when steps have no value in `by`.
 */
export function sunGroups(steps: readonly SunStep[], of: ArrayLike<number>, dataRef: string, by?: string): SunGroup[] {
    const values = steps.map(({ columns }) => (by === undefined ? undefined : valueAtPath(columns, by)));
    if (by !== undefined) {
        const without = values.filter((value) => value === undefined || value === null || value === '').length;
        if (without === steps.length) throw new Error(`by "${by}": "${dataRef}" has no such column.`);
        if (without > 0) throw new Error(`${someRows(without, steps.length, dataRef)} no value in "${by}".`);
    }
    const members = new Map<unknown, number[]>();
    values.forEach((value, at) => { if (!members.get(value)?.push(at)) members.set(value, [at]); });
    return [...members].map(([value, rows]) => {
        const [order, minutes]: [number[], number[]] = [[], []];
        rows.forEach((at, i) => {
            if (i > 0 && (rows[i - 1] !== at - 1 || steps[at].day !== steps[at - 1].day)) {
                order.push(-1);
                minutes.push(0);
            }
            order.push(of[at]);
            minutes.push(of[at] < 0 ? 0 : steps[at].minutes);
        });
        const days = new Set(rows.map((at) => steps[at].day)).size;
        const shared = Object.entries(steps[rows[0]].columns).filter(([name, held]) => name !== 'compute' && rows.every((at) => steps[at].columns[name] === held));
        return { value, order, minutes, days, up: minutes.reduce((sum, length) => sum + length, 0) / days, columns: Object.fromEntries(shared) };
    });
}
