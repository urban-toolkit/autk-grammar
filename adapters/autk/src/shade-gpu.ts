import * as autkCompute from '@urban-toolkit/autk-compute';
import { counted } from './shade-receivers';
import type { Mesh, Points } from './shade-receivers';
import type { Direction, SunGroup } from './sun-directions';

/**
 * What a shade pass runs on the graphics card: pictures of the city from the sun, and rays toward it. The autk-compute on
 * npm, 5.0.0, has neither, and a named import of what it lacks would keep the whole adapter from loading there. So its
 * classes are looked up as a pass runs, by the types told here.
 */

type Matrix = { readonly cols: number };
type Gpu = {
    upload(values: Float32Array | Uint32Array): Promise<Matrix>;
    zeros(rows: number, cols: number, kind: 'u32'): Promise<Matrix>;
    scatter(kernel: { inputs: Matrix[]; outputs: Matrix[]; rows: number; body: string }): Promise<void>;
    read(matrix: Matrix): Promise<Float32Array | Uint32Array>;
    release(matrix: Matrix): void;
};
type Sampling = { type: 'directions'; directions: readonly Direction[] };
type SunScene = {
    runGpu(gpu: Gpu, options: { sampling: Sampling; resolution: number; biasMeters: number; output: 'masks' }): Promise<Matrix>;
    dispose(): Promise<void>;
};
type RayScene = {
    run(options: {
        origins: Float32Array; sampling: Sampling; minDistance: number;
        query: { type: 'closest' } | { type: 'all'; maxHits: number; distinctBy: 'feature' };
    }): Promise<{ counts: Uint32Array; truncated: Uint8Array; hit(ray: number, rank: number): { ownerIndex: number } | undefined }>;
    dispose(): Promise<void>;
};
const library = autkCompute as unknown as {
    ComputeRender: new () => { prepare(input: { mesh: { positions: Float32Array }; receivers: Float32Array; normals: Float32Array }): Promise<SunScene> };
    ComputeRaycast: new () => { prepare(input: { mesh: { positions: Float32Array; ownerIndices: Uint32Array } }): Promise<RayScene> };
    GpuWorkspace: { run<T>(work: (gpu: Gpu) => Promise<T>): Promise<T> };
};

/** Why the installed autk-compute cannot run a shade pass, or `undefined` when it can. */
export function shadeAbilityRefusal(): string | undefined {
    return typeof library.ComputeRender?.prototype?.prepare === 'function' ? undefined
        : 'the installed autk-compute cannot take pictures from the sun. Install an Autark release that can.';
}

/**
 * How far behind the nearest wall or roof a point has to be to count as in its shade, in meters along the way to the sun. A
 * picture gives a surface one depth a pixel, so a wall would else shade itself. Autark's own page of shadows sets the same.
 */
const MARGIN = 1;

/** The most minutes read back at once, by point and group, which keeps them under 64 MB. */
const MINUTES_AT_ONCE = 8 * 1024 * 1024;

/**
 * The minutes a day each point is in shade, and its longest unbroken shade on any one day, group by group: point 0's of every
 * group, then point 1's. The city is drawn from each direction once. The answers, a bit for each point and direction, stay
 * on the graphics card, where a kernel follows each group's steps through them, each step with its own minutes.
 */
export async function minutesInShade(mesh: Mesh, points: Points, directions: readonly Direction[], groups: readonly SunGroup[], resolution: number): Promise<{ shade: Float32Array; longest: Float32Array }> {
    const count = points.row.length;
    const [shade, longest] = [new Float32Array(count * groups.length), new Float32Array(count * groups.length)];
    const scene = await new library.ComputeRender().prepare({ mesh: { positions: mesh.positions }, receivers: Float32Array.from(points.xyz), normals: Float32Array.from(points.normals) });
    try {
        await library.GpuWorkspace.run(async (gpu) => {
            // Each point's row: four columns of runs, which this pass has no use for, then its answers, 32 directions a column.
            const answers = await scene.runGpu(gpu, { sampling: { type: 'directions', directions }, resolution, biasMeters: MARGIN, output: 'masks' });
            const some = Math.max(1, Math.floor(MINUTES_AT_ONCE / count));
            for (let first = 0; first < groups.length; first += some) {
                const held = groups.slice(first, first + some);
                const starts = [0];
                for (const { order } of held) starts.push(starts[starts.length - 1] + order.length);
                const inputs = [
                    answers, await gpu.upload(Uint32Array.from(held.flatMap(({ order }) => order))),
                    await gpu.upload(Float32Array.from(held.flatMap(({ minutes }) => minutes))), await gpu.upload(Uint32Array.from(starts)),
                ];
                const out = await gpu.zeros(count, held.length * 2, 'u32');
                await gpu.scatter({
                    inputs, outputs: [out], rows: count,
                    body: `
                    for (var group = 0u; group < ${held.length}u; group++) {
                        var total = 0.0; var most = 0.0; var run = 0.0;
                        for (var at = x3[group]; at < x3[group + 1u]; at++) {
                            let direction = x1[at];
                            if (direction < ${directions.length}u && (x0[row * ${answers.cols}u + 4u + direction / 32u] & (1u << (direction % 32u))) != 0u) {
                                total += x2[at]; run += x2[at]; most = max(most, run);
                            } else { run = 0.0; }
                        }
                        atomicStore(&out0[(row * ${held.length}u + group) * 2u], bitcast<u32>(total));
                        atomicStore(&out0[(row * ${held.length}u + group) * 2u + 1u], bitcast<u32>(most));
                    }`,
                });
                const minutes = new Float32Array((await gpu.read(out)).buffer);
                for (let point = 0; point < count; point++) {
                    held.forEach(({ days }, at) => {
                        const from = (point * held.length + at) * 2;
                        shade[point * groups.length + first + at] = minutes[from] / days;
                        longest[point * groups.length + first + at] = minutes[from + 1];
                    });
                }
                for (const matrix of [...inputs.slice(1), out]) gpu.release(matrix);
            }
        });
    } catch (error) {
        // autk-compute's words for answers that take more memory than the card gives one buffer.
        if (!(error instanceof RangeError)) throw error;
        throw new Error(`${counted(count)} points in ${counted(directions.length)} directions are more answers than this graphics card holds at once: take a larger spacing, a larger tolerance or fewer steps.`);
    } finally {
        await scene.dispose();
    }
    return { shade, longest };
}

/** The most words of answers rays bring back at once, 64 MB, and the most buildings one ray is followed through. */
const [WORDS_AT_ONCE, MOST_HITS] = [16 * 1024 * 1024, 4096];

/**
 * The minutes of shade each of `buildings` buildings casts on the points at `origins`, added up over them, and the minutes
 * they are in shade: a ray from each point toward each direction, which counts for the `minutes` of that direction. By
 * `overlap` every building on a ray is credited, and by `nearest` the first alone.
 */
export async function minutesCast(mesh: Mesh, buildings: number, origins: Float32Array, directions: readonly Direction[], minutes: ArrayLike<number>, rule: 'overlap' | 'nearest'): Promise<{ by: Float64Array; all: number }> {
    const by = new Float64Array(buildings);
    let all = 0;
    if (mesh.owners.length === 0) return { by, all };
    const scene = await new library.ComputeRaycast().prepare({ mesh: { positions: mesh.positions, ownerIndices: mesh.owners } });
    try {
        const jobs: Array<[from: number, to: number, first: number, last: number, hits: number]> = [[0, origins.length / 3, 0, directions.length, 8]];
        while (jobs.length > 0) {
            const [from, to, first, last, hits] = jobs.pop()!;
            const [points, ways] = [to - from, last - first];
            if (points * ways > 1 && points * ways * (2 + 4 * hits) > WORDS_AT_ONCE) {
                const [point, way] = [from + (points >> 1), first + (ways >> 1)];
                if (points > ways) jobs.push([from, point, first, last, hits], [point, to, first, last, hits]);
                else jobs.push([from, to, first, way, hits], [from, to, way, last, hits]);
                continue;
            }
            const { counts, truncated, hit } = await scene.run({
                origins: origins.slice(from * 3, to * 3), sampling: { type: 'directions', directions: directions.slice(first, last) }, minDistance: 1e-7,
                query: rule === 'nearest' ? { type: 'closest' } : { type: 'all', maxHits: hits, distinctBy: 'feature' },
            });
            if (rule === 'overlap' && truncated.some(Boolean)) {
                if (hits >= MOST_HITS) throw new Error(`more than ${counted(MOST_HITS)} buildings stand between one point and the sun.`);
                jobs.push([from, to, first, last, hits * 2]);
                continue;
            }
            counts.forEach((found, ray) => {
                if (found === 0) return;
                const length = minutes[first + ray % ways];
                all += length;
                for (let rank = 0; rank < found; rank++) by[hit(ray, rank)!.ownerIndex] += length;
            });
        }
    } finally {
        await scene.dispose();
    }
    return { by, all };
}
