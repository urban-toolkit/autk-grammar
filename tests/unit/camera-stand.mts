// Unit tests for camera.standAt: the row a map stands at, the way it looks, the view autk-core's own camera then has, and
// what a run refuses, a workspace that is not in meters too, with a stand-in for autk-db that moves each point as the test
// says. Run with
//   npm run test:unit
import assert from 'node:assert/strict';
import { Camera, registerCrs } from '@urban-toolkit/autk-core';
import type { AutkDb } from '@urban-toolkit/autk-db';
import type { AutkMap } from '@urban-toolkit/autk-map';
import type { CameraSpec, CameraStand } from '@urban-toolkit/the-urban-grammar';
import type { FeatureCollection } from 'geojson';
import { applyCamera } from '../../adapters/autk/src/adapters/map.ts';
import { resolveCameraStand, standCamera, standRefusal, standingView } from '../../adapters/autk/src/camera.ts';
import { unitRefusal } from '../../adapters/autk/src/workspace-unit.ts';

type Row = [Record<string, unknown> | null, unknown];
const table = (...rows: Row[]) =>
    ({ type: 'FeatureCollection', features: rows.map(([properties, coordinates]) => ({ type: 'Feature', properties, geometry: coordinates && { type: 'Point', coordinates } })) }) as unknown as FeatureCollection;
const views = table(
    [{ view: 'v1', bearing: 0, pitch: 0, normal: [0, -2, 0] }, [10, 20, 1.6]],
    [{ view: 12, bearing: 90, pitch: 30, normal: '[1, 1, 0]' }, [30, 40, 50]],
    [{ view: null, bearing: 225, pitch: -45 }, [50, 60, 200]],
);
const stand = (fields: Record<string, unknown> = {}) => ({ dataRef: 'found', direction: { bearing: 'bearing', pitch: 'pitch' }, ...fields }) as unknown as CameraStand;

/** A stand-in for autk-db in EPSG:3395, which moves a point 1000 units east and 2000 north, or nowhere past x = 900. */
const db = {
    getWorkspaceConfiguration: () => ({ crs: 'EPSG:3395', precisionGrid: 0.01 }),
    async rawQuery({ query }: { query: string }) {
        const [xs, ys] = [...query.matchAll(/unnest\(\[(.*?)\]::DOUBLE\[\]\)/g)].map((match) => match[1].split(', ').map(Number));
        return xs.map((x, i) => ({ i, x: x > 900 ? null : x + 1000, y: ys[i] + 2000 }));
    },
} as unknown as AutkDb;
const place = (fields?: Record<string, unknown>, rows = views, crs = 'EPSG:32618') => standingView(db, stand(fields), { collection: rows, crs });
const near = (a: readonly number[], b: readonly number[], within = 1e-6) =>
    assert.ok(a.length === b.length && a.every((value, i) => Math.abs(value - b[i]) < within), `[${a}] is not [${b}]`);

// The row: the first one, or the one picked by its key, compared as text, of a list the first. Its point goes to the
// map's CRS, and its height stays as it is.
{
    for (const fields of [{}, { key: 'view' }, { key: 'view', picked: [] }, { key: 'view', picked: 'v1' }, { key: 'view', picked: ['v1', '12'] }])
        assert.deepEqual((await place(fields)).eye, [1010, 2020, 1.6], JSON.stringify(fields));
    for (const picked of [12, '12', [12], ['12', 'v1']])
        assert.deepEqual((await place({ key: 'view', picked })).eye, [1030, 2040, 50], JSON.stringify(picked));
    // Rows in the map's own CRS, as a pass leaves them, stay where they are.
    assert.deepEqual((await place({}, views, 'EPSG:3395')).eye, [10, 20, 1.6]);
}

// The way it looks: clockwise from north and up from the horizon, level without a pitch, or along a vector of any length.
{
    const sight = async (fields: Record<string, unknown>) => (await place(fields)).sight;
    const [half, slant] = [Math.SQRT1_2, Math.sqrt(3) / 2];
    near(await sight({}), [0, 1, 0]);
    near(await sight({ key: 'view', picked: 12 }), [slant, 0, 0.5]);
    near(await sight({ key: 'view', picked: 12, direction: { bearing: 'bearing' } }), [1, 0, 0]);
    near(await sight({ direction: { vector: 'normal' } }), [0, -1, 0]);
    near(await sight({ key: 'view', picked: 12, direction: { vector: 'normal' } }), [half, half, 0]);
    near((await standingView(db, stand(), { collection: { ...views, features: [views.features[2]] }, crs: 'EPSG:3395' })).sight, [-0.5, -0.5, -half]);
}

// What the row can lack, named with the row and its table.
{
    const refused = (fields: Record<string, unknown>, message: string, rows = views) =>
        assert.rejects(place(fields, rows), { message: `camera.standAt: ${message}` });
    await refused({ key: 'view', picked: ['v12'] }, '"found" has no row whose view is "v12".');
    // A row without the key is not the one named null.
    await refused({ key: 'view', picked: 'null' }, '"found" has no row whose view is "null".');
    await refused({}, '"found" has no row to stand at.', table());
    await refused({}, "the point of the first row of \"found\" has no height: its third coordinate is the eye's.", table([{ bearing: 0, pitch: 0 }, [1, 2]]));
    await refused({ key: 'view', picked: 'v1' }, "the point of row \"v1\" of \"found\" has no height: its third coordinate is the eye's.", table([{ view: 'v1' }, [1, 2, null]]));
    await refused({}, 'the first row of "found" has no point to stand at.', table([{ bearing: 0 }, null]));
    await refused({}, 'the first row of "found" has no point to stand at.', { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[0, 0, 1], [1, 1, 1]] } }] });
    await refused({}, 'the first row of "found" has no number in "bearing".', table([{ pitch: 0 }, [1, 2, 3]]));
    await refused({}, 'the first row of "found" has no number in "pitch".', table([{ bearing: 0, pitch: '10' }, [1, 2, 3]]));
    await refused({}, 'the first row of "found" has no angle from -90 to 90 degrees in "pitch".', table([{ bearing: 0, pitch: 91 }, [1, 2, 3]]));
    for (const normal of [undefined, [0, 0, 0], [0, 1], 'south', [0, 1, null]])
        await refused({ direction: { vector: 'normal' } }, 'the first row of "found" has no direction [x, y, z] in "normal".', table([{ normal }, [1, 2, 3]]));
    await refused({}, "the point of the first row of \"found\" has no place in EPSG:3395, the CRS of the map's workspace.", table([{ bearing: 0, pitch: 0 }, [901, 2, 3]]));
}

// The view autk-core's own camera has at the place: its eye, line of sight, up direction and lens, each time it is turned.
{
    const camera = new Camera();
    camera.resize(800, 600);
    const map = { camera, layerManager: { hasOrigin: true, origin: [1000, 2000] } } as unknown as AutkMap;
    const look = () => {
        camera.update();
        const m = camera.getModelViewMatrix();
        return { sight: [-m[2], -m[6], -m[10]], right: [m[0], m[4], m[8]], up: [m[1], m[5], m[9]] };
    };
    const at = async (fields: Record<string, unknown>) => {
        await resolveCameraStand(db, map, stand(fields), views, 'EPSG:32618');
        standCamera(map, stand(fields));
        return look();
    };
    const level = await at({ fov: 35 });
    near(camera.getEye(), [10, 20, 1.6]);
    near(level.sight, [0, 1, 0]);
    near(level.right, [1, 0, 0]);
    near(level.up, [0, 0, 1]);
    near([camera.getFovyRadians()], [35 * Math.PI / 180]);
    const tilted = await at({ key: 'view', picked: [12] });
    near(camera.getEye(), [30, 40, 50]);
    near(tilted.sight, [Math.sqrt(3) / 2, 0, 0.5]);
    near(tilted.right, [0, -1, 0]);
    near(camera.getUp(), [-0.5, 0, Math.sqrt(3) / 2]);
    // Without fov, autk-map's own lens, though the last place had another.
    near([camera.getFovyRadians()], [Math.PI / 4]);
    // A host turns the map again by the same camera once the mouse moved it, as after a reset.
    camera.resetCamera([0, 1, 0], [0, 0, 0], [0, 0, 10000]);
    standCamera(map, stand({ key: 'view', picked: [12] }));
    near(look().sight, tilted.sight);
    // Straight up and straight down, the top of the view is north, as in a render pass's frame.
    for (const pitch of [90, -90]) {
        const vertical = table([{ bearing: 40, pitch }, [0, 0, 5]]);
        await resolveCameraStand(db, map, stand(), vertical);
        standCamera(map, stand());
        near(look().sight, [0, 0, pitch / 90]);
        near(look().up, [0, 1, 0]);
    }
    // A place no call kept for this map is refused, and so is a camera a run refuses.
    assert.throws(() => standCamera(map, stand({ key: 'view', picked: ['v1'] })), /^Error: camera\.standAt has no place on this map yet: resolveCameraStand/);
    assert.throws(() => standCamera({ ...map } as AutkMap, stand()), /has no place on this map yet/);
    await assert.rejects(resolveCameraStand(db, map, stand({ picked: 'v1' }), views), { message: 'camera.standAt.picked finds a row by its value in a column: name the column in key.' });
}

// A zoom, and the view that fits the layers, set after a place are measured as on a map that stood nowhere, though the place
// had a lens of its own. A lens a host sets itself is its own affair.
{
    const viewAfter = async (camera: CameraSpec, { fov, own }: { fov?: number; own?: number } = {}) => {
        const eye = new Camera();
        eye.resize(800, 600);
        const map = {
            camera: eye, canvas: { clientHeight: 600 }, workspaceCrs: 'EPSG:3395', layerManager: { hasOrigin: true, origin: [0, 0], bounds: [0, 0, 400, 300] },
            // autk-map fits a view through the lens the map has.
            fitBounds: () => eye.resetCamera([0, 1, 0], [200, 150, 0], [200, 150, 150 / Math.tan(eye.getFovyRadians() / 2)]),
        } as unknown as AutkMap;
        if (fov !== undefined) {
            await resolveCameraStand(db, map, stand({ fov }), views);
            applyCamera(map, { standAt: stand({ fov }) });
            near([eye.getFovyRadians()], [fov * Math.PI / 180]);
        }
        if (own !== undefined) eye.restoreState({ ...eye.saveState(), fovyRadians: own });
        applyCamera(map, camera);
        return [...eye.getEye(), eye.getFovyRadians()];
    };
    for (const camera of [{ zoom: 16 }, { fitBounds: true }] as CameraSpec[]) {
        const nowhere = await viewAfter(camera);
        for (const fov of [20, 45, 90]) near([(await viewAfter(camera, { fov }))[2]], [nowhere[2]], 0.01);
        near([(await viewAfter(camera, { fov: 20, own: 1 }))[2]], [(await viewAfter(camera, { own: 1 }))[2]], 0.01);
    }
}

// Heights are in meters, so a run looks from no place in a workspace whose unit is another. autk-core says the unit of a CRS it
// knows, and that of any other is measured at the place, through autk-db's transform of two points a unit apart.
{
    /** A stand-in for autk-db in `crs`, a unit of which is `metres` of ground at the equator, at 74.5 degrees west, or whose transform fails without them. */
    const workspaceIn = (crs: string, metres?: number, name = 'autk') => {
        const asked: string[] = [];
        const db = {
            getCurrentWorkspace: () => name,
            getWorkspaceConfiguration: () => ({ crs, precisionGrid: 0.01 }),
            async rawQuery({ query }: { query: string }) {
                asked.push(query);
                if (metres === undefined) throw new Error('no such CRS');
                const [xs, ys] = [...query.matchAll(/unnest\(\[(.*?)\]::DOUBLE\[\]\)/g)].map((match) => match[1].split(', ').map(Number));
                return xs.map((x, i) => ({ i, x: -74.5 + x * metres / 111195.08, y: ys[i] * metres / 111195.08 }));
            },
        };
        return { db: db as unknown as AutkDb, asked };
    };
    // World Mercator, autk-db's default, is in meters by name, and is not measured.
    for (const crs of ['EPSG:32618', 'EPSG:3395', 'EPSG:3857']) {
        const { db, asked } = workspaceIn(crs, 0.76);
        assert.deepEqual([await unitRefusal(db, [583330, 4507340]), asked.length], [undefined, 0], crs);
    }
    // A country's own grid in meters, and a Mercator autk-core does not know, at 40 degrees north.
    for (const [crs, metres] of [['EPSG:25832', 0.997], ['EPSG:3832', 0.76]] as const) assert.equal(await unitRefusal(workspaceIn(crs, metres).db, [10, 20]), undefined, crs);

    const refusal = (its: string, mend: string) => `heights are in meters, and the workspace${its}: set its coordinateFormat in workspaces to a CRS in meters, such as ${mend}the UTM zone of the place.`;
    const refused = async ({ db }: { db: AutkDb }, its: string, mend: string, place: [number, number] = [1000, -2000]) => assert.equal(await unitRefusal(db, place), refusal(its, mend));
    await refused(workspaceIn('EPSG:4326'), ' is in EPSG:4326, whose unit is a degree', 'EPSG:32618, ', [-74.01, 40.71]);
    await refused(workspaceIn('EPSG:2263', 0.3048, 'west'), ' "west" is in EPSG:2263, whose unit is a foot, 0.305 m on the ground', 'EPSG:32718, ');
    await refused(workspaceIn('EPSG:4258', 111195.08), ' is in EPSG:4258, whose unit is 85 km on the ground', 'EPSG:32621, ', [15, 40]);
    await refused(workspaceIn('EPSG:9999'), ' is in EPSG:9999, whose unit is one autk-db cannot measure there', '');
    // One that a host registers is known by its definition, whatever is measured.
    registerCrs('EPSG:6539', '+proj=lcc +lat_0=40.1666666666667 +lon_0=-74 +lat_1=41.0333333333333 +lat_2=40.6666666666667 +x_0=300000 +y_0=0 +ellps=GRS80 +units=us-ft +no_defs');
    await refused(workspaceIn('EPSG:6539', 1), ' is in EPSG:6539, whose unit is a foot, 0.305 m on the ground', 'EPSG:32718, ');

    // A map stands nowhere there, whether a run or a host asks, and rows without a place are named first.
    const inFeet = workspaceIn('EPSG:2263', 0.3048).db;
    await assert.rejects(resolveCameraStand(inFeet, {} as AutkMap, stand(), views), { message: `camera.standAt: ${refusal(' is in EPSG:2263, whose unit is a foot, 0.305 m on the ground', 'EPSG:32618, ')}` });
    await assert.rejects(resolveCameraStand(inFeet, {} as AutkMap, stand(), table()), { message: 'camera.standAt: "found" has no row to stand at.' });
}

// What a run refuses before it reads the table.
{
    const refusal = (standAt: unknown, camera: Record<string, unknown> = {}) => standRefusal({ ...camera, standAt } as CameraSpec);
    for (const fields of [{}, { key: 'view' }, { key: 'view', picked: 3, fov: 0.5 }, { key: 'view', picked: ['a', 3], fov: 179 }, { direction: { vector: 'normal' } }, { direction: { bearing: 'b' } }])
        assert.equal(refusal(stand(fields)), undefined, JSON.stringify(fields));
    for (const other of [{ zoom: 3 }, { pitch: 0 }, { bearing: 0 }, { center: [0, 0] }, { motion: [] }, { route: { path: [] } }, { fitBounds: false }])
        assert.equal(refusal(stand(), other), 'camera.standAt defines the entire view and cannot be combined with other camera fields.');
    assert.equal(refusal(stand(), { zoom: undefined }), undefined);
    assert.equal(refusal('found'), 'camera.standAt must be a place { dataRef, direction }, not "found".');
    assert.equal(refusal(null), 'camera.standAt must be a place { dataRef, direction }, not null.');
    assert.equal(refusal(stand({ pick: 'v1' })), 'camera.standAt has no key "pick": it takes dataRef, key, picked, direction and fov.');
    assert.equal(refusal(stand({ dataRef: '' })), 'camera.standAt.dataRef must name the table of places, not "".');
    assert.equal(refusal(stand({ key: 3 })), 'camera.standAt.key must name a column, not 3.');
    assert.equal(refusal(stand({ key: 'view', picked: null })), 'camera.standAt.picked must be the value of a row in key, or a list of them, not null.');
    assert.equal(refusal(stand({ key: 'view', picked: [{}] })), 'camera.standAt.picked must be the value of a row in key, or a list of them, not [{}].');
    assert.equal(refusal(stand({ picked: [] })), 'camera.standAt.picked finds a row by its value in a column: name the column in key.');
    for (const fov of [0, 180, -35, '35', null]) assert.equal(refusal(stand({ fov })), `camera.standAt.fov must be an angle above 0 and less than 180 degrees, not ${JSON.stringify(fov)}.`);
    assert.equal(refusal(stand({ direction: undefined })), 'camera.standAt.direction must name the columns of the way each row looks, not undefined.');
    assert.equal(refusal(stand({ direction: {} })), 'camera.standAt.direction takes bearing or vector, one of the two.');
    assert.equal(refusal(stand({ direction: { bearing: 'b', vector: 'v' } })), 'camera.standAt.direction takes bearing or vector, one of the two.');
    assert.equal(refusal(stand({ direction: { vector: 'v', pitch: 'p' } })), 'camera.standAt.direction.pitch goes with bearing: vector gives the whole direction.');
    assert.equal(refusal(stand({ direction: { bearing: 40 } })), 'camera.standAt.direction.bearing must name a column, not 40.');
    assert.equal(refusal(stand({ direction: { bearing: 'b', turns: [0] } })), 'camera.standAt.direction has no key "turns": it takes bearing, pitch and vector.');
}

console.log('camera-stand: all cases passed');
