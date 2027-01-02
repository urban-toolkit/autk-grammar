import type { AutkDb } from '@urban-toolkit/autk-db';
import type { FeatureCollection } from 'geojson';
import { layerOf } from './workspace';

/**
 * The points of a table whole, as its GeoJSON, CSV or JSON source gives them, for a `nearby` source, which counts them all.
 * autk-db cuts each table it loads to the first one of its workspace, so where the streets come first, its own copy lacks the
 * points just past the last of them.
 */

/** A table's points, every one, and the CRS of their coordinates. */
export type WholePoints = { collection: FeatureCollection; sourceCrs: string };

/** What gives the points of each table, by the table's key in the grammar's caches (see `tableKey`). */
type PointSources = Map<string, () => Promise<WholePoints>>;

/** Those of each database, in one map that the package's two entries find under one key, as they do the notes of `noteSourceCrs`. */
const POINT_SOURCES = Symbol.for('@urban-toolkit/autk-grammar:point-sources');
const pageWide = globalThis as unknown as Record<symbol, WeakMap<AutkDb, PointSources> | undefined>;
const sourcesOf = (pageWide[POINT_SOURCES] ??= new WeakMap<AutkDb, PointSources>());

/** What gives the points of each table of `db` that its source alone has whole. */
export function pointSources(db: AutkDb): PointSources {
    let sources = sourcesOf.get(db);
    if (!sources) sourcesOf.set(db, sources = new Map());
    return sources;
}

/**
 * The points of the table `name` as `load` loads it in a workspace of its own, where no other table cuts it. autk-db keeps the
 * extent of a workspace once it has one, so each call makes a new one, and leaves it empty.
 */
export async function loadedAlone(db: AutkDb, name: string, load: () => Promise<unknown>): Promise<WholePoints> {
    const home = db.getCurrentWorkspace();
    const configuration = db.getWorkspaceConfiguration();
    await db.setWorkspace(`autk_grammar_alone_${db.getWorkspaces().length}`, configuration);
    try {
        await load();
        const collection = await layerOf(db, name);
        await db.removeLayer(name);
        return { collection, sourceCrs: configuration.crs };
    } finally {
        await db.setWorkspace(home);
    }
}
