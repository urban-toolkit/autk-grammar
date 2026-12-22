import { expect, type Page, type Request, type Response } from '@playwright/test';
import { PNG } from 'pngjs';
import type { GrammarPickingEvent } from '@urban-toolkit/autk-grammar';
import type { UrbanSpec } from '@urban-toolkit/the-urban-grammar';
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
