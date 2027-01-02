# @urban-toolkit/autk-grammar

A declarative grammar for urban visual analytics, running on [Autark](https://autarkjs.org). Describe the data to load, the computations to run, and the maps and plots to draw in one spec, and the grammar wires them together in the browser.

- Documentation: https://autarkjs.org/grammar/
- Examples: https://autarkjs.org/grammar/examples/
- Source: https://github.com/urban-toolkit/autk-grammar

## Installation

```sh
npm install @urban-toolkit/autk-grammar
```

This version runs on Autark 5.0.0: `@urban-toolkit/autk-core`, `autk-db`, `autk-map`, `autk-plot` and `autk-compute`, which npm installs with it, as it does [`@urban-toolkit/autk-streets`](https://github.com/urban-toolkit/autk-streets), which cuts streets and shapes the marks along them.

## Usage

```ts
import { AutkGrammar, UrbanSpec } from '@urban-toolkit/autk-grammar';

const spec: UrbanSpec = {
  data: [{ type: 'csv', csvFileUrl: 'buildings.csv', outputTableName: 'buildings' }],
  map: { layerRefs: [{ dataRef: 'buildings', isColorMap: true }] },
  plot: { dataRef: 'buildings', mark: 'bar', axis: ['height', 'count'] }
};

const grammar = new AutkGrammar({ map: 'map', plot: 'plot' }); // ids of the map canvas and plot container
await grammar.run(spec);
```

## Data sources

Each entry of `data` loads or builds one table, in order. Its `type` selects its fields:

| `type` | Fields | Table |
|---|---|---|
| `osm` | `queryArea`, `pbfFileUrl`, `autoLoadLayers`, `tagSets` | OpenStreetMap data for an area, from Overpass or a `.osm.pbf` extract (see [OpenStreetMap areas](#openstreetmap-areas)). `autoLoadLayers.layers` splits it into one table per layer, named `<outputTableName>_<layer>`, and [`tagSets`](#tagsets) adds a table for each set of features chosen by their tags. |
| `csv` | `csvFileUrl` or `csvObject`, `delimiter`, `geometryColumns` | The rows of a CSV file, or of arrays whose first row names the columns. |
| `json` | `jsonFileUrl` or `jsonObject`, `geometryColumns` | The rows of a JSON array. |
| `geojson` | `geojsonFileUrl` or `geojsonObject`, `coordinateFormat`, `layerType` | A FeatureCollection. `layerType` sets how a map draws it, for example `polylines`, or `buildings` for polygons; without it, autk-db reads it from the first feature with a geometry. A feature whose geometry is null is a row without one: a map draws nothing for it, and a plot counts it. |
| `geotiff` | `geotiffFileUrl`, `coordinateFormat`, `maxRasterCells`, `resampleMethod` | A raster read from a GeoTIFF file. |
| `heatmap` | `joinDataRef`, `near`, `grid`, `groupBy`, `smoothingSigma` | A raster grid over the workspace's extent, whose cells aggregate the rows of another table. |
| `join` | `dataRef`, `joinDataRef`, `near`, `groupBy` | No new table: it joins the rows of `joinDataRef` onto the features of `dataRef`, in place. |
| `sql` | `query`, `layerType` | The rows of a SQL query over the workspace's tables (see [`sql` sources](#sql-sources)). |
| `update` | `dataRef`, `strategy`, `idColumn`, `geojsonObject` or `jsonObject` | No new table: it replaces or changes the rows of `dataRef` (see [`update` sources](#update-sources)). |
| `drop` | `dataRef` | No new table: it drops `dataRef` (see [`drop` sources](#drop-sources)). |
| `streets` | `dataRef`, `at`, `density`, `lengths`, `middle`, `turnAt` | The streets of `dataRef` cut into pieces, where they meet and by length (see [`streets` sources](#streets-sources)). |
| `nearby` | `dataRef`, `joinDataRef`, `distance` or `nearest`, `around`, `sum`, `mean`, `min`, `max` | No new table: it gives each row of `dataRef` what it takes from the points near it, in place (see [`nearby` sources](#nearby-sources)). |
| `corners` | `dataRef`, `mean` | A point for each corner where pieces of street meet, or a street ends (see [`corners` sources](#corners-sources)). |

Every source but `join`, `update`, `drop` and `nearby` names its table with `outputTableName`, and every source takes a `workspace` (see [Workspaces](#workspaces)).

A `geotiff` source:

| Field | Effect |
|---|---|
| `geotiffFileUrl` | The file's URL, relative to the page or absolute. Its first image is read: each of its bands becomes a band of the table (`band_1`, `band_2`, ...), and the file's no-data value reads as no value. A rotated or sheared grid is refused. |
| `coordinateFormat` | The file's CRS, as an EPSG string. Defaults to `EPSG:4326`. |
| `maxRasterCells` | The most cells to decode: a larger raster is downsampled to fit. Defaults to 1,000,000. |
| `resampleMethod` | How a larger raster is downsampled: `nearest` or `bilinear`, the default. |

A map layer draws the band of a raster table that its `getFnv` names, else the first band.

A `join` or a `heatmap` source:

| Field | Effect |
|---|---|
| `dataRef` | A join's root table, which receives the joined rows. |
| `joinDataRef` | The table whose rows are joined onto the root table, or aggregated into a heatmap's cells. |
| `near` | `{ distance, useCentroid }`, with `distance` in workspace units. A join takes the rows within `distance` of each root feature instead of those that intersect it. A heatmap, which needs it, gives each cell the rows within `distance` of the cell's center. With `useCentroid`, the default, distances run between centroids: a root feature's and a row's, or a cell's center and a row's centroid. With `false`, they run between the geometries' nearest points, so features that touch are 0 apart. |
| `smoothingSigma` | Gaussian standard deviation in grid cells, from 0 to 32. A heatmap smooths each band after aggregation and normalization. Omit or use 0 to disable. For the same extent, double sigma when doubling both grid dimensions to keep the same smoothing distance. |
| `grid` | A heatmap's cells: `{ rows, columns }`, over the extent of the workspace. |
| `groupBy` | How the rows combine, as `[{ column, aggregateFn }]`, where `aggregateFn` is `sum`, `avg`, `count`, `min`, `max`, `weighted` or `collect`; a heatmap refuses `collect`, which lists rows, since a cell holds one value. A join writes the result on each root feature: `{ column: 'Unique Key', aggregateFn: 'count' }` writes `sjoin.count.<joinDataRef>`, and `normalize: true` adds the value rescaled from 0 to 1 across the features, under its key with `_norm` added. Without `groupBy`, a join lists the rows each feature matches in `sjoin.matches`. A heatmap has one band per entry, labelled `<aggregateFn>_<joinDataRef>`, which a layer's `getFnv` names as `<aggregateFn>.<joinDataRef>`, for example `count.noise`; without `groupBy`, one band counts the rows. |

```ts
await grammar.run({
  data: [
    { type: 'geojson', outputTableName: 'neighborhoods', geojsonFileUrl: 'neighborhoods.geojson' },
    { type: 'csv', outputTableName: 'noise', csvFileUrl: 'noise.csv', geometryColumns: { latColumnName: 'Latitude', longColumnName: 'Longitude' } },
    { type: 'join', dataRef: 'neighborhoods', joinDataRef: 'noise', groupBy: [{ column: 'Unique Key', aggregateFn: 'count' }] },
    { type: 'heatmap', outputTableName: 'heat', joinDataRef: 'noise', near: { distance: 1000 }, grid: { rows: 20, columns: 20 }, smoothingSigma: 1.5 },
  ],
  map: { layerRefs: [{ dataRef: 'neighborhoods', getFnv: 'sjoin.count.noise' }, { dataRef: 'heat', opacity: 0.5 }] },
});
```

### Heatmap bands

- **Without `groupBy`,** a heatmap's one band counts the rows near each cell, as `[{ column: '*', aggregateFn: 'count' }]` does: the grammar hands autk-db that count.
- **An entry of `groupBy` without `aggregateFn` is refused,** as `collect` is, since a cell holds one value.

### Heatmap `normalize`

An entry of a heatmap's `groupBy` with `normalize: true` asks for its band's values rescaled from 0 to 1 across the grid's cells, as a join's `normalize` rescales a value across the features. autk-db adds `_norm` to the band's label, so a layer names it as `<aggregateFn>.<joinDataRef>_norm`. A layer can also name a band by its id, `band_1`, `band_2` and so on, one per entry of `groupBy`, in order.

```ts
{ type: 'heatmap', outputTableName: 'heat', joinDataRef: 'noise', near: { distance: 1000 }, grid: { rows: 20, columns: 20 },
  groupBy: [{ column: 'Unique Key', aggregateFn: 'count', normalize: true }] }
```

### `sql` sources

A `sql` source saves the rows of a query over the tables of its workspace as a new table, `outputTableName`:

| Field | Effect |
|---|---|
| `query` | A `SELECT`, or a `WITH` query that ends in one, in DuckDB's SQL, naming the workspace's tables by their names. autk-db refuses any other statement, and any query in which `insert`, `update`, `delete`, `create`, `alter`, `drop`, `truncate` or `replace` appears as a word, even inside a string; the run's message names the source. |
| `layerType` | How a map draws the new table, from its `geometry` column, in the workspace's CRS, as the workspace's tables hold it. Without it, the table has no layer type: a plot draws its rows, but a map does not draw it and `grammar.data` does not list it. |

A GeoJSON table keeps each feature's properties in a JSON column, `properties`, which `properties->>'name'` reads as text; a CSV or JSON table keeps a column per field. A query that returns `properties` gives each feature those properties; otherwise each column but `geometry` becomes a property. A query that returns a geometry returns it as a column named `geometry`, as in `ST_Centroid(geometry) AS geometry`, with a `layerType` or without one: autk-db reads the new table's geometry from that column, and the run refuses a geometry under another name, saying so. Saving under a table's own name replaces it.

```ts
await grammar.run({
  data: [
    { type: 'geojson', outputTableName: 'neighborhoods', geojsonFileUrl: 'neighborhoods.geojson' },
    { type: 'csv', outputTableName: 'noise', csvFileUrl: 'noise.csv', geometryColumns: { latColumnName: 'Latitude', longColumnName: 'Longitude' } },
    { type: 'join', dataRef: 'neighborhoods', joinDataRef: 'noise', groupBy: [{ column: 'Unique Key', aggregateFn: 'count' }] },
    {
      type: 'sql',
      outputTableName: 'noisiest',
      query: "SELECT properties->>'ntaname' AS name, CAST(properties->'sjoin'->'count'->>'noise' AS INTEGER) AS complaints, geometry FROM neighborhoods ORDER BY complaints DESC NULLS LAST LIMIT 10",
      layerType: 'polygons',
    },
  ],
  map: { layerRefs: [{ dataRef: 'neighborhoods', color: '#d9d9d9' }, { dataRef: 'noisiest', getFnv: 'complaints' }] },
});
```

### `update` sources

An `update` source replaces or changes the rows of a table already loaded, `dataRef`, with rows given in the spec:

| Field | Effect |
|---|---|
| `strategy` | `replace` swaps every row of the table for the given rows. `update` changes the rows whose `idColumn` value a given row has: in a table with a geometry, each takes the given row's geometry and properties, and no row is added; in a table without one, the given rows replace them, and those that match no row are added. |
| `idColumn` | With `update`, the column that matches a given row to the table's rows: in a table without a geometry, one of its columns, such as `month`; in a table with one, a feature property as `properties.<name>`, or the feature id, `geojson_id` on a GeoJSON layer and `id` on an OpenStreetMap layer, which matches each given feature by the `id` that `grammar.data` gives it. |
| `geojsonObject` | The rows of a table with a geometry, as a FeatureCollection. autk-db stores their coordinates as they come, so they are in the CRS of the table's workspace, as `grammar.data` gives a table's features: the `coordinateFormat` of its `workspaces` entry, else autk-db's default, `EPSG:3395`. Once a spec has run, `grammar.workspaceCrs` gives its default workspace's. |
| `jsonObject` | The rows of a table without a geometry, such as a CSV or JSON table loaded without `geometryColumns`, as an array of objects. With `update`, a row's keys name the table's columns, in any case and in any order, each once, and a column a row leaves out is null in it; the run refuses a key that names no column of the table, naming it. The run refuses `update` on a table whose columns named as whole numbers, such as `2020`, do not all come first, smallest first: use `replace` with every row of the table, or rename those columns. |

A source gives its rows in `geojsonObject` or in `jsonObject`, not both. The maps and plots after it draw the table's rows as they are now. The run's message names the table when autk-db refuses an update.

**A layer of plain columns takes `replace` only.** autk-db's `update` of a table with a geometry sets the `properties` column of each row it matches, and a layer of plain columns, which keeps each value in a column of its own, has none: a CSV or JSON table loaded with `geometryColumns`, or a `sql` source's table whose query returns no `properties`. The run refuses `update` on such a table before anything runs, saying so. `replace` gives it the rows of a FeatureCollection, such as its own features from `grammar.data`, edited, each row's values in its `properties`, as a GeoJSON layer keeps them, so a `sql` source after it reads a column as `properties->>'<column>'`.

```ts
await grammar.run({
  data: [
    { type: 'csv', outputTableName: 'sales', csvObject: [['month', 'total'], ['Jan', 3], ['Feb', 5]] },
    { type: 'update', dataRef: 'sales', strategy: 'update', idColumn: 'month', jsonObject: [{ month: 'Feb', total: 9 }, { month: 'Mar', total: 4 }] },
  ],
  plot: { dataRef: 'sales', mark: 'bar', axis: ['month', 'total'] },  // Jan 3, Feb 9, Mar 4
});
```

### `drop` sources

A `drop` source drops a table, `dataRef`, from its workspace: the sources, compute passes, maps and plots after it no longer find it, and `grammar.data` no longer lists it. It suits a table a spec needs only on the way, such as the rows a join aggregates. The run refuses a drop of a table the workspace does not hold, with a message that names the table.

```ts
data: [
  { type: 'geojson', outputTableName: 'neighborhoods', geojsonFileUrl: 'neighborhoods.geojson' },
  { type: 'csv', outputTableName: 'noise', csvFileUrl: 'noise.csv', geometryColumns: true },
  { type: 'join', dataRef: 'neighborhoods', joinDataRef: 'noise', groupBy: [{ column: 'Unique Key', aggregateFn: 'count' }] },
  { type: 'drop', dataRef: 'noise' },
],
```

### `streets` sources

A `streets` source cuts the streets of a table, `dataRef`, into pieces, as a new table of lines, `outputTableName`. The table it cuts holds lines: the roads of an `osm` source, the lines of a `geojson` one, or pieces, which it cuts again. Each piece has the columns of its street, and four of its own: `piece_id`, `street_id`, `bearing`, in degrees clockwise from north, and `length`.

| Field | Effect |
|---|---|
| `at` | Where a street is cut first. `corners`, the default, cuts it where it meets another, so that a piece is a block with its bends. `bends` cuts it at each of its own points too. |
| `density` | Pieces for each 200 m: a number, a column of the streets, whose greatest value gives 100, or `{ column, domain, range }`, which makes `range` of the two values of `domain`, by default 0 and the column's greatest. A street with 0, or without a value, gets no piece. Without a `density`, each block is one piece. |
| `lengths` | How the pieces of a block share it: `even`, the default, all as long, the whole number of them nearest to what `density` asks for, or `exact`, each as long as it asks for, and the last one what is left. |
| `middle` | The share of each block that its pieces take, around its middle, above 0 and at most 1, the default. With 0.6, what is drawn along them keeps off the corners. |
| `turnAt` | The bearing at which the left and the right of a street change over, in degrees. At 135, the default, the left of a street that runs north and south is its west, and the left of one that runs east and west is its north. All pieces of a street run the same way. |

The lengths of a `streets` and a `nearby` source are meters on the ground, whatever the units of the workspace, which those of a join's `near.distance` are. Both are refused in a workspace in which a meter has no one length, such as one in degrees (see [`workspaces`](#workspaces-1)).

```ts
data: [
  { type: 'osm', outputTableName: 'city', pbfFileUrl: 'city.osm.pbf', queryArea: { bbox: [-87.6362, 41.8872, -87.623, 41.8976] }, autoLoadLayers: { layers: ['roads'] } },
  { type: 'csv', outputTableName: 'labels', csvFileUrl: 'labels.csv', geometryColumns: { latColumnName: 'lat', longColumnName: 'lon' } },
  { type: 'streets', dataRef: 'city_roads', outputTableName: 'pieces', density: 15, middle: 0.6 },
  { type: 'nearby', dataRef: 'pieces', joinDataRef: 'labels', distance: 50, sum: ['SurfaceProblem', 'NoSidewalk'] },
],
```

### `nearby` sources

A `nearby` source gives each row of a table, `dataRef`, what it takes from the points of another, `joinDataRef`, that lie near it: a column for each column it takes, under the same name. It changes `dataRef` in place, as a `join` does.

| Field | Effect |
|---|---|
| `distance` or `nearest` | Which points a row takes, one of the two: those within `distance` meters on the ground, or the `nearest` so many. |
| `around` | What the distance is measured from: the `middle` of a street, halfway along it, the default, or the `street` itself, along its whole length. |
| `sum`, `mean`, `min`, `max` | The columns to add up, to average, or to take the least or the greatest of, each a list, one of the four at least. A row with no point near it gets a sum of 0, and no value in the others. |

Every point of a `geojson`, `csv` or `json` source counts. autk-db cuts a table to the first one of its workspace (see [Extent and crop layer](#extent-and-crop-layer)), so when the streets come first, its own table lacks the points just past the last street, which the maps then do not draw either. A `nearby` source takes those of the table's own source instead, for which a `csv` or `json` one is loaded once more, on its own. Once another source has changed the table, such as an `update`, or a pass has, the rows autk-db holds count, as they do for the points of an `osm` or a `sql` source.

What is near a block can set how finely it is cut: cut the streets into blocks, give those to a `nearby` source, and cut them again with a column it gave them as the `density`. The pieces keep the `street_id` of their street, and its left and right.

```ts
data: [
  { type: 'geojson', outputTableName: 'roads', geojsonFileUrl: 'roads.geojson' },
  { type: 'csv', outputTableName: 'labels', csvFileUrl: 'labels.csv', geometryColumns: { latColumnName: 'lat', longColumnName: 'lon' } },
  { type: 'streets', dataRef: 'roads', outputTableName: 'blocks' },
  { type: 'nearby', dataRef: 'blocks', joinDataRef: 'labels', distance: 50, sum: ['SurfaceProblem'] },
  { type: 'streets', dataRef: 'blocks', outputTableName: 'pieces', density: { column: 'SurfaceProblem', range: [0, 40] }, middle: 0.6 },
],
```

### `corners` sources

A `corners` source makes a point for each corner where pieces of street meet, or a street ends, as a new table, `outputTableName`. `dataRef` is the table of pieces, one that a `streets` source made without a `middle`, since pieces that keep off the corners meet at none. Each point has its `corner_id`, how many `pieces` meet there, and for each column of the list `mean`, the mean of those pieces that have a value in it. Where two pieces of one street only follow each other there is no corner.

```ts
data: [
  { type: 'geojson', outputTableName: 'roads', geojsonFileUrl: 'roads.geojson' },
  { type: 'csv', outputTableName: 'crimes', csvFileUrl: 'crimes.csv', geometryColumns: { latColumnName: 'lat', longColumnName: 'lon' } },
  { type: 'streets', dataRef: 'roads', outputTableName: 'blocks' },
  { type: 'nearby', dataRef: 'blocks', joinDataRef: 'crimes', distance: 20, around: 'street', mean: ['Summer', 'Winter'] },
  { type: 'corners', dataRef: 'blocks', outputTableName: 'corners', mean: ['Summer', 'Winter'] },
],
```

### Workspaces

A workspace is an isolated set of tables with its own extent. The first source loaded into a workspace sets its extent, and later sources are cut to it, so two areas that must not clip each other go in two workspaces; a `drop`, a `sql` source or an `update` can change what they are cut to (see [Extent and crop layer](#extent-and-crop-layer)). A table is found by its name inside its workspace, so two workspaces may hold tables of the same name.

`workspace` names one, on a source (where its table goes), a compute pass (where it reads and writes), a map or a plot (where it reads its tables). An entry without one uses the default workspace, which autk-db names `autk`.

### `workspaces`

A spec's `workspaces` sets how a workspace stores its tables, one entry per workspace, before the first source loads:

| Field | Effect |
|---|---|
| `name` | The workspace, by the name its entries give as their `workspace`. Without it, the default workspace. |
| `coordinateFormat` | The CRS the workspace stores its tables in, as an EPSG string such as `EPSG:3857`. Each source is transformed to it as it loads, and its maps draw in its units. autk-db's default is `EPSG:3395`, World Mercator, in meters. |
| `precisionGrid` | The grid every stored coordinate is rounded to, in the CRS's units, greater than 0. autk-db's default is 0.01, a centimeter in World Mercator. A geometry the grid collapses is refused as it loads. |

Both fields are required, and a run refuses two entries for one workspace. A workspace without an entry keeps autk-db's defaults. The lengths given in workspace units are in the CRS's units: a `near.distance`, a layer's `width`. A layer's `pointSize`, in meters, is converted for World Mercator and Web Mercator, and read as planar units in any other CRS.

autk-db transforms tables to any EPSG CRS through DuckDB. autk-map knows fewer: World Mercator (`EPSG:3395`), which autk-core defines, and those proj4 defines, Web Mercator (`EPSG:3857`), the degrees of `EPSG:4326` and `EPSG:4269`, the WGS 84 UTM zones (`EPSG:326xx` and `EPSG:327xx`) and the UPS zones (`EPSG:5041` and `EPSG:5042`). A map in a workspace of another CRS, such as `EPSG:2263`, New York's state plane in feet, draws its layers as autk-db stores them, in that CRS, and, when that CRS is projected, takes a [`terrain`](#terrain), whose heights it reads in that CRS's units. autk-map is not handed such a CRS and keeps its default, `EPSG:3395`: the map's own `workspaceCrs` reads `EPSG:3395`, where `grammar.workspaceCrs` gives the CRS autk-db stores the default workspace in, and a host's own calls to autk-map that read the CRS, `setView`, `loadTiles` and `loadCollection` with a `sourceCrs`, work in `EPSG:3395`.

```ts
await grammar.run({
  workspaces: [{ coordinateFormat: 'EPSG:3857', precisionGrid: 1 }],  // the default workspace, in Web Mercator to the meter
  data: [{ type: 'geojson', outputTableName: 'parcels', geojsonFileUrl: 'parcels.geojson' }],
  map: { layerRefs: [{ dataRef: 'parcels' }] },
});
```

### Extent and crop layer

autk-db cuts each CSV, JSON or GeoJSON source it loads to the workspace's extent and to its crop layer: the first table with a geometry the workspace loads, when that table holds polygons, or the surface of an OpenStreetMap area. autk-db finds the crop layer by its name as each of those sources loads, so a source that changes that table changes how the sources after it are cut:

- **A `drop` of it** leaves the workspace without a crop layer, and with its extent: later sources are cut to the extent alone.
- **A `sql` source saved under its name, or an `update` of it,** gives it other rows, and later sources are cut to those.
- **A `sql` source that saves a table without a geometry under its name** makes the next CSV, JSON or GeoJSON source with a geometry fail to load.

```ts
data: [
  { type: 'geojson', outputTableName: 'manhattan', geojsonFileUrl: 'manhattan.geojson' },  // the crop layer
  { type: 'drop', dataRef: 'manhattan' },  // no crop layer from here on
  { type: 'csv', outputTableName: 'noise', csvFileUrl: 'noise.csv', geometryColumns: true },  // cut to manhattan's extent alone, not to its shape
],
```

A [`nearby` source](#nearby-sources) also counts the points that were cut, which a join or a heatmap does not.

### When a run needs autk-db

A document that only draws GeoJSON layers asks nothing else of a database, so its run keeps them in memory and starts none. Any other run goes through autk-db, which is DuckDB in a worker of the page, and costs:

- **A download:** DuckDB, 36 MB of WebAssembly, and its `spatial` extension, 24 MB that DuckDB fetches from `extensions.duckdb.org`.
- **One to three seconds a run,** which starts a database of its own, and the time to load each layer into it and read it back.
- **A limit of 100 MB of GeoJSON a layer,** some 280,000 streets with nine columns each.

A run needs autk-db in these cases:

| When | Since |
|---|---|
| The document has `compute` passes, a source of another type than `geojson`, `workspaces`, or a `workspace` other than the default one. | autk-db loads, joins and keeps those tables. |
| It draws no map and no plot. | Its tables are what it is run for. |
| A source gives a `boundingBox`. | autk-db cuts the source to it. |
| A map has [`flowData`](#named-regions-and-flows), a layer of [windows](#windows-as-a-layer) or a [`camera.standAt`](#camerastandat), or its `camera.center` is a pole. | These are read or placed through autk-db. |
| A host wraps the data adapter, or runs the sources itself (see [For hosts](#for-hosts)). | The host has the run's database, and may ask it anything. |
| A layer's `coordinateFormat` is a CRS autk-core does not know, such as `EPSG:2263`. | autk-db transforms any EPSG CRS (see [`workspaces`](#workspaces-1)). |
| A layer has no row with a shape, two rows of one id, a second source of its name, a `layerType` that is not one of points, lines or areas, or a position with no place on the map. | autk-db says what is wrong with it, or keeps it as it always did. |
| A layer after the first has a row with no corner in the first layer, or holds lines or areas over a first layer of areas. A first layer of areas counts by the areas themselves, and any other by the box around it. | autk-db drops or cuts such rows (see [Extent and crop layer](#extent-and-crop-layer)). |
| A layer of points or buildings, after a first layer of areas, has too many corners to compare with theirs in half a second: more than some 27,000 points within the 38 neighborhoods of Manhattan, which have 9,199 corners. | autk-db has an index for it. |

The last four are known only as each layer comes. The run then starts autk-db, loads into it the layers it kept so far, in their order, and goes on with it, and fetches no file again. So a document of several layers stays in memory when the first one covers the others, and holds lines or points, or areas with only points or buildings within them.

A layer comes out of memory with the rows, order, ids, properties and box autk-db gives it, so links, picks and `grammar.data` are the same, though `grammar.data` gives the run's own layer then and not a copy of it: read it, and change nothing in it. The shapes are the source's own, moved to World Mercator, where autk-db changes a little of them: it puts each corner on a grid of a centimeter, up to 0.71 cm from where it lies, may start an area's ring at another corner and turn it the other way, gives a corner without a height 0 in a shape that has some, and keeps no fourth number of a corner. And autk-db refuses a whole layer for one shape that grid spoils, such as a line of a millimeter or an area that crosses itself, where memory draws the layer.

Memory works on the page's own thread, where autk-db has a worker: 300,000 streets take it about a second. A page that shows that a run is under way lets the browser draw a frame before it calls `run()`.

A layer that is too large is refused, by the map that would draw it or by autk-db:

| Limit | What the run says |
|---|---|
| What a buffer of the graphics card holds, 256 MB unless autk-map asks for more: 3,355,443 corners in a layer of lines, or of buildings drawn from memory, and 22,369,621 in one of points or areas. Buildings from autk-db are not counted, since those without a height take none. | `Layer "streets" is too large for a map: its rows have 3,600,000 corners, and a map draws at most 3,355,443 in a layer of polylines. Give it fewer rows, or draw them as several layers.` |
| 100 MB of GeoJSON, for a layer autk-db loads. | `Failed to load GeoJSON layer "streets": its 300,000 rows are 115 MB of GeoJSON, and autk-db takes 100 MB a layer. The run needs autk-db, since the document has compute passes. Give it fewer rows, or fewer properties in each.` |

## OpenStreetMap areas

An `osm` source's `queryArea` names the area to load in one of two ways, never both:

| Area | Effect |
|---|---|
| `{ geocodeArea, areas }` | The boundaries named in `areas` inside the region `geocodeArea`, for example `{ geocodeArea: 'Chicago', areas: ['Loop'] }`. |
| `{ bbox }` | A box, `[west, south, east, north]` in degrees (WGS84). The box is the whole area: no boundary is read. Each layer is cut to the box, except buildings, which are kept or dropped whole. |

A box needs west less than east and south less than north, and cannot cross the antimeridian. The run refuses any other box, and a `queryArea` with both, with a message that names the source.

```ts
await grammar.run({
  data: [{
    type: 'osm',
    outputTableName: 'downtown',
    pbfFileUrl: 'chicago_downtown.osm.pbf',
    queryArea: { bbox: [-87.66415, 41.858, -87.61232, 41.89966] },
    autoLoadLayers: { layers: ['roads', 'buildings'] },
  }],
  map: { layerRefs: [{ dataRef: 'downtown_roads' }, { dataRef: 'downtown_buildings' }] },
});
```

### `tagSets`

An `osm` source's `tagSets` choose features by their tags. Each set becomes a table of one geometry type, named `<outputTableName>_<name>_<type>` and cut to the source's area. Tag sets work with Overpass and local extracts. With `pbfFileUrl`, Autark reads matching features from the file.

| Field | Effect |
|---|---|
| `name` | Names the set's table: a lowercase letter, then up to 31 lowercase letters, digits or `_`. No two sets of a source share a name. |
| `type` | The table's geometry: `points`, the tagged nodes; `polylines`, the open ways and the ways tagged as lines (`highway`, `barrier`, `railway`, `waterway`, or `area=no`); `polygons`, the other closed ways and the multipolygon relations. |
| `tags` | 1 to 64 tags, each `{ key, value }`: a feature is in the set when it has any one of them. Without `value`, the key with any value matches. |

A source takes up to 8 sets, and may leave out `autoLoadLayers` to load its sets alone. A set that matches no feature in the area makes no table. Each feature's properties are its tags.

```ts
await grammar.run({
  data: [{
    type: 'osm',
    outputTableName: 'downtown',
    queryArea: { bbox: [-74.0125, 40.705, -74.008, 40.7085] },
    tagSets: [
      { name: 'cafes', type: 'points', tags: [{ key: 'amenity', value: 'cafe' }] },
      { name: 'paths', type: 'polylines', tags: [{ key: 'highway', value: 'footway' }, { key: 'highway', value: 'path' }] },
    ],
  }],
  map: { layerRefs: [{ dataRef: 'downtown_paths_polylines' }, { dataRef: 'downtown_cafes_points', color: '#8c564b' }] },
});
```

### `forceRefresh`

autk-db keeps the Overpass API's answer for an `osm` source in the browser's cache for 24 hours, by its area, its layers and its tag sets, and a later run of the same source reads it from there. `forceRefresh: true` queries the API again, and caches the new answer. A source with `pbfFileUrl` reads its file each time, and ignores it.

```ts
{ type: 'osm', outputTableName: 'loop', queryArea: { geocodeArea: 'Chicago', areas: ['Loop'] }, autoLoadLayers: { layers: ['roads'] }, forceRefresh: true }
```

### `autoLoadLayers.coordinateFormat`

The CRS of an `osm` source's coordinates, as an EPSG string. It defaults to `EPSG:4326`, the degrees the Overpass API and OpenStreetMap's extracts give, so a source sets it only for data in another CRS. The layers and the tag sets are read in it, and stored in the workspace's CRS.

```ts
{ type: 'osm', outputTableName: 'area', pbfFileUrl: 'area-nad83.osm.pbf', queryArea: { bbox: [-74.02, 40.70, -74.00, 40.72] }, autoLoadLayers: { layers: ['roads'], coordinateFormat: 'EPSG:4269' } }
```

### `osmElements`

A map layer or a plot with `osmElements: true` reads an OpenStreetMap layer table as one feature per OSM element it was built from, rather than one per row. Each feature's properties are the element's tags, its `osm_type` (`node`, `way` or `relation`) and its `osm_id`; in a buildings table, whose parts are elements of their own, also the `building_id` of its building. A part takes only its own tags, so a buildings layer draws only the parts whose tags give their height. A compute pass that changes the table in place leaves autk-db's elements as they were, so they are read without the pass's columns. A table that is not an OSM layer, a surface, and an OSM table an `update` source or an in-place `writeBack` changed are read row by row, as without it.

A plot and a layer linked, in [`links`](#plots-and-links) or by the plot's `mapRef`, find each other's rows by their feature ids, and autk-db names an element such as `way/123` but a row by a number. So a run refuses a link of which one view reads its table one feature per element and the other one per row: set `osmElements` on both, or on neither.

```ts
map: { layerRefs: [{ dataRef: 'downtown_roads', osmElements: true, getFnv: 'highway', colorMapInterpolator: ColorMapInterpolator.CAT_TABLEAU10 }] },
plot: { dataRef: 'downtown_roads', mark: 'table', axis: ['osm_id', 'highway', 'name'], osmElements: true },
```

## Compute

Each entry of `compute` runs in order, once the sources without [`after`](#after) are loaded. Its `type` is `gpgpu`, the default, `render`, `impact` or `shade`, which run on the GPU with autk-compute, or `windows` or `clusters`, which run on the CPU through autk-core. A run refuses a pass of any other `type`.

A GPGPU pass runs a WGSL function once per feature of a table:

| Field | Effect |
|---|---|
| `dataRef` | The table the function runs over. |
| `attributes` | WGSL variable names, each mapped to a feature property path. |
| `wgslFunction` | The body of the WGSL function. An array of strings is joined with newlines, which keeps long shaders readable in JSON. |
| `outputColumnName`, `outputColumns` | The column the function's result is written to, under `feature.properties.compute`, or the columns of a result of several values. |
| `outputTableName` | A new table that receives the result, so `dataRef` stays as it is and later passes, maps and plots can read both. Without it, the pass writes into `dataRef`. |
| `layerType` | How a map draws the new table. Defaults to the type of `dataRef`. Only used with `outputTableName`. |
| `writeBack` | Also keep the result in autk-db (see [`writeBack`](#writeback)). |

`attributeArrays` and `attributeMatrices` pass more of each feature's values, and `uniforms`, `uniformArrays` and `uniformMatrices` pass values every invocation shares. `uniforms` and `uniformMatrices` can read theirs from a feature of a table (see [Compute helpers](#compute-helpers)).

A pass reads such a `fromFeature` table as an earlier pass wrote it; else, when a GeoJSON source of the run loaded it with its coordinates in its workspace's CRS, as the source gave its features, but only those autk-db kept, in the order `grammar.data` gives them: a feature outside the workspace's box or crop is not read, and a polygon autk-db cut to the crop keeps the source's outline; else as autk-db keeps it. The pass's own `dataRef` is read as autk-db keeps it, as a map draws it.

A batched entry that reads the geometry, with a path that starts with `geometry.`, packs each polygon as a feature of its own: each polygon of a MultiPolygon, and of a GeometryCollection, with the feature's properties, beside which every other batched value of the feature repeats. autk-db keeps each feature of a `buildings` table in its building model, one GeometryCollection per building with each part's tags in `properties.parts`, so each polygon of a building read as autk-db keeps it also takes its part's tags, over the building's, as autk-core draws the part: a part that sets any of `height`, `building:height`, `levels` and `building:levels` takes none of those four from the building, and a part that sets any of `min_height`, `min_level` and `building:min_level` none of those three. A path such as `geometry.coordinates.0` then reads every polygon's outer ring, from a source's own features and from autk-db's buildings alike, and `num_features` counts the polygons.

An attribute mapped to `geometry` hands the function each feature's geometry as autk-compute binds it: the variable is the feature's root node, `<name>_node(index)` reads the nodes of its parts, and `<name>_points` holds their points, each line and ring with its own range (see autk-compute's README). autk-compute refuses an attribute mapped to `geometry.coordinates`, and its error names that binding.

When an attribute reads the geometry of the pass's own table by a path that starts with `geometry.`, such as `geometry.coordinates.0`, a MultiLineString is handed to autk-compute as one line of its points, in their order: autk-compute reads such a path on the feature's own coordinates, and a MultiLineString's rows are lines, not points, so `geometry.coordinates.0` reads the road's first point, as on a LineString. The joined line also runs from each line's last point to the next line's first, segments the road does not have, so a function that reads the segments between consecutive points reads those too. A pass with an attribute mapped to `geometry` is handed its MultiLineStrings as they are, since the binding keeps their lines apart. The pass's result keeps each feature's own geometry.

A render pass renders tables on the GPU from each viewpoint, in several directions, and counts what each frame shows: a visibility or sky-view metric. Its result is a new table: the viewpoints' features, with the metrics in `feature.properties.compute.render`: `sampleCount`, the frames rendered from the feature, and `classes` or `objects`.

| Field | Effect |
|---|---|
| `outputTableName` | The new table. Required. |
| `layerType` | How a map draws it. Defaults to the type of the viewpoints table, or to `points` with the `building-windows` strategy, whose result holds one point per window. |
| `layers` | The tables drawn into the frames: `{ id, dataRef, type, objectIdProperty, classProperty }`. `id` names the layer in the pass, `type` sets how it is drawn (`surface`, `parks`, `water`, `roads`, `buildings`, `polygons` or `polylines`: a render pass draws no points, and a run refuses any other type), `objectIdProperty` names the property that holds an object's id, which the rows of one object share, such as the pieces of a building, and `classProperty` the column of each row's class (see [Counts by class](#looks-of-each-rows-own-and-counts-by-class)). |
| `viewpoints.dataRef` | The table whose features the frames are rendered from. |
| `viewpoints.strategy` | `{ type: 'centroid' }`, the default: a viewpoint at each feature's centroid. `{ type: 'building-windows', floors }`: windows along each building's facades, `floors` rows of them up its height, each looking out from the facade and 30 degrees to either side. The result then holds one point per window instead of the table's features. |
| `viewpoints.sampling` | With `centroid`, the directions each viewpoint looks in: `directions` of them (1 by default), evenly spaced around the horizon, the first at `azimuthOffsetDeg` degrees counterclockwise from east (0 by default), all at `pitchDeg` degrees above the horizontal (0 by default). |
| `viewpoints.direction` | In place of `sampling`, the way each viewpoint looks, by its own columns (see [Looks of each row's own](#looks-of-each-rows-own-and-counts-by-class)). |
| `aggregation` | `{ type: 'classes' }` writes the share of each feature's frame pixels that each layer type covers, from 0 to 1, or with `by: 'class'` that each class of the layers' rows covers. `includeBackground: true` also counts the pixels no layer covers, such as the sky, as one more class, `backgroundLayerType` (`background` by default). `{ type: 'objects' }` writes, for each object seen, the share of the feature's frames that show it. |
| `camera` | The lens of the frames: `fov`, the field of view of each square frame in degrees (90 by default), and `clip: { near, far }`, the nearest and farthest distances drawn, in workspace units (1 and 5000 by default). Unlike a map's `camera`, it sets no position or direction: `viewpoints` does. |
| `tileSize` | The size of each frame in pixels, a multiple of 8. Defaults to 64. |
| `writeBack` | Also keep the result in autk-db (see [`writeBack`](#writeback)). |

```ts
await grammar.run({
  data: [/* a buildings table named buildings, and a points table named sensors */],
  compute: [{
    type: 'render',
    outputTableName: 'skyView',
    layers: [{ id: 'buildings', dataRef: 'buildings', type: 'buildings' }],
    viewpoints: { dataRef: 'sensors', sampling: { directions: 8, pitchDeg: 30 } },
    aggregation: { type: 'classes', includeBackground: true },
  }],
  map: { layerRefs: [{ dataRef: 'buildings' }, { dataRef: 'skyView', getFnv: 'compute.render.classes.background' }] },
});
```

### Looks of each row's own, and counts by class

**These two wait for an Autark release.** The autk-compute of Autark 5.0.0 can do neither, so with it a run refuses them, before it measures anything.

`viewpoints.direction` names the columns that say which way each viewpoint looks, where `sampling` gives all of them the same ways:

| Field | Effect |
|---|---|
| `bearing` | The column of a compass heading: degrees clockwise from north, the y axis of the workspace. |
| `pitch` | The column of an angle above the horizon, in degrees from -90, straight down, to 90, straight up. Without it, every row looks level. |
| `vector` | In place of both, the column of a direction `[x, y, z]` along east, north and up, of any length, such as the `normal` of a [windows pass](#windows-passes). The text of such a list is read too. |
| `turns` | The looks of each row, in degrees clockwise around the vertical from its own direction. `[0]` by default; `[-30, 0, 30]` also looks to either side. |

The result has a row for each viewpoint, in the same order, with the mean of its looks. The eye is the row's point, as high as its third coordinate says. Without a third coordinate it is on the ground, at z = 0. Of a row with another shape, it is the middle of the shape. A run refuses rows without a direction, saying how many, and `sampling` or the `building-windows` strategy beside `direction`.

`aggregation.by: 'class'` counts pixels by the class of the row they show, in place of the type of its layer. A layer's `classProperty` names the column of its classes, by its dot path, and a layer without one is a class by itself, its `id`. `compute.render.classes` then holds each class's share, in the order the classes first appear, the background last. Classes that are whole numbers, such as land use codes, come before the others, in the order of the numbers. Layers that share a class add up. A run refuses rows without a class, a class with the background's name, and more than 254 classes.

**Which rows are read.** A pass with either key, an [`impact` pass](#impact-passes) and a [`shade` pass](#shade-passes) read every row of a GeoJSON source, whole, for their layers and for what they look from or measure. Of any other source, and of a table that a join or an update changed, they read only the rows autk-db kept. autk-db cuts most tables to the workspace's first one (see [Extent and crop layer](#extent-and-crop-layer)): with a city loaded first, it drops a tower on an empty lot and the eyes in the street, and keeps of the ground only what the buildings stand on. So load a table that covers the others first. A run refuses viewpoints without a place, such as an empty point, saying how many. A pass with neither key reads what autk-db kept of every table, as a map draws it.

**The workspace has to be in meters,** as heights are. A run refuses a pass with either key, and an `impact` pass, in a workspace in degrees or in feet, such as `EPSG:2263`, where the ground would be 3.28 times too wide beside the heights. World Mercator, autk-db's default, is in meters, but it widens the ground away from the equator, 1.32 times at New York, so a pass finds buildings that much farther away there, and more sky. Set the place's UTM zone in `workspaces`, as below.

```ts
const box = (x, y, width, depth) => [[[x, y], [x + width, y], [x + width, y + depth], [x, y + depth], [x, y]]];
const row = (type, coordinates, properties) => ({ type: 'Feature', properties, geometry: { type, coordinates } });
const table = (outputTableName, layerType, features) =>
  ({ type: 'geojson', outputTableName, layerType, coordinateFormat: 'EPSG:32618', geojsonObject: { type: 'FeatureCollection', features } });

await grammar.run({
  workspaces: [{ coordinateFormat: 'EPSG:32618', precisionGrid: 0.01 }],
  data: [
    table('ground', 'polygons', [row('Polygon', box(583200, 4507200, 300, 300), { kind: 'grass' })]),
    table('things', 'buildings', [
      row('Polygon', box(583300, 4507380, 60, 20), { kind: 'house', height: 25 }),
      row('Polygon', box(583380, 4507340, 10, 10), { kind: 'tree', height: 12 }),
    ]),
    table('views', 'points', [row('Point', [583330, 4507300, 1.6], { bearing: 0 }), row('Point', [583330, 4507300, 1.6], { bearing: 60 })]),
  ],
  compute: [{
    type: 'render',
    outputTableName: 'seen',
    layers: [
      { id: 'things', dataRef: 'things', type: 'buildings', classProperty: 'kind' },
      { id: 'ground', dataRef: 'ground', type: 'polygons', classProperty: 'kind' },
    ],
    viewpoints: { dataRef: 'views', direction: { bearing: 'bearing' } },
    aggregation: { type: 'classes', by: 'class', includeBackground: true, backgroundLayerType: 'sky' },
  }],
  plot: { dataRef: 'seen', mark: 'table', axis: ['bearing', { startsWith: 'compute.render.classes.' }] }, // house, tree, grass, sky
});
```

### `impact` passes

An impact pass shows what changes in view from one city to another, such as when a tower is built. It renders both from the same looks, as a render pass renders one, and compares what they show.

| Field | Effect |
|---|---|
| `outputTableName` | The new table. Required. |
| `layers` | The tables of the two cities: `{ id, dataRef, afterRef, type, objectIdProperty, classProperty }`. `dataRef` is the layer's table in the first city and `afterRef` the table that takes its place in the second. Either is `null` for a city without the layer, and a layer without an `afterRef` is the same in both. |
| `viewpoints`, `camera`, `tileSize` | Where both cities are seen from, and the frames, as in a render pass. A building that changes is best left out of a table of windows that look out, since its own windows change with it. |
| `aggregation` | What is compared: `{ type: 'classes' }`, with the keys it has in a render pass, or `{ type: 'objects' }`. |
| `limit` | How many percentage points a measure may change by and still be the `same`. For classes `{ classes: 1 }`, and for objects `{ looks: 1, pixels: 0.001 }`, unless set. |
| `layerType` | How a map draws the new table. Defaults to the type of the viewpoints table for classes, and of the first layer with an `objectIdProperty` for objects. |
| `writeBack` | Also keep the result in autk-db (see [`writeBack`](#writeback)). |

Each measure is four columns under `compute`: `before_<measure>` and `after_<measure>`, from 0 to 1, `change_<measure>`, in percentage points, and `result_<measure>`, which is `loss`, `gain` or `same`.

| `aggregation.type` | A row is | The measures |
|---|---|---|
| `classes` | A viewpoint, with its columns, in the order of its table | Each class of either city, the background last: the share of the viewpoint's pixels it covers |
| `objects` | A building of the layers with an `objectIdProperty`: those of the first city, then those of the second alone | `looks`, the share of all looks that show the building, and `pixels`, its share of all their pixels |

- **A count of objects waits for an Autark release,** since the autk-compute of Autark 5.0.0 counts no building's pixels: with it a run refuses `objects`, as it refuses `viewpoints.direction` and `by: 'class'`. Classes by the layers' types run with it.
- **Both cities are read whole,** every row a GeoJSON source gave, whatever the order of the tables, as [a pass by class reads its own](#looks-of-each-rows-own-and-counts-by-class).
- **A building's numbers are over the looks of all viewpoints,** which count alike. What no look shows is 0. Beside them, `stands` says whether the building stands in `both` cities, `before` or `after`, and `layer` names its layer.
- **A building's row** has the shape and the columns it has in the second city, or in the first when it is gone. The rows that share an id, compared as text, are its pieces: they come as one, with each piece's own height, base and roof in `properties.parts`, so a map draws each piece as it is. autk-core takes a piece's height from the first of `height`, `building:height`, `levels` and `building:levels` that its row has, so where that one is empty, neither count, no render pass and no map raises the piece, whatever the others say.
- **Two equal cities give 0 in every row.** With an `objectIdProperty` they do so too when the second table is in another order. The graphics card decides each pixel at an edge, so a building that a tower barely touches can lose a few of them or none, and the default limit of `pixels` leaves these out.
- **It takes the time of two render passes.** A city left without a layer is all background and takes none.

A run refuses, before it measures anything, a pass no layer of which has an `afterRef`, a layer in neither city, a row without an id where its layer names their column, a count of objects without any such layer, a `limit` of what the pass does not measure, any key it would not read, such as a `sampling` beside the `building-windows` strategy, and viewpoints without a place, such as an empty point, saying how many.

```ts
const box = (x, y, width, depth) => [[[x, y], [x + width, y], [x + width, y + depth], [x, y + depth], [x, y]]];
const row = (type, coordinates, properties) => ({ type: 'Feature', properties, geometry: { type, coordinates } });
const table = (outputTableName, layerType, features) =>
  ({ type: 'geojson', outputTableName, layerType, coordinateFormat: 'EPSG:32618', geojsonObject: { type: 'FeatureCollection', features } });
const house = row('Polygon', box(583300, 4507380, 60, 20), { building_id: 'house', height: 25 });
const tower = row('Polygon', box(583330, 4507340, 15, 15), { building_id: 'tower', height: 120 });

await grammar.run({
  workspaces: [{ coordinateFormat: 'EPSG:32618', precisionGrid: 0.01 }],
  data: [
    // First, since autk-db cuts what a map draws of every later table to it. The pass reads them whole in any order.
    table('ground', 'polygons', [row('Polygon', box(583200, 4507200, 300, 300), {})]),
    table('city', 'buildings', [house]),
    table('city_with_tower', 'buildings', [house, tower]),
    table('eyes', 'points', [row('Point', [583335, 4507300, 1.6], { view: 'before the tower' }), row('Point', [583330, 4507440, 1.6], { view: 'behind the house' })]),
  ],
  compute: [{
    type: 'impact',
    outputTableName: 'sky_lost',
    layers: [
      { id: 'city', dataRef: 'city', afterRef: 'city_with_tower', type: 'buildings', objectIdProperty: 'building_id' },
      { id: 'ground', dataRef: 'ground', type: 'polygons' }, // the same in both
    ],
    viewpoints: { dataRef: 'eyes', sampling: { directions: 4, pitchDeg: 30 } },
    aggregation: { type: 'classes', includeBackground: true, backgroundLayerType: 'sky' },
  }],
  plot: { dataRef: 'sky_lost', mark: 'table', axis: ['view', { startsWith: 'compute.change_' }, { startsWith: 'compute.result_' }] }, // of buildings, polygons and sky
});
```

### `shade` passes

A shade pass measures where buildings cast shade and for how long, or names the buildings that cast it. A table says where the sun stands, step by step. The pass takes a picture of the city from the sun for each step, and looks up which points something hides.

**It waits for an Autark release.** The autk-compute of Autark 5.0.0 takes no such pictures, so with it a run refuses the pass.

| Field | Effect |
|---|---|
| `outputTableName` | The new table. Required. |
| `layers` | The buildings that cast shade: `{ id, dataRef, type: 'buildings', objectIdProperty, heightScale }`. `objectIdProperty` names the column of a building's id, which the rows of its pieces share. Without it, each row is a building. `heightScale` multiplies the heights and leaves the bases, so a taller city never gives a street more sun. |
| `sun` | The table of the sun's steps, `{ dataRef }`, and how it is read (see below). |
| `receivers` | The rows to measure and where on them: `{ dataRef, strategy }` (see below). |
| `by` | A column of the sun's table whose values are measured apart, such as a month, a day or an hour. Without it, all steps are measured together. |
| `measures` | Which of the four measures to give. All four by default, and for a raster `shade_minutes` and `longest_shade_minutes`. |
| `aggregation` | `{ type: 'casters' }` names the buildings that cast the shade, in place of minutes (see below). |
| `resolution` | The pixels a side of each picture, from 8 to 8192. By default 4096, or 2048, 1024 or 512 where a pixel is then still 25 cm or less. |
| `layerType` | How a map draws the new table. Defaults to `raster` for `cells`, to `buildings` for `surfaces` and casters, and else to the type of the receivers' table. |
| `writeBack` | Also keep the result in autk-db (see [`writeBack`](#writeback)). A run refuses it for a raster, and for the rows of several values of `by`, which have no shape. |

**The sun's table** has a row for each step, in the order of time, with these columns:

| Column | Value |
|---|---|
| `azimuth` | The compass bearing of the sun at the middle of the step, in degrees clockwise from true north. The pass turns it to its grid's north itself. |
| `elevation` | The sun's angle above the horizon there, in degrees. At 0 or below the sun is down, and the step is neither shade nor sun. |
| `minutes` | How long the step is. |
| `day` | The day it is on, a text or a number. Minutes are averaged over the days, and an unbroken shade ends with its day. |

A library of solar positions, such as `suncalc`, gives the first two for a place and a time. A key of `sun` with one of these names reads another column, by its dot path, as in `sun: { dataRef: 'sun', day: 'date' }`. `sun.workspace` names the table's workspace where it is not the pass's, `autk` for the default one. The table needs no shapes. autk-db turns the dates of a CSV or JSON table into numbers, in milliseconds.

`sun.tolerance` is the angle, in degrees, within which the sun's directions count as one, 0 by default. A year in steps of 15 minutes has some ten thousand directions, and within 2 degrees fewer than a thousand. Each point is then about 2 minutes a day off, and within 5 degrees about 8.

**Where it measures** is `receivers.strategy`:

| `strategy` | On | At | The result |
|---|---|---|---|
| `{ type: 'cells', spacing }` | Areas | The middle of each square cell of `spacing` meters | One raster over the areas' box, with a band for each measure, by its name. A cell outside the areas or under a building has no value. |
| `{ type: 'inside', spacing }` | Areas | The same cells, area by area | The areas, each with the mean of its open ground |
| `{ type: 'along', spacing }` | Lines | The middles of equal pieces, none longer than `spacing` | The lines |
| `{ type: 'points', normal }` | Points | Each row's own point, at its own height | The points. `normal` names the column of the way each one faces, such as the `normal` of a [windows pass](#windows-passes). Without it, they face up. |
| `{ type: 'surfaces', spacing }` | Buildings, whose ids `receivers.objectIdProperty` names | The middle of each triangle of a wall or a roof. With a `spacing`, each is halved until no side is longer than twice that | A row for each building, its pieces joined as in an [`impact` pass](#impact-passes) |

Each row of the result keeps its columns and holds these under `compute`:

| Column | Value |
|---|---|
| `shade_minutes` | The minutes in shade a day, on average over the days |
| `longest_shade_minutes` | The longest unbroken shade on any one day, on average over the row's points |
| `sun_minutes` | The other minutes with the sun up |
| `shade_share` | The part in shade of the minutes with the sun up, from 0 to 1 |
| `open_ground`, `faces` | The square meters measured of an area, and of a building's walls and roofs |
| `sun_tolerance` | The tolerance it was measured with, since two results of different ones do not compare |

- **Who casts the shade.** With `aggregation: { type: 'casters' }`, on `inside` alone, the result has a row for each building that shades the areas' open ground, the most first. `shade_area` is the square meters it shades, on average over the time the sun is up, `shade_minutes` the minutes a day, `share` its part of all the shade there, and `rank` 1 for the most. `rule: 'overlap'`, the default, credits every building between a point and the sun, so the shares can add up to more than 1, and `rule: 'nearest'` the first one alone. It asks every k-th open cell, so that there are no more than `points`, 2,000 by default.
- **By a column,** the result has a row for each receiver and value of `by`, with that value and each column of the sun's table that has one value there, such as the clock time of a step. Rows of several values have no shape, since they would lie over one another on a map. A raster has a band for each measure and value, such as `shade_minutes_7`, for 31 values at most.
- **Any workspace will do.** Tables in degrees, in feet or in a Mercator are moved to the UTM zone of the receivers' middle to be measured, and the rows go out with the shapes they came with. A raster's cells are square in that zone, so a map draws them only in a workspace of that system, which `workspaces` sets, as below.
- **Every row a GeoJSON source gave is read whole,** as [a pass by class reads its own](#looks-of-each-rows-own-and-counts-by-class).
- **Buildings** have the heights and the bases a map draws them with, and one without a height casts no shade. The ground under a piece that is held up is open ground. A line or a point under a roof is in shade, unless the wall or the roof between it and the sun is less than a meter away. Of a building's own faces, those it covers itself are left out: its undersides, the walls between its pieces, and a roof under its own tower. A wall that stands against another building's is in, and in shade.
- **How close it is.** What hides a point lies at least a meter from it along the way to the sun, so that no wall shades itself. The graphics card decides the pixels at an edge, so two cards can differ in a few points of a million. A picture covers all points of a pass, so over an area wider than a kilometer its pixels are wider than 25 cm. Measure places that lie far apart in passes of their own.
- **How much it takes.** At most 4,194,240 points a pass, and as many directions as the graphics card has room for.

A run refuses, before it draws anything, a layer that is not of buildings, steps without a number or a day, steps out of the order of time, a sun that is never up, areas or points without a place, buildings without an id where one is named, a column `by` that the sun's table does not have, more to measure than a pass takes, and any key it would not read.

```ts
const box = (x, y, width, depth) => [[[x, y], [x + width, y], [x + width, y + depth], [x, y + depth], [x, y]]];
const row = (type, coordinates, properties) => ({ type: 'Feature', properties, geometry: { type, coordinates } });
const table = (outputTableName, layerType, features) =>
  ({ type: 'geojson', outputTableName, layerType, coordinateFormat: 'EPSG:32618', geojsonObject: { type: 'FeatureCollection', features } });
// The sun over New York on December 21, at the middle of each hour from 9 AM to 3 PM.
const december = [[9.5, 145.5, 17.7], [10.5, 159, 23], [11.5, 173.8, 25.6], [12.5, 189.1, 25.3], [13.5, 203.7, 22.1], [14.5, 216.9, 16.4]];
const pass = {
  type: 'shade',
  layers: [{ id: 'city', dataRef: 'city', type: 'buildings', objectIdProperty: 'building_id' }],
  sun: { dataRef: 'sun' },
};

await grammar.run({
  workspaces: [{ coordinateFormat: 'EPSG:32618', precisionGrid: 0.01 }],
  data: [
    table('ground', 'polygons', [row('Polygon', box(583200, 4507200, 300, 300), {})]),
    table('city', 'buildings', [
      row('Polygon', box(583300, 4507300, 40, 20), { building_id: 'house', height: 25 }),
      row('Polygon', box(583350, 4507305, 15, 15), { building_id: 'tower', height: 90 }),
    ]),
    table('yards', 'polygons', [
      row('Polygon', box(583300, 4507330, 40, 40), { name: 'north yard' }),
      row('Polygon', box(583300, 4507250, 40, 40), { name: 'south yard' }),
    ]),
    { type: 'json', outputTableName: 'sun', jsonObject: december.map(([hour, azimuth, elevation]) => ({ hour, azimuth, elevation, minutes: 60, day: 'December 21' })) },
  ],
  compute: [
    { ...pass, outputTableName: 'shade', receivers: { dataRef: 'ground', strategy: { type: 'cells', spacing: 2 } } },
    { ...pass, outputTableName: 'by_hour', receivers: { dataRef: 'yards', strategy: { type: 'inside', spacing: 2 } }, by: 'hour' },
    { ...pass, outputTableName: 'casters', receivers: { dataRef: 'yards', strategy: { type: 'inside', spacing: 2 } }, aggregation: { type: 'casters' } },
  ],
  map: { camera: { zoom: 17, pitch: 45, bearing: 20 }, layerRefs: [{ dataRef: 'shade', getFnv: 'shade_minutes' }, { dataRef: 'city' }] },
  plot: [
    { dataRef: 'by_hour', mark: 'table', axis: ['name', 'hour', 'compute.shade_share'] }, // two yards by six hours
    { dataRef: 'casters', mark: 'table', axis: ['building_id', 'compute.shade_minutes', 'compute.share'] }, // the house, then the tower
  ],
});
```

### `windows` passes

A windows pass places the windows of a buildings table in a new table, one point a window, as a render pass's `building-windows` strategy places the viewpoints it renders from: the same autk-core code (`TriangulatorBuildingWithWindows.buildWindowLayout`) on the table read the same way, so the two hold the same points in the same order. It runs on the CPU, with no GPU.

| Field | Effect |
|---|---|
| `dataRef` | The buildings table, read as an earlier pass wrote it, else as autk-db keeps it. |
| `floors` | The rows of windows on each facade, spread evenly up each building's height, as `viewpoints.strategy.floors` places them. autk-core rounds it down and places at least one row. |
| `rowHeight` | In place of `floors`, the height of a row in meters, so that a tall building has more rows than a low one. Each facade is cut into equal rows, the whole number nearest to its height divided by `rowHeight`, at least one: with 3.5, a facade 10 m tall has 3 rows of 3.33 m. |
| `indexColumnName` | A column to write that gives each window a number of its own, from 0 in the table's order. |
| `columns` | Columns of the buildings that each window carries, by their dot paths, such as the column of their ids. A window of a building without a value there holds `null`. |
| `outputTableName` | The new table. Required. |
| `layerType` | How a map draws it. Defaults to `points`. A map layer can draw the table as [windows](#windows-as-a-layer) upright on their walls. |
| `writeBack` | Also keep the windows in autk-db (see [`writeBack`](#writeback)). |

The windows are about 6 workspace units apart along each facade, one row a floor, each at the middle of its window: a point `[x, y, z]`, `z` its height above the ground. A building without a height is taken as 20 units high. Each window is a feature whose id is the window's, `windowId`, with these properties:

| Property | Value |
|---|---|
| `sourceFeatureIndex` | The building's row in `dataRef`. |
| `geometryIndex`, `polygonIndex`, `ringIndex`, `edgeIndex` | Where its facade is in the building's geometry: its part, its polygon, its ring (0 the outer one) and its edge. |
| `floorIndex`, `windowIndex` | Its floor, from 0 at the bottom, and its place along the edge. |
| `center`, `normal` | Its middle and the direction its facade faces. |
| `width`, `height`, `buildingHeight` | Its size, and its building's height. |

A run refuses a `floors` that is not a number, a `rowHeight` that is not above 0, both of them, and a table autk-core finds no facades in, such as a table of points, naming the pass. It also refuses a column that no building has, and a column or an `indexColumnName` that a window has of its own, such as `height`.

```ts
compute: [{ type: 'windows', dataRef: 'fidi_buildings', floors: 6, outputTableName: 'fidi_windows' }],
map: { layerRefs: [{ dataRef: 'fidi_surface' }, { dataRef: 'fidi_windows', getFnv: 'buildingHeight' }] },
```

### `clusters` passes

A clusters pass gives each row of a table the id of its cluster: rows whose geometries intersect or touch, directly or through other rows, share one, as autk-core's `computeIntersectingClusterIds` finds them. Buildings that share walls fall in one cluster, so do roads that meet. It runs on the CPU, with no GPU.

| Field | Effect |
|---|---|
| `dataRef` | The table, read as an earlier pass wrote it, else as autk-db keeps it. |
| `outputColumnName` | The column the cluster ids are written to, under `feature.properties.compute`, as a GPGPU pass writes its result. |
| `outputTableName` | A new table that receives the rows with their ids, so `dataRef` stays as it is. Without it, the pass writes into `dataRef`. |
| `layerType` | How a map draws the new table. Defaults to the type of `dataRef`. Only used with `outputTableName`. |
| `writeBack` | Also keep the result in autk-db (see [`writeBack`](#writeback)). |

The ids are whole numbers from 0: the first row's cluster is 0, and each other cluster takes the next number in the order of its first row. A row without a geometry, or with an empty one, as a GeoJSON source loads a row whose geometry is null, is in no cluster: its id is `null`. Rows are told apart by their place in the table, not by their feature ids.

```ts
compute: [{ type: 'clusters', dataRef: 'fidi_buildings', outputColumnName: 'block', outputTableName: 'fidi_blocks' }],
map: { layerRefs: [{ dataRef: 'fidi_blocks', getFnv: 'compute.block', colorMapInterpolator: ColorMapInterpolator.CAT_TABLEAU10 }] },
```

### `writeBack`

A pass of any type with `writeBack: true` also keeps its result in autk-db, in the pass's workspace, so that autk-db's own operations read it: a source that runs after compute, such as a join, a heatmap, a `sql` source or an update, and a host that reads autk-db after the run, or runs the passes on a database of its own (see [Compute steps on a host's database](#compute-steps-on-a-hosts-database)). Later passes, maps and plots read the result as they do without it.

- **A new table**, a pass's `outputTableName` (a render, impact, shade or windows pass always has one): autk-db holds every row of the result, with its feature id and its properties, as a layer of the type a map draws it as. The rows take the place of a table of that name only once autk-db holds them all. autk-db cuts a source it loads to the workspace's extent and crop layer, but not a result written back, so the windows of a building that reaches past the crop layer stay.
- **In place**, a GPGPU or clusters pass without `outputTableName`: each row of autk-db's table takes the result's properties, matched by its feature id. The table keeps its other columns, and each building its parts. autk-db clears its records of an OSM table's elements, as it does on any update, so `osmElements` on that table then gives its rows.
- **In place into a table of plain columns,** such as a CSV or JSON layer, or a `sql` source's table that selects plain columns: the table is written whole, as a new one is. Its rows are the result's, each row's values in its `properties`, as a GeoJSON layer keeps them, so a `sql` source after compute reads a column as `properties->>'<column>'`. So is a table whose rows have no feature id.
- autk-db puts each coordinate on the workspace's precision grid, as it does for every table, and keeps a point's height. A polygon's ring may then start at another of its vertices.

A run refuses `writeBack` on a raster, and on a new table whose layer type it cannot tell, naming the pass. It also refuses a result autk-db does not then hold row for row. When autk-db refuses the rows, such as rows that share a feature id, the run names the pass and autk-db's reason, and autk-db's tables stay as they were.

```ts
compute: [{ type: 'clusters', dataRef: 'fidi_buildings', outputColumnName: 'block', outputTableName: 'fidi_blocks', writeBack: true }],
```

### `after`

A source with `after: 'compute'` runs once every compute pass has run, instead of before them, so it reads what passes kept in autk-db with `writeBack`: a join or a heatmap over a pass's result, a `sql` source that queries it, an update or a drop. Every type of source takes it. The sources with it run in the order of `data`, after all those without it, wherever they stand in `data`; the maps and plots are drawn once they have run.

- **A source after compute that reads a table whose last pass writes it without `writeBack` is refused,** naming both, since autk-db then holds that table without that pass's result. A `sql` source's query is not checked. An earlier pass without it is no reason to refuse: each pass reads a table as the passes before it left it, so autk-db then holds the table as the maps and plots draw it.
- **A source that writes a table a pass wrote,** such as a join into it, an update, a `sql` source saved under its name or a drop, changes autk-db's table, and the maps, plots and `grammar.data` then read that table: the pass's columns and the source's together.
- **A join's or a heatmap's `groupBy` reads a compute column by its path,** `compute.<column>`. A join writes an aggregate of it under the key `<joinDataRef>.<column>`, which a layer's `getFnv` reads as a path: `sjoin.max.squares.compute.cluster`.

```ts
await grammar.run({
  data: [
    { type: 'osm', outputTableName: 'fidi', pbfFileUrl: '/data/lower_mnt.osm.pbf', queryArea: { bbox: [-74.0132, 40.7032, -74.0072, 40.7088] }, autoLoadLayers: { layers: ['buildings'] } },
    {
      type: 'sql',
      outputTableName: 'largest_blocks',
      query: "SELECT CAST(properties->'compute'->>'block' AS INTEGER) AS block, CAST(count(*) AS INTEGER) AS buildings FROM fidi_blocks GROUP BY block ORDER BY buildings DESC, block LIMIT 10",
      after: 'compute',
    },
  ],
  compute: [{ type: 'clusters', dataRef: 'fidi_buildings', outputColumnName: 'block', outputTableName: 'fidi_blocks', writeBack: true }],
  plot: { dataRef: 'largest_blocks', mark: 'bar', axis: ['block', 'buildings'], tickFormats: [',~f', ',~f'] },
});
```

## Maps

Each map draws on demand: one frame once its layers are loaded, then one each time it changes. `grammar.maps` holds the `AutkMap` of each `map` entry of the last run, in order. Between frames a map canvas can read back empty, so to read a map's pixels (for example with `canvas.toDataURL()`), call its `requestRender()` and read in a `requestAnimationFrame` callback registered after that call:

```ts
const map = grammar.maps[0];
map.requestRender();
requestAnimationFrame(() => {
  const png = map.canvas.toDataURL('image/png');
});
```

A map's `id` names it as the `target` of a link (see [Plots and links](#plots-and-links)). No two maps or plots of a spec share an id, and an id is never empty.

A map's `camera` moves its view from the one that fits its layers:

| Option | Effect |
|---|---|
| `zoom` | Web Mercator zoom from 0 to 30, including fractional levels, as in `AutkMap.setView`. Each level doubles the scale. The distance depends on the workspace CRS, canvas height in CSS pixels and vertical field of view. Omit to keep the fitted distance. A canvas with no CSS height, such as one in a container hidden with `display: none`, also keeps the fitted distance: call `applyCamera` again once it shows. |
| `pitch` | The tilt from straight down, in degrees, at least 0 and less than 90. At 90 the eye would sit on the ground, edge-on to the flat layers, and the map could not pan, so a run refuses it. |
| `bearing` | The compass heading the view faces, clockwise from north, from 0 to 360 degrees. |
| `center` | The point the view looks at, `[longitude, latitude]` in degrees (see [`camera.center`](#cameracenter)). |
| `route` | A drive, turn and rise to a fitted overview (see [camera.route](#cameraroute)). |
| `standAt` | A row of a table to stand at, looking its way (see [`camera.standAt`](#camerastandat)). |
| `motion` | A camera tour the map plays once it is drawn (see [`camera.motion`](#cameramotion)). |

Earlier releases used a fixed distance for each zoom. To preserve the framing of a Mercator map in a 600 CSS pixel high canvas with the default 45° field of view, add about 3.5 to the old zoom. Relative zoom steps in a tour stay the same.

The camera turns around the point the map looks at, `center` or else the one the view that fits the layers sets: the eye moves on a sphere around that point, so the layers stay in view at any pitch and bearing. The view's up direction stays across its line of sight, as autk-map's own tilt leaves it, so the map's pan, tilt and zoom at the cursor carry on from the spec's view as they do from a view the user tilted.

```ts
map: { id: 'downtown', camera: { zoom: 15, pitch: 50, bearing: 30 }, layerRefs: [{ dataRef: 'buildings' }] }
```

### `camera.center`

`center` is the point the view looks at, as `[longitude, latitude]` in degrees (WGS84). The run puts it in the CRS of the map's workspace with autk-db's own transform, as autk-db puts a source's coordinates there, so it names the same place in World Mercator, autk-db's default, and in any CRS a `workspaces` entry sets. The eye then turns around it as `zoom`, `pitch` and `bearing` say; with `center` alone, it looks straight down on it, as high as the view that fits the layers. A run refuses a `center` that is not two numbers in range, and one autk-db's transform gives no point for.

```ts
map: {
  camera: { center: [-74.0110, 40.7069], zoom: 15, pitch: 50, bearing: 30 },  // the New York Stock Exchange
  layerRefs: [{ dataRef: 'fidi_surface' }, { dataRef: 'fidi_buildings' }],
}
```

### `camera.route`

On a flat map in a CRS supported by autk-core, specify the entire camera with
`camera: { route: { path: [[-74.017, 40.705], [-74.015, 40.71]], driveSeconds: 10 } }`.
Use two or more distinct WGS84 longitude/latitude points. Optional `bbox` gives the overview bounds
as west, south, east, north in degrees. Otherwise the map fits its usual bounds.
The defaults are `driveSeconds: 42`, `turnSeconds: 8`, `riseSeconds: 20`, `eyeHeight: 12` and
`lookAhead: 45`. Distances use workspace units. The camera follows the path at a fixed height above
the zero plane and looks three units higher, then turns toward the overview center and rises.
User input stops playback. Call `grammar.tours[0]?.replay?.()` to restart the first map's route.
The returned tour has its own `done` promise and `stop()`. Destroying the grammar invalidates replay.

### `camera.standAt`

`standAt` opens the map at a row of a table, as a person there would see it: the row's point is the eye, at its own height, and its columns give the way it looks. The mouse moves on from there. It is the whole camera, so a run refuses another camera field beside it, and a map with a `terrain`.

| Field | Effect |
|---|---|
| `dataRef` | The table of places: points whose third coordinate is the height of the eye above z = 0. |
| `picked` | The row to stand at, by its value in the column `key`: one value, or a list, as a selection gives one, whose first value counts. Without it, or with an empty list, the table's first row. |
| `key` | The column that names the rows. `picked` needs it. |
| `direction` | The way the row looks, by its columns: `{ bearing, pitch }`, where `bearing` is in degrees clockwise from north and `pitch` in degrees above the horizon, level without it, or `{ vector }`, a list `[x, y, z]` along east, north and up, such as a window's `normal`. North is the y axis of the map's workspace. A map camera's own `pitch` is measured from straight down instead. |
| `fov` | The angle the map's height spans, in degrees, 45 by default. With the `fov` of a render pass's `camera`, the square in the middle of the map is the frame the pass renders from the same place. |

A run refuses a value of `picked` no row has, a row without a point or without a height, and one whose columns hold no direction.

**Which rows it finds.** In a table of a GeoJSON source, every row, wherever it lies. In a table of any other source, only the rows autk-db kept, since autk-db cuts most tables to the workspace's first one (see [Extent and crop layer](#extent-and-crop-layer)). The row's point goes to the map's CRS with autk-db's transform.

**Proportions.** Heights are in meters in every workspace, so the ground has to be in meters too, and a run refuses a workspace in degrees or in feet, such as `EPSG:2263`. World Mercator, autk-db's default, is in meters, but it widens the ground away from the equator, 1.32 times at New York, so a street seen from its middle looks that much too wide. Set the place's UTM zone in `workspaces`, as below.

```ts
const west = [[583240, 4507090], [583280, 4507090], [583280, 4507590], [583240, 4507590], [583240, 4507090]];
const east = west.map(([x, y]) => [x + 140, y]);
const row = (type, coordinates, properties) => ({ type: 'Feature', properties, geometry: { type, coordinates } });
const table = (outputTableName, layerType, features) =>
  ({ type: 'geojson', outputTableName, layerType, coordinateFormat: 'EPSG:32618', geojsonObject: { type: 'FeatureCollection', features } });

await grammar.run({
  workspaces: [{ coordinateFormat: 'EPSG:32618', precisionGrid: 0.01 }],
  data: [
    table('street', 'buildings', [row('Polygon', [west], { height: 60 }), row('Polygon', [east], { height: 25 })]),
    table('views', 'points', [
      row('Point', [583330, 4507200, 1.6], { view: 'up the street', bearing: 0, pitch: 10 }),
      row('Point', [583330, 4506960, 110], { view: 'from above', bearing: 5, pitch: -20 }),
    ]),
  ],
  map: {
    camera: { standAt: { dataRef: 'views', key: 'view', picked: ['from above'], direction: { bearing: 'bearing', pitch: 'pitch' }, fov: 60 } },
    layerRefs: [{ dataRef: 'street' }],
  },
});
```

### `camera.motion`

`motion` is a camera tour: steps the view takes one after another, through autk-core's `CameraMotion`, once the map is drawn, from the view the rest of `camera` sets. Each step is `{ type, amount, seconds, pan? }`, and its `amount` is in the unit of the camera field of the same name:

| `type` | `amount` |
|---|---|
| `zoom` | Zoom levels: each halves the eye's distance from the point the view looks at, and a negative one doubles it. |
| `pitch` | Degrees of tilt, away from straight down when positive. `pan` moves the point the view turns around by that many workspace units during the step, toward the top of the view when positive. |
| `bearing` | Degrees of heading, clockwise when positive: the view turns around the point it looks at. |
| `roll` | Degrees the view turns around its line of sight: the direction at the top of the view turns clockwise when positive. Looking straight down, a roll turns the heading, as `bearing` does; on a tilted view it banks the horizon. |

Each step takes its `seconds`, more than 0, easing in and out, and sets the camera at every animation frame, so the map draws each one. The tour stops when the user drags, scrolls or presses a key on the map, so the map's own pan, tilt and zoom take over from where the tour had the view. `run()` does not wait for the tour: `grammar.tours` holds the tour of each map, in the order of `grammar.maps`, and a tour's `done` settles once its last step ends, or once it is stopped. `destroy()`, and so the next run, stops the tours of its maps. A stopped tour asks for no more frames and lets go of its map at once, however long its steps had left.

A run refuses a tour before it draws the map when a step has another `type`, no `amount`, no time, or a `pan` on a step other than `pitch`. The camera's `pitch` and the tour's `pitch` steps add up, in order, to a tilt that stays at least 0 and less than 90 degrees, as `camera.pitch` does: at 90 the line of sight would meet the ground nowhere. A `pitch` step turns the view around its side, so after a `roll` of a tilted view it would also turn the heading: a run refuses a `pitch` step of a banked view until rolls undo the bank.

```ts
map: {
  camera: {
    center: [-74.0110, 40.7069], zoom: 14,
    motion: [
      { type: 'zoom', amount: 1.5, seconds: 2 },
      { type: 'pitch', amount: 55, seconds: 2.5, pan: 150 },
      { type: 'bearing', amount: 90, seconds: 4 },
    ],
  },
  layerRefs: [{ dataRef: 'fidi_surface' }, { dataRef: 'fidi_buildings' }],
}
```

```ts
await grammar.run(spec);
await grammar.tours[0]?.done;  // the tour has ended: the view is where its steps add up to
```

### `terrain`

For streaming elevation, use `terrain: { tileSource: 'awsTerrarium' }` in a supported projected CRS in meters.
A map without data layers can set its origin with a camera center and zoom. On a canvas with no CSS height, such as
one in a container hidden with `display: none`, the run sets that origin and the map keeps its view, looking at the
center: call `applyCamera` again once the canvas shows. Omit `terrain` for imagery alone.
The run sets the `camera` before the tiles load, from the ground loaded so far: z = 0 where no tile has loaded. As the
tiles under the point the camera looks at load, the camera rises or sinks with their ground, keeping its distance from
it. A tour playing then starts again from its first step, from its start view raised as much, and its `done` settles
once that play ends. The camera stops following the ground once the tiles have loaded, or when the user drags, scrolls
or presses a key on the map.

```ts
map: { layerRefs: [], camera: { center: [-43.1, -22.9], zoom: 13 },
       basemap: { source: 'esriWorldImagery' }, terrain: { tileSource: 'awsTerrarium' } }
```

Keep `dataRef` and `band` for the raster form described below.

A map's `terrain` raises its ground to the heights a raster band gives, through autk-map's terrain mode: the ground the raster covers rises to its heights, the map's flat layers are draped over it, and its buildings stand on it. The view fits the raster, and the map's `camera` moves from there.

| Field | Effect |
|---|---|
| `dataRef` | The raster table of heights, in the workspace's units: a `geotiff` source of an elevation model in meters, for example. It is a table of the map's workspace. The ground takes the band's heights as they are, and a cell without a value lies at height 0: autk-map's validation, which would fill such a cell from its nearest neighbor and rewrite the heights it takes for outliers, is off. |
| `band` | The band of heights, by its id (`band_1`, ...) or its label, as a raster layer's `getFnv` names one. Defaults to the first band. |

A run refuses a `dataRef` that names no raster table of the map's workspace, and a `band` that names none of the bands of a raster of several. Before it makes the map, it also refuses a terrain in a workspace whose CRS autk-map knows but is not projected in meters, such as `EPSG:4326`'s degrees: autk-map raises a terrain only in a projected CRS, and turns the band's heights from meters into the CRS's unit, where the camera reads them as the band gives them. In a workspace whose CRS autk-map does not know, such as `EPSG:2263` (see [`workspaces`](#workspaces-1)), the map is made in `EPSG:3395`, and the ground takes the band's heights as they are, in the workspace's units: feet in `EPSG:2263`. A run refuses such a CRS too, before it makes the map, when it is not projected, such as `EPSG:4258`'s degrees, where the heights would rise as degrees: it measures the workspace's unit at the middle of the raster with autk-db's transform, and refuses a unit that spans more than 1000 m on the ground, an angle.

On a map with a terrain, the `camera` looks at the ground: the point it looks at lies at the terrain's height there, and `zoom` sets the eye's distance from that point, so the eye stays above ground high above z = 0. Without `zoom`, the eye keeps the distance of the view that fits the terrain. Each step of a camera tour turns the view around the ground its line of sight meets as the step starts; when it meets none, as with the eye under the ground, around the point the camera looks at. `applyCamera` and `playCameraMotion` measure from the raster terrain of a map the grammar drew, and from the terrain tiles of any map; on a map whose raster terrain a host raised itself, they measure from z = 0.

```ts
data: [
  { type: 'geojson', outputTableName: 'neighborhoods', geojsonFileUrl: '/data/mnt_neighs.geojson' },
  { type: 'geotiff', outputTableName: 'elevation', geotiffFileUrl: '/data/mnt_dem.tif', coordinateFormat: 'EPSG:3857' },
],
map: { terrain: { dataRef: 'elevation' }, camera: { zoom: 13.5, pitch: 60, bearing: 30 }, layerRefs: [{ dataRef: 'neighborhoods' }] },
```

### `lens`

A map's `lens` is a rectangle on the ground that people drag over the map, by its inside to move it, and by a side or a corner to resize it. The layers with `isLens: true` are drawn inside it alone, over the layers below them, so a second variable is read in its place without a second map. A drag draws the map again and runs nothing. Escape puts the lens back during a drag. The lens stays on its ground as the view zooms, turns and tilts, and lies on a `terrain`.

```ts
map: [
  { id: 'before', lens: { dataRef: 'study_area' }, layerRefs: [{ dataRef: 'rain_before' }, { dataRef: 'humidity_before', isLens: true }] },
  { id: 'after', lens: 'before', layerRefs: [{ dataRef: 'rain_after' }, { dataRef: 'humidity_after', isLens: true }] },
]
```

| `lens` | Effect |
|---|---|
| `{ dataRef }` | It starts at the extent of a table, such as a region a person drew or a raster, of the workspace the map reads its layers from. No layer needs to draw the table. A GeoJSON source's table counts whole, also where autk-db cut it to the first one it loaded. Give that source after those of the layers, which autk-db would cut to it. With a table without a shape, the map has no lens, and the console says so. |
| `{ bbox }` | It starts at a box, `[west, south, east, north]` in degrees (WGS84). The lens is upright in the CRS of the map's workspace, so where parallels slant, as in a UTM zone, it is the rectangle around the box. |
| `isSkip: true` beside either | The lens is left out, and with it the layers in it. The legend then shows the last layer colored by value outside it. |
| the `id` of another map | The lens of that map: both show it at one place, and a drag on either moves it on both. Any number of maps can name one map, which gives the lens its place. They read one workspace. |

Any layer that lies flat can be in the lens, a raster, areas, lines, points or marks, and it is picked there alone. A run refuses `isLens` on a layer of buildings, windows or upright marks, which stand up, and on a map without a `lens`. Where a raster has no value, the layers below it show through: a plain area under it, in the lens too, tells the two apart.

An app finds the lens on the map: `grammar.maps[0].lens` is where it is now, `[minX, minY, maxX, maxY]` in the CRS of the map's workspace, or `null`. `setLens` moves it, on every map that shares it, and autk-map's `MapEvent.LENS` tells of each move.

This needs an autk-map that has a lens. autk-map 5.0.0 has none: with it, a run refuses `lens` before it makes the map.

### `map.params`

Pass the id of a container in the grammar's `controls` target to mount native controls for a map.
For multiple maps, pass an array of container ids in map order. A single container can also host all maps.

```ts
const grammar = new AutkGrammar({ map: 'canvas', controls: 'toolbar' });
await grammar.run({
    data,
    map: {
        layerRefs: [{ dataRef: 'districts', title: 'Districts', stroke: '#193675' }],
        params: [
            { name: 'Style', target: 'style', value: 'google' },
            { name: 'District opacity', target: 'opacity', layer: 'Districts', value: 0.3 },
            { name: 'Show borders', target: 'showBorders', layer: 'Districts', value: true },
        ],
    },
});
```

Each name labels one control and must be unique on that map. Each target can have one control per layer.
Layer ids use the title when present and otherwise the data reference. Style applies to the whole map
and accepts `google`, `apple`, `osm`, `light` and `dark`. Opacity ranges from zero to one.
The initial values override static settings even without a controls target. Subsequent edits update the
live map locally. The next run or `destroy()` removes controls and their listeners.

### `style`

A map's `style` names one of autk-map's styles, such as `apple`, its default, or `light`, and a name autk-map does not know draws in `apple`. It can also give the colors of a style of the spec's own, each `#rrggbb`: autk-map takes a style only whole, so a run refuses one that lacks any of the nine.

| Color | Effect |
|---|---|
| `background` | The map's background, where no layer is drawn. |
| `surface`, `parks`, `water`, `roads`, `buildings`, `points`, `polylines`, `polygons` | The layers of each of those types. |

A layer with a `color` is drawn in it instead, and a layer colored by value in its scheme.

```ts
map: {
  style: {
    background: '#0b1a2a', surface: '#13263a', parks: '#1f4d3a', water: '#08121d', roads: '#3a5068',
    buildings: '#5b7083', points: '#f2c14e', polylines: '#7f97ad', polygons: '#2a3d52',
  },
  layerRefs: [{ dataRef: 'downtown_surface' }, { dataRef: 'downtown_roads' }, { dataRef: 'downtown_buildings' }],
}
```

### `highlightColor` and `invalidValueColor`

| Key | Effect |
|---|---|
| `highlightColor` | The color of the features the map draws as picked: by the user, by a layer's `pickedComps`, by a link, or by a call such as `highlightOnMap`, `#rrggbb`. The selected tiles of a basemap are marked in it too. autk-map's is `#5dade2`. |
| `invalidValueColor` | The color of the features of a layer colored by value whose value autk-map cannot color, `#rrggbb`: on a layer of numbers, a feature without the value or with one that does not read as a finite number (`null` and an empty string read as 0); on a layer of categories, a feature without the value or with a category outside its `colorMapDomain`. A number outside the scale takes the color of the scale's nearer end. autk-map's is `#ffffff`. |

autk-map keeps both for each map, unlike autk-plot's mark and highlight colors, which are the page's: each map of a spec draws in its own.

```ts
map: { highlightColor: '#ff7f0e', invalidValueColor: '#bfbfbf', layerRefs: [{ dataRef: 'parcels', getFnv: 'value', isPick: true }] }
```

### `showUi`

autk-map puts a menu of the map's layers at the map's top left and a legend at its bottom right. A map with `showUi: false` has neither; its "made with autark" credit stays. Without it, or with `true`, the map shows both.

```ts
map: { showUi: false, layerRefs: [{ dataRef: 'parcels', getFnv: 'area' }] }
```

Set `menu`, `legend` and `selection` independently. The menu and legend default to visible.
The named selection editor defaults to hidden. Each option takes a boolean.

```ts
map: { showUi: { legend: false }, layerRefs: [{ dataRef: 'parcels', getFnv: 'area' }] }
```

### Fitting a flat map

Use `camera: { fitBounds: true }` to frame the first layer using `AutkMap.fitBounds()`.
Pitch and bearing apply after fitting. This requires a flat map with layer bounds and
excludes an explicit center, zoom or route.

### Building analysis

Set `isPick: true` on a buildings layer. The map's `buildingAnalysis` names layers by their
display IDs (`title`, falling back to `dataRef`).

For interactive height summaries use `buildingAnalysis: { type: 'summary', buildings: 'city' }`.
Hover for the name and height. Double-click to toggle buildings. The controls host shows
a clear button and the count, share with data, tallest tagged height and mean display height.
The summary takes the largest height across the building and its parts. It uses three metres
per floor when only levels are available and a display height of 20 m for missing data.
`getBuildingAnalysis()` returns `count`, `measured`, `tallest` and `average`, with null heights
when their respective groups are empty.

For visibility and window scores, double-clicking a building runs a WebGPU pass.
A new selection supersedes pending work. Clearing the selection restores the original buildings.

```ts
buildingAnalysis: { type: 'viewScore', buildings: 'city', parks: 'parks', water: 'water' }
```

This mode scores windows on ten floors using 20% water, 35% parks and 45% sky. The selected
building is excluded from the scene. Its colored mesh uses the ID `selected_building_windows`.
For object visibility, use `buildingAnalysis: { type: 'visibility', buildings: 'city' }`.
It averages sample ratios over vertical viewpoints with 36 directions each.

The optional controls host shows the current summary. `grammar.getBuildingAnalysis(mapIndex)`, for
map 0 by default, returns what each variant has measured:

- `summary`: `{ type: 'summary', count, measured, tallest, average }` from the start, with a count
  of 0 and null heights while nothing is picked, then those of the picked buildings as the selection
  changes.
- `visibility` and `viewScore`: `undefined` while nothing is picked, while a pass runs and once the
  selection clears; once a pass completes, `{ type: 'visibility', picked, scores }`, one score for
  each building of the layer, or `{ type: 'viewScore', picked, windows }`, each window's `parks`,
  `water`, `sky` and `score`; `{ type: 'error', message }` when the pass fails.

A map without `buildingAnalysis` returns `undefined`.

### Named regions and flows

`regions` supplies named closed longitude/latitude rings with hex colors. Each entry in `flows` names
its `from` and `to` regions and anchors its arrow at `a` and `b`. Use unique names across both lists.
Enable `showUi: { selection: true }` to move, add or delete regions and arrows.

`flowData: { dataRef: 'trips', origin: ['x', 'y'], destination: ['u', 'v'], limit: 2500 }`
reads endpoint columns once from the map workspace. Use numeric WGS84 degrees. Edits filter this
snapshot in memory. A directed flow requires both endpoints in the specified order. Without arrows,
either endpoint in any region matches. Boundaries count. With no regions or flows the overlays disappear.
The adapter reserves `flow-origins` and `flow-destinations` for the first 2,500 matching pairs by default.
`grammar.getFlowRows(mapIndex)` returns all matching row positions in snapshot order, an empty array
for zero matches and `undefined` when no filter is active. Run the spec again after replacing source data.

Add `tripSummary` to `flowData` and supply a `controls` target for that map to display the linked
pickup-hour and duration charts. The three fields name numeric columns in the same table.

```ts
tripSummary: { hour: 'hour', durationSeconds: 'duration_sec', fareUsd: 'fare_usd' }
```

Use integer local hours from 0 to 23, nonnegative durations in seconds and fares in US dollars.
Bars show totals for the whole table with the spatial matches highlighted. Brush pickup hours
to filter the map points, duration highlights and averages. A region edit clears the brush.
With no spatial filter, brushing affects the duration chart and averages alone.
`getFlowRows()` continues to report spatial membership independently of the brush.

### `basemap`

A map's `basemap` draws web map tiles under its layers, fetched as the camera moves. The adapter loads them with autk-map's `loadTiles` once the layers (and a `terrain`, which drapes the tiles) are loaded, since autk-map places the tiles from the map's origin, which comes from the first layer, a raster terrain or a camera with both center and zoom. autk-map draws the tiles in the CRS of the map's workspace, as it draws the layers: each tile, a square of the Web Mercator grid, is projected into it, so the tiles line up with the layers in World Mercator, Web Mercator or a UTM zone alike. The map's CRS is the workspace's only when autk-core knows it (`isSupportedCrs`): proj4's own codes, such as `EPSG:4326`, `EPSG:3857` and the UTM zones, and `EPSG:3395`. A run refuses a basemap on a map whose workspace is in another CRS, such as `EPSG:2263`.

| Option | Effect |
|---|---|
| `source` | Where the tiles come from: a preset of autk-map's `TILE_SOURCES` (`esriWorldImagery`, `openStreetMap`, and `osmLight` and `osmDark`, the OpenStreetMap tiles muted light or dark), or a source of your own, `{ urlTemplate, attribution }` with optionally `minZoom`, `maxZoom`, `tileSize` and `subdomains`. A `urlTemplate` names each tile by `{z}`, `{x}` and `{y}`, or by its edges (see [below](#two-ways-to-name-a-tile)). A name that is not a preset is refused, and so is a source autk-map does not load, such as a `urlTemplate` that names its tiles neither way: the run's error says why. |
| `title` | The basemap's name in the map's layer list, where it can be hidden and shown, and in its `map:picking` events. `Basemap` by default. A title that is another layer's id in that map is refused. |
| `opacity` | From 0 to 1, 1 by default. |
| `isPick` | Lets people select the tiles (see [Selecting tiles](#selecting-tiles)). `false` by default. |
| `pickZoom` | The zoom of the tiles people select, a whole number from 0 to 26. By default the source's `maxZoom`, which is 19 for a preset, or 26 for a source that goes past it. |
| `pickedComps` | The tiles selected as the map is drawn, by their numbers. It needs `isPick: true`. |

Each provider sets its own terms of use, and the attribution stays visible on the map.

```ts
map: { layerRefs: [{ dataRef: 'buildings' }], basemap: { source: 'osmLight', opacity: 0.8 } }
```

### Two ways to name a tile

The `urlTemplate` of a source of your own takes placeholders for the tile it asks for:

| Placeholders | The tile's | For |
|---|---|---|
| `{z}`, `{x}` and `{y}` | zoom, column and row, with `{reverseY}` for a source that counts rows from the south | a server of ready-made tiles |
| `{bbox-epsg-3857}` | west, south, east and north edges in EPSG:3857 meters, separated by commas | a server that is asked for a box, such as a WMS server or an ArcGIS image service |

A template can hold both, and `{s}` for a subdomain with either. Ask a server for a box in EPSG:3857, and for an image of `tileSize` by `tileSize` pixels, 256 by default:

```ts
basemap: {
  source: {
    urlTemplate: 'https://imagery.example.org/arcgis/rest/services/Photo2025/ImageServer/exportImage'
      + '?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=256,256&format=jpgpng&f=image',
    attribution: 'Example County',
    maxZoom: 20,
  },
}
```

Such a server has no list of zooms, so `minZoom` and `maxZoom` say what the map asks for. The edges need an autk-map that knows them: with autk-map 5.0.0, a run refuses `{bbox-epsg-3857}` as an unknown placeholder.

### Selecting tiles

With `isPick: true`, people select the tiles of a map's `basemap` as they pick the features of a layer. A double-click takes the tile the map draws under the pointer, whatever its zoom, and selects every tile of `pickZoom` inside it, or drops them when they are all selected. So it takes many tiles at once from far out, and one at a time once the map is zoomed in to `pickZoom`. The map marks the selected tiles in its `highlightColor`.

This needs an autk-map whose tiles can be selected. Those of autk-map 5.0.0 cannot: with it, a run refuses `isPick` on a basemap unless a layer of the map picks instead, and draws every other basemap as before.

Each tile has a number: `y * 2 ** pickZoom + x`, where `x` is its column, counted from 0 at 180 degrees west, and `y` its row, counted from 0 in the north, as the `{x}` and `{y}` of a `urlTemplate` count them at zoom `pickZoom`. `map:picking` events give the numbers of all the selected tiles, with the basemap's `title` as the `layerId`. Plain arithmetic turns a number back into its tile:

```ts
const pickZoom = 19;
await grammar.run({
  map: {
    id: 'photo',
    camera: { center: [-87.649, 41.872], zoom: 16 },
    basemap: { source: 'esriWorldImagery', isPick: true, pickZoom },
    layerRefs: [],
  },
});
grammar.interactions.on('map:picking', ({ mapId, layerId, selection }) => {
  if (mapId !== 'photo' || layerId !== 'Basemap') return;
  const columns = 2 ** pickZoom;
  const tiles = selection.map((n) => ({ z: pickZoom, x: n % columns, y: Math.floor(n / columns) }));
});
```

A number can pass 32 bits, which JavaScript's bitwise operators cut it to, so use `%` and `Math.floor` as above. A selection holds at most 1,048,576 tiles, as many as lie in a tile ten zooms coarser than `pickZoom`: a double-click that would pass that changes nothing, and autk-map says so in the console. That is too many to spread into a call's arguments, as `Math.max(...selection)` would.

`pickedComps` and `highlightOnMap` take the same numbers. The map's menu turns Click on and off for a basemap as for a layer, whether or not the spec sets `isPick`, so an app checks the `layerId` of each event. When the menu clears a selection, by turning Click off or giving it to another layer, a `map:picking` event arrives with an empty `selection`.

autk-map lets one layer of a map pick, and the basemap counts as the first of them: a layer that sets `isPick`, or that a link or a plot's `mapRef` makes pick, takes the picks from it.

A run refuses `isPick` on a map with `terrain`, where autk-map selects no tiles, and a `pickZoom` that is not a whole number from 0 to 26. It refuses the basemap's `pickedComps` without `isPick: true`, when a layer of the map picks instead, when an entry is not the number of a tile of `pickZoom`, and past 1,048,576 entries.

## Layer styling

Besides `dataRef`, a layer of `map.layerRefs` takes these styling options:

| Option | Effect |
|---|---|
| `title` | The layer's id in its map, which its legend shows as its title. Without a title, the id is the `dataRef`. Two layers of one map cannot have the same id. |
| `color` | The layer's color, `#rrggbb`. The layer is drawn in it rather than by its `getFnv` value, unless `isColorMap` is `true`. |
| `stroke` | A polygon layer's outline: its color, `#rrggbb`, or `false` for none. |
| `width` | The width of a polylines or roads layer's lines, in the map's planar units (autk-map's `polylinesWidth`). |
| `mark` | Marks along the lines of the table, or at its points, in place of them: bars, bristles, dashes, waves, grids or charts on pieces of street, and circles or rings at their corners (see [Marks along streets](#marks-along-streets)). |
| `pointSizeUnits` | Use `planar` with `pointSize` for a radius in workspace units, as in autk-map. The default is `meters`. |
| `pointSize` | The radius of each point of a points layer, in meters on the ground. The adapter converts it to the workspace's planar units at the middle of the layer, where World Mercator stretches a meter by about 1.34 at Chicago, and passes it as autk-map's `pointSize`. Without it, autk-map draws each point with a radius of 64 planar units, about 48 m at Chicago. Other layers ignore it. |
| `colorMapInterpolator` | The color scheme. A raster layer's cells and its legend's labels follow it: with a categorical scheme and a `colorMapDomain`, a cell whose value an entry of the domain names, as `'3'` names 3, takes that entry's color, the first entry the scheme's first color and so on, and the other cells are not drawn. On a vector layer, a categorical scheme colors the categories in `colorMapDomain`'s order, the first entry in the scheme's first color and so on, and draws a feature without the value in `invalidValueColor`. The features a `catchAllCategory` gathers, a feature without the value among them, take the color of its entry in `colorMapDomain`, or, when `colorMapDomain` does not name it, the color after the last entry's, or the scheme's last color when the scheme has no more, which then also marks the last entry. Codes written with leading zeros, such as `'02139'`, match as written, unless the layer has no `catchAllCategory` and its first value is a number: autk-map then reads every value as a number, and such a code matches no entry. A scheme that is not categorical reads a layer whose first value reads as a number as numbers: such a code matches no entry, and a feature without the value reads as 0. Without a scheme or `colorMapCategoryColors`, a vector layer with a `getFnv` and a `colorMapDomain`, and a raster layer with a `colorMapDomain`, take `schemeObservable10`, the default scheme of a plot's categories, and are drawn as above. Other layers without either take `interpolateReds`. |
| `rgbBands` | Three raster band IDs or labels in red, green, blue order, for example `["band_1", "band_2", "band_3"]`. Omit `getFnv`. For an image of class colors, use nearest resampling and pair each class name in `colorMapDomain` with its original color in `colorMapCategoryColors`: the layer then draws each class in its color, and its legend lists the classes. Without them the layer is a true color image, which has no color scale, so a run refuses `legend` and `isColorMap: true` on it. |
| `colorMapCategoryColors` | The layer's own colors for its categories, `#rrggbb`, one per entry of `colorMapDomain` and in its order: the first color marks the first entry. They take the place of a scheme, in the map and in its legend. Without a `catchAllCategory`, a feature whose category `colorMapDomain` does not name is drawn in `invalidValueColor`. With one, it takes the color of the `catchAllCategory`'s entry in `colorMapDomain`, or, when `colorMapDomain` does not name it, the last color, which also marks the last entry. A run refuses colors that are not `#rrggbb`, that do not pair one to one with `colorMapDomain`, or that come with a `colorMapInterpolator`. On a raster, use these with `rgbBands` to decode categorical RGB values. |
| `colorMapRange` | The ends of the color scale, `[low, high]` with low less than high. The layer is colored over this range instead of its own lowest and highest values, so layers that set the same range, in one map or in maps side by side, color the same value alike. Raster and vector layers. A categorical scheme ignores it, and a layer cannot set both `colorMapRange` and `colorMapDomain`. On a raster layer, a `transferFunction` still sets opacity from the layer's own values. |
| `colorMapCenter` | On a raster layer, the value at the middle of the color scale. With `colorMapRange`, the scale runs from the range's low through the center to its high (a sequential scheme keeps only the ends). Without it, the scale runs from the center less the farthest value's distance to it, to the center plus that distance. A categorical scheme ignores it, and a run refuses it with `colorMapDomain`, whose categories have no middle. |
| `colorMapReverse` | On a raster layer, runs the color scale from the highest value to the lowest, or from `colorMapRange`'s high to its low. A categorical scheme ignores it, and a run refuses it with `colorMapDomain`: the domain's order is the order of the colors, so reverse the domain instead. |
| `transferFunction` | On a raster layer, how opaque its cells are by value: autk-map's transfer function (`mode`, `opacityMin`, `opacityMax`, `gamma`, `zeroCenter`). `{ opacityMin: 1, opacityMax: 1 }` draws every cell with a value fully opaque. A raster drawn by codes, with a categorical scheme or with a `colorMapDomain` and no scheme, ignores it: each cell it draws is opaque. |

On a raster layer, `getFnv` names the band to draw: by its id, such as a GeoTIFF's `band_24`, or by its label, such as `count.noise` for a heatmap's `count_noise`. Without it, the layer draws the first band. A run refuses a `getFnv` that names none of the bands of a raster of several, and a raster of one band draws that band.

After a run, `grammar.mapLayer(dataRef)` finds the layer a map draws for a table: the `AutkMap`, the layer's id in it, and the collection the run handed autk-map for it, the last map's when several maps draw the table. `grammar.mapLayers(dataRef)` lists every layer that draws it, in every map. `highlightOnMap`, `clearHighlightOnMap` and a plot's `mapRef` also name layers by their `dataRef` (see [Interactions](#interactions)).

```ts
await grammar.run({
  data: [/* tables named routes and parcels, a points table named fixes, and a heatmap raster named change */],
  map: {
    layerRefs: [
      { dataRef: 'parcels', color: '#4e79a7', stroke: false },
      { dataRef: 'routes', title: 'Fastest route', color: '#e15759', width: 30 },
      { dataRef: 'fixes', title: 'GPS fixes', color: '#f28e2b', pointSize: 2 }, // discs 4 m across
      { dataRef: 'change', title: 'Change', colorMapInterpolator: ColorMapInterpolator.DIV_RED_BLUE, colorMapCenter: 0, colorMapReverse: true },
    ],
  },
});
const { map, layerId } = grammar.mapLayer('routes')!; // layerId is 'Fastest route'
map.updateRenderInfo(layerId, { opacity: 0.5 });
```

### `buildingsZeroHeight`

autk-map leaves out a building part that has no height: none of `height`, `building:height`, `levels` and `building:levels`. A buildings layer with `buildingsZeroHeight: true` draws each such part with a random height of 3 to 7 floors of 3.4 m, from 10.2 to 23.8 m, so a city whose map data gives few heights is not left half empty. The heights are drawn again at each run. A part with one of those keys whose height is not above its minimum, such as `height: 0`, is still left out. Other layers ignore it.

```ts
map: { layerRefs: [{ dataRef: 'downtown_buildings', buildingsZeroHeight: true }] }
```

### `legend`

A map's legend shows the color scale of one layer: the last layer whose colors autk-map set, about the last layer colored by value. A layer with `legend: true` is the one it shows, and on a raster layer, whose legend autk-map hides without a scale of its own, it shows it. Picking stays as the layers' `isPick` sets it: autk-map's own legend choice, `changeActiveLayer`, would also make the layer the only one of the map that picks.

A run refuses `legend` on two layers of a map, on a layer drawn in one color or as a true color image (`rgbBands` without categories), and on a map whose `showUi` hides the legend: `false`, or an object whose `legend` is `false`.

```ts
map: { layerRefs: [{ dataRef: 'income', getFnv: 'median', legend: true }, { dataRef: 'schools', getFnv: 'enrollment', isPick: true }] }
```

### `skippedComps`

A layer's `skippedComps` lists the features it hides, by their positions among those it draws, as `map:picking` events and `highlightOnMap` give them: a filter the map applies as it is drawn. It hides features of every layer of polygons, lines, points or buildings. A run refuses it on a raster layer, and a position that is not a whole number from 0 or is past the last feature the layer draws.

autk-map picks no feature a layer hides, but each pick reports every feature the layer holds picked, one picked before the layer hid it among them. The grammar leaves the features the layer hides when the pick is made out of the picks its `map:picking` events report, and out of the selections it hands the plots linked to the layer, so a feature a host shows or hides after the run, with `setSkipped`, is picked or left out as the map shows it. A host that listens to the map's own events (`map.events`) still hears them.

```ts
map: { layerRefs: [{ dataRef: 'parcels', skippedComps: [2, 5] }] }
```

### `widthScale`

Set `widthScale: 2.5` on a roads layer to multiply each default road width by 2.5.
Use a positive factor and omit both `width` and `widthBy`.

### `widthBy`

A roads layer draws each line as wide as autk-map draws its kind of road, and `width` gives every line one width. A roads layer's `widthBy` is the dot path to each line's own width, relative to `feature.properties`, in the map's planar units: autk-map's widths by feature. A line without a positive number there keeps the width of its kind of road.

autk-map draws every line of a polylines layer at one width, which wins over widths by feature, so a run refuses `widthBy` on a polylines layer: draw the table as roads, with `layerType: 'roads'`. A run also refuses `widthBy` with `width`, and a path that gives no line of the layer a width.

```ts
map: { layerRefs: [{ dataRef: 'segments', layerType: 'roads', widthBy: 'compute.width', getFnv: 'traffic' }] }
```

### `layerType`

A layer draws its table as the table's own type, which its source or compute pass gave it. A layer's `layerType` draws the table as another type of its kind of geometry, in that type's color of the map's style and the way autk-map draws that type:

| Table | `layerType` |
|---|---|
| Polygons, and the surface, parks, water and buildings tables | `polygons`, `surface`, `parks`, `water`, or `buildings`, each feature raised by its `height`, `building:height`, `levels` or `building:levels` |
| Lines, and the roads tables | `polylines`, or `roads`, each line as wide as its kind of road |
| Points | `points`, or `windows` for the points of a windows pass (see [Windows as a layer](#windows-as-a-layer)) |
| A raster | `raster` |

A run refuses a type of another kind of geometry, for which autk-map would draw nothing. A layer autk-map draws nothing of, such as `buildings` none of which has `height`, `building:height`, `levels` or `building:levels`, is left out of the map, with a warning that says why, and the map draws its other layers. So is a table with no feature to draw, without a warning. `mapLayer` and links do not find a layer left out, and a run refuses its `legend` and `pickedComps`. autk-map draws surface, parks, water and roads layers below every other layer, in that order, whatever the order of `layerRefs`, but for a layer with a [`mark`](#marks-along-streets), which lies above them all.

```ts
map: {
  layerRefs: [
    { dataRef: 'green_space', layerType: 'parks' },          // a polygons table, in the style's parks color
    { dataRef: 'downtown_buildings', layerType: 'polygons' }, // the footprints, flat
  ],
}
```

### Windows as a layer

A layer with `layerType: 'windows'` draws the table of a [`windows` pass](#windows-passes) with each window upright on its wall, at its size, rather than as a point. It is colored as any layer is, by a column the pass or a later step gave the windows. A window without a value is drawn in the map's `invalidValueColor`, a `null` too.

- **The roofs.** A roof covers the walls whose windows fill them from corner to corner. It has no value, so on a layer colored by value it takes the `invalidValueColor`. A table that holds only some of a building's windows draws no roof for it.
- **`replaces`** names a column that the windows and the map's buildings layers share, such as `building_id`, which the pass carries with `columns`. Those layers hide each building the windows stand for, whatever else is hidden and shown beside them, and show it again while the layer of windows is hidden. The values are compared as text, and when no building has the value of a window, the console says so.
- **A pick takes one window,** and a `map:picking` event gives its position in the table. A pick of a roof takes none, and clears the picks as one beside the building does.
- **Every row is drawn.** The layer reads the rows a GeoJSON source gave, as a plot does, and not autk-db's copy, which autk-db cuts to the first table of the workspace: a point stays there only where it touches one of that table's polygons, and many windows lie a hair outside their own wall once autk-db has moved them. Load a table of windows after the other tables, since one that comes first cuts them to its own box.
- **The size follows the map.** The points are put in the map's CRS with autk-db's transform, and each building's windows are turned and stretched as their points are, so they stand on the walls the map draws. Heights stay in meters.

A run refuses a row that is no window, one without a point, `center`, `normal`, `width` or `height`, saying how many there are. It refuses `replaces` on another layer, when the windows have no such column, and when no buildings layer the map draws has it.

```ts
await grammar.run({
  data: [{
    type: 'geojson',
    outputTableName: 'houses',
    layerType: 'buildings',
    geojsonObject: { type: 'FeatureCollection', features: [{
      type: 'Feature',
      properties: { building_id: 'h1', height: 10 },
      geometry: { type: 'Polygon', coordinates: [[[-74.0110, 40.7069], [-74.0106, 40.7069], [-74.0106, 40.7071], [-74.0110, 40.7071], [-74.0110, 40.7069]]] },
    }] },
  }],
  compute: [{ type: 'windows', dataRef: 'houses', rowHeight: 3.5, columns: ['building_id'], indexColumnName: 'window', outputTableName: 'facades' }],
  map: {
    camera: { zoom: 20, pitch: 60, bearing: 30 },
    layerRefs: [
      { dataRef: 'houses' }, // hidden under its windows
      { dataRef: 'facades', layerType: 'windows', replaces: 'building_id', getFnv: 'window', isPick: true },
    ],
  },
});
```

### Marks along streets

A layer with a `mark` draws marks in place of its table's rows: bars, bristles, dashes, waves, grids and charts on the pieces of street that a [`streets` source](#streets-sources) makes, and circles and rings at the corners that a [`corners` source](#corners-sources) finds. They lie over map tiles and on the map's other layers, and can stand among its 3D buildings.

```ts
await grammar.run({
  data: [
    { type: 'geojson', outputTableName: 'roads', geojsonFileUrl: 'roads.geojson' },
    { type: 'csv', outputTableName: 'labels', csvFileUrl: 'labels.csv', geometryColumns: { latColumnName: 'lat', longColumnName: 'lon' } },
    { type: 'streets', dataRef: 'roads', outputTableName: 'pieces', density: 15, middle: 0.6 },
    { type: 'nearby', dataRef: 'pieces', joinDataRef: 'labels', distance: 50, sum: ['SurfaceProblem', 'NoSidewalk'] },
  ],
  map: {
    basemap: { source: 'osmLight' },
    layerRefs: [
      // At the right of each piece a bar as high as its surface problems, in the color of its missing sidewalks.
      { dataRef: 'pieces', title: 'Bars', getFnv: 'NoSidewalk',
        mark: { method: 'rect', orientation: 'perpendicular', alignment: 'right', height: { column: 'SurfaceProblem', range: [0, 22] } } },
      // At its left a bristle as long as its missing sidewalks.
      { dataRef: 'pieces', title: 'Bristles', color: '#54278f',
        mark: { orientation: 'perpendicular', alignment: 'left', height: 'NoSidewalk' } },
    ],
  },
});
```

A `mark` is described in the words of [StreetWeave](https://doi.org/10.1109/TVCG.2025.3634647), and its sizes are meters on the ground:

| Key | Effect |
|---|---|
| `method` | What a mark is: a `line`, the default, a filled `rect`, or a `matrix`, a grid of cells. |
| `orientation` | How it lies: `parallel`, along the street, the default, `perpendicular`, across it, where a `line` is a bristle and a `rect` a bar, or `upright`, on its foot, for a map with buildings. |
| `alignment` | The side of the street it is at, as its pieces run: `left`, `center`, the default, or `right`. |
| `offset` | At a side, how far from the middle of the street: the middle of a line, and the near end of a bristle, a bar or a chart. Two marks at one side need different ones. Defaults to 10 for a `rect`, to 6 for anything else along the street, and to 8 across it or upright. |
| `width` | How thick a line, a bristle or an upright mark is, or how wide a circle. |
| `height` | How long a bristle is, how high a bar, a grid or an upright mark, or how thick a `rect` along the street. |
| `dash`, `squiggle` | The column that sets how long the dashes of a line are, or how dense its wave is, in classes of its values: a name, or `{ column, domain, patterns }` and `{ column, domain, lengths, reach }` with classes of your own. |
| `cells`, `rows`, `columns` | The columns of a grid, one for each cell, along the street and then across it, and how many cells it has each way. |
| `chart` | A chart in place of a line or a bar. `{ type: 'ring', columns, inner, outer, scale }` is a ring at a corner, with a part for each column. `{ type: 'lines', series, length, height, domain, width }` is a line for each of the `series` on a piece of street, and `dots` a dot for each of their values. |

A `width` and a `height` are a number, a column, which runs from 0 to its greatest value, or `{ column, domain, range }`, which makes `range` of the two values of `domain`. The [schema](#json-schema) gives the default of each size.

Each kind of mark, as an entry of `layerRefs`:

| Mark | Layer |
|---|---|
| A line beside the street, as thick as a value | `{ dataRef: 'pieces', color: '#e6550d', mark: { alignment: 'left', width: 'Obstacle' } }` |
| A bristle, as long as a value | `{ dataRef: 'pieces', color: '#54278f', mark: { orientation: 'perpendicular', alignment: 'left', height: 'Obstacle' } }` |
| A bar, as high as a value | `{ dataRef: 'pieces', getFnv: 'Obstacle', mark: { method: 'rect', orientation: 'perpendicular', alignment: 'right', height: 'Obstacle' } }` |
| A band along the street, as thick as a value | `{ dataRef: 'pieces', color: '#31a354', mark: { method: 'rect', height: 'Obstacle' } }` |
| Dashes, longer for higher values | `{ dataRef: 'pieces', color: '#3182bd', mark: { dash: 'Obstacle', width: 1.5 } }` |
| A wave, denser for higher values | `{ dataRef: 'pieces', color: '#c51b8a', mark: { squiggle: 'Obstacle' } }` |
| A grid, with a column for each cell | `{ dataRef: 'pieces', getFnv: 'level', mark: { method: 'matrix', cells: ['CurbRamp', 'NoCurbRamp', 'Obstacle', 'SurfaceProblem'], rows: 2 } }` |
| A line for each series of values | `{ dataRef: 'pieces', getFnv: 'series', colorMapDomain: ['2023', '2024'], mark: { chart: { type: 'lines', series: { 2023: ['q1_2023', 'q2_2023', 'q3_2023'], 2024: ['q1_2024', 'q2_2024', 'q3_2024'] } } } }` |
| A dot for each of those values | `{ dataRef: 'pieces', getFnv: 'value', mark: { orientation: 'perpendicular', chart: { type: 'dots', series: { 2024: ['q1_2024', 'q2_2024', 'q3_2024'] } } } }` |
| A bar that stands beside its piece, or a post | `{ dataRef: 'pieces', getFnv: 'Obstacle', mark: { method: 'rect', orientation: 'upright', alignment: 'right', height: 'Obstacle' } }` |
| A circle at a corner, as wide as a value | `{ dataRef: 'corners', color: '#756bb1', mark: { width: 'Obstacle' } }` |
| A ring at a corner, with a part for each column | `{ dataRef: 'corners', getFnv: 'column', colorMapDomain: ['Summer', 'Winter'], mark: { chart: { type: 'ring', columns: ['Summer', 'Winter'] } } }` |

- **The layer's own keys color them,** as any layer: `color`, or `getFnv` with the `colorMap` keys and `legend`. `getFnv` names a column of their row, or one that the mark adds: the `column` and the `value` of a ring's part, the `series` of a chart's line, the `series`, `column` and `value` of a dot, the `column`, `value` and `level` of a grid's cell, which is the share its value is of the greatest of its column, and the `height` of an upright mark. A column that the mark adds takes the place of one of the row's with its name. A mark without a value is drawn in the map's `invalidValueColor`, a `null` too. Without either key, lines take the map style's color of roads, areas that of polygons and upright marks that of buildings. Marks have no outline without a `stroke`.
- **A row can have several marks, or none.** A row without a value, or with a size of 0 or less, gets none. When no row of the table has one, the layer is left out of the map, as a table with nothing to draw is, and the console says why.
- **They lie above every other flat layer of the map,** also above those listed after them, in the order of `layerRefs`. A basemap stays below. Upright marks stand among the buildings, but `replaces` and `buildingAnalysis` do not take them for some.
- **A pick takes one mark.** `map:picking`, `pickedComps`, `skippedComps` and `mapLayer` count the marks the layer draws, and a linked plot selects the row of the mark. The other way round, a row lights all its marks. A link names its `layer`, since several layers of marks can draw one table and without it the first one is linked.

Two layers of one table need a `title` each. A run refuses a `mark` with a key it does not know, on a table of other shapes than lines of one part and points, and with `width`, `widthBy`, `widthScale` or `layerType: 'windows'`. It refuses a street's mark at corners and a corner's on streets, an upright mark with `isLens`, and marks in a workspace whose CRS autk-core does not know or in which a meter has no one length, such as one in degrees.

## Plots and links

A plot reads only its table's properties, so it also draws a table without a geometry, such as a CSV or JSON table loaded without `geometryColumns`.

Use `mark: 'boxplot'`, `axis: ['district', 'area', '@transform']` and `transform: { preset: 'box-stats' }`
to compare distributions of area by district. Clicking a box selects the underlying rows.

Set `series` to a grouping field on a scatterplot, ordinary bar chart or `reduce-series` line chart.
It cannot be combined with `color` or `topK`. Give axes explicit domains with
`scales: { x: { domain: ['Tue', 'Mon'] }, y: { domain: [0, 50] } }`.
Use `filter: { attribute: 'amount', op: '>', value: 0 }` to restrict the input rows of one plot.
A bar chart can then apply `topK: { k: 3, others: 'Rest' }`. The combined bar retains its source IDs.
For a scatterplot, `annotations: [{ id: 'fit', type: 'line', fit: 'linear', label: 'Trend' }]`
draws a regression line. For hexagonal bins use `mark: 'hexbin'`, two numeric axes and
`transform: { preset: 'binning-hex', options: { radius: 10 } }`.

A plot's `id` names it: as the `source` of a link, as the `plotId` of its `plot:selection` events, and for `setPlotSelection` and `clearHighlightOnPlot`. Without an id, a plot is known by its `dataRef`, so a run refuses two plots known by one name: two plots of one table without ids, or a plot whose id is the `dataRef` of a plot without one. Give each plot an id.

A link can highlight another plot or restrict a plot or vector layer to the selected rows.
For example, `{ source: 'areas', target: 'bins' }` highlights histogram bins from a scatterplot.
Add `{ source: 'bins', target: 'areas' }` to highlight in reverse. Each link forwards a source
gesture once. A linked update emits no further selection. Hover follows highlight links only.

Use `{ source: 'areas', target: 'detail', action: 'filter' }` to redraw the detail plot with
matching rows. To filter a map, name its id and optionally its layer. Direct plot links and filters
require the same source table and workspace. Active filters on a target intersect. Clearing a source
removes its restriction. For a filtered layer, use `grammar.setHidden(dataRef, ids, mapId)` to replace
the independently hidden positions while keeping the filters. Plot selections and events use positions
in the original collection, even when a filtered plot draws fewer rows.

For a map highlight link, picking on the layer selects the same features in the plot (a pick on another layer of the map does not), and a selection in the plot, by an event its `events` lists, highlights them on the layer. The link makes the layer pickable. A selection passes by the rows each view drew, not by positions: a plot draws its table's rows in the order its source gave them, while a layer draws the rows autk-db holds, which can come in another order, and leaves out the rows without a geometry. Each row is found in the other view by its feature id: a GeoJSON feature's `id`, else the one autk-db gives it, `autk-feature-<index>`.

| Field | Effect |
|---|---|
| `source` | The plot: its `id`, else its `dataRef`. |
| `target` | Map id or plot id (the plot's dataRef when unnamed). |
| `action` | `highlight` by default, or `filter` to show matching rows. |
| `layer` | The layer of the target map, by its `title`, else its `dataRef`. Defaults to the layer that draws the plot's `dataRef`. |

A run refuses a link that names no plot, map or layer of the spec, and a link, or a `mapRef`, of which one view reads an OpenStreetMap table one feature per element and the other one per row (see [`osmElements`](#osmelements)). A plot's `mapRef` is a shorthand for links: it names the table (`dataRef`) of map layers, and links the plot to every layer that draws it, in every map.

```ts
await grammar.run({
  layout: { type: 'horizontal', gap: 8 },
  data: [/* a table named parcels */],
  map: { id: 'city', layerRefs: [{ dataRef: 'parcels', title: 'Parcels' }] },
  plot: { id: 'sizes', dataRef: 'parcels', mark: 'scatter', axis: ['area', 'perimeter'], events: ['brush'] },
  links: [{ source: 'sizes', target: 'city', layer: 'Parcels' }],
});
```

## Plot styling

Besides its table, mark and columns, a plot takes these keys. The Autark adapter reads them; the deck.gl adapter ignores them, and refuses a group of columns in `axis`.

### A group of columns in `axis`

On parallel coordinates and tables, an entry of `axis` names a column, or a group: every column of the table whose name starts with a text. The run finds the columns in the table's rows, so a plot shows a column the data gains by itself.

| Key | Effect |
|---|---|
| `startsWith` | The text the names start with. A name is a dot path, so `compute.` takes every column a compute pass wrote. |
| `domain` | On parallel coordinates, one pair of ends for every axis of the group, `[low, high]`. Without it, each axis has its own. An axis that `scales.dimensions` names keeps the domain given there. |
| `except` | The columns to leave out, each by what follows the text. A name the table lacks is no error, so one list fits any data. |

The columns come in the table's order. Each is titled by what follows the text, or by its whole name when two titles would be alike. A column that `axis` has already is not drawn twice. A run refuses a group no column is in, a group on another mark, a `domain` on a table, whose columns have no ends, and `axisLabels` beside a group.

```ts
await grammar.run({
  data: [{
    type: 'json',
    outputTableName: 'views',
    jsonObject: [
      { view: 'v1', share_building: 0.5, share_tree: 0.2, share_sky: 0.3 },
      { view: 'v2', share_building: 0.3, share_tree: 0.1, share_sky: 0.6 },
    ],
  }],
  plot: [
    { id: 'shares', dataRef: 'views', mark: 'parallel-coordinates', axis: [{ startsWith: 'share_', domain: [0, 1] }] }, // building, tree, sky
    { id: 'list', dataRef: 'views', mark: 'table', axis: ['view', { startsWith: 'share_', except: ['sky'] }] },         // view, building, tree
  ],
});
```

### `colorMapInterpolator` and `categoricalColorMapInterpolator`

A plot colors its marks by the values of its `color` column: a scatter plot's points, a bar chart's bars, and the lines of parallel coordinates, which a click on an axis's title colors by that axis instead on a plot with `events`. A heat matrix colors its cells by their values. Line charts and tables color no mark by value. When every value is a number, or a string that reads as one, the marks take the scheme of numbers; otherwise the values are categories, and take the scheme of categories.

Parallel coordinates with `events` color categories in autk-plot's own scheme of categories, `schemeObservable10`, and do not read `categoricalColorMapInterpolator`: autk-plot keeps one scheme for every axis a click colors the lines by, and would read a scheme of categories as one category per value of an axis of numbers, so the lines are handed the scheme of numbers alone. autk-plot listens for that click only on a plot with `events`, so parallel coordinates without them take the scheme of their values' kind, as every other mark does.

| Key | Effect |
|---|---|
| `colorMapInterpolator` | The scheme of numbers: a sequential or diverging `interpolate*` scheme, `interpolateReds` by default. The scale's low end takes its first color and its high end its last: the lowest and highest values, unless `colorMapRange` or `normalization` sets them. |
| `categoricalColorMapInterpolator` | The scheme of categories: a `scheme*` scheme, `schemeObservable10` by default. The categories take its colors in the order they first appear, or in `colorMapDomain`'s order, and those past its last color take that one. Parallel coordinates with `events` do not read it. |

A run refuses a `scheme*` name as `colorMapInterpolator`, and an `interpolate*` name as `categoricalColorMapInterpolator`.

```ts
plot: { dataRef: 'parcels', mark: 'bar', axis: ['id', 'area'], color: 'landuse', categoricalColorMapInterpolator: ColorMapInterpolator.CAT_SET2 }
```

### `colorMapRange`, `colorMapDomain` and `normalization`

These set the domain of a plot's color scale as they set a map layer's:

| Key | Effect |
|---|---|
| `colorMapRange` | The ends of the scale of numbers, `[low, high]` with low less than high. The plot is colored over this range instead of its own lowest and highest values, so plots and map layers that set the same range color the same value alike. A plot colored by categories ignores it, as a layer with a categorical scheme does, and a plot cannot set both `colorMapRange` and `colorMapDomain`. |
| `colorMapDomain` | The categories the plot is colored over, in order: the first takes the scheme of categories' first color, and so on. The values are read as categories, numbers too, and a mark whose value it does not name is drawn in the mark color. |
| `normalization` | How the ends of the scale of numbers are found: `{ mode: 'minMax' }`, the default, takes the lowest and highest values, and `{ mode: 'percentile', lowerPercentile, upperPercentile }` the values at those percentiles, 2 and 98 when it gives neither, else 0 and 100 for the one it leaves out. |

Parallel coordinates read them for their `color` column, and keep them for any axis a click on its title colors the lines by: under a `colorMapRange`, an axis of categories colors no line.

```ts
map: { layerRefs: [{ dataRef: 'tracts', getFnv: 'income', colorMapInterpolator: ColorMapInterpolator.SEQ_BLUES, colorMapRange: [0, 200000] }] },
plot: { dataRef: 'tracts', mark: 'scatter', axis: ['area', 'income'], color: 'income', colorMapInterpolator: ColorMapInterpolator.SEQ_BLUES, colorMapRange: [0, 200000] },
```

### Bubble, density, pie and donut charts

Use `mark: "bubble"` with `axis: ["area", "visits", "trees"]` to encode the third
column as bubble size. Each bubble represents one source row.

For a density curve use `mark: "density"`, `axis: ["area", "@transform"]` and
`transform: { preset: "density", options: { bandwidth: 2, points: 48 } }`.
Prepend a category column to the axis for separate curves. Bandwidth must be
positive and the sample count must be an integer of at least two.

For `pie` or `donut`, use `axis: ["district", "@transform"]` and
`transform: { preset: "binning-1d" }` to count rows by district. Set
`options: { reducer: "sum", value: "visits" }` in the transform to sum visits instead.

### Table number formats

Use `columnFormats: { shape_area: ',.0f', shape_leng: ',.0f' }` on a table to group thousands
and round to whole numbers. Keys are field names from `axis`, even when `axisLabels` renames
their headers. D3 formatting changes the displayed text and preserves numeric sorting.

### `tickFormats`

The d3-format specifiers of the tick labels of a plot's axes, `[x, y]`, such as `~s`, `,d`, `.2f` or `.0%`. Without it, autk-plot writes a tick with an SI prefix from one up, `1.5k`, and as a decimal under one, `0.5` where `~s` writes `500m`.

| Mark | Reads |
|---|---|
| `scatter` | x for the x axis and y for the y axis. |
| `bar` | x for the x axis's labels that read as numbers, and y for the y axis. |
| `line`, `linechart` | x for the x axis's buckets that read as numbers, and y for the y axis. |
| `parallel-coordinates` | x for every axis of numbers. |
| `heatmatrix`, `table` | Neither. |

A run refuses a list that is not two specifiers d3-format reads.

```ts
plot: { dataRef: 'parcels', mark: 'scatter', axis: ['area', 'share'], tickFormats: [',.0f', '.0%'] }
```

### `axisLabels`

The titles of a plot's axes, in the order of `axis`, in place of the column names: the x and y titles of a scatter plot, a bar chart, a line chart and a heat matrix, each axis's title of parallel coordinates, and a table's column headers. An axis without a title keeps its column's name, and an axis that holds a transform's output, `@transform`, is titled `value`. The groups of a density chart have no axis: give the titles of its numbers and of their density, or one for each column of `axis`. A run refuses more titles than `axis` has columns, two titles alike, and, on a table, a title that a column without one keeps, since both headers would then sort by one column. It also refuses titles beside [a group of columns](#a-group-of-columns-in-axis), which titles its own.

```ts
plot: { dataRef: 'parcels', mark: 'bar', axis: ['area', '@transform'], transform: { preset: 'binning-1d' }, axisLabels: ['Area (m²)', 'Parcels'] }
```

### `markColor` and `highlightColor`

| Key | Effect |
|---|---|
| `markColor` | The color of the marks that are neither colored by value nor selected, `#rrggbb`. autk-plot's is `#bfbfbf`. |
| `highlightColor` | The color of the selected marks, and of a table's selected rows, `#rrggbb`. autk-plot's is `#5dade2`. |

autk-plot keeps one mark color and one highlight color for the whole page, which every plot on it reads as it draws and as it shows a selection. So the plots of one spec cannot differ: a run refuses two plots that set different ones, and a plot that sets neither takes the others'. A run sets them for the page as its plots draw, other specs' plots too, and a run whose plots set neither gives back autk-plot's own: each run draws in the colors its spec gives, though another run on the page draws its plots while this one loads its data. A run that draws no plot, or fails before it draws one, leaves them as they are, and a page whose specs never set them keeps the colors autk-plot has.

```ts
plot: [
  { id: 'heights', dataRef: 'buildings', mark: 'bar', axis: ['id', 'height'], markColor: '#4e79a7', highlightColor: '#e15759' },
  { id: 'areas', dataRef: 'buildings', mark: 'scatter', axis: ['area', 'height'] }, // drawn in the same colors
]
```

## Interactions

A layer with `isPick` and a plot with `events` report what the user selects on `grammar.interactions`: `map:picking` and `plot:selection` give feature ids, the positions of the selected features among those the layer or the plot draws (a map layer leaves out features without a geometry). Every map of the spec reports its picks, though several draw one table. To link a selection to other tables, name the columns whose values identify those rows with `selectFields` on the layer or the plot, for example `selectFields: ['nta2020']`. The grammar does not read it; the events still report feature ids, and the app reads the key values from those rows. A `basemap` with `isPick` reports its selected tiles in `map:picking` events too, by their numbers (see [Selecting tiles](#selecting-tiles)).

| Event | Field | Value |
|---|---|---|
| `map:picking` | `mapId` | The map the pick was made on: its `id`, else its index in `map` (0 for a single map). |
| `map:picking` | `layerId` | The picked layer's id in its map: its `title`, else its `dataRef`. A basemap's is its `title`, else `Basemap`. |
| `map:picking` | `selection` | The picked features' ids. For a basemap, the numbers of the selected tiles. |
| `plot:selection` | `plotId` | The plot: its `id`, else its `dataRef`. |
| `plot:selection` | `event` | The interaction: `click`, `brush`, `brushX` or `brushY`. |
| `plot:selection` | `selection` | The selected features' ids. |

```ts
grammar.interactions.on('map:picking', ({ mapId, layerId, selection }) => { /* feature ids */ });
grammar.interactions.on('plot:selection', ({ plotId, event, selection }) => { /* feature ids */ });
```

An app sets selections with these calls, which take feature ids as the events give them. Each reaches every map that draws the table, or only the map its last argument, `mapId`, names:

| Call | Effect |
|---|---|
| `mapLayers(dataRef, mapId?)` | Every layer that draws the table, each as `{ map, layerId, collection }`: the maps in the spec's order, each map's layers bottom first. `collection` is what the run handed autk-map for the layer: the features of its table that have a geometry, in the table's order, or a raster's one feature. A layer of windows gives the rows it was built from: a pass's, those a GeoJSON source gave, in the source's CRS, or autk-db's. A layer with a [`mark`](#marks-along-streets) gives the marks it draws, each with the columns of its row. |
| `mapLayer(dataRef, mapId?)` | The last of those: the last map's layer when several maps draw the table. |
| `plotCollection(plotId)` | The collection the run handed the plot (its `id`, else its `dataRef`): the table's rows, in the order it draws them, so the ids of its `plot:selection` events are positions in its features. |
| `highlightOnMap(dataRef, featureIds, mapId?)` | Highlights the features on each of those layers, and selects the same rows in the plots linked to the layers. When several layers draw the table, the ids are those of the one that picks, the first map's when more than one map has one, or else of the last layer, and the others highlight the same rows. So pass the `mapId` of a pick back with its ids. With a basemap's `title`, when no layer of any map draws a table of that name, selects the basemap's tiles of those numbers. |
| `clearHighlightOnMap(dataRef, mapId?)` | Clears those highlights, and the linked plots' selections. With a basemap's `title`, clears its selected tiles. |
| `setPlotSelection(plotId, featureIds, mapId?)` | Selects the features in the plot (its `id`, else its `dataRef`), and highlights the same rows on the layers it is linked to. |
| `clearHighlightOnPlot(plotId, mapId?)` | Clears the plot's selection, and the highlights on the layers it is linked to. |

`mapId` names one map: a string by its `id`, a number by its index in `map`. The `mapId` of a `map:picking` event names the map it came from, so it can be passed back as it is.

```ts
grammar.highlightOnMap('buildings', [3, 7]);           // every map that draws buildings
grammar.highlightOnMap('buildings', [3, 7], 'after');  // the map whose id is 'after'
grammar.clearHighlightOnMap('buildings', 0);           // the first map
grammar.highlightOnMap('Basemap', [98530 * 2 ** 18 + 77200]); // the tile in column 77200 and row 98530, at pickZoom 18
```

`mapLayers` and `mapLayer` do not list a basemap, which draws no table: `grammar.maps` gives the map that draws it.

### `selection`

A plot's `selection` lists the rows selected as it is drawn, by their feature ids, as `plot:selection` events and `setPlotSelection` give them. The run applies it once the plots and their links exist, as `setPlotSelection` does: the plot draws the rows in its highlight color (a binned plot, the part of each bin they make up), and the layers it is linked to, by `mapRef` or `links`, highlight the same rows. No `plot:selection` event reports it. A run refuses a feature id that is not a whole number from 0, or one past the plot's last row.

```ts
plot: { id: 'sizes', dataRef: 'parcels', mark: 'scatter', axis: ['area', 'perimeter'], mapRef: 'parcels', selection: [0, 4] }
```

### `pickedComps`

A layer's `pickedComps` lists the features drawn as picked as the map is drawn, in the map's highlight color, as if the user had picked them: their positions among those the layer draws, as `map:picking` events and `highlightOnMap` give them. The run applies it once the plots and their links exist, as `highlightOnMap` does for that one layer: the layer highlights the features, and the plots linked to it select the same rows. No `map:picking` event reports it.

Only the layer of a map that picks takes picks: a click there changes them, and its `map:picking` events report them. autk-map lets one layer of a map pick: the last that sets `isPick`, unless a link or a plot's `mapRef` makes another layer pick. So a layer with `pickedComps` sets `isPick: true`, and a run refuses `pickedComps` on a layer without it, or on a layer a later layer of its map, a link or a plot's `mapRef` takes picking from. A run also refuses it on a raster layer, on a layer linked to a plot that sets `selection`, and a position that is not a whole number from 0 or is past the last feature the layer draws.

```ts
map: { layerRefs: [{ dataRef: 'parcels', isPick: true, pickedComps: [0, 4] }] }
```

A `basemap` takes `pickedComps` too, the numbers of the tiles selected as the map is drawn, with the same rules (see [Selecting tiles](#selecting-tiles)).

## Page layout

A spec's `layout` says how its maps and plots are arranged on the page. The grammar's run never reads it: the page that hosts the views does, when it makes their canvases and elements, with `arrangeViews(spec)` (see [For hosts](#for-hosts)), so every host arranges a spec's views alike.

| Field | Effect |
|---|---|
| `type` | `vertical`, the default, stacks the views; `horizontal` puts them side by side; `grid` fills `columns` columns, row by row. |
| `columns` | The number of columns of a `grid`, a whole number. Defaults to 2. |
| `gap` | The space between views, in pixels. Defaults to 0. |

Each view has its own pane: the maps first, in the order of `map`, then the plots, in the order of `plot`, as the grammar draws them.

The constructor names the elements the views draw in, by id:

| Target | Effect |
|---|---|
| `map` | The canvas a map draws on, or a list of ids, one canvas per entry of `map`, in order. |
| `plot` | The element the plots draw in, or a list of ids, one element per entry of `plot`, in order. With one id, every plot draws in that element. |
| `db` | An element that lists the loaded tables after each data source. |

```ts
const grammar = new AutkGrammar({ map: ['before', 'after'], plot: ['heights', 'areas'] });
```

### A plot's `width`

Add `'hover'` to a plot's `events` alongside `'click'` or a brush to highlight matching features in both directions over a `mapRef` or explicit link. Leaving the mark or layer clears the temporary highlight. Hover preserves selections and emits no `plot:selection`. A map can track pointer hover on one layer at a time.

A plot's `width` is its width in pixels, or `'auto'`: the plot then fills the content width of the element it draws in, and is drawn again at that width whenever it changes, keeping its selection, as autk-plot's own `width: 'auto'` does, until `destroy()` or the next `run()`, which stops the last run's plots of width `'auto'` before it checks the new spec: the plot then stays drawn at its last width, even when `run()` refuses that spec (see [Lifecycle](#lifecycle)). A brush drawn on it is kept too, scaled to the new width, so it covers the same values: the grammar hands autk-plot `preserveBrushOnResize`, since its plots draw the same rows on the same axes at any width. A plot whose `events` list two kinds of brush (`brush`, `brushX`, `brushY`) has its brush cleared at each new width instead: autk-plot draws only the last kind listed. So a plot in a pane that the page resizes follows the pane. `height` stays a number of pixels. A run refuses a `width` or `height` that is a number of 0 or less, as the schema does, and no other value. Of the other values the schema refuses, which a spec not checked against it can carry, one that JavaScript reads as false, such as `null` or `NaN`, is left out, so autk-plot draws the plot at its default size, and any other, such as `'420'`, goes to autk-plot as it is. The deck.gl adapter draws a plot of width `'auto'` once, at its element's width, as a plot without one.

```ts
plot: { id: 'sizes', dataRef: 'parcels', mark: 'scatter', axis: ['area', 'perimeter'], events: ['brush'], width: 'auto', height: 300 }
```

A plot of width `'auto'` narrows only as far as its element does. A flex item in a row, or an item in a grid track whose minimum is `auto` (as in `1fr`), is never narrower than its content, the plot, unless it has `min-width: 0` or an `overflow` of `hidden`, `auto` or `scroll`: give it one, on the plot's element and on each such item around it.

A table fills the width of its element whatever its `width`. A table of width `'auto'` is drawn once, as a table without a width, so its rows stay where they were scrolled to as its element's width changes.

autk-plot never draws a plot of width `'auto'` narrower than 160 pixels. It draws one 800 pixels wide, as a plot without a width, when it draws it while its element has no content width: at its first drawing in a hidden element, or once the element's padding takes all its width. A plot already drawn keeps its last width while its element is hidden.

autk-plot draws a plot in its width less its left and right `margins`, and in its height less its top and bottom ones. A plot that sets no `margins` has autk-plot's: 40 pixels on the left, 20 on the right, 80 at the top and 50 at the bottom. So a plot needs a `width` above its left and right margins, above 60 pixels by default, and a `height` above its top and bottom margins, above 130 pixels by default. A run takes a smaller size above 0, which leaves the plot no room to draw in.

## Lifecycle

`destroy()` releases what the last run made: it stops each map's camera tour, destroys each map (its layers' GPU buffers, its textures, its canvas context, the controls it adds to the page and its event handlers), stops each plot of width `'auto'` following its element's width, removes the handlers that link its plots to its maps, and clears the grammar's registries, caches and event forwarding. autk-map's maps share one GPU device, which stays for the maps of the next run. `run()` calls it before it starts, so running a new spec on the same instance does not leak the maps of the old one, and its maps and plots draw only its own tables. Call it yourself before the page or the canvases go away. A run still loading when you call `destroy()`, or the next `run()` calls it, loads no source, runs no pass, makes no map and draws no plot from then on, destroys a map it was loading, and ends: its `run()` resolves without setting `data` or `workspaceCrs`, and without switching its database back to the default workspace unless that switch was already under way, and the next run's maps, plots, links and caches stay as that run made them. A host that keeps the run's database in hand finds it in the workspace the run's last step left current, such as that of the map it was loading. A source or a pass the grammar's own adapters had under way ends in that run's caches, which no later run reads (but see [A host's own adapters around a run's](#a-hosts-own-adapters-around-a-runs)). A spec `run()` refuses calls no `destroy()`, so a run still loading then goes on to its end, and sets up its maps, plots and links, `data` and `workspaceCrs`, but no plot of width `'auto'` of it follows its element: `run()` stops those it drew before it checks the spec, and each it draws from then on stays at the width it is drawn at. A map whose layers fail to load is destroyed as the run fails, so it leaves nothing on the page. `destroy()` leaves the plots drawn as they are until the next run draws in their elements: a plot of width `'auto'` stays at its last width, and draws nothing over what the page puts in its element after `destroy()`, and a selection made in a plot reaches no map.

## JSON Schema

The package ships the grammar's JSON Schema (draft-07) as `@urban-toolkit/autk-grammar/build/autk-grammar-schema.json`, with `$id` `https://autarkjs.org/schema/autk-grammar/v1.json`. Validate a spec with any draft-07 validator:

```ts
import { Ajv } from 'ajv';
import schema from '@urban-toolkit/autk-grammar/build/autk-grammar-schema.json' with { type: 'json' };

const validate = new Ajv({ allowUnionTypes: true }).compile(schema);
if (!validate(spec)) console.error(validate.errors);
```

## Compute helpers

`runCompute(block, layers, run)` runs one `compute` entry against named FeatureCollections with a GPU runner you pass in, for example `params => new AutkComputeEngine().gpgpuPipeline(params)`. It joins a `wgslFunction` written as an array of lines, resolves `fromFeature` uniforms, and drives `iterate: 'all'` (one dispatch per feature, outputs summed) and `iterate: 'batched'` (one dispatch over packed uniform arrays, each polygon a feature of its own when an entry reads the geometry). autk-compute 4 reads each packed array from a read-only storage buffer of its own, so a batched pass packs as many features as its largest array fits in 128 MiB, the storage buffer binding every WebGPU device supports: 4,194,304 with a matrix entry (a bounding box of eight floats per feature), and `maxBatchedFeatures` gives the count for a pass. `resolveComputeParams(block, layers, iterateIndex?)` returns the parameters of a single dispatch without running anything; when an attribute reads the geometry by a path that starts with `geometry.`, and none maps to `geometry`, the table it hands autk-compute holds each MultiLineString as one line of its points, and `runCompute` gives the result each feature's own geometry back.

## For hosts

A host that runs part of a spec itself, a server that loads its tables for example, calls the functions the grammar runs, so it does exactly what `AutkGrammar` does, and a page arranges a spec's views with `arrangeViews`, as every host does:

| Export | Effect |
|---|---|
| `createDataAdapter(targets?, cache?, computeCache?, computeTypes?)` | The data adapter. Its `resolveWorkspaces(db, workspaces)` sets up a spec's `workspaces` before the first source loads, and its `resolveSource(db, source)` loads one `data` entry. Each takes an autk-db database, a new one when `db` is undefined, and returns it. `cache` receives each GeoJSON table and each table a join, a `nearby` source or an update wrote. `computeCache` and `computeTypes` are the compute adapter's `cache` and `types`: each table a source writes leaves them, so the maps and plots read what a source after compute wrote. |
| `createComputeAdapter(cache?, types?, sources?)` | The compute adapter. Its `resolveCompute(db, pass)` runs one `compute` entry, on the GPU or, for a windows or clusters pass, on the CPU. The results are kept in `cache`, and in autk-db too for a pass with `writeBack`; `types` receives the layer type of each table a pass wrote under its own `outputTableName`. `sources` is the cache `createDataAdapter` fills, from which a pass reads a `fromFeature` table a GeoJSON source loaded in its workspace's CRS, and an impact or shade pass, or a render pass with `viewpoints.direction` or `aggregation.by`, every row of its layers and of what it looks from or measures. |
| `createComputeSteps()` | A run's workspaces, sources and compute passes, one call at a time, on an autk-db database the host owns: a data adapter and a compute adapter wired to one another as `AutkGrammar` wires its own, and each pass's result as the grammar holds it (see [Compute steps on a host's database](#compute-steps-on-a-hosts-database)). |
| `AutkGrammar`'s options `wrapComputeAdapter` and `wrapDataAdapter` (`AutkGrammarOptions`) | A host's own adapters around the grammar's, which every run of the grammar calls instead: a check around each pass, a kind of source of its own, or a database of its own for the run (see [A host's own adapters around a run's](#a-hosts-own-adapters-around-a-runs)). |
| `AutkGrammar`'s `mapLayers(dataRef, mapId?)` and `plotCollection(plotId)` | What the last run handed each view: each layer's `collection`, the one autk-map was handed for it (the features of its table that have a geometry, or a raster's one), and each plot's collection, its rows (see [Interactions](#interactions)). Each is the collection itself, not a copy, to read and leave as it is; `destroy()` and the next run let them go. |
| `dataPhases(spec)` | The entries of a spec's `data` in the order the grammar runs them: `before`, the sources it runs before the compute passes, and `after`, those it runs after them (see [`after`](#after)). It refuses an `after` other than `'compute'`, and a source after compute that reads a table whose last pass writes it without `writeBack`. A host that loads the data on a server and runs the passes in a browser loads `before` on the server, and runs `after` in the browser once the passes have run, with the compute adapter's caches handed to the data adapter. |
| `enterWorkspace(db, workspace?)` | Makes an entry's workspace (the default one without a name) the one autk-db works in, and switches only when another is current. Every adapter calls it before it reads or writes an entry's tables. |
| `tableKey(workspace, name)` | The key of a table in those caches: its name in the default workspace, `<workspace>/<name>` in another. |
| `applyCamera(map, camera)` | Moves an `AutkMap`'s camera as a map's `camera` says, from the view that fits its layers, and refuses a `pitch` that is not at least 0 and less than 90. The map adapter calls it once the layers are loaded, before the map's first `draw()`. It looks at a `center` that `resolveCameraCenter` put on the map, and refuses any other, so a host's later turns of a map the grammar drew keep its center. |
| `resolveCameraCenter(db, map, center)` | Puts `center`, `[longitude, latitude]` in degrees, in the CRS of the workspace `db` works in, and keeps it with `map` for `applyCamera`. The map adapter calls it once the layers are loaded, with the map's workspace current; a host that builds its own map calls it after `enterWorkspace(db, workspace)`. |
| `resolveCameraStand(db, map, standAt, rows, crs?)` | Finds the place `standAt` names among `rows`, the FeatureCollection of its table, whose coordinates are in `crs`, by default the CRS of the workspace `db` works in, and keeps it with `map` for `applyCamera`, which refuses a `standAt` no call kept. The map adapter finds the place before it makes the map; a host that builds its own map calls it once the layers are loaded, after `enterWorkspace(db, workspace)`, with the rows as the table's source gave them. |
| `playCameraMotion(map, motion)` | Plays a camera tour on an `AutkMap` from the view its camera has now, and returns it as `{ done, stop() }` without waiting for it. A tour played on a map stops the one it was playing, and a drag, a scroll or a key on the map stops it. It refuses a tour as a run does, from the map's own tilt and bank. The map adapter calls it once a map is drawn; a host that frames a map itself and turns it with `applyCamera` calls it after that turn, so the tour starts from the host's view. |
| `arrangeViews(spec)` | Where each view of a spec goes on the page, as its `layout` says: a grid of panes, one per view (see [Arranging the views](#arranging-the-views)). It refuses a `layout` it cannot arrange, with a sentence that names the value. |

`@urban-toolkit/autk-grammar/data` exports `createDataAdapter`, `dataPhases`, `enterWorkspace` and `tableKey` with their types, as an ES module and a CommonJS one. Its code imports `@urban-toolkit/autk-db` and `@urban-toolkit/autk-streets/data`, which itself imports nothing, and never autk-map, autk-plot, autk-compute or autk-core, so it loads where they cannot, such as Node:

```ts
import { createDataAdapter, dataPhases } from '@urban-toolkit/autk-grammar/data';

const adapter = createDataAdapter();
let db: unknown; // the AutkDb the first call creates
if (spec.workspaces) db = await adapter.resolveWorkspaces(db, spec.workspaces);
// The sources after compute run where the passes run, once they have.
for (const source of dataPhases(spec).before) db = await adapter.resolveSource(db, source);
```

The data adapter of either entry notes the coordinate system of each GeoJSON source it puts in its cache, and where a `nearby` source finds the points that autk-db cut from a table, and the two entries keep their notes in one place on the page. So a host may load a spec's tables with the data adapter of `./data` and run its passes with the compute adapter of the main entry, handing it that cache as `sources`: its passes read the sources' features as the grammar's do.

### Compute steps on a host's database

`createComputeSteps()` runs a spec's workspaces, sources and compute passes on an autk-db database the host made and owns, one call at a time, as `AutkGrammar.run` runs them, and draws no map or plot. The steps share their caches as `AutkGrammar`'s adapters do, so a host hands no cache from one adapter to another: a pass reads a `fromFeature` table as a GeoJSON source of the steps gave it, keeps its result in the host's database with `writeBack`, and a source after compute reads it there. A host calls the steps in the order a run takes, and can do work of its own between them, such as a check around each pass:

```ts
import { AutkDb } from '@urban-toolkit/autk-db';
import { createComputeSteps, dataPhases, enterWorkspace } from '@urban-toolkit/autk-grammar';

const db = new AutkDb();
await db.init();
const steps = createComputeSteps();
const { before, after } = dataPhases(spec); // what a run refuses is refused here, before anything runs
if (spec.workspaces) await steps.resolveWorkspaces(db, spec.workspaces);
for (const source of before) await steps.resolveSource(db, source);
for (const pass of spec.compute ?? []) await steps.resolveCompute(db, pass);
for (const source of after) await steps.resolveSource(db, source);

const blocks = steps.computed('fidi_blocks'); // a pass's result: { collection, layerType }
await enterWorkspace(db); // any other table is autk-db's, in the workspace it was made in
const counts = await db.getTable('largest_blocks');
```

| Call | Effect |
|---|---|
| `resolveWorkspaces(db, workspaces)` | Sets up each workspace of a spec's `workspaces`, as a run does before its first source, and leaves the default workspace current. |
| `resolveSource(db, source)` | Loads one `data` entry into `db`, in the entry's workspace: a source before the passes, or one with `after: 'compute'` once they have run. A table it writes leaves `computed`. |
| `resolveCompute(db, pass)` | Runs one `compute` entry on `db`, in the pass's workspace. Its result is kept for `computed` and for later passes, and with `writeBack` in `db` too. |
| `computed(name, workspace?)` | The table as a pass left it, which maps, plots and later passes read before autk-db's table: `collection`, the grammar's own collection rather than a copy, and `layerType`, how a map draws a table a pass wrote under its own `outputTableName`. Undefined when no pass wrote the table, or a source wrote it since: autk-db's table is then the one to read. |

- **Each call takes the host's database and returns it,** and leaves the workspace of the entry it ran current. A call without a database is refused before anything runs.
- **One set of steps runs one spec:** a new run takes `createComputeSteps()` again.
- **The main entry alone exports it,** since a pass runs on autk-compute or autk-core, which `./data` never imports. So a module that runs a spec's passes on its own database takes the main entry only.

### A host's own adapters around a run's

`new AutkGrammar(targets, options)` takes two options. Each is a function from one of the grammar's adapters to the host's own, which every run of the grammar calls instead:

| Option | Effect |
|---|---|
| `wrapComputeAdapter(adapter)` | Returns the compute adapter every pass of every run goes through. A host that checks each pass, in GPU error scopes for example, calls the given adapter's `resolveCompute(context, pass)` inside its check, and returns what that returns. |
| `wrapDataAdapter(adapter)` | Returns the data adapter the `workspaces` and every source of every run go through, those before compute and those after. It keeps `resolveWorkspaces`: `{ ...adapter, resolveSource }` keeps the grammar's. A host that loads a kind of source of its own, such as a raster it holds as bytes, loads it there and hands every other source to the given adapter. |

- **Each function is called once, as the grammar is made,** with the grammar's own adapter, already wired to the grammar's caches, so the maps and plots read what the host's adapters run.
- **Each call of a data adapter takes the run's database,** undefined until the workspaces or the first source make one, and returns the database the run goes on with. Each run starts with none, so its first call is handed none.
- **A grammar made with `wrapDataAdapter` runs every document on autk-db,** one that only draws its layers too, since the host has the run's database and may ask it anything (see [When a run needs autk-db](#when-a-run-needs-autk-db)). A host that wants autk-db for every run and nothing else returns the adapter it is given: `wrapDataAdapter: (adapter) => adapter`.
- **A run let go reaches them no more:** once `destroy()`, or the next run, lets a run go (see [Lifecycle](#lifecycle)), the run ends at its next source or pass, before the host's adapter. A call of the host's adapter already under way goes on, and one that calls the given adapter only once the next run has started, as it can after a wait such as `await newDb()` below, works in the next run's caches, where that run's maps and plots can read the table it loads or the pass's result. It can also take the next run's own entries out of them: a source takes each table it writes out of the compute adapter's caches, and a `sql`, `drop` or `update` source can take its table out of the data adapter's `cache`, so the next run's maps and plots read autk-db's table of that name instead.
- **A function that returns an adapter without those calls is refused** as the grammar is made. A grammar made without the options runs as before.

A host that keeps the run's database in hand, to read its tables or to end its worker, hands the grammar's data adapter a database of its own where it is given none: a new one for each run, as the grammar makes one. A database made once and handed to every run would hold the last run's tables, and autk-db keeps its workspace's extent and crop for every table loaded after them. It also refuses an OpenStreetMap source once the workspace holds another table, such as one a pass of the last run wrote back, and a `workspaces` entry that changes the CRS or grid of a workspace that holds tables.

```ts
import { AutkDb } from '@urban-toolkit/autk-db';
import { AutkGrammar } from '@urban-toolkit/autk-grammar';

let db: AutkDb | undefined; // the database of the last run
// A new database, for the first call of a run, which is handed none.
const newDb = async () => {
  db = new AutkDb();
  await db.init();
  return db;
};
const grammar = new AutkGrammar({ map: 'map' }, {
  wrapDataAdapter: (adapter) => ({
    resolveWorkspaces: async (context, workspaces) => adapter.resolveWorkspaces(context ?? await newDb(), workspaces),
    resolveSource: async (context, source) => adapter.resolveSource(context ?? await newDb(), source),
  }),
  wrapComputeAdapter: (adapter) => ({
    resolveCompute: async (context, pass) => {
      console.time(`pass over ${pass.type ?? 'gpgpu'}`);
      try { return await adapter.resolveCompute(context, pass); }
      finally { console.timeEnd(`pass over ${pass.type ?? 'gpgpu'}`); }
    },
  }),
});
await grammar.run(spec); // db holds the run's tables, and stays in the host's hands whether the run ends or fails
await grammar.run(spec); // run again: this run makes a database of its own, and db now names it
```

### Instead of `AutkGrammar`'s private fields

A host that reached into an `AutkGrammar` for its adapters, its caches, its database or what its views were handed calls these instead, and the grammar's fields stay its own:

| What the host did | Instead |
|---|---|
| Read `dataAdapter` to load a spec's sources on a database of its own | `createComputeSteps()`, then `steps.resolveWorkspaces(db, workspaces)` and `steps.resolveSource(db, source)`. |
| Read `computeAdapter` to run a spec's passes there | `steps.resolveCompute(db, pass)`. The steps have the compute adapter's shape, so a host that checks each pass wraps them. |
| Read `_computeCache` | `steps.computed(name, workspace)?.collection`, and `steps.computed(name, workspace) !== undefined` for whether a pass's result is held. |
| Read `_computeTypes` | `steps.computed(name, workspace)?.layerType`. |
| Replaced `computeAdapter` to wrap the passes of a run | `new AutkGrammar(targets, { wrapComputeAdapter })`. |
| Replaced `dataAdapter` to wrap the sources of a run | `new AutkGrammar(targets, { wrapDataAdapter })`. |
| Read the run's database from `grammarEngine.context` | Its own database, a new one for each run, handed to the grammar's data adapter through `wrapDataAdapter`, as above. |
| Read `_exports` for the features a run handed a map | `grammar.mapLayer(dataRef, mapId)?.collection`, what the run handed autk-map for the layer, and `grammar.plotCollection(plotId)` for a plot. |

### Arranging the views

`arrangeViews(spec)` returns:

| Field | Value |
|---|---|
| `type` | `vertical`, `horizontal` or `grid`: the `layout`'s, else `vertical`. |
| `rows` | The rows of panes. |
| `columns` | The columns of panes: 1 for `vertical`, one per view for `horizontal`, and `layout.columns`, else 2, for `grid`. |
| `gap` | The space between neighboring panes, in pixels: `layout.gap`, else 0. |
| `panes` | One pane per view, in the order the grammar draws the views: the maps in the order of `map`, then the plots in the order of `plot`. |

Each pane has:

| Field | Value |
|---|---|
| `kind` | `map` or `plot`, which is also the target list, `map` or `plot`, that names the element the view draws in. |
| `index` | The view's position among the views of its kind: its element is entry `index` of that target list. |
| `id` | The view's `id`, when it has one. |
| `key` | The name the grammar knows the view by: its `id`, else a map's index or a plot's `dataRef`. A map's is the `mapId` of its `map:picking` events, a plot's the `plotId` of its `plot:selection` events. |
| `row` | The pane's row, from 0 at the top. |
| `column` | The pane's column, from 0 at the left. |

A host makes an element for each pane (a canvas for a map, a div for a plot), places it on a grid of `rows` by `columns`, `gap` pixels apart, and names it in the targets. Each map's canvas goes in a positioned pane of its own, since autk-map adds its controls to the canvas's parent:

```ts
import { AutkGrammar, arrangeViews } from '@urban-toolkit/autk-grammar';

const { rows, columns, gap, panes } = arrangeViews(spec);
Object.assign(container.style, {
  display: 'grid', gap: `${gap}px`,
  gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
});
const targets: { map: string[]; plot: string[] } = { map: [], plot: [] };
for (const pane of panes) {
  const cell = document.createElement('div');
  Object.assign(cell.style, { position: 'relative', gridRow: `${pane.row + 1}`, gridColumn: `${pane.column + 1}` });
  const element = document.createElement(pane.kind === 'map' ? 'canvas' : 'div');
  element.id = `${pane.kind}-${pane.index}`;
  Object.assign(element.style, { width: '100%', height: '100%' });
  cell.appendChild(element);
  container.appendChild(cell);
  targets[pane.kind][pane.index] = element.id;
}
await new AutkGrammar(targets).run(spec);
```

## License

MIT
