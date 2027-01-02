import type { UrbanSpec } from '@urban-toolkit/the-urban-grammar';
import { ColorMapInterpolator } from '@urban-toolkit/the-urban-grammar';

// The crimes within 50 m of each piece of the blocks of River North, Chicago, over map tiles: at the right of a street a
// bar as high as all of them, and at its left a bristle as long as those of winter.
//
// Streets and tiles © OpenStreetMap contributors, under the ODbL. Crimes from the City of Chicago Data Portal, added up by
// place, as StreetWeave's repository has them.
export const spec: UrbanSpec = {
    data: [
        { type: 'geojson', outputTableName: 'streets', geojsonFileUrl: '/data/river-north-streets.geojson' },
        {
            type: 'csv',
            outputTableName: 'crimes',
            csvFileUrl: '/data/river-north-crimes.csv',
            geometryColumns: { latColumnName: 'lat', longColumnName: 'lon' },
        },
        { type: 'streets', dataRef: 'streets', outputTableName: 'pieces', density: 15, middle: 0.7 },
        { type: 'nearby', dataRef: 'pieces', joinDataRef: 'crimes', distance: 50, sum: ['Total_Crimes', 'Winter'] },
    ],
    map: {
        camera: { center: [-87.62962, 41.89243], zoom: 17 },
        basemap: { source: 'osmLight' },
        layerRefs: [
            {
                dataRef: 'pieces',
                title: 'Crimes within 50 m',
                getFnv: 'Total_Crimes',
                colorMapInterpolator: ColorMapInterpolator.SEQ_YL_OR_RD,
                legend: true,
                mark: { method: 'rect', orientation: 'perpendicular', alignment: 'right', height: { column: 'Total_Crimes', range: [0, 24] } },
            },
            {
                dataRef: 'pieces',
                title: 'Crimes in winter',
                color: '#54278f',
                mark: { orientation: 'perpendicular', alignment: 'left', width: 2, height: { column: 'Winter', range: [0, 24] } },
            },
        ],
    },
};
