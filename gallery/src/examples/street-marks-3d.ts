import type { UrbanSpec } from '@urban-toolkit/the-urban-grammar';
import { ColorMapInterpolator } from '@urban-toolkit/the-urban-grammar';

// The same streets among their buildings, which would hide what lies flat on the sidewalk, so the bars stand up: each is a
// wall along its piece of street, as high as the crimes within 50 m of it.
//
// Streets and the city © OpenStreetMap contributors, under the ODbL. Crimes from the City of Chicago Data Portal, added up
// by place, as StreetWeave's repository has them.
export const spec: UrbanSpec = {
    data: [
        {
            type: 'osm',
            outputTableName: 'city',
            pbfFileUrl: '/data/river-north.osm.pbf',
            queryArea: { bbox: [-87.6362, 41.8872, -87.623, 41.8976] },
            autoLoadLayers: {
                layers: ['surface', 'parks', 'water', 'roads', 'buildings'],
            },
        },
        { type: 'geojson', outputTableName: 'streets', geojsonFileUrl: '/data/river-north-streets.geojson' },
        {
            type: 'csv',
            outputTableName: 'crimes',
            csvFileUrl: '/data/river-north-crimes.csv',
            geometryColumns: { latColumnName: 'lat', longColumnName: 'lon' },
        },
        { type: 'streets', dataRef: 'streets', outputTableName: 'pieces', density: 15, middle: 0.7 },
        { type: 'nearby', dataRef: 'pieces', joinDataRef: 'crimes', distance: 50, sum: ['Total_Crimes'] },
    ],
    map: {
        camera: { center: [-87.62962, 41.89243], zoom: 17.5, pitch: 50 },
        layerRefs: [
            { dataRef: 'city_surface' },
            { dataRef: 'city_parks' },
            { dataRef: 'city_water' },
            { dataRef: 'city_roads' },
            { dataRef: 'city_buildings' },
            {
                dataRef: 'pieces',
                title: 'Crimes within 50 m',
                getFnv: 'Total_Crimes',
                colorMapInterpolator: ColorMapInterpolator.SEQ_YL_OR_RD,
                legend: true,
                mark: { method: 'rect', orientation: 'upright', alignment: 'right', offset: 9, height: { column: 'Total_Crimes', range: [0, 45] } },
            },
        ],
    },
};
