import { expect, test, type Page, type Request, type Response } from '@playwright/test';
import { readFileSync } from 'fs';
import path from 'path';
import { PNG } from 'pngjs';
import type { GeoJsonProperties, Geometry } from 'geojson';
import type { GrammarPickingEvent } from '@urban-toolkit/autk-grammar';
import type { CustomDataSourceSpec, DataSourceSpec, UrbanSpec } from '@urban-toolkit/the-urban-grammar';
import type { LayerState, RunSummary } from './app/main';

// What the browser tests of more than one file share. It registers no hook: Playwright loads a module once for all the
// files that import it, so a beforeEach here would run for the tests of the first file alone.

declare global {
    interface Window {
        /** The map:picking events of the run `runListening` started, in order. */
        pickings: GrammarPickingEvent[];
    }
}

let adapterLogged = false;

/**
 * Opens the test page once tests/app/main.ts has defined its helpers, which it says by setting `window.pageReady` last,
 * and waits for a WebGPU adapter. main.ts is a module script, which runs before the page's load event, so a page that
 * has loaded without the flag never ran main.ts to its end. When a request failed and no page error was seen, as when a
 * request of its module graph fails, the page is opened again, at most twice, and the requests that failed are logged.
 * Otherwise, as when main.ts throws, the test fails at once with an error that names the page error.
 */
export async function openTestPage(page: Page) {
    const failedRequests: string[] = [];
    const errors: string[] = [];
    const onRequestFailed = (request: Request) => failedRequests.push(`${request.url()} (${request.failure()?.errorText})`);
    const onResponse = (response: Response) => {
        if (response.status() >= 400) failedRequests.push(`${response.url()} (HTTP ${response.status()})`);
    };
    const onPageError = (error: Error) => errors.push(error.message);
    page.on('requestfailed', onRequestFailed);
    page.on('response', onResponse);
    page.on('pageerror', onPageError);
    try {
        for (let load = 1; ; load++) {
            failedRequests.length = 0;
            errors.length = 0;
            await page.goto('/');
            // goto waits for the load event, so this waits only for a page whose load event has not fired yet.
            await page.waitForFunction(() => window.pageReady === true || document.readyState === 'complete', undefined, { polling: 100 });
            if (await page.evaluate(() => window.pageReady === true)) break;
            const notRun = 'The test page loaded without running tests/app/main.ts';
            if (errors.length) throw new Error(`${notRun}, after a page error: ${errors.join('; ')}`);
            if (!failedRequests.length) throw new Error(`${notRun}, though no request failed and no page error was seen.`);
            if (load === 3) throw new Error(`${notRun} ${load} times; the last time these requests failed: ${failedRequests.join('; ')}`);
            console.log(`${notRun}; these requests failed: ${failedRequests.join('; ')}. Opening it again.`);
        }
    } finally {
        page.off('requestfailed', onRequestFailed);
        page.off('response', onResponse);
        page.off('pageerror', onPageError);
    }
    // A freshly launched Chrome can answer requestAdapter() with null until its GPU process has
    // started (about a second on the Linux GPU runner), so wait for an adapter before running specs.
    const adapter = await page.evaluate(async () => {
        for (let attempt = 0; attempt < 40; attempt++) {
            const found = await navigator.gpu?.requestAdapter();
            if (found) return `${found.info?.vendor} ${found.info?.architecture}`;
            await new Promise((resolve) => setTimeout(resolve, 500));
        }
        return null;
    });
    expect(adapter, 'this browser has no WebGPU adapter').not.toBeNull();
    if (!adapterLogged) console.log(`WebGPU adapter: ${adapter}`);
    adapterLogged = true;
}

export function runSpec(page: Page, spec: UrbanSpec, plotTargets?: 'one' | 'each'): Promise<RunSummary> {
    return page.evaluate(([s, targets]) => window.runSpec(s, targets), [spec, plotTargets] as const);
}

export function mapLayers(page: Page, canvasId = 'map0'): Promise<LayerState[]> {
    return page.evaluate((id) => window.mapLayers(id), canvasId);
}

export async function layerById(page: Page, canvasId = 'map0'): Promise<Record<string, LayerState>> {
    return Object.fromEntries((await mapLayers(page, canvasId)).map((layer) => [layer.id, layer]));
}

/** The color of the map on #canvasId at each of `points` of its workspace, `[r, g, b]`. The image is attached to the test as `<name>.png`. */
export async function colorsAt(page: Page, points: number[][], name: string, canvasId = 'map0'): Promise<number[][]> {
    await page.waitForTimeout(1500);
    const dataUrl = await page.evaluate((id) => window.readMap(id), canvasId);
    const image = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
    await test.info().attach(`${name}.png`, { body: image, contentType: 'image/png' });
    const png = PNG.sync.read(image);
    const { width } = (await page.locator(`#${canvasId}`).boundingBox())!;
    return (await page.evaluate(([id, places]) => window.onCanvas(id, places), [canvasId, points] as const)).map(([x, y]) => {
        const pixel = 4 * (Math.floor(y * png.width / width) * png.width + Math.floor(x * png.width / width));
        return [...png.data.subarray(pixel, pixel + 3)];
    });
}

/**
 * A workspace in meters, WGS 84 / UTM zone 18N, for a scene worked out by hand: a meter on the ground is one unit there,
 * as a meter of height is. World Mercator, autk-db's default, stretches the ground 1.32 times at the scene's place.
 */
export const inMeters = [{ coordinateFormat: 'EPSG:32618', precisionGrid: 0.01 }];

/** The middle of a scene worked out by hand, in EPSG:32618: `[x, y]` meters east and north of it. */
export const at = (x: number, y: number): [number, number] => [583330 + x, 4507340 + y];

/** The outline of a rectangle of a hand-worked scene, from `west` to `east` and from `south` to `north` of its middle. */
export const block = (west: number, east: number, south: number, north: number): Geometry => ({
    type: 'Polygon', coordinates: [[at(west, south), at(east, south), at(east, north), at(west, north), at(west, south)]],
});

/** A row of a hand-worked scene: its geometry, in EPSG:32618, and its properties. */
export type SceneRow = [Geometry, GeoJsonProperties?];

/** A source of a hand-worked scene, drawn as `layerType` says. */
export function scene(outputTableName: string, rows: SceneRow[], layerType?: CustomDataSourceSpec['layerType']): CustomDataSourceSpec {
    return {
        type: 'geojson', outputTableName, coordinateFormat: 'EPSG:32618', ...(layerType && { layerType }),
        geojsonObject: { type: 'FeatureCollection', features: rows.map(([geometry, properties]) => ({ type: 'Feature', geometry, properties: properties ?? {} })) },
    };
}

/** The ground of a hand-worked scene, 2 km across. Loaded first, it keeps autk-db from cutting the tables after it to a smaller one. */
export const ground = scene('ground', [[block(-1000, 1000, -1000, 1000)]]);

/** A point of a hand-worked scene, `z` meters above the ground. */
export const eye = (x: number, y: number, z: number): Geometry => ({ type: 'Point', coordinates: [...at(x, y), z] });

/** The designs for the one lot of the recorded scene: a wide tower, a slender one, and the lot cleared. */
export const DESIGNS = ['wide', 'slender', 'cleared'] as const;

/** A building's piece in `data/recorded-impact.json`: its tags and its polygons, each ring a list of centimeters from the scene's `base`. */
type RecordedPiece = [tags: Record<string, unknown>, polygons: number[][][]];
/** What was recorded of a row, before and with a design, in percent. */
type Recorded = [before: number, after: number];

/**
 * A piece of a city whose views and sky another program recorded, before and with each of {@link DESIGNS} (see README.md),
 * with a row for each piece of a building. `data` is the sources: the ground, `city`, a table of the city with each design,
 * `landmark`, which stands in every one of them, the `eyes` in it, one above the other, and points in the `street`.
 * `objects` holds what was recorded of each building the designs change, and `sky` of each point in the street.
 */
export function recordedImpact() {
    const recorded = JSON.parse(readFileSync(path.join(__dirname, 'data/recorded-impact.json'), 'utf8'));
    const { base, eyes, street, site, landmark, buildings, designs } = recorded as {
        base: number[]; eyes: number[][]; street: number[][]; site: number; landmark: RecordedPiece[]; buildings: Array<[number, ...RecordedPiece[]]>; designs: Record<string, RecordedPiece[] | null>;
    };
    const ring = (flat: number[]) => Array.from({ length: flat.length / 2 + 1 }, (_, i) => [0, 1].map((axis) => (base[axis] * 100 + flat[(i * 2) % flat.length + axis]) / 100));
    const rows = (id: number | string, pieces: RecordedPiece[], kind: string) => pieces.map(([tags, polygons]): [Geometry, GeoJsonProperties] =>
        [{ type: 'MultiPolygon', coordinates: polygons.map((rings) => rings.map(ring)) }, { building_id: id, kind, ...tags }]);
    const city = (design?: string) => buildings.flatMap(([id, ...pieces]) => (id === site && design ? rows(String(id), designs[design] ?? [], 'building') : rows(id, pieces, 'building')));
    const points = (places: number[][]) => places.map((coordinates): [Geometry] => [{ type: 'Point', coordinates }]);
    return {
        site: String(site),
        data: [
            scene('ground', [[block(-5000, 5000, -5000, 5000), { kind: 'ground' }]]), scene('city', city(), 'buildings'), ...DESIGNS.map((design) => scene(design, city(design), 'buildings')),
            scene('landmark', rows('landmark', landmark, 'landmark'), 'buildings'), scene('eyes', points(eyes)), scene('street', points(street)),
        ],
        objects: recorded.objects as Record<string, Record<string, { looks: Recorded; pixels: Recorded }>>,
        sky: recorded.sky as Record<string, Recorded[]>,
    };
}

/** A building in `data/recorded-shade.json`: its id and its pieces, each its base, its height and its rings, a list of meters from the city's southwest corner. */
type RecordedBuilding = [id: string, pieces: Array<[base: number, height: number, ...rings: number[][]]>];
/** The directions of a recorded sun, each a bearing from true north and an angle above the horizon, and each day's steps as runs of their places in it. */
type RecordedSun = { sun: Array<[azimuth: number, elevation: number]>; days: string[] };
/** What was recorded over a sun: the minutes of a step, the steps each cell is in shade in all and at a stretch, and the minutes a day of each building. */
type RecordedMinutes = { step: number; shade: string; longest: string; buildings: Record<string, [shade: number, longest: number]> };

/** A list written as runs, `0*12 3 5*2`: each value, and how many times it comes. */
const spread = (runs: string): number[] => runs.split(' ').flatMap((run) => { const [value, times = 1] = run.split('*').map(Number); return Array.from({ length: times }, () => value); });

/**
 * The shade that Autark's own page of shadows measured in a made-up city of six buildings, on 14,400 cells of 2 m and on the
 * middles of its walls and roofs (see README.md). `periods` has the sources and the minutes a day of four runs: June, the 90
 * days of a winter, June with one building in the place of another, and June in the same city south of the equator. `casters`
 * has who shades an area, by each rule, and `months` the shade of twelve days on cells of 4 m.
 */
export function recordedShade() {
    const recorded = JSON.parse(readFileSync(path.join(__dirname, 'data/recorded-shade.json'), 'utf8'));
    const { side, cells, city, proposal, points, proposalPoints, june, winter, south, withProposal, area, casters, casterSun, months } = recorded;
    const steps = ({ sun, days }: RecordedSun, minutes: number, more: Record<string, unknown> = {}) => days.flatMap((runs, day) => spread(runs).map((at) => ({ azimuth: sun[at][0], elevation: sun[at][1], minutes, day, ...more })));
    const sunTable = (outputTableName: string, jsonObject: unknown[]): DataSourceSpec => ({ type: 'json', outputTableName, jsonObject });
    const middles = Array.from({ length: cells * cells }, (_, cell) => [cell % cells, Math.floor(cell / cells)].map((at) => ((at + 0.5) * side) / cells));

    /** The sources of a city at a place: its buildings, a row for each piece, the ground, and each point that is measured, the cells' before the walls'. */
    const placed = (crs: string, [x0, y0]: number[], buildings: RecordedBuilding[], faces: number[][] = []): CustomDataSourceSpec[] => {
        const ring = (flat: number[]) => Array.from({ length: flat.length / 2 + 1 }, (_, i) => [x0 + flat[(2 * i) % flat.length], y0 + flat[((2 * i) % flat.length) + 1]]);
        const shape = (...rings: number[][]): Geometry => ({ type: 'Polygon', coordinates: rings.map(ring) });
        const point = ([x, y, z = 0]: number[], normal: number[], building?: string): SceneRow => [{ type: 'Point', coordinates: [x0 + x, y0 + y, z] }, { normal, building }];
        const tables = [
            scene('ground', [[shape([0, 0, side, 0, side, side, 0, side])]]), scene('area', [[shape(area.flat())]]),
            scene('city', buildings.flatMap(([building_id, pieces]) => pieces.map(([min_height, height, ...rings]): SceneRow => [shape(...rings), { building_id, min_height, height }])), 'buildings'),
            scene('points', [...middles.map((middle) => point(middle, [0, 0, 1])), ...faces.map(([building, , x, y, z, ...normal]) => point([x, y, z], normal, buildings[building][0]))]),
        ];
        return tables.map((table) => ({ ...table, coordinateFormat: crs }));
    };
    const period = (name: string, sun: RecordedSun, { step, shade, longest, buildings }: RecordedMinutes, { crs, corner } = recorded, standing: RecordedBuilding[] = city, faces: number[][] = points) => ({
        name, step, crs: crs as string, data: [...placed(crs, corner, standing, faces), sunTable('sun', steps(sun, step))],
        shade: spread(shade).map((count) => (count * step) / sun.days.length), longest: spread(longest).map((count) => count * step), buildings,
        /** The square meters each point of a wall or a roof stands for, after the cells. */
        faces: faces.map(([building, size]) => ({ building: standing[building][0], size })),
    });
    return {
        cells: cells * cells,
        periods: [
            period('June', june, june), period('winter', winter, winter), period('June with the proposal', june, withProposal, recorded, [...proposal, ...city.slice(1)], proposalPoints),
            period('June in the south', south, south, south),
        ],
        casters: { data: [...placed(recorded.crs, recorded.corner, city), ...['june', 'winter'].map((name) => sunTable(name, steps(casterSun[name], 30)))], square: casters as Record<string, { all: number; by: Record<string, number> }> },
        months: { data: [...placed(recorded.crs, recorded.corner, city), sunTable('sun', months.flatMap((sun: RecordedSun, at: number) => steps(sun, 30, { day: `month ${at + 1}`, month: at + 1 })))], shade: months.map(({ shade }: { shade: string }) => spread(shade).map((count) => count * 30)) as number[][] },
    };
}

/** An opaque 256-pixel PNG of one color, `[r, g, b]`, for a route to answer each tile a basemap asks for with. */
export function tileOf([r, g, b]: readonly number[]): Buffer {
    const tile = new PNG({ width: 256, height: 256 });
    for (let i = 0; i < tile.data.length; i += 4) tile.data.set([r, g, b, 255], i);
    return PNG.sync.write(tile);
}

/** The tile of zoom `z` of the web map tile grid that holds a point given in degrees, as `[z, x, y]`. */
export function tileAt(lon: number, lat: number, z: number): number[] {
    const n = 2 ** z;
    const phi = (lat * Math.PI) / 180;
    return [z, Math.floor(((lon + 180) / 360) * n), Math.floor(((1 - Math.asinh(Math.tan(phi)) / Math.PI) / 2) * n)];
}

/** The source of a basemap whose tiles `serveTiles` answers. */
export const exampleTiles = { urlTemplate: 'https://tiles.example.test/{z}/{x}/{y}.png', attribution: 'Example tiles' };

/** Answers each tile a basemap of `exampleTiles` asks for, in one color, so none comes from the network. autk-map fetches tiles in CORS mode. */
export async function serveTiles(page: Page): Promise<void> {
    const body = tileOf([255, 0, 255]);
    await page.route('https://tiles.example.test/**', (route) =>
        route.fulfill({ contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body }));
}

/** Runs a spec as `runSpec` does, and keeps in `window.pickings` every map:picking event from the start of the run on. */
export async function runListening(page: Page, spec: UrbanSpec): Promise<void> {
    await page.evaluate(async (s) => {
        // window.runSpec makes the grammar before it first waits, so the listener is on before the run draws anything.
        const running = window.runSpec(s);
        window.pickings = [];
        window.grammar.interactions.on('map:picking', (event) => window.pickings.push(event));
        await running;
    }, spec);
}

/**
 * Double-clicks the middle of the map on #canvasId, where a map looks at its camera's center, and gives the one
 * map:picking event it sends, with the numbers of its selection in increasing order. The run is `runListening`'s.
 */
export async function pickMiddle(page: Page, canvasId = 'map0'): Promise<GrammarPickingEvent> {
    const count = () => page.evaluate(() => window.pickings.length);
    const before = await count();
    const canvas = page.locator(`#${canvasId}`);
    const { width, height } = (await canvas.boundingBox())!;
    await canvas.dblclick({ position: { x: width / 2, y: height / 2 } });
    await expect.poll(count, 'the double-click sends a map:picking event').toBeGreaterThan(before);
    const events = await page.evaluate((from) => window.pickings.slice(from), before);
    expect(events, 'the double-click sends one map:picking event').toHaveLength(1);
    return { ...events[0], selection: events[0].selection.sort((a, b) => a - b) };
}
