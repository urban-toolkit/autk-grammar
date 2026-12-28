import { generateViewOrigins } from '@urban-toolkit/autk-compute';
import type { CameraSample, RenderPipelineParams } from '@urban-toolkit/autk-compute';
import type { RenderAggregationSpec, RenderLayerSpec, RenderViewpointsSpec, ViewDirection } from '@urban-toolkit/the-urban-grammar';
import type { Feature, FeatureCollection, Geometry } from 'geojson';
import { someRows } from './render-layers';
import type { CountedLayer } from './render-layers';
import { directionRefusal, sightOf } from './view-directions';
import type { Sight } from './view-directions';

/**
 * The looks of a render pass whose viewpoints each look their own way, and what a pass asks of autk-compute that npm's
 * 5.0.0 lacks. Only running a pass needs a page and a GPU, so the unit tests run the rest in Node.
 */

/**
 * What a pass hands autk-compute's render pipeline: what npm's 5.0.0 takes, and beside it the name a layer counts under,
 * the looks themselves in place of a strategy and a sampling, and the count of each object's pixels.
 */
export type PassParams = Omit<RenderPipelineParams, 'layers' | 'viewpoints' | 'aggregation'> & {
    layers: CountedLayer[];
    viewpoints: RenderPipelineParams['viewpoints'] & { samples?: CameraSample[] };
    aggregation: RenderPipelineParams['aggregation'] | { type: 'objects'; coverage: 'tile-pixels' };
};

/** Runs one pass of autk-compute's render pipeline. */
export type RenderRunner = (params: PassParams) => Promise<FeatureCollection>;

/** What autk-compute writes of a row under `compute.render`. */
export type RenderMetrics = {
    sampleCount: number;
    classes?: Record<string, number>;
    objects?: Record<string, { sampleRatio: number; coverage?: { fraction: number } }>;
};

/** What the pass wrote of the row `feature` of its result. */
export function metricsOf(feature: Feature): RenderMetrics {
    return (feature.properties as { compute: { render: RenderMetrics } }).compute.render;
}

/** Where a pass is seen from and what it counts, which a render pass and an impact pass say alike. */
type CountingPass = { viewpoints: RenderViewpointsSpec; aggregation: RenderAggregationSpec };

/**
 * Why a pass is refused for a part it lacks, or gives in another shape, or `undefined` when it lists its layers and says where
 * it looks from and what it counts. The schema refuses it too, but a spec that was not checked against it reaches a run.
 */
export function partsRefusal({ layers, viewpoints, aggregation }: { layers?: unknown; viewpoints?: unknown; aggregation?: unknown }): string | undefined {
    const isObject = (part: unknown): part is Record<string, unknown> => part !== null && typeof part === 'object' && !Array.isArray(part);
    if (!Array.isArray(layers) || !layers.every(isObject)) return `layers must list the layers to draw, each an object, not ${JSON.stringify(layers)}.`;
    if (!isObject(viewpoints)) return `viewpoints must be an object that names the table to look from, { dataRef }, not ${JSON.stringify(viewpoints)}.`;
    if (typeof viewpoints.dataRef !== 'string' || viewpoints.dataRef === '') return `viewpoints.dataRef must name the table to look from, not ${JSON.stringify(viewpoints.dataRef)}.`;
    if (!isObject(aggregation)) return `aggregation must be an object that says what to count, { type }, not ${JSON.stringify(aggregation)}.`;
    return undefined;
}

/** Why a pass is refused for the way its viewpoints look and what it counts by, before a table is read, or `undefined` when it takes them. */
export function passKeysRefusal({ layers, viewpoints, aggregation }: CountingPass & { layers: ReadonlyArray<Pick<RenderLayerSpec, 'id' | 'classProperty'>> }): string | undefined {
    const { direction, sampling, strategy } = viewpoints;
    if (direction !== undefined) {
        const refused = directionRefusal('viewpoints.direction', direction, ['turns']);
        if (refused) return refused;
        const { turns }: { turns?: unknown } = direction;
        if (turns !== undefined && !(Array.isArray(turns) && turns.length > 0 && turns.every((turn) => typeof turn === 'number' && Number.isFinite(turn))))
            return `viewpoints.direction.turns must list angles in degrees, not ${JSON.stringify(turns)}.`;
        const beside = sampling !== undefined ? 'sampling' : strategy?.type === 'building-windows' ? 'strategy' : undefined;
        if (beside) return `viewpoints.direction gives each row its own looks: take out viewpoints.${beside}.`;
    }
    const counts = aggregation.type === 'classes' ? 'classes' : 'objects';
    const { by }: { by?: unknown } = aggregation as { by?: unknown };
    if (by !== undefined && counts === 'objects') return 'aggregation.by says what a count of classes goes by, and the pass counts objects: take it out.';
    if (by !== undefined && by !== 'type' && by !== 'class') return `aggregation.by must be "type" or "class", not ${JSON.stringify(by)}.`;
    for (const { id, classProperty } of layers as ReadonlyArray<{ id: string; classProperty?: unknown }>) {
        if (classProperty === undefined) continue;
        if (typeof classProperty !== 'string' || classProperty === '') return `layer "${id}": classProperty must name a column, not ${JSON.stringify(classProperty)}.`;
        if (counts === 'objects') return `layer "${id}" names a classProperty, and the pass counts objects: take it out.`;
        if (by !== 'class') return `layer "${id}" names a classProperty, and the pass counts by type: set aggregation.by to "class".`;
    }
    return undefined;
}

/**
 * The places a pass can look from among the rows of `views`, as autk-compute finds them: a row's point, or the middle of its
 * shape. A row without a shape has none, and nor has an empty point, which autk-compute would take for one.
 */
export function placesIn(views: FeatureCollection): ReturnType<typeof generateViewOrigins> {
    return generateViewOrigins(views).filter(({ origin }) => origin.every(Number.isFinite));
}

/** The place each row of `views`, the table `dataRef`, looks from. It throws when rows have none, saying how many. */
export function eyesOf(views: FeatureCollection, dataRef: string): ReturnType<typeof placesIn> {
    const [eyes, count] = [placesIn(views), views.features.length];
    if (eyes.length < count) throw new Error(`${someRows(count - eyes.length, count, dataRef)} no place to look from.`);
    return eyes;
}

/**
 * The looks of the rows of `views`, the table `dataRef`, each row's own way and then its `turns`, in the form autk-compute
 * takes them: in the rows' order, each row's together. It throws when rows have no place (see {@link eyesOf}) or no
 * direction, saying how many.
 */
export function looksOf(views: FeatureCollection, dataRef: string, { turns = [0], ...columns }: ViewDirection): CameraSample[] {
    const count = views.features.length;
    const eyes = eyesOf(views, dataRef);
    const sights = views.features.map((row) => sightOf(row, columns));
    const lacks = sights.filter((sight): sight is string => typeof sight === 'string');
    if (lacks.length > 0) throw new Error(`${someRows(lacks.filter((lack) => lack === lacks[0]).length, count, dataRef)} ${lacks[0]}.`);
    const angles = turns.map((turn) => turn * Math.PI / 180);
    return eyes.flatMap(({ collectionIndex, origin: [x, y, z] }) => {
        const [east, north, rise] = sights[collectionIndex] as Sight;
        // A turn runs clockwise, from north to east.
        return angles.map((angle): CameraSample => ({
            collectionIndex, eye: [x, y, z],
            lookAt: [x + east * Math.cos(angle) + north * Math.sin(angle), y + north * Math.cos(angle) - east * Math.sin(angle), z + rise],
        }));
    });
}

/** The viewpoints of a pass as autk-compute takes them, on the rows of their table: the looks themselves for a `direction`, else its strategy and sampling. */
export function viewpointsOf({ dataRef, strategy, sampling, direction }: RenderViewpointsSpec, views: FeatureCollection): PassParams['viewpoints'] {
    return { collection: views, ...(direction ? { samples: looksOf(views, dataRef, direction) } : { strategy, sampling }) };
}

/** What a pass can ask that npm's autk-compute 5.0.0 ignores without a word, and what a run says when the installed one does. */
const ABILITIES = {
    looks: 'cannot look its own way from each row. Take viewpoints.direction out',
    classes: 'cannot count by class. Take aggregation.by and each classProperty out',
    pixels: "cannot count each building's pixels over all looks. Count classes",
} as const;
export type Ability = keyof typeof ABILITIES;

/** What the way a pass's viewpoints look and what it counts by ask of autk-compute beyond npm's 5.0.0. */
export function abilitiesNeeded({ viewpoints, aggregation }: CountingPass): Ability[] {
    return [...(viewpoints.direction ? ['looks' as const] : []), ...(aggregation.type === 'classes' && aggregation.by === 'class' ? ['classes' as const] : [])];
}

/** What each runner's autk-compute answered, by what it was asked to count. */
const answers = new WeakMap<RenderRunner, Map<string, Promise<Set<Ability>>>>();

/**
 * What the autk-compute behind `render` can do, found with one look at a hut of a meter. The look belongs to a row
 * without a place, so an autk-compute that knows no looks but those of a strategy renders none: it answers 0 looks, and
 * needs no GPU for it.
 */
function abilitiesOf(render: RenderRunner, type: 'classes' | 'objects'): Promise<Set<Ability>> {
    const known = answers.get(render) ?? new Map<string, Promise<Set<Ability>>>();
    answers.set(render, known);
    const table = (geometry: Geometry | null, properties = {}) => ({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry, properties }] }) as FeatureCollection;
    const hut = table({ type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]] }, { height: 1 });
    const ask = async () => {
        const { features: [row] } = await render({
            layers: [{ id: 'hut', type: 'buildings', collection: hut, countAs: 'hut' }],
            viewpoints: { collection: table(null), samples: [{ collectionIndex: 0, eye: [0.5, -3, 0.5], lookAt: [0.5, 0, 0.5] }] },
            aggregation: type === 'classes' ? { type } : { type, coverage: 'tile-pixels' }, tileSize: 8,
        });
        const { sampleCount, classes = {}, objects = {} } = metricsOf(row);
        const can: Array<[Ability, boolean]> = [['looks', sampleCount === 1], ['classes', 'hut' in classes], ['pixels', Object.values(objects).some((seen) => seen.coverage !== undefined)]];
        return new Set(can.filter(([, able]) => able).map(([ability]) => ability));
    };
    // A GPU that failed can answer the next pass.
    if (!known.has(type)) known.set(type, ask().catch((error) => { known.delete(type); throw error; }));
    return known.get(type)!;
}

/** Why the autk-compute behind `render` cannot run a pass that needs `needed`, or `undefined` when it can, and for a pass that needs nothing new. */
export async function abilityRefusal(render: RenderRunner, needed: readonly Ability[]): Promise<string | undefined> {
    if (needed.length === 0) return undefined;
    const abilities = await abilitiesOf(render, needed.includes('pixels') ? 'objects' : 'classes');
    const lacking = needed.find((ability) => !abilities.has(ability));
    return lacking && `the installed autk-compute ${ABILITIES[lacking]}, or install an Autark release that can.`;
}
