import type { FeatureCollection, Position } from 'geojson';

/** A made-up city's streets: 600 to a row of a grid, 40 meters apart, each of two stretches and nine columns. */
const IN_A_ROW = 600;
const APART = 40;

/** The place so many meters east and north of the middle of the first street, as degrees. */
const at = (east: number, north: number): [number, number] => [-87.9 + east / 82800, 41.6 + north / 111100];
const cornerOf = (street: number): [number, number] => [(street % IN_A_ROW) * APART, Math.floor(street / IN_A_ROW) * APART];

/** The middle of the first stretch of the street `street`, where a click finds it. */
export function middleOf(street: number): [number, number] {
    const [x, y] = cornerOf(street);
    return at(x + 7.5, y + 2);
}

/** The first `count` streets. 300,000 are 105 MB of GeoJSON and more, past what autk-db takes for a layer. */
export function streets(count: number): FeatureCollection {
    return {
        type: 'FeatureCollection',
        features: Array.from({ length: count }, (_, street) => {
            const [x, y] = cornerOf(street);
            const coordinates: Position[] = [at(x, y), at(x + 15, y + 4), at(x + 35, y + 2)];
            return {
                type: 'Feature', geometry: { type: 'LineString', coordinates },
                properties: { street_id: street, name: `West ${street}th Street`, class: 'residential', lanes: 2, oneway: street % 2 === 0, speed_limit: 40, surface: 'asphalt', width_m: 7.5, length_m: 35.2 + (street % 7) },
            };
        }),
    };
}
