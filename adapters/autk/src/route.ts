import { lonLatToCrs } from '@urban-toolkit/autk-core';
import type { AutkMap } from '@urban-toolkit/autk-map';
import type { CameraRoute, CameraSpec } from '@urban-toolkit/the-urban-grammar';

type Point = [number, number];

function valid(point: unknown): point is Point {
    return Array.isArray(point) && point.length === 2 && point.every(Number.isFinite)
        && Math.abs(point[0]) <= 180 && Math.abs(point[1]) <= 90;
}

export function routeRefusal(camera: CameraSpec): string | undefined {
    const route = camera.route;
    if (route === undefined) return;
    if ([camera.center, camera.pitch, camera.zoom, camera.bearing, camera.motion].some(v => v !== undefined))
        return 'camera.route defines the entire view and cannot be combined with other camera fields.';
    if (!route || !Array.isArray(route.path) || route.path.length < 2 || !route.path.every(valid))
        return 'camera.route.path needs at least two [longitude, latitude] points in degrees.';
    const b = route.bbox;
    if (b !== undefined && (!Array.isArray(b) || b.length !== 4 || !valid(b.slice(0, 2)) || !valid(b.slice(2))
        || b[0] >= b[2] || b[1] >= b[3])) return 'camera.route.bbox must be [west, south, east, north] in degrees.';
    for (const key of ['driveSeconds', 'turnSeconds', 'riseSeconds', 'eyeHeight', 'lookAhead'] as const) {
        const value = route[key];
        if (value !== undefined && (!Number.isFinite(value) || value <= 0)) return 'camera.route.' + key + ' must be positive.';
    }
}

const ease = (t: number) => t * t * (3 - 2 * t);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const heading = (a: Point, b: Point) => Math.atan2(b[1] - a[1], b[0] - a[0]);

/** Sample the Autark Gallery camera-animation drive, turn and rise by elapsed seconds, independent of frame rate. */
export function prepareRoute(map: AutkMap, route: CameraRoute) {
    const { bbox, driveSeconds = 42, turnSeconds = 8, riseSeconds = 20, eyeHeight = 12, lookAhead = 45 } = route;
    if (!map.layerManager.hasOrigin) throw new Error('camera.route needs a map layer with an origin.');
    const project = (lon: number, lat: number): Point => {
        const xy = lonLatToCrs(map.workspaceCrs, lon, lat);
        if (!xy.every(Number.isFinite)) throw new Error('camera.route coordinate outside the map projection.');
        return xy;
    };
    const [ox, oy] = map.layerManager.origin;
    const path: Point[] = [];
    const distances: number[] = [];
    let length = 0;
    for (const [lon, lat] of route.path) {
        const [x, y] = project(lon, lat);
        const point: Point = [x - ox, y - oy];
        const last = path[path.length - 1];
        if (last) {
            const segment = Math.hypot(point[0] - last[0], point[1] - last[1]);
            if (segment === 0) continue;
            length += segment;
        }
        path.push(point);
        distances.push(length);
    }
    if (!(length > 0 && Number.isFinite(length))) throw new Error('camera.route needs a finite path of nonzero length.');
    const sample = (d: number): Point => {
        let lo = 0, hi = distances.length - 1;
        while (hi - lo > 1) {
            const mid = (lo + hi) >> 1;
            if (distances[mid] < d) lo = mid;
            else hi = mid;
        }
        const t = (d - distances[lo]) / (distances[hi] - distances[lo]);
        return [mix(path[lo][0], path[hi][0], t), mix(path[lo][1], path[hi][1], t)];
    };
    // Smooth short bends without moving the endpoints.
    const position = (distance: number): Point => {
        const d = Math.max(0, Math.min(distance, length));
        const radius = Math.min(8, d, length - d);
        const a = sample(d - radius), b = sample(d), c = sample(d + radius);
        return [(a[0] + 2 * b[0] + c[0]) / 4, (a[1] + 2 * b[1] + c[1]) / 4];
    };
    map.fitBounds(bbox ? [...project(bbox[0], bbox[1]), ...project(bbox[2], bbox[3])] : undefined);
    const center = Array.from(map.camera.getLookAt());
    const height = map.camera.getEye()[2];
    const overview = [center[0], center[1] - 0.55 * height, 1.05 * height];
    const end = path[path.length - 1];
    const tangent = (d: number) => heading(position(d - lookAhead / 2), position(d + lookAhead / 2));
    const start = tangent(length), target = heading(end, [center[0], center[1]]);
    const turn = Math.atan2(Math.sin(target - start), Math.cos(target - start));
    const duration = driveSeconds + turnSeconds + riseSeconds;
    function place(seconds: number) {
        const driving = seconds < driveSeconds;
        const d = driving ? ease(seconds / driveSeconds) * length : length;
        const [x, y] = driving ? position(d) : end;
        const progress = Math.min(1, Math.max(0, (seconds - driveSeconds) / turnSeconds));
        const angle = driving ? tangent(d) : start + turn * ease(progress);
        const eye = [x, y, eyeHeight];
        const look = [x + Math.cos(angle) * lookAhead, y + Math.sin(angle) * lookAhead, eyeHeight + 3];
        const t = ease(Math.max(0, Math.min(1, (seconds - driveSeconds - turnSeconds) / riseSeconds)));
        map.camera.resetCamera([0, 0, 1], look.map((v, i) => mix(v, center[i], t)), eye.map((v, i) => mix(v, overview[i], t)));
    }
    return { duration, place };
}
