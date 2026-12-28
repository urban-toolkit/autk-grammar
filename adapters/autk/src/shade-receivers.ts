import { TriangulatorBuildings } from '@urban-toolkit/autk-core';
import type { Feature, FeatureCollection, Geometry, Position } from 'geojson';
import { PART_TAG_GROUPS } from './building-parts';
import type { Direction } from './sun-directions';

/**
 * Where a shade pass measures, in a system of meters: the points of its receivers, and the buildings around them as it
 * raises them. Nothing here needs a page or a GPU, so the unit tests run it in Node.
 */

/** The most points one pass takes: 64 for each of the 65,535 workgroups WebGPU lets a shader run in. */
export const MOST_POINTS = 4_194_240;

/** A number of points or cells, as a refusal says it. */
export const counted = (count: number) => Math.round(count).toLocaleString('en-US');

/**
 * The points of a pass around its origin: three numbers each for its place and for the way it faces, the row it is of, and
 * how much it counts for in that row: the square meters of its cell or its piece of a face, the meters of its piece of a
 * line, or 0 under a building. It keeps no more than a pass takes, and counts on, so that a refusal can say how many.
 */
export class Points {
    readonly xyz: number[] = [];
    readonly normals: number[] = [];
    readonly row: number[] = [];
    readonly weight: number[] = [];
    count = 0;

    /** @param mend What makes them fewer, as a refusal says it. */
    constructor(private readonly mend: string) {}

    add(x: number, y: number, z: number, [east, north, up]: Direction, row: number, weight: number): void {
        this.expect(++this.count);
        if (this.count > MOST_POINTS) return;
        this.xyz.push(x, y, z);
        this.normals.push(east, north, up);
        this.row.push(row);
        this.weight.push(weight);
    }

    /** Refuses `count` points when a pass takes fewer, but for the `last` count only once they are so many that there is no use in counting on. */
    expect(count: number, last = false): void {
        const endless = count > 16 * MOST_POINTS;
        if (endless || (last && count > MOST_POINTS))
            throw new Error(`${endless ? 'more than ' : ''}${counted(count)} points to measure, and a pass takes ${counted(MOST_POINTS)}: ${this.mend}.`);
    }
}

/** The lines of a shape, those of a collection too, but for empty ones. */
export function linesOf(shape: Geometry | null): Position[][] {
    if (shape?.type === 'GeometryCollection') return shape.geometries.flatMap(linesOf);
    const lines = shape?.type === 'LineString' ? [shape.coordinates] : shape?.type === 'MultiLineString' ? shape.coordinates : [];
    return lines.filter((line) => line.length > 1);
}

/** The polygons of a shape, each as its rings, those of a collection too, but for empty ones. */
export function polygonsOf(shape: Geometry | null): Position[][][] {
    if (shape?.type === 'GeometryCollection') return shape.geometries.flatMap(polygonsOf);
    const polygons = shape?.type === 'Polygon' ? [shape.coordinates] : shape?.type === 'MultiPolygon' ? shape.coordinates : [];
    return polygons.filter((rings) => rings[0]?.length > 0);
}

/** The outlines of a building's shape: its polygons, and its lines, each a ring, as autk-core draws them. */
export const outlinesOf = (shape: Geometry | null): Position[][][] => [...polygonsOf(shape), ...linesOf(shape).map((ring) => [ring])];

/** West, south, east and north ends. */
export type Box = [number, number, number, number];

/** The box of the positions of `lines`. */
export function boxOf(lines: ReadonlyArray<readonly Position[]>): Box {
    const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const line of lines) {
        for (const [x, y] of line) {
            box[0] = Math.min(box[0], x);
            box[1] = Math.min(box[1], y);
            box[2] = Math.max(box[2], x);
            box[3] = Math.max(box[3], y);
        }
    }
    return box;
}

// The buildings -----------------------------------------------------------------------------------------------------

/** A piece of a building that stands: its outline, its base and its top, in meters above the ground. */
export type Piece = { rings: Position[][]; base: number; top: number; box: Box };

/** The height of a level, in meters, as autk-core takes it (`FLOOR_HEIGHT` in autk-core/src/triangulator-buildings.ts). */
const LEVEL = 3.4;

/**
 * The meters `tags` give a part, as autk-core reads them (`computeBuildingHeights` in the same file): those of the first one
 * that is there, 0 when it holds no number, whatever the others say. Only a `min_level` below 0 is passed over.
 */
function metersOf(part: Record<string, unknown>, tags: readonly string[]): number {
    const numberIn = (tag: string) => Number.parseFloat(String(part[tag])) || 0;
    const tag = tags.find((name) => name in part && !(name === 'min_level' && numberIn(name) < 0));
    return tag === undefined ? 0 : numberIn(tag) * (tag.includes('level') ? LEVEL : 1);
}

/**
 * A joined building (see `joined-objects.ts`) as a pass raises it: each part with its height times `scale`, its base, which
 * is the ground without one, and its own roof. Its `pieces` are the parts that stand. autk-core raises nothing of one no
 * higher than its base, and says so in the console.
 */
export function raised(building: Feature, scale = 1): { row: Feature; pieces: Piece[] } {
    const [heights, bases] = PART_TAG_GROUPS;
    const { geometries } = building.geometry as { geometries: Geometry[] };
    const pieces: Piece[] = [];
    const parts = (building.properties!.parts as Array<Record<string, unknown>>).map((part, geometryIndex) => {
        const outlines = outlinesOf(geometries[geometryIndex]);
        const base = Math.max(0, metersOf(part, bases));
        // autk-core would stop at an empty polygon that has a height.
        const top = outlines.length > 0 ? metersOf(part, heights) * scale : 0;
        if (top > base) pieces.push(...outlines.map((rings) => ({ rings, base, top, box: boxOf(rings) })));
        const roof = Object.fromEntries(Object.entries(part).filter(([name]) => name.startsWith('roof:')));
        return { ...roof, geometryIndex, min_height: base, height: top };
    });
    return { row: { type: 'Feature', geometry: { type: 'GeometryCollection', geometries }, properties: { parts } }, pieces };
}

/** Triangles, nine numbers each around an origin, and the place of the building each is of. */
export type Mesh = { positions: Float32Array; owners: Uint32Array };

/** The walls, roofs and undersides of `buildings`, as {@link raised} gives them, around `origin`. */
export function meshOf(buildings: Feature[], origin: readonly number[]): Mesh {
    const [chunks, components] = TriangulatorBuildings.buildMesh({ type: 'FeatureCollection', features: buildings } as FeatureCollection, [...origin]);
    const count = chunks.reduce((sum, { indices }) => sum + indices!.length / 3, 0);
    const [positions, owners] = [new Float32Array(count * 9), new Uint32Array(count)];
    let at = 0;
    for (const { position, indices } of chunks) for (const corner of indices!) for (const axis of [0, 1, 2]) positions[at++] = position[corner * 3 + axis];
    // autk-core gives a building's triangles together, in the order of the rows.
    let first = 0;
    components.forEach(({ nTriangles }, building) => { owners.fill(building, first, first += nTriangles); });
    return { positions, owners };
}

// The ground --------------------------------------------------------------------------------------------------------

/** Square cells over a box from its southwest corner: their side, and how many there are to the east and to the north. */
export type Grid = { west: number; south: number; size: number; cols: number; rows: number };

export function gridOver([west, south, east, north]: Box, size: number): Grid {
    const cells = (length: number) => Math.max(1, Math.ceil(length / size - 1e-9));
    return { west, south, size, cols: cells(east - west), rows: cells(north - south) };
}

/** For each row of cells from the south, the runs of columns, each from its first to its last, in order and apart. */
type Runs = Map<number, Array<[number, number]>>;

/** The cells of `grid` whose middles lie in one of `polygons`. `found` hears how many there are as they are found. */
function cellsIn(polygons: readonly Position[][][], { west, south, size, cols, rows }: Grid, found?: (cells: number) => void): Runs {
    const runs: Runs = new Map();
    let cells = 0;
    for (const rings of polygons) {
        const [, low, , high] = boxOf(rings.slice(0, 1));
        const last = Math.min(rows - 1, Math.floor((high - south) / size - 0.5));
        for (let row = Math.max(0, Math.ceil((low - south) / size - 0.5)); row <= last; row++) {
            const y = south + (row + 0.5) * size;
            const cuts: number[] = [];
            for (const ring of rings) {
                ring.forEach(([ax, ay], i) => {
                    const [bx, by] = ring[(i + 1) % ring.length];
                    if ((ay <= y) !== (by <= y)) cuts.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
                });
            }
            cuts.sort((a, b) => a - b);
            for (let k = 0; k + 1 < cuts.length; k += 2) {
                const [from, to] = [Math.max(0, Math.ceil((cuts[k] - west) / size - 0.5)), Math.min(cols - 1, Math.ceil((cuts[k + 1] - west) / size - 0.5) - 1)];
                if (from > to) continue;
                if (!runs.get(row)?.push([from, to])) runs.set(row, [[from, to]]);
                found?.(cells += to - from + 1);
            }
        }
    }
    for (const [row, all] of runs) {
        const apart: Array<[number, number]> = [];
        for (const [from, to] of all.sort(([a], [b]) => a - b)) {
            const before = apart[apart.length - 1];
            if (before && from <= before[1] + 1) before[1] = Math.max(before[1], to);
            else apart.push([from, to]);
        }
        runs.set(row, apart);
    }
    return runs;
}

/**
 * Adds to `points` the middle of each cell of `grid` that lies in one of `areas`, each its polygons, area by area. Every such
 * cell is measured, so that two cities get their pictures of the same points, and one a building stands on counts for 0.
 * Under a piece that is held up, the ground counts. `rowOf` gives the row of a cell of an area.
 */
export function addCells(points: Points, grid: Grid, areas: ReadonlyArray<readonly Position[][][]>, pieces: readonly Piece[], origin: readonly number[], rowOf: (area: number, cell: number) => number): void {
    const { west, south, size, cols } = grid;
    const built = cellsIn(pieces.filter(({ base }) => base === 0).map(({ rings }) => rings), grid);
    areas.forEach((polygons, area) => {
        const inside = cellsIn(polygons, grid, (cells) => points.expect(cells));
        for (const [row, runs] of [...inside].sort(([a], [b]) => a - b)) {
            const under = built.get(row) ?? [];
            let next = 0;
            for (const [from, to] of runs) {
                for (let col = from; col <= to; col++) {
                    while (next < under.length && under[next][1] < col) next++;
                    const covered = next < under.length && under[next][0] <= col;
                    points.add(west + (col + 0.5) * size - origin[0], south + (row + 0.5) * size - origin[1], 0, [0, 0, 1], rowOf(area, row * cols + col), covered ? 0 : size * size);
                }
            }
        }
    });
}

/** Adds to `points` the middles of equal pieces, none longer than `spacing`, of each straight stretch of the lines of each row. */
export function addLines(points: Points, rows: ReadonlyArray<readonly Position[][]>, spacing: number, origin: readonly number[]): void {
    rows.forEach((lines, row) => {
        for (const line of lines) {
            for (let i = 0; i + 1 < line.length; i++) {
                const [[ax, ay], [bx, by]] = [line[i], line[i + 1]];
                const length = Math.hypot(bx - ax, by - ay);
                const pieces = Math.ceil(length / spacing - 1e-9);
                for (let k = 0; k < pieces; k++) {
                    const t = (k + 0.5) / pieces;
                    points.add(ax + t * (bx - ax) - origin[0], ay + t * (by - ay) - origin[1], 0, [0, 0, 1], row, length / pieces);
                }
            }
        }
    });
}

// The walls and roofs ------------------------------------------------------------------------------------------------

/** Whether a place lies in a polygon, by how many of its edges are crossed on the way east. */
function liesIn(rings: readonly Position[][], x: number, y: number): boolean {
    let inside = false;
    for (const ring of rings) {
        ring.forEach(([ax, ay], i) => {
            const [bx, by] = ring[(i + 1) % ring.length];
            if ((ay <= y) !== (by <= y) && x < ax + ((y - ay) / (by - ay)) * (bx - ax)) inside = !inside;
        });
    }
    return inside;
}

/** How far out of its face a point is looked for in the other pieces of its building, in meters. */
const OUT = 0.05;

/**
 * Adds to `points` the middle of each triangle of a wall or a roof, each halved across its longest side until none is longer
 * than `longest`. A face the building covers itself is left out: one whose point, 5 cm out, lies in a piece of the same
 * building. Those are its undersides, which autk-core turns up, the walls between its pieces, and a roof under a tower.
 */
export function addFaces(points: Points, { positions, owners }: Mesh, pieces: ReadonlyArray<readonly Piece[]>, longest: number, origin: readonly number[]): void {
    const minus = (a: Direction, b: Direction): Direction => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const cross = (u: Direction, v: Direction): Direction => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    owners.forEach((building, triangle) => {
        const corner = (at: number) => [...positions.subarray(triangle * 9 + at * 3, triangle * 9 + at * 3 + 3)] as Direction;
        const whole: [Direction, Direction, Direction] = [corner(0), corner(1), corner(2)];
        const across = cross(minus(whole[1], whole[0]), minus(whole[2], whole[0]));
        const twice = Math.hypot(...across);
        if (twice < 1e-10 || across[2] < -1e-10) return;
        const normal = across.map((value) => value / twice) as Direction;
        const pile = [whole];
        while (pile.length > 0) {
            const [a, b, c] = pile.pop()!;
            const sides = [Math.hypot(...minus(b, a)), Math.hypot(...minus(c, b)), Math.hypot(...minus(a, c))];
            const most = Math.max(...sides);
            if (most > longest) {
                const [p, q, r] = most === sides[0] ? [a, b, c] : most === sides[1] ? [b, c, a] : [c, a, b];
                const middle: Direction = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];
                pile.push([p, middle, r], [middle, q, r]);
                continue;
            }
            const [x, y, z] = [0, 1, 2].map((axis) => (a[axis] + b[axis] + c[axis]) / 3);
            const [east, north, up] = [x + OUT * normal[0] + origin[0], y + OUT * normal[1] + origin[1], z + OUT * normal[2]];
            const covered = pieces[building].some(({ rings, base, top, box }) =>
                up > base && up < top && east >= box[0] && east <= box[2] && north >= box[1] && north <= box[3] && liesIn(rings, east, north));
            if (!covered) points.add(x, y, z, normal, building, Math.hypot(...cross(minus(b, a), minus(c, a))) / 2);
        }
    });
}

/** The mean over each row's points of `values`, `groups` for each point, by what the points count for, or NaN for a row without any. */
export function meansByRow({ row, weight }: Pick<Points, 'row' | 'weight'>, values: ArrayLike<number>, groups: number, rows: number): Float64Array {
    const means = new Float64Array(rows * groups);
    const counts = new Float64Array(rows);
    row.forEach((of, point) => {
        counts[of] += weight[point];
        for (let group = 0; group < groups; group++) means[of * groups + group] += values[point * groups + group] * weight[point];
    });
    return means.map((sum, at) => sum / counts[Math.floor(at / groups)]);
}
