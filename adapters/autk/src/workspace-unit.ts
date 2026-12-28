import { crsMetresPerUnit, isSupportedCrs } from '@urban-toolkit/autk-core';
import { DEFAULT_WORKSPACE_NAME } from '@urban-toolkit/autk-db';
import type { AutkDb } from '@urban-toolkit/autk-db';
import { movePoints } from './given-rows';
import type { PlanPoint } from './given-rows';

/**
 * What a unit of a workspace's CRS is on the ground, for a terrain, and for whatever sees a city from places, since heights are
 * in meters. Nothing here needs a page or a GPU, so the unit tests run it in Node.
 */

/** The meters between two points of `[longitude, latitude]` in degrees, along a great circle of the mean Earth. */
function greatCircleMetres([lon1, lat1]: PlanPoint, [lon2, lat2]: PlanPoint): number {
    const radians = Math.PI / 180;
    const sinLat = Math.sin((lat2 - lat1) * radians / 2);
    const sinLon = Math.sin((lon2 - lon1) * radians / 2);
    const h = sinLat * sinLat + Math.cos(lat1 * radians) * Math.cos(lat2 * radians) * sinLon * sinLon;
    return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * The meters a unit of the CRS `crs` spans on the ground at `[x, y]` there: two points one unit apart, half a unit west and
 * east of it, are put in EPSG:4326 with autk-db's own transform, and the great circle between them is measured. `undefined`
 * when the point is not finite, or the transform fails or gives no point.
 */
export async function metresPerUnitAt(db: AutkDb, [x, y]: PlanPoint, crs: string): Promise<number | undefined> {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
    try {
        const [from, to] = await movePoints(db, [[x - 0.5, y], [x + 0.5, y]], crs, 'EPSG:4326');
        return from && to ? greatCircleMetres(from, to) : undefined;
    } catch {
        return undefined;
    }
}

/** What the unit of the CRS `crs` is, or `undefined` when it is a meter: as autk-core says, or as it is at `place` when autk-core does not know the CRS. */
async function otherUnit(db: AutkDb, crs: string, place: PlanPoint): Promise<string | undefined> {
    const known = isSupportedCrs(crs);
    const metres = known ? crsMetresPerUnit(crs) : await metresPerUnitAt(db, place, crs);
    if (metres === null) return 'a degree';
    if (metres === undefined) return 'one autk-db cannot measure there';
    // No projection keeps every meter: a unit of a country's own grid in meters spans 0.97 to 1.02 m of ground, and one of a
    // Mercator half a meter at 60 degrees north.
    const [least, most] = known ? [0.99, 1.01] : [0.5, 1.5];
    if (metres > least && metres < most) return undefined;
    const span = metres > 1000 ? `${Math.round(metres / 1000)} km` : `${Number(metres.toPrecision(3))} m`;
    return `${Math.abs(metres / 0.3048 - 1) < 0.02 ? 'a foot, ' : ''}${span} on the ground`;
}

/**
 * Why a run looks from no `place` in the workspace `db` works in, or `undefined` when the workspace is in meters. Heights are
 * in meters in every workspace, so in one in feet the ground would be 3.28 times too wide beside them, and in one in degrees
 * no building would be near enough to be in view.
 *
 * autk-core says the unit of a CRS it knows: World Mercator's, autk-db's default, is the meter, though it widens the ground
 * away from the equator. The unit of any other CRS, such as EPSG:2263, is measured at the place.
 */
export async function unitRefusal(db: AutkDb, place: PlanPoint): Promise<string | undefined> {
    const { crs } = db.getWorkspaceConfiguration();
    const unit = await otherUnit(db, crs, place);
    if (unit === undefined) return undefined;
    const name = db.getCurrentWorkspace();
    const [there] = await movePoints(db, [place], crs, 'EPSG:4326').catch(() => []);
    const zone = there && `EPSG:${there[1] < 0 ? 327 : 326}${String(Math.min(60, Math.floor((there[0] + 180) / 6) + 1)).padStart(2, '0')}, `;
    return `heights are in meters, and the workspace${name === DEFAULT_WORKSPACE_NAME ? '' : ` "${name}"`} is in ${crs}, whose unit is ${unit}: `
        + `set its coordinateFormat in workspaces to a CRS in meters, such as ${zone ?? ''}the UTM zone of the place.`;
}
