import { DataAdapter, PlotAdapter, MapAdapter, ComputeAdapter } from "./adapters";
import { BBox, GeoJsonProperties, Geometry } from 'geojson';
import { DataSourceType, LayerType, ColorMapInterpolator, PlotEvent, PlotTransformPreset, AggregateFunction, HeatmapAggregateFunction, NormalizationMode, CategoricalColorMapInterpolator, ContinuousColorMapInterpolator } from "./constants";

/**
 * Name of a workspace: an isolated set of tables with its own extent. The first source loaded into a workspace sets its
 * extent and later sources are cut to it, so two areas that must not clip each other go in two workspaces. A table is
 * found by its name inside its workspace, so two workspaces may hold tables of the same name. Entries without a
 * workspace use the default one, which autk-db names `'autk'`. Read by the Autark adapter only.
 * @minLength 1
 */
export type WorkspaceName = string;

/**
 * How a workspace stores its tables: the coordinate system they are kept in, and the grid their coordinates are rounded
 * to. Read by the Autark adapter only.
 */
export type WorkspaceSpec = {
    /** The workspace, by the name sources, compute passes, maps and plots give as their `workspace`. Without it, the default workspace. */
    name?: WorkspaceName,
    /**
     * CRS the workspace stores its tables in, as an EPSG string such as `'EPSG:3857'`. Each source is transformed to
     * it as it loads, its maps draw in its units, and so are the lengths given in workspace units, such as a join's
     * `near.distance`. autk-db's default is `'EPSG:3395'`, World Mercator, in meters. autk-db transforms to any EPSG
     * CRS, and autk-map knows fewer: World Mercator, Web Mercator, `'EPSG:4326'`, `'EPSG:4269'`, and the WGS 84 UTM
     * and UPS zones. A map in another CRS, such as `'EPSG:2263'`, draws its layers in it, and, when the CRS is
     * projected, takes a `terrain`, whose heights it reads as they are, in the CRS's units.
     * @minLength 1
     */
    coordinateFormat: string,
    /**
     * Grid every stored coordinate is rounded to, in the CRS's units. autk-db's default is `0.01`, a centimeter in World
     * Mercator. A geometry the grid collapses is refused as it loads.
     * @exclusiveMinimum 0
     */
    precisionGrid: number,
}

/**
 * When a source runs: `'compute'` runs it once every compute pass has run, instead of before them, so it reads the
 * tables passes kept in autk-db with `writeBack`. The sources with it run in the order of `data`, after those without
 * it. A run refuses a source after compute that reads a table whose last compute pass writes it without `writeBack`,
 * since autk-db then holds that table without that pass's result. Read by the Autark adapter only.
 */
export type SourcePhase = 'compute';

/**
 * Fields every table-producing data source shares.
 */
export interface TableSourceBase {
    /** Name of the table this source creates. Later sources, compute passes, maps and plots refer to it by this name. */
    outputTableName: string
    /** Workspace the table is created in. */
    workspace?: WorkspaceName
    /** Run the source after the compute passes. */
    after?: SourcePhase
}

/**
 * A data source that produces a table.
 *
 * @deprecated Use {@link DataSourceSpec} or one of its members; kept so older code that names this type still compiles.
 */
export type TableSourceSpec = TableSourceBase & {
    type: DataSourceType
}

/**
 * Spatially joins one table onto another. The result replaces the root table.
 */
export interface JoinSourceSpec {
    type: 'join';
    /** Workspace of the two tables. */
    workspace?: WorkspaceName;
    /** Run the join after the compute passes. */
    after?: SourcePhase;
    /** Table that receives the joined columns. */
    dataRef: string;
    /** Table whose rows are joined onto the root table. */
    joinDataRef: string;
    /** Join the rows within `distance` of each root feature instead of the rows that intersect it. */
    near?: {
        /** Greatest distance from a root feature to a row it receives, in workspace units. */
        distance: number;
        /**
         * Measure from the root feature's centroid to the row's centroid, the default. With `false`, measure between
         * the geometries themselves, from their nearest points, so features that touch are 0 apart.
         */
        useCentroid?: boolean;
    };
    /** Aggregate the joined rows per root feature. */
    groupBy?: Array<{
        column: string;
        aggregateFn?: AggregateFunction;
        normalize?: boolean;
    }>;
}

/**
 * An entry of a heatmap's `groupBy`, one band of the raster.
 * @required ["column", "aggregateFn"]
 */
type HeatmapGroupByEntry = {
    column: string;
    /**
     * How the rows combine into the cell's value: any aggregate but `collect`, which lists rows, while a cell
     * holds one value. An entry without it is refused, as nothing would combine the rows.
     */
    aggregateFn?: HeatmapAggregateFunction;
    /**
     * Rescale the band's values from 0 to 1 across the grid's cells. autk-db adds `_norm` to the band's label.
     */
    normalize?: boolean;
};

/**
 * Aggregates a table onto a regular grid, producing a raster heatmap table.
 */
export interface HeatmapSourceSpec extends TableSourceBase {
    type: 'heatmap';
    /** Table whose rows are aggregated onto the grid. */
    joinDataRef: string;
    /** Which rows count toward a grid cell: those within `distance` of the cell's center. */
    near: {
        /** Radius around each cell's center, in workspace units. */
        distance: number;
        /**
         * Measure from the cell's center to each row's centroid, the default. With `false`, measure to the nearest
         * point of the row's geometry, so a long road counts in every cell within `distance` of any part of it.
         */
        useCentroid?: boolean;
    };
    /** Aggregate the rows near each cell, one raster band per entry. Without it, one band counts the rows near each cell. */
    groupBy?: Array<HeatmapGroupByEntry>;
    /**
     * Gaussian standard deviation in grid cells, applied to each band after aggregation and normalization.
     * Omit or set to zero to keep the original values.
     * @minimum 0
     * @maximum 32
     */
    smoothingSigma?: number;
    /** Grid resolution. */
    grid: {
        rows: number;
        columns: number;
    };
}

/**
 * A longitude in degrees (WGS84).
 * @minimum -180
 * @maximum 180
 */
type Longitude = number;

/**
 * A latitude in degrees (WGS84).
 * @minimum -90
 * @maximum 90
 */
type Latitude = number;

/**
 * An area named by OpenStreetMap boundaries: sub-areas inside a geocoded region.
 */
export interface OsmNamedArea {
    /** Region to geocode, for example a city name. */
    geocodeArea: string;
    /** Sub-areas inside the region, for example neighborhood names. */
    areas: string[];
    /** Not with `geocodeArea` and `areas`. */
    bbox?: undefined;
}

/**
 * An area given as a box instead of boundary names. The box is the whole area: no boundary is read.
 */
export interface OsmBoundingBoxArea {
    /**
     * The box as `[west, south, east, north]` in degrees (WGS84), with west less than east and south less than
     * north. A box across the antimeridian is not supported. The Autark adapter cuts each layer to the box, but
     * keeps or drops each building whole.
     */
    bbox: [west: Longitude, south: Latitude, east: Longitude, north: Latitude];
    /** Not with `bbox`. */
    geocodeArea?: undefined;
    /** Not with `bbox`. */
    areas?: undefined;
}

/**
 * An OpenStreetMap tag a tag set matches: the tag `key` with the value `value`, or with any value when `value` is
 * omitted.
 */
export type OsmTagFilter = {
    /**
     * The tag's key, such as `amenity` or `addr:street`: letters, digits, `_`, `:`, `.` and `-`, starting with a letter
     * or a digit.
     * @pattern ^[A-Za-z0-9][A-Za-z0-9_:.-]{0,254}$
     */
    key: string;
    /**
     * The tag's value, such as `cafe`. Without it, the key with any value matches.
     * @minLength 1
     * @maxLength 255
     */
    value?: string;
}

/**
 * OpenStreetMap features chosen by their tags, as one table of one geometry type.
 */
export type OsmTagSet = {
    /**
     * Names the set's table, `<outputTableName>_<name>_<type>`: a lowercase letter, then up to 31 lowercase letters,
     * digits or `_`. No two sets of a source share a name.
     * @pattern ^[a-z][a-z0-9_]{0,31}$
     */
    name: string;
    /**
     * The geometry the table holds: `points`, the tagged nodes; `polylines`, the open ways and the ways tagged as
     * lines (`highway`, `barrier`, `railway`, `waterway`, or `area=no`); `polygons`, the other closed ways and the
     * multipolygon relations.
     */
    type: 'points' | 'polylines' | 'polygons';
    /**
     * The tags a feature is chosen by: it is in the set when it has any one of them.
     * @minItems 1
     * @maxItems 64
     */
    tags: OsmTagFilter[];
}

/**
 * Loads OpenStreetMap data for a named area or a box, from Overpass or from a PBF extract.
 */
export interface OsmDataSourceSpec extends TableSourceBase {
    type: 'osm';
    /** URL of a local or remote `.osm.pbf` extract to read instead of querying Overpass. */
    pbfFileUrl?: string;
    /**
     * Features chosen by their tags, each set as a table of its own, `<outputTableName>_<name>_<type>`, cut to the
     * area. A set that matches no feature in the area makes no table. Read from Overpass or a PBF extract.
     * Read by the Autark adapter only.
     * @maxItems 8
     */
    tagSets?: OsmTagSet[];
    /**
     * Query the Overpass API again rather than read the answer the browser cached for this area, its layers and its tag
     * sets, which autk-db keeps for 24 hours. A source with `pbfFileUrl` reads its file each time and ignores it. Read
     * by the Autark adapter only.
     */
    forceRefresh?: boolean;
    /** Split the raw OSM table into one table per layer, named `<outputTableName>_<layer>`. */
    autoLoadLayers?: {
        /** Currently ignored by both adapters. */
        dropOsmTable?: boolean;
        /**
         * CRS of the OpenStreetMap data's coordinates, as an EPSG string. Defaults to `'EPSG:4326'`, the degrees the
         * Overpass API and OpenStreetMap's extracts give. The layers and the tag sets are read in it. Read by the Autark
         * adapter only.
         */
        coordinateFormat?: string;
        layers: Array<LayerType>;
    };
    /** Area to load: sub-areas inside a geocoded region (`geocodeArea` with `areas`), or a box (`bbox`), not both. */
    queryArea: OsmNamedArea | OsmBoundingBoxArea;
}

/**
 * Point geometry from two columns holding latitude and longitude.
 */
export type LatLongGeometryColumns = {
    latColumnName: string;
    longColumnName: string;
    /** CRS of the coordinates, as an EPSG string. Defaults to `'EPSG:4326'`. */
    coordinateFormat?: string;
}

/**
 * Geometry from one column holding WKT text such as `POLYGON((...))`. Read by the Autark adapter only.
 */
export type WktGeometryColumns = {
    wktColumnName: string;
    /** CRS of the geometry, as an EPSG string. Defaults to `'EPSG:4326'`. */
    coordinateFormat?: string;
}

/**
 * How rows become features: `true` reads the `Latitude` and `Longitude` columns, or name the columns.
 */
export type GeometryColumns = true | LatLongGeometryColumns | WktGeometryColumns;

/**
 * Loads a CSV table from exactly one of `csvFileUrl` or `csvObject`.
 * @if { "required": ["csvFileUrl"] }
 * @then { "not": { "required": ["csvObject"] } }
 * @else { "required": ["csvObject"] }
 */
export interface CsvDataSourceSpec extends TableSourceBase {
    type: 'csv';
    csvFileUrl?: string;
    /** Rows as arrays; the first row holds the column names. */
    csvObject?: unknown[][];
    delimiter?: string;
    geometryColumns?: GeometryColumns;
}

/**
 * Loads a JSON table from exactly one of `jsonFileUrl` or `jsonObject`.
 * @if { "required": ["jsonFileUrl"] }
 * @then { "not": { "required": ["jsonObject"] } }
 * @else { "required": ["jsonObject"] }
 */
export interface JsonDataSourceSpec extends TableSourceBase {
    type: 'json';
    jsonFileUrl?: string;
    jsonObject?: unknown[];
    geometryColumns?: GeometryColumns;
}

export interface BoundingBox {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

/**
 * A GeoJSON feature as the loader accepts it: `geometry` may be null and `properties` may be omitted.
 */
export type InlineFeature = {
    type: 'Feature';
    geometry: Geometry | null;
    properties?: GeoJsonProperties;
    id?: string | number;
    bbox?: BBox;
}

/**
 * A GeoJSON FeatureCollection with at least one feature.
 */
export type InlineFeatureCollection = {
    type: 'FeatureCollection';
    /** @minItems 1 */
    features: InlineFeature[];
    bbox?: BBox;
}

/**
 * Loads a GeoJSON FeatureCollection from `geojsonFileUrl` or `geojsonObject`. When both are given, the Autark adapter reads the URL.
 * @if { "not": { "required": ["geojsonFileUrl"] } }
 * @then { "required": ["geojsonObject"] }
 */
export interface CustomDataSourceSpec extends TableSourceBase {
    type: 'geojson';
    geojsonFileUrl?: string;
    /**
     * GeoJSON FeatureCollection to load directly.
     *
     * Per RFC 7946, GeoJSON coordinates MUST be in WGS84 (EPSG:4326) longitude/latitude.
     * This is the default assumption when `coordinateFormat` is omitted.
     *
     * If your FeatureCollection is in a different CRS (e.g. a projected system such as
     * EPSG:3395), you MUST set `coordinateFormat` explicitly to match the actual CRS
     * of the input data. Omitting `coordinateFormat` when the data is not in EPSG:4326
     * will cause the spatial transform to produce invalid geometry.
     */
    geojsonObject?: InlineFeatureCollection;
    /**
     * Source coordinate reference system of the input data, expressed as an EPSG string
     * (e.g. `'EPSG:4326'`, `'EPSG:3395'`).
     *
     * Defaults to `'EPSG:4326'` (WGS84) when omitted, which is the correct value for
     * standards-compliant GeoJSON. Only set this when the source data deviates from
     * RFC 7946.
     */
    coordinateFormat?: string;
    boundingBox?: BoundingBox;
    /**
     * How the map draws the layer. When omitted, autk-db reads it from the first feature's geometry. Set it to draw
     * lines as `polylines` or polygons as a `buildings` layer, for example. Read by the Autark adapter only.
     */
    layerType?: LayerType;
}

/**
 * Loads a GeoTIFF raster from `geotiffFileUrl` as a raster table: one feature, with one band per value. Read by the
 * Autark adapter only.
 */
export interface GeoTiffDataSourceSpec extends TableSourceBase {
    type: 'geotiff';
    /**
     * URL of the GeoTIFF file, relative to the page or absolute, which autk-db fetches. The file's first image is
     * read: each of its bands becomes a band of the table (`band_1`, `band_2`, ...), where the file's no-data value
     * reads as no value. A rotated or sheared grid is refused.
     */
    geotiffFileUrl: string;
    /** CRS of the file, as an EPSG string. Defaults to `'EPSG:4326'`. */
    coordinateFormat?: string;
    /** Most cells to decode; a larger raster is downsampled to fit. Defaults to 1 000 000. */
    maxRasterCells?: number;
    /** How a larger raster is downsampled. Defaults to `'bilinear'`. */
    resampleMethod?: 'nearest' | 'bilinear';
}

/**
 * Saves the rows of a SQL query over the workspace's tables as a new table. Read by the Autark adapter only.
 */
export interface SqlSourceSpec extends TableSourceBase {
    type: 'sql';
    /**
     * A `SELECT`, or a `WITH` query that ends in one, in DuckDB's SQL, over the tables of the source's workspace by their
     * names. autk-db refuses any other statement, and any query in which `insert`, `update`, `delete`, `create`,
     * `alter`, `drop`, `truncate` or `replace` appears as a word, even inside a string. A query that returns a
     * geometry, with a `layerType` or without one, returns it as a column named `geometry`, such as
     * `ST_Centroid(geometry) AS geometry`: autk-db reads the new table's geometry from that column, and a run refuses a
     * geometry under another name.
     * @minLength 1
     */
    query: string;
    /**
     * How a map draws the new table, from its `geometry` column, in the workspace's CRS, as the workspace's tables hold
     * it. Without it, the table has no layer type: a plot draws its rows, while a map does not draw it and
     * `AutkGrammar.data` does not list it.
     */
    layerType?: LayerType;
}

/**
 * Replaces or changes the rows of a table already loaded, with rows given inline: a FeatureCollection for a table with
 * a geometry, an array of objects for a table without one. Read by the Autark adapter only.
 * @if { "required": ["geojsonObject"] }
 * @then { "not": { "required": ["jsonObject"] }, "if": { "required": ["strategy"], "properties": { "strategy": { "const": "update" } } }, "then": { "required": ["idColumn"] } }
 * @else { "required": ["jsonObject"], "if": { "required": ["strategy"], "properties": { "strategy": { "const": "update" } } }, "then": { "required": ["idColumn"] } }
 */
export interface UpdateSourceSpec {
    type: 'update';
    /** Workspace of the table. */
    workspace?: WorkspaceName;
    /** Run the update after the compute passes. */
    after?: SourcePhase;
    /** The table to change. */
    dataRef: string;
    /**
     * `replace` swaps every row of the table for the given rows. `update` changes the rows whose `idColumn` value a
     * given row has: in a table with a geometry, each takes the given row's geometry and properties, and no row is
     * added; in a table without one, the given rows replace them, and those that match no row are added. A run refuses
     * `update` on a layer of plain columns, which keeps each value in a column of its own, with no `properties` column:
     * a CSV or JSON table loaded with `geometryColumns`, or a `sql` source's table whose query returns no `properties`.
     * `replace` takes such a table, and leaves each row's values in `properties`, as a GeoJSON layer keeps them.
     */
    strategy: 'replace' | 'update';
    /**
     * With `update`, the column that matches a given row to the table's rows: in a table without a geometry, one of its
     * columns, such as `month`; in a table with one, a feature property as `properties.<name>`, such as
     * `properties.parcel_id`, or the feature id, `geojson_id` on a GeoJSON layer and `id` on an OpenStreetMap layer,
     * which matches each given feature by the `id` that `AutkGrammar.data` gives it.
     * @minLength 1
     */
    idColumn?: string;
    /**
     * The rows of a table with a geometry. autk-db stores their coordinates as they come, so they are in the CRS of the
     * table's workspace, as `AutkGrammar.data` gives a table's features: the `coordinateFormat` of its `workspaces`
     * entry, else autk-db's default, `'EPSG:3395'`.
     */
    geojsonObject?: InlineFeatureCollection;
    /**
     * The rows of a table without a geometry, such as a CSV or JSON table loaded without `geometryColumns`. With
     * `update`, a row's keys name the table's columns, in any case and in any order, each once, and a column a row leaves
     * out is null in it; a run refuses a key that names no column of the table. A run refuses `update` on a table whose
     * columns named as whole numbers, such as `2020`, do not all come first, smallest first: use `replace` with every row
     * of the table, or rename those columns.
     * @minItems 1
     */
    jsonObject?: Array<Record<string, unknown>>;
}

/**
 * Drops a table, so the sources, compute passes, maps and plots after it no longer find it, and `AutkGrammar.data` no
 * longer lists it. Read by the Autark adapter only.
 */
export interface DropSourceSpec {
    type: 'drop';
    /** Workspace of the table. */
    workspace?: WorkspaceName;
    /** Run the drop after the compute passes. */
    after?: SourcePhase;
    /** The table to drop. */
    dataRef: string;
}

/**
 * A column of numbers, and what its values become: what lies between the two values of `domain` runs over `range`.
 * @propertyNames {"enum": ["column", "domain", "range"]}
 */
export type ColumnScale = {
    /**
     * The column, by its name or its dot path. Its numbers can be texts, as all are on OpenStreetMap.
     * @minLength 1
     */
    column: string,
    /** Two values of the column. Defaults to 0 and the greatest value of the rows. A value past them goes on past `range`. */
    domain?: [low: number, high: number],
    /** What those two values become. Its default is that of the key that takes the scale. */
    range?: [low: number, high: number],
}

/**
 * Cuts the streets of a table into pieces: where they meet, and then, with a `density`, by length. It makes a new table of
 * lines, each with the columns of its street, and its `piece_id`, `street_id`, `bearing` in degrees clockwise from north, and
 * `length`. All pieces of a street run the same way, so what lies at the left of one lies at the left of the next. Lengths are
 * in meters on the ground, whatever the units of the workspace. Read by the Autark adapter only.
 */
export interface StreetsSourceSpec extends TableSourceBase {
    type: 'streets';
    /** Table of streets: lines, such as the roads of an OpenStreetMap source, or pieces, which are cut again and stay of their street. */
    dataRef: string;
    /**
     * Where a street is cut first: where it meets another, so that a piece is a block with its bends (`corners`, the
     * default), or at each of its own points too (`bends`).
     */
    at?: 'corners' | 'bends';
    /**
     * Pieces for each 200 m on the ground: a number, or a column of the streets, whose greatest value gives 100 unless a
     * `range` says otherwise. A street with 0, or without a value, gets no piece. Without a density, each block is one piece.
     */
    density?: number | string | ColumnScale;
    /**
     * How the pieces of a block share it, with a `density`: all as long, the whole number of them nearest to what it asks for
     * (`even`, the default), or each as long as it asks for, and the last one what is left (`exact`).
     */
    lengths?: 'even' | 'exact';
    /**
     * Share of each block that its pieces take, around its middle. Defaults to 1, the whole block. With 0.6, marks keep off
     * the corners.
     * @exclusiveMinimum 0
     * @maximum 1
     */
    middle?: number;
    /**
     * Bearing at which the left and the right of a street change over, in degrees. At 135, the default, the left of a street
     * that runs north and south is its west, and the left of one that runs east and west is its north.
     */
    turnAt?: number;
}

/**
 * Adds up what lies near each row of a table, or averages it, or takes its least or greatest. It changes `dataRef` in place,
 * as a join does, but writes each column under its own name, and measures in meters on the ground, whatever the units of the
 * workspace, which those of a join's `near.distance` are. Read by the Autark adapter only.
 * @if { "type": "object" }
 * @then { "allOf": [{ "oneOf": [{ "required": ["distance"] }, { "required": ["nearest"] }] }, { "anyOf": [{ "required": ["sum"] }, { "required": ["mean"] }, { "required": ["min"] }, { "required": ["max"] }] }] }
 */
export interface NearbySourceSpec {
    type: 'nearby';
    /** Workspace of the two tables. */
    workspace?: WorkspaceName;
    /** Run it after the compute passes. */
    after?: SourcePhase;
    /** Table that gets the columns, such as pieces of street. A column it has of the same name is replaced. */
    dataRef: string;
    /**
     * Table of the points. Every point of a GeoJSON, CSV or JSON source counts, also one just past the last street, which
     * autk-db cuts from its own table when the streets are loaded first. Once another source changes the table, autk-db's own
     * rows count.
     */
    joinDataRef: string;
    /**
     * Take the points within this many meters on the ground. Not with `nearest`.
     * @exclusiveMinimum 0
     */
    distance?: number;
    /**
     * Take this many points, the nearest ones. Not with `distance`.
     * @minimum 1
     * @multipleOf 1
     */
    nearest?: number;
    /**
     * What the distance is measured from: the `middle` of a street, halfway along it, where its marks stand, the default, or
     * the `street` itself, along its whole length.
     */
    around?: 'middle' | 'street';
    /** Columns of the points to add up. A row with no point near it gets 0. */
    sum?: string[];
    /** Columns of the points to average. A row with no point near it gets no value, here, in `min` and in `max`. */
    mean?: string[];
    /** Columns of the points to take the least value of. */
    min?: string[];
    /** Columns of the points to take the greatest value of. */
    max?: string[];
}

/**
 * Makes a point for each corner where pieces of street meet, or a street ends, as a new table, with its `corner_id`, how many
 * `pieces` meet there, and the means asked for. Where two pieces of one street only follow each other there is no corner.
 * Read by the Autark adapter only.
 */
export interface CornersSourceSpec extends TableSourceBase {
    type: 'corners';
    /** Table of pieces a `streets` source made over the whole length of each street, so without its `middle`. */
    dataRef: string;
    /** Columns of the pieces to give each corner the mean of, over the pieces that meet there and have a value. */
    mean?: string[];
}

/**
 * One entry of `data`. The `type` field selects which fields apply.
 * @discriminator type
 */
export type DataSourceSpec = OsmDataSourceSpec | CsvDataSourceSpec | JsonDataSourceSpec | CustomDataSourceSpec | GeoTiffDataSourceSpec | HeatmapSourceSpec | JoinSourceSpec | SqlSourceSpec | UpdateSourceSpec | DropSourceSpec | StreetsSourceSpec | NearbySourceSpec | CornersSourceSpec;

/**
 * A color as `#rrggbb`.
 * @pattern ^#[0-9a-fA-F]{6}$
 */
export type HexColor = string;

/**
 * How opaque a raster layer's cells are by value: autk-map's transfer function. A cell with no value is clear.
 */
export type RasterTransferFunction = {
    /**
     * `far-zero`: cells farther from `zeroCenter` are more opaque (autk-map's default). `near-zero`: cells closer to
     * `zeroCenter` are more opaque. `linear`: opacity grows from the lowest value to the highest.
     */
    mode?: 'near-zero' | 'far-zero' | 'linear',
    /**
     * Lowest opacity, from 0 to 1. Defaults to 0.
     * @minimum 0
     * @maximum 1
     */
    opacityMin?: number,
    /**
     * Highest opacity, from 0 to 1. Defaults to 1.
     * @minimum 0
     * @maximum 1
     */
    opacityMax?: number,
    /**
     * Exponent applied to a cell's place between the lowest and highest opacity. Defaults to 1.
     * @exclusiveMinimum 0
     */
    gamma?: number,
    /** Value the `far-zero` and `near-zero` modes measure from. Defaults to 0. */
    zeroCenter?: number,
}

/**
 * A size of a mark: a number of meters on the ground, a column of the layer's table, which runs from 0 to its greatest value, or
 * a column with a `domain` or a `range` of its own.
 */
export type MarkSize = number | string | ColumnScale;

/**
 * A column that sets how long the dashes of a line are, in equal classes of its values, the lowest first.
 * @propertyNames {"enum": ["column", "domain", "patterns"]}
 */
export type DashScale = {
    /**
     * The column, by its name or its dot path.
     * @minLength 1
     */
    column: string,
    /** The values at which the classes begin and end. Defaults to 0 and the greatest value of the rows. */
    domain?: [low: number, high: number],
    /**
     * For each class, the length of a dash and of the gap after it, in meters on the ground. Defaults to three classes, 2.2
     * and 1.3, 3.1 and 2.2, and 5.3 and 3.6.
     * @minItems 1
     */
    patterns?: Array<[dash: number, gap: number]>,
}

/**
 * A column that sets how dense a wave is, in equal classes of its values, the lowest first.
 * @propertyNames {"enum": ["column", "domain", "lengths", "reach"]}
 */
export type SquiggleScale = {
    /**
     * The column, by its name or its dot path.
     * @minLength 1
     */
    column: string,
    /** The values at which the classes begin and end. Defaults to 0 and the greatest value of the rows. */
    domain?: [low: number, high: number],
    /**
     * For each class, how long a swing of the wave is along the street, in meters on the ground: the shorter, the denser.
     * Defaults to four classes, 26.6, 17.7, 8.9 and 2.2.
     * @minItems 1
     */
    lengths?: number[],
    /** How far a swing reaches from the middle of the wave, in meters on the ground. Defaults to 5.5. */
    reach?: number,
}

/**
 * A ring at each corner, with a part for each column: as wide an angle as its share of their sum, reaching out with its value.
 * Each part is a mark, with its `column` and its `value`.
 * @propertyNames {"enum": ["type", "columns", "inner", "outer", "scale"]}
 */
export type RingChart = {
    type: 'ring',
    /**
     * The columns, clockwise from north.
     * @minItems 1
     */
    columns: string[],
    /** From the corner to the inner edge of the ring, in meters on the ground. Defaults to 4.5. */
    inner?: number,
    /** From the corner to the edge of the part with the greatest value, in meters on the ground. Defaults to 9. */
    outer?: number,
    /** Whose greatest value reaches `outer`: that of `all` rings, the default, so that they compare, or of `each`. */
    scale?: 'all' | 'each',
}

/**
 * A chart on each piece of street, read from west to east or from north to south: a line for each series, a mark with its
 * `series`, or a dot for each value of one, a mark with its `series`, its `column` and its `value`.
 * @propertyNames {"enum": ["type", "series", "length", "height", "domain", "width"]}
 */
export type SeriesChart = {
    type: 'lines' | 'dots',
    /** The name of each series, and its columns from its first point to its last, two or more. Every series has as many. */
    series: Record<string, string[]>,
    /** How long the chart is, in meters on the ground. Defaults to 55. */
    length?: number,
    /** How high it is, in meters on the ground. Defaults to 18. */
    height?: number,
    /** The values at its foot and at its top. Defaults to 0 and the greatest value of all the rows. */
    domain?: [low: number, high: number],
    /** How thick a line is, or how wide a dot, in meters on the ground. Defaults to 0.5 for a line and 1.4 for a dot. */
    width?: number,
}

/**
 * The chart of a mark. Its `type` selects which fields apply.
 * @discriminator type
 */
export type MarkChart = RingChart | SeriesChart;

/**
 * What the marks of a layer look like, in the words of StreetWeave. Sizes are in meters on the ground, whatever the units of the
 * workspace. Lines are marked along the street, and points, which are its corners, with a circle or a ring.
 * @propertyNames {"enum": ["method", "orientation", "alignment", "offset", "width", "height", "dash", "squiggle", "cells", "rows", "columns", "chart"]}
 */
export type MarkSpec = {
    /** What a mark is: a `line`, the default, a filled `rect`, or a `matrix`, which is a grid of `cells`. */
    method?: 'line' | 'rect' | 'matrix',
    /**
     * How it lies: `parallel`, the default, along its piece of street, or `perpendicular`, across it, where a `line` is a
     * bristle in its middle and a `rect` a bar as wide as the piece. `upright`, they stand on the ground, for a map with 3D
     * buildings.
     */
    orientation?: 'parallel' | 'perpendicular' | 'upright',
    /**
     * The side of the street it is at, as its pieces run: `left`, `center`, the default, or `right`. The pieces of a `streets`
     * source all run the same way along a street.
     */
    alignment?: 'left' | 'center' | 'right',
    /**
     * At a side, how far from the middle of the street, in meters on the ground: the middle of a line, and the near end of a
     * bristle, a bar or a chart. Two marks at one side need different ones. Defaults to 10 for a `rect`, 6 for what lies along
     * the street, and 8 for what lies across it or stands.
     */
    offset?: number,
    /**
     * How thick a line, a bristle or an upright bar is, or how wide the circle at a corner. Defaults to 1, to 2 for an upright
     * bar and to 6 for a circle. The `range` of a column defaults to `[0, 9]`, `[0, 2]` upright and `[2, 13]` for a circle.
     */
    width?: MarkSize,
    /**
     * How long a bristle is, how high a bar, a grid or what stands upright, or how thick a `rect` along the street. Defaults to
     * 1, to 11 for a grid and to 10 upright. The `range` of a column defaults to `[0, 15]` across the street, `[0, 9]` along
     * it, `[0, 11]` for a grid and `[0, 40]` upright.
     */
    height?: MarkSize,
    /** Draws a line along the street in dashes, longer for higher values of a column. */
    dash?: string | DashScale,
    /** Draws a line along the street as a wave, denser for higher values of a column. */
    squiggle?: string | SquiggleScale,
    /**
     * The columns of a grid, one for each cell, along the street and then across it. Each cell is a mark with its `column`, its
     * `value`, and its `level`, the share that it is of the greatest value of its column.
     * @minItems 1
     */
    cells?: string[],
    /**
     * How many cells a grid has across the street. Defaults to 1.
     * @minimum 1
     * @multipleOf 1
     */
    rows?: number,
    /**
     * How many cells a grid has along the street. Defaults to as many as its `cells` need.
     * @minimum 1
     * @multipleOf 1
     */
    columns?: number,
    /** A chart in place of a line or a bar: a `ring` at each corner, or `lines` or `dots` on each piece of street. */
    chart?: MarkChart,
}

/**
 * One layer drawn by a map.
 * @if { "type": "object" }
 * @then { "allOf": [{ "if": { "required": ["colorMapRange"] }, "then": { "not": { "required": ["colorMapDomain"] } } }, { "if": { "required": ["pickedComps"] }, "then": { "required": ["isPick"], "not": { "properties": { "isPick": { "const": false } } } } }, { "if": { "required": ["widthScale"] }, "then": { "not": { "anyOf": [{ "required": ["width"] }, { "required": ["widthBy"] }] } } }, { "if": { "required": ["widthBy"] }, "then": { "not": { "required": ["width"] } } }, { "if": { "required": ["colorMapCategoryColors"] }, "then": { "required": ["colorMapDomain"], "not": { "required": ["colorMapInterpolator"] } } }, { "if": { "required": ["replaces"] }, "then": { "required": ["layerType"], "not": { "properties": { "layerType": { "not": { "const": "windows" } } } } } }, { "if": { "required": ["mark"] }, "then": { "not": { "anyOf": [{ "required": ["width"] }, { "required": ["widthBy"] }, { "required": ["widthScale"] }, { "required": ["layerType"], "properties": { "layerType": { "const": "windows" } } }, { "required": ["isLens"], "properties": { "isLens": { "const": true }, "mark": { "type": "object", "required": ["orientation"], "properties": { "orientation": { "const": "upright" } } } } }] } } }] }
 */
export type MapLayerSpec = {
    /** Name of the table to draw, as produced by a data source or a compute pass. */
    dataRef: string,
    /**
     * Name of the layer, shown as its legend's title. It becomes the layer's id in the map, so two layers of one
     * map cannot have the same title, and a title cannot be another layer's `dataRef` in that map. Without it, the
     * layer's id is its `dataRef`. Read by the Autark adapter; the deck.gl adapter ignores it.
     * @minLength 1
     */
    title?: string,
    /** Layer opacity, from 0 to 1. */
    opacity?: number,
    /**
     * Color of the layer, as `#rrggbb`. A layer with a color is drawn in it rather than by its `getFnv` value,
     * unless `isColorMap` is `true`. Raster layers are always colored by value. Read by the Autark adapter; the
     * deck.gl adapter ignores it.
     */
    color?: HexColor,
    /**
     * Outline of a polygon layer: its color, as `#rrggbb`, or `false` to draw no outline. Read by the Autark
     * adapter, which outlines polygon layers only; the deck.gl adapter ignores it.
     */
    stroke?: HexColor | false,
    /**
     * Width of the lines of a polylines or roads layer, in the map's planar units (about meters). It replaces
     * the widths a roads layer gives each kind of road. Not with `widthBy`. Read by the Autark adapter; the deck.gl
     * adapter ignores it.
     * @exclusiveMinimum 0
     */
    width?: number,
    /**
     * Dot path to the width of each line of a roads layer, relative to `feature.properties`, in the map's planar units
     * (about meters), as `width` gives every line one: autk-map's widths by feature. A line without a positive number there
     * keeps the width of its kind of road. autk-map draws every line of a polylines layer at one width, so a table of lines
     * takes it drawn as roads, with `layerType: 'roads'`. Not with `width`. Read by the Autark adapter; the deck.gl adapter
     * ignores it.
     * @minLength 1
     */
    widthBy?: string,
    /**
     * Multiply the default widths of a roads layer by this factor.
     * @exclusiveMinimum 0
     */
    widthScale?: number,
    /**
     * Radius of each point of a points layer, in meters on the ground. The Autark adapter converts it to the
     * workspace's planar units at the middle of the layer's extent, where World Mercator, the default, stretches a
     * meter by about 1.34 at Chicago, and passes it as autk-map's `pointSize`. Without it, autk-map's radius of 64
     * planar units applies. Other layers and the deck.gl adapter ignore it.
     * @exclusiveMinimum 0
     */
    pointSize?: number,
    /** Use planar workspace units for the point radius to match autk-map directly. Defaults to ground meters. */
    pointSizeUnits?: 'meters' | 'planar',
    /** Color the layer by the value read with `getFnv`. */
    isColorMap?: boolean,
    /**
     * Show this layer's color scale in the map's legend, which otherwise shows the last layer whose colors autk-map set,
     * about the last layer colored by value. One layer of a map at most; a layer colored by value, or a raster, whose
     * legend it shows; and a map that shows its legend. The layers pick as their `isPick` says. While the map's `lens` is
     * left out, the legend shows no layer in it. Read by the Autark adapter; the deck.gl adapter ignores it.
     */
    legend?: boolean,
    /**
     * Color scheme used when `isColorMap` is set. On a vector layer, the Autark adapter colors the categories of a
     * categorical scheme in the scheme's colors, in `colorMapDomain`'s order, and a feature without the value in the
     * map's `invalidValueColor`, or as the `catchAllCategory` that gathers it. Codes written with leading zeros match as
     * written, unless the layer has no `catchAllCategory` and its first value is a number. A scheme that is not
     * categorical reads a layer whose first value reads as a number as numbers, a feature without the value as 0.
     * Without a scheme or `colorMapCategoryColors`, it
     * colors a vector layer with a `getFnv` and a `colorMapDomain`, and a raster layer with a `colorMapDomain`, in
     * `schemeObservable10`, the default scheme of a plot's categories, in the domain's order, and other layers in
     * `interpolateReds`. The deck.gl adapter draws a layer without a scheme in gray.
     */
    colorMapInterpolator?: ColorMapInterpolator,
    /**
     * The layer's own colors for a categorical value, as `#rrggbb`, one per entry of `colorMapDomain` and in its
     * order: the first color marks the first category. They take the place of a scheme, in the map and in its legend,
     * so a map can color a layer by `getFnv` in a fixed palette, for example one color per land-use class.
     * It needs `colorMapDomain` with as many entries, and it cannot be set with `colorMapInterpolator`. Read by the
     * Autark adapter for vector layers and RGB raster classes. The deck.gl adapter ignores it.
     * @minItems 1
     */
    colorMapCategoryColors?: HexColor[],
    /**
     * Ends of the layer's color scale, as `[low, high]` with low less than high. The layer is colored over this
     * range instead of its own lowest and highest values, so layers that set the same range color the same value
     * alike, in one map or in maps side by side. On a raster layer, `colorMapCenter` and `colorMapReverse` apply
     * within it, and a `transferFunction` still sets opacity from the layer's own values. A categorical scheme
     * ignores it, and it cannot be set with `colorMapDomain`. Read by the Autark adapter for raster and vector
     * layers; the deck.gl adapter ignores it.
     * @uniqueItems true
     */
    colorMapRange?: [low: number, high: number],
    /**
     * Value at the middle of a raster layer's color scale, so a diverging scheme's middle color marks it. With
     * `colorMapRange`, the scale runs from the range's low through this value to its high (a sequential scheme keeps
     * only the ends); without it, from this value less the farthest value's distance to it, to this value plus that
     * distance. A categorical scheme ignores it, and a run refuses it on a raster layer with `colorMapDomain`, whose
     * categories have no middle. Read by the Autark adapter for raster layers; other layers and the deck.gl adapter
     * ignore it.
     */
    colorMapCenter?: number,
    /**
     * Run a raster layer's color scale from its highest value to its lowest, so the scheme's first color marks the
     * highest value; with `colorMapRange`, from the range's high to its low. A categorical scheme ignores it, and a run
     * refuses it on a raster layer with `colorMapDomain`, whose order is the order of the colors: reverse the domain
     * instead. Read by the Autark adapter for raster layers; other layers and the deck.gl adapter ignore it.
     */
    colorMapReverse?: boolean,
    /**
     * How opaque a raster layer's cells are by value, as autk-map's transfer function: for example
     * `{ opacityMin: 1, opacityMax: 1 }` draws every cell with a value fully opaque. A raster drawn by codes, with a
     * categorical scheme or with a `colorMapDomain` and no scheme, ignores it: each cell it draws is opaque. Read by
     * the Autark adapter for raster layers; other layers and the deck.gl adapter ignore it.
     */
    transferFunction?: RasterTransferFunction,
    /** Legend labels. Neither adapter reads it. */
    colorMapLabels?: string[],
    /**
     * Features drawn as picked from the start, in the map's highlight color, as if the user had picked them: their
     * positions among the features the layer draws, as `map:picking` events give them. Only the layer of a map that
     * picks takes picks, which a click there changes and its `map:picking` events report, so the layer sets
     * `isPick: true`, and no later layer of its map sets it, nor does a link or a plot's `mapRef` make another layer of
     * its map pick. The plots linked to the layer select the same
     * rows. Read by the Autark adapter; the deck.gl adapter ignores it.
     */
    pickedComps?: RowPosition[],
    /**
     * Features the layer hides, by their positions among the features it draws, as `map:picking` events give them. A
     * pick of autk-map reports every feature the layer holds picked, one picked before the layer hid it too: the Autark
     * adapter leaves the features the layer hides when the pick is made out of the `map:picking` events it reports and of
     * what it hands the plots linked to the layer. Read by the Autark adapter; the deck.gl adapter ignores it.
     */
    skippedComps?: RowPosition[],
    /** How values are rescaled before coloring. */
    normalization?: { mode: NormalizationMode; lowerPercentile?: number; upperPercentile?: number },
    /**
     * How the map draws the layer's table, in place of the table's own type, among the types of its kind of geometry: a
     * table of polygons as `polygons`, `surface`, `parks`, `water` or `buildings` (each feature raised by its `height`,
     * `building:height`, `levels` or `building:levels`; a buildings layer none of whose features has one is left out of
     * the map, with a warning, unless `buildingsZeroHeight` raises them), a table of lines as `polylines` or `roads`, a
     * table of points as `points`, or as `windows` when a windows pass placed them, and a raster as `raster`. autk-map
     * draws surface, parks, water and roads layers below the others, in that order, whatever the order of `layerRefs`, but
     * for a layer with a `mark`, which lies above them all.
     * Read by the Autark adapter; the deck.gl adapter ignores it.
     *
     * `windows` draws each window of a windows pass's table upright on its wall, at its size, with a roof over the walls
     * its windows fill from corner to corner. Each row needs its point and the `center`, `normal`, `width` and `height` the
     * pass gave it, and may have any other column to color it by. A window without a value, and every roof, is drawn in
     * the map's `invalidValueColor`. A pick takes one window, and a pick of a roof takes none.
     */
    layerType?: LayerType | 'windows',
    /**
     * On a layer of `windows`, a column that its table and the map's buildings layers share, such as `building_id`, which
     * a windows pass carries with `columns`: those layers hide every building with the value of one of the windows, which
     * stand in its place. The values are compared as text. A run refuses it on any other layer, and when no buildings
     * layer of the map has the column. Read by the Autark adapter; the deck.gl adapter ignores it.
     * @minLength 1
     */
    replaces?: string,
    /**
     * Draw marks along the lines of the table, or at its points, in place of them: bars, bristles, dashes, waves, grids or
     * charts on pieces of street, as a `streets` source makes them, and circles or rings at their corners, as a `corners`
     * source does. A row can have one mark or several, each with the row's columns and those the mark adds, or none, without a
     * value or with a size of 0 or less.
     *
     * The layer's own keys color them, by any of those columns with `getFnv`: `color`, the `colorMap` keys and `legend`. A mark
     * without a value is drawn in the map's `invalidValueColor`. Marks lie above every other flat layer of the map, in the
     * order of `layerRefs`, over its basemap too, and upright ones stand among its buildings. A pick takes one mark, and
     * `pickedComps`, `skippedComps` and a `map:picking` event count marks, while a linked plot selects their rows.
     *
     * A run refuses it on a table of other shapes, and with `width`, `widthBy`, `widthScale` or `layerType: 'windows'`, and an
     * upright mark with `isLens`. Read by the Autark adapter; the deck.gl adapter refuses it.
     */
    mark?: MarkSpec,
    /**
     * Draw the parts of a buildings layer that have no height, each with a random height of 3 to 7 floors of 3.4 m (10.2
     * to 23.8 m), rather than leave them out: autk-map's `buildingsZeroHeight`. A part has no height when it has none of
     * `height`, `building:height`, `levels` and `building:levels`; a part with one of them whose height is not above its
     * minimum, such as `0`, is still left out. The heights change at each run. Read by the Autark adapter for buildings
     * layers; other layers and the deck.gl adapter ignore it.
     */
    buildingsZeroHeight?: boolean,
    /** Load the layer without drawing it. */
    isSkip?: boolean,
    /**
     * Draw the layer inside the map's `lens` alone, over the layers below it there. It is picked there alone too, and
     * around the lens the map draws as it does without the layer. The map needs a `lens`. A run refuses it on a layer of
     * buildings, windows or upright marks, which stand up, where the lens cuts what lies flat. Where a raster has no value,
     * the layers below show through: a plain area under it, in the lens too, tells the two apart. Read by the Autark
     * adapter; the deck.gl adapter ignores it.
     */
    isLens?: boolean,
    /**
     * Allow picking features on this layer. autk-map lets one layer of a map pick: the last layer that sets it, unless a
     * link or a plot's `mapRef` makes another layer of the map pick.
     */
    isPick?: boolean,
    /**
     * Columns whose values name the rows a pick on this layer selects, so an app can link
     * the selection to other tables that hold those columns. Neither adapter reads it: the
     * Autark adapter's `map:picking` events still report feature ids.
     * @minItems 1
     */
    selectFields?: string[],
    /**
     * Draw an OpenStreetMap layer table as one feature per OSM element it was built from, each with the element's tags,
     * `osm_type` and `osm_id` as its properties (and `building_id` in a buildings table, whose parts are elements of
     * their own), rather than one feature per row. A compute pass that changes the table in place leaves its elements as
     * they were: they are drawn without the pass's columns. A table that is not an OSM layer, a surface, and an OSM
     * table an update changed, an in-place `writeBack` among them, are drawn row by row, as without it. A run refuses a
     * link, in `links` or by a plot's `mapRef`, between this layer and a plot of which one reads its table one feature
     * per element and the other one per row, since their ids differ. Read by the Autark adapter only.
     */
    osmElements?: boolean,
    /**
     * Dot path to the thematic value, relative to `feature.properties` (for example `tags.highway` or `compute.result`).
     * On a layer with a `mark`, a column of a mark's row or one that the mark adds, such as the `level` of a grid's cell.
     * On a raster layer, the band to draw, by its id (`band_1`, ...) or its label (`count.noise` for a heatmap band labeled
     * `count_noise`), the first band without it; on a raster of several bands, one that names none of them is refused.
     */
    getFnv?: string,
    /**
     * Three raster bands in red, green, blue order, by ID or label. Replaces getFnv.
     * For class images, pair colorMapDomain with colorMapCategoryColors to decode the original pixels: the layer then
     * draws each class in its color, and its legend lists the classes. Load a class image with
     * `resampleMethod: 'nearest'` on its `geotiff` source: a raster of more cells than `maxRasterCells` is downsampled,
     * bilinearly by default, which blends neighboring classes into colors that match none of them. Without the
     * categories the layer is a true color image, which has no color scale, so a run refuses `legend` and
     * `isColorMap: true` on it.
     * @uniqueItems true
     */
    rgbBands?: [string, string, string],
    /** `categorical` reads the value as a string for discrete palettes; `quantitative` reads it as a number for continuous scales. Read by the deck.gl adapter; the Autark adapter ignores it. */
    getFnvType?: 'categorical' | 'quantitative',
    /**
     * Categories the layer is colored over, in order: the first takes the first color, and so on. Not with
     * `colorMapRange`, nor, on a raster layer, with `colorMapCenter` or `colorMapReverse: true`. On a vector layer
     * colored by a categorical scheme or `colorMapCategoryColors`, the Autark adapter reads the values as categories,
     * numbers too, whatever `getFnvType` says, and matches them as written, codes with leading zeros such as `'02139'`
     * too, unless the layer has no `catchAllCategory` and its first value is a number, which makes autk-map read every
     * value as a number. A feature without the value, or with one the domain does not name, is drawn as the
     * `catchAllCategory`, or, without one, in the map's `invalidValueColor`. A scheme that is not categorical reads a
     * layer whose first value reads as a number as numbers, and a feature without the value as 0. On a raster layer with a categorical scheme, it reads each cell's value as a code: a cell
     * whose code an entry names, as `'3'` names 3, takes that entry's color, and the other cells are not drawn. Without
     * a scheme or `colorMapCategoryColors`, a vector layer with a `getFnv`, and a raster layer, take
     * `schemeObservable10`, the default scheme of a plot's categories. The deck.gl adapter reads it on a layer with a
     * scheme, when `getFnvType` is `categorical` or the scheme is categorical, and draws a value it does not name in the
     * first category's color.
     */
    colorMapDomain?: string[],
    catchAllCategory?: string,
    /** Value used for features where `getFnv` resolves to nothing. Read by the deck.gl adapter; the Autark adapter ignores it. */
    defaultFnv?: string | number
}

/**
 * The columns that give the way each row of a table looks: `bearing`, with a `pitch` or level, or `vector`, one of the
 * two. North is the y axis of the workspace, which a map draws upward. A name is a dot path.
 */
interface DirectionColumns {
    /**
     * Column of the compass heading each row looks at, in degrees clockwise from north. Not with `vector`.
     * @minLength 1
     */
    bearing?: string,
    /**
     * Column of the angle each row looks at above the horizon, in degrees, from -90, straight down, to 90, straight up.
     * Without it, every row looks level. It goes with `bearing`. A map camera's own `pitch` is measured from straight
     * down instead.
     * @minLength 1
     */
    pitch?: string,
    /**
     * Column of the direction itself, `[x, y, z]` along east, north and up, of any length, such as the `normal` of a
     * windows table. A list that came as text is read too. Not with `bearing`.
     * @minLength 1
     */
    vector?: string,
}

/**
 * The way a map looks from the row it stands at, by the row's columns: `bearing`, with a `pitch` or level, or `vector`.
 * @if { "required": ["bearing"] }
 * @then { "not": { "required": ["vector"] } }
 * @else { "required": ["vector"], "not": { "required": ["pitch"] } }
 * @propertyNames {"enum": ["bearing", "pitch", "vector"]}
 */
export interface StandingDirection extends DirectionColumns {
    /** Not here: a map looks one way. */
    turns?: undefined,
}

/**
 * A place to see the map from: a row of a table, whose point is the eye, at its own height, looking the way its columns
 * say. The mouse moves on from there. Of a GeoJSON source the run finds every row, and of any other source the rows autk-db
 * kept. It puts the row's point in the CRS of the map's workspace.
 *
 * Heights are in meters, so a run refuses a workspace in degrees or in feet. World Mercator, autk-db's default, is in
 * meters, but draws a street in New York 1.32 times too wide. The place's UTM zone, which `workspaces` sets, shows it in
 * true proportions.
 * @if { "required": ["picked"] }
 * @then { "required": ["key"] }
 * @propertyNames {"enum": ["dataRef", "key", "picked", "direction", "fov"]}
 */
export type CameraStand = {
    /**
     * Name of the table of places, points whose third coordinate is the height of the eye above z = 0, in the workspace the
     * map reads its layers from.
     * @minLength 1
     */
    dataRef: string,
    /**
     * Column that names the rows, in which `picked` finds one. A name is a dot path.
     * @minLength 1
     */
    key?: string,
    /**
     * The row to stand at, by its value in the column `key`, compared as text: one value, or a list, as a selection gives
     * one, whose first value counts. Without it, or with an empty list, the table's first row. A run refuses a value no
     * row has.
     */
    picked?: string | number | Array<string | number>,
    /** The way the row looks, by its columns. */
    direction: StandingDirection,
    /**
     * Field of view: the angle the map's height spans, in degrees. Defaults to 45, autk-map's own. With the `fov` of a
     * render pass's `camera`, the square in the middle of the map is the frame the pass renders from the same place.
     * @exclusiveMinimum 0
     * @exclusiveMaximum 180
     */
    fov?: number,
}

/**
 * Where a map looks from. Each field is optional; an omitted field keeps the view that fits the map's layers.
 * Read by the Autark adapter; the deck.gl adapter ignores it.
 * @if { "anyOf": [{ "required": ["route"] }, { "required": ["standAt"] }] }
 * @then { "maxProperties": 1 }
 */
export type CameraSpec = {
    /** Frame the first layer's projected bounds before applying pitch or bearing. Flat maps only. */
    fitBounds?: boolean,
    /** A street drive, turn and rise to an overview. Replaces all other camera fields. */
    route?: CameraRoute,
    /** Stand at a row of a table and look its way. Replaces all other camera fields. Flat maps only. */
    standAt?: CameraStand,
    /**
     * Web Mercator zoom as in AutkMap.setView, using 256 CSS pixel tiles. Each level doubles the scale.
     * Omit to keep the fitted distance.
     * @minimum 0
     * @maximum 30
     */
    zoom?: number,
    /**
     * Tilt from straight down, in degrees, less than 90: at 90 the eye would sit on the ground, edge-on to the map's flat
     * layers, and the map could not pan.
     * @minimum 0
     * @exclusiveMaximum 90
     */
    pitch?: number,
    /**
     * Compass heading the view faces, in degrees clockwise from north: the map turns around the point it looks at.
     * @minimum 0
     * @maximum 360
     */
    bearing?: number,
    /**
     * The point the view looks at, as `[longitude, latitude]` in degrees (WGS84). The run puts it in the CRS of the
     * map's workspace, and the eye turns around it as `pitch` and `bearing` say. Without it, the middle of the view that
     * fits the map's layers. Read by the Autark adapter only.
     */
    center?: [longitude: Longitude, latitude: Latitude],
    /**
     * A camera tour: steps the view takes one after another once the map is drawn, each over its own `seconds`, from
     * the view the other fields set. The run does not wait for it. Read by the Autark adapter only.
     */
    motion?: CameraMotionStep[],
}

/**
 * A route on a flat map. Distances are in workspace units, coordinates in WGS84 degrees. Once the map is drawn, the
 * camera drives along `path` at `eyeHeight` above z = 0, turns at its end toward the middle of the overview, and rises
 * to the overview, looking north at its middle. The route is the map's tour in `grammar.tours`: its `replay()` plays it
 * again, and a drag, scroll or key press on the map stops it. A run refuses a route on a map with `terrain`, in a CRS
 * autk-core does not support, or without a layer.
 */
export type CameraRoute = {
    /**
     * The street to drive, as two or more `[longitude, latitude]` points in degrees (WGS84), in driving order. A point
     * equal to the one before it is skipped, and a path without any length is refused.
     * @minItems 2
     */
    path: [longitude: Longitude, latitude: Latitude][],
    /** Overview bounds, defaulting to the map's fitted bounds. */
    bbox?: [west: Longitude, south: Latitude, east: Longitude, north: Latitude],
    /**
     * Seconds the drive along `path` takes, easing in and out. Defaults to 42.
     * @exclusiveMinimum 0
     */
    driveSeconds?: number,
    /**
     * Seconds the turn at the end of `path` takes, from the path's heading to the middle of the overview. Defaults to 8.
     * @exclusiveMinimum 0
     */
    turnSeconds?: number,
    /**
     * Seconds the rise from the street to the overview takes, after the turn. Defaults to 20.
     * @exclusiveMinimum 0
     */
    riseSeconds?: number,
    /**
     * Height of the eye above z = 0 during the drive and the turn, in workspace units: the eye looks at a point 3 units
     * higher. Defaults to 12.
     * @exclusiveMinimum 0
     */
    eyeHeight?: number,
    /**
     * How far ahead the eye looks during the drive, in workspace units. Its heading follows the path over the same
     * distance, which smooths the path's bends. Defaults to 45.
     * @exclusiveMinimum 0
     */
    lookAhead?: number,
}

/**
 * One step of a camera tour. `amount` is in the unit of the camera field of the same name: `zoom` levels, each of which
 * halves the eye's distance (zooming out when negative); `pitch` degrees of tilt, away from straight down when positive;
 * `bearing` degrees of heading, clockwise when positive. `roll` turns the view around its line of sight, by `amount`
 * degrees: when positive, the direction at the top of the view turns clockwise, so a roll of a view that looks straight
 * down turns its heading as `bearing` does, and a roll of a tilted view banks it.
 * @if { "not": { "properties": { "type": { "const": "pitch" } } } }
 * @then { "not": { "required": ["pan"] } }
 */
export type CameraMotionStep = {
    /** What the step changes: `zoom`, `pitch`, `bearing` or `roll`. */
    type: 'zoom' | 'pitch' | 'bearing' | 'roll',
    /** How much the step changes it, in the unit of its `type`. */
    amount: number,
    /**
     * How long the step takes, in seconds, greater than 0: the view eases in and out of it.
     * @exclusiveMinimum 0
     */
    seconds: number,
    /**
     * With a `pitch` step only: how far the point the view turns around moves during the step, in workspace units,
     * toward the top of the view when positive.
     */
    pan?: number,
}

/**
 * The ground of a map in 3D, raised to the heights a raster band gives. The map's `camera` looks at that ground, at its
 * height, and keeps the eye's distance above it, and a camera tour turns the view around it. A run refuses it in a
 * workspace whose CRS autk-map knows but is not projected in meters, such as `'EPSG:4326'`'s degrees: autk-map raises
 * a terrain only in a projected CRS, and turns the heights from meters into its unit, where the camera reads them as
 * they are. In a workspace whose CRS autk-map does not know, such as `'EPSG:2263'` (see `WorkspaceSpec`), the ground
 * takes the heights as they are, in the CRS's units, and a run refuses a CRS whose unit spans more than 1000 m on the
 * ground at the middle of the raster, an angle, such as `'EPSG:4258'`'s degrees. Read by the Autark adapter; the
 * deck.gl adapter ignores it.
 * @if { "required": ["tileSource"] }
 * @then false
 */
export type TerrainSpec = {
    /**
     * Name of the raster table whose band gives the ground's height in each of its cells, in the workspace's units, such
     * as a `geotiff` source of an elevation model in meters. It is a table of the map's workspace. A cell without a value
     * lies at height 0.
     * @minLength 1
     */
    dataRef: string,
    /**
     * The band of heights, by its id (`band_1`, ...) or its label, as a raster layer's `getFnv` names one. Defaults to the
     * first band. On a raster of several bands, a band that names none of them is refused.
     * @minLength 1
     */
    band?: string,
}

/**
 * Streaming elevation from the Autark Terrarium preset.
 * @if { "required": ["tileSource"] }
 * @then { "not": { "anyOf": [{ "required": ["dataRef"] }, { "required": ["band"] }] } }
 */
export type TerrainTileSpec = {
    /**
     * The elevation tiles that raise the ground, fetched as the camera moves: `awsTerrarium`, the Terrarium PNG tiles of
     * AWS's open elevation data (Mapzen), zoom levels 0 to 15, heights in meters. A run refuses them in a CRS autk-core
     * does not support or that is not projected in meters, and on a map with neither a layer nor a `camera` with both
     * `center` and `zoom`, which place the tiles. The `camera` is set before the tiles load, and follows their ground
     * as they load. Read by the Autark adapter only.
     */
    tileSource: 'awsTerrarium',
}

/**
 * The colors of a map style of the spec's own, each `#rrggbb`: the background, and the color of each kind of layer
 * drawn in one color. autk-map takes a style only whole, so each of the nine is given. Read by the Autark adapter; the
 * deck.gl adapter ignores it.
 */
export type MapStyleColors = {
    /** The map's background, where no layer is drawn. */
    background: HexColor,
    /** Surface layers: the ground of an area. */
    surface: HexColor,
    /** Parks layers. */
    parks: HexColor,
    /** Water layers. */
    water: HexColor,
    /** Roads layers. */
    roads: HexColor,
    /** Buildings layers. */
    buildings: HexColor,
    /** Points layers. */
    points: HexColor,
    /** Polylines layers. */
    polylines: HexColor,
    /** Polygons layers. */
    polygons: HexColor,
}

/** Ready-made tile sources of a basemap. */
export type BasemapPreset = 'esriWorldImagery' | 'openStreetMap' | 'osmLight' | 'osmDark';

/** A web map tile source of a basemap that is not a preset. */
export type BasemapSource = {
    /**
     * URL with `{z}`, `{x}` and `{y}` placeholders (`{reverseY}` for a source that counts rows from the south), and
     * `{s}` for a subdomain. For a server that is asked for a box, such as a WMS server or an ArcGIS image service,
     * `{bbox-epsg-3857}` names the tile by its edges, instead of these numbers or beside them: west, south, east and
     * north in EPSG:3857 meters, separated by commas. Ask such a server for an image in EPSG:3857 of `tileSize` by
     * `tileSize` pixels. The edges need an autk-map that knows them: 5.0.0 refuses them as an unknown placeholder.
     * @minLength 1
     */
    urlTemplate: string,
    /** Credit the provider asks for. It is shown on the map. */
    attribution: string,
    /** Smallest zoom level the source serves. Defaults to 0. */
    minZoom?: number,
    /** Largest zoom level the source serves. Defaults to 19. */
    maxZoom?: number,
    /** Tile edge in pixels. Defaults to 256. */
    tileSize?: number,
    /** Subdomains substituted for `{s}`, one letter each (for example `abcd`). Needed when the template uses `{s}`. */
    subdomains?: string,
}

/**
 * Web map tiles drawn under a map's layers, fetched as the camera moves. With `isPick`, people select them.
 * @if { "required": ["pickedComps"] }
 * @then { "required": ["isPick"], "not": { "properties": { "isPick": { "const": false } } } }
 */
export type BasemapSpec = {
    /**
     * Where the tiles come from: a preset (`esriWorldImagery` for satellite and aerial imagery, `openStreetMap`, and
     * `osmLight` and `osmDark`, the OpenStreetMap tiles muted light or dark) or a source of your own. Each provider sets its own terms of use, and the attribution stays
     * visible on the map. The Autark adapter refuses a source autk-map does not load, such as a `urlTemplate` that names
     * its tiles neither by `{z}`, `{x}` and `{y}` nor by their edges, `{bbox-epsg-3857}`.
     */
    source: BasemapPreset | BasemapSource,
    /**
     * Name of the basemap in the map's layer list, where it can be hidden and shown, and in its `map:picking` events. It
     * cannot be another layer's title or `dataRef` in that map. Defaults to `Basemap`.
     * @minLength 1
     */
    title?: string,
    /**
     * Opacity from 0 to 1. Defaults to 1.
     * @minimum 0
     * @maximum 1
     */
    opacity?: number,
    /**
     * Let people select tiles of the basemap, as a layer's `isPick` lets them pick its features. Defaults to `false`. A
     * double-click selects every tile of zoom `pickZoom` inside the tile the map draws under the pointer, or drops them
     * when they are all selected. The map marks the selected tiles in its `highlightColor`. Each `map:picking` event has
     * the basemap's `title` as its `layerId` and gives the number of every selected tile: `y * 2 ** pickZoom + x` for the
     * tile in column `x` and row `y`, counted as in `pickedComps`. One layer of a map picks, and the basemap counts as the
     * first: a layer that sets `isPick`, or that a link or a plot's `mapRef` makes pick, takes the picks from it. A run
     * refuses it on a map with `terrain`, and, unless a layer picks instead, with an autk-map whose tiles cannot be
     * selected, such as 5.0.0. Read by the Autark adapter; the deck.gl adapter ignores it.
     */
    isPick?: boolean,
    /**
     * Tiles selected from the start, as if the user had selected them, by their numbers, at most 1,048,576. Defaults to
     * none. At zoom `pickZoom` the world is `2 ** pickZoom` columns of tiles wide, counted from 0 at 180 degrees west, and
     * as many rows high, counted from 0 in the north, as the `{x}` and `{y}` of a `urlTemplate` count them. The tile in
     * column `x` and row `y` has the number `y * 2 ** pickZoom + x`, as in `map:picking` events. It needs `isPick: true`
     * on the basemap, so it also needs a map without `terrain`, and an autk-map whose tiles can be selected, which those
     * of 5.0.0 cannot. A run refuses it when a layer of the map picks instead, by its `isPick`, a link or a plot's
     * `mapRef`. Read by the Autark adapter; the deck.gl adapter ignores it.
     */
    pickedComps?: TileNumber[],
    /**
     * Zoom of the tiles people select, a whole number from 0 to 26: each zoom splits the tiles of the one before into
     * four. Defaults to the source's `maxZoom`, 19 for a preset, or to 26 for a source that goes past it. The map draws
     * the tiles of whatever zoom suits its view, and a double-click on one takes every tile of `pickZoom` inside it, or,
     * once the map is zoomed in past `pickZoom`, the one around it. A selection holds at most 1,048,576 tiles, as many as
     * lie in a tile ten zooms coarser than `pickZoom`, so a double-click from farther out than that changes nothing. The
     * number of a tile, `y * 2 ** pickZoom + x`, is counted at this zoom (see `pickedComps`). It has no effect where tiles
     * cannot be selected: on a map with `terrain`, which refuses `isPick`, and in an autk-map such as 5.0.0. Read by the
     * Autark adapter; the deck.gl adapter ignores it.
     * @minimum 0
     * @maximum 26
     * @multipleOf 1
     */
    pickZoom?: number,
}

/**
 * The floating controls autk-map shows on a map, set apart: the menu and legend default to visible. The selection editor
 * is opt-in. The "made with autark" credit stays. A run refuses another key, and a value that is not `true` or `false`.
 * @propertyNames {"enum": ["menu", "legend", "selection"]}
 */
export type MapUiSpec = {
    /** Enable the named selection editor. Defaults to false. */
    selection?: boolean,
    /**
     * The menu of the map's layers, at the map's top left, where each layer can be hidden and shown. Defaults to
     * `true`.
     */
    menu?: boolean,
    /**
     * The legend, at the map's bottom right, which shows the color scale of one layer (see a layer's `legend`). Defaults
     * to `true`.
     */
    legend?: boolean,
}

/**
 * A named control. Its initial value overrides the static setting for its target. The controls of a map show in its
 * element of the grammar's `controls` target, and a run without that target applies their values alone. A map takes
 * one control for each target and layer.
 */
export type MapParam = {
    /**
     * Label of the control, unique among the map's controls.
     * @minLength 1
     */
    name: string,
    /** A slider of the layer's opacity, from 0, transparent, to 1, opaque. */
    target: 'opacity',
    /**
     * Layer the control sets, by its `title`, else its `dataRef`.
     * @minLength 1
     */
    layer: string,
    /**
     * Opacity the layer starts with, from 0 to 1.
     * @minimum 0
     * @maximum 1
     */
    value: number,
} | {
    /**
     * Label of the control, unique among the map's controls.
     * @minLength 1
     */
    name: string,
    /** A checkbox that shows or hides the borders of the layer's polygons. */
    target: 'showBorders',
    /**
     * Layer the control sets, by its `title`, else its `dataRef`.
     * @minLength 1
     */
    layer: string,
    /** Whether the layer starts with its borders shown. */
    value: boolean,
} | {
    /**
     * Label of the control, unique among the map's controls.
     * @minLength 1
     */
    name: string,
    /** A menu of autk-map's styles, which colors the whole map, as the map's `style` names one. */
    target: 'style',
    /** Style the map starts with. */
    value: 'google' | 'apple' | 'osm' | 'light' | 'dark',
}

/** A closed polygon in longitude, latitude order. */
export type NamedRegionSpec = {
    /**
     * Name of the region, unique among the names of the map's `regions` and `flows`. A flow names its regions by it.
     * @minLength 1
     */
    name: string,
    /** Color the region is filled with, at 24% opacity, `#rrggbb`. */
    color: HexColor,
    /**
     * Outline of the region, as `[longitude, latitude]` points in degrees (WGS84), at least four, the last equal to the
     * first.
     * @minItems 4
     */
    ring: [number, number][],
}

/** A directed link between named regions with two arrow anchors. */
export type NamedFlowSpec = {
    /**
     * Name of the flow, unique among the names of the map's `regions` and `flows`.
     * @minLength 1
     */
    name: string,
    /**
     * Color of the flow's named selection in autk-map, `#rrggbb`. autk-map draws every flow's arrow in `#0f172a`,
     * whatever this color is.
     */
    color: HexColor,
    /** `name` of the region the flow leaves, where a matching trip starts. */
    from: string,
    /** `name` of the region the flow enters, where a matching trip ends. */
    to: string,
    /**
     * Tail of the arrow, as `[longitude, latitude]` in degrees (WGS84). It places the arrow only: trips match by their
     * regions.
     */
    a: [number, number],
    /** Head of the arrow, as `[longitude, latitude]` in degrees (WGS84). */
    b: [number, number],
}

/** Endpoint columns in longitude, latitude order. The limit applies only to drawn pairs. */
export type FlowDataSpec = {
    /** Trip columns for the linked pickup-hour and duration charts and average fare in USD. */
    tripSummary?: {
        /**
         * Column of each trip's pickup hour in local time, a whole number from 0 to 23. The first chart counts the trips
         * of each hour, and brushing it filters the duration chart, the summary line and the trips the map draws. A run
         * refuses a table with a trip of another hour.
         * @minLength 1
         */
        hour: string,
        /**
         * Column of each trip's duration in seconds, 0 or more. The second chart counts the trips in bins of 5 minutes,
         * the last for 30 minutes and more. A run refuses a table with a trip of another duration.
         * @minLength 1
         */
        durationSeconds: string,
        /**
         * Column of each trip's fare in US dollars, a number. The summary line gives the average fare of the matching
         * trips. A run refuses a table with a trip of another fare.
         * @minLength 1
         */
        fareUsd: string,
    },
    /**
     * Name of the table of trips, as produced by a data source. The run reads its endpoint columns once; run the spec
     * again after changing its rows.
     * @minLength 1
     */
    dataRef: string,
    /** Columns of each trip's origin, `[longitude, latitude]`, numbers in degrees (WGS84). */
    origin: [string, string],
    /** Columns of each trip's destination, `[longitude, latitude]`, numbers in degrees (WGS84). */
    destination: [string, string],
    /**
     * Most matching trips drawn as points, the first in table order: a whole number of at least 1. Defaults to 2500.
     * `getFlowRows` lists every match.
     * @minimum 1
     * @multipleOf 1
     */
    limit?: number,
}

/**
 * What the map measures of the buildings the user picks, by double-click, on a buildings layer with `isPick: true`. The
 * result shows in the map's element of the grammar's `controls` target, and `getBuildingAnalysis` returns it. Keys name
 * drawn layer IDs, a layer's `title`, else its `dataRef`. Read by the Autark adapter only.
 */
export type BuildingAnalysisSpec = {
    /**
     * Counts the picked buildings and summarizes their heights, read from OpenStreetMap tags: `height` or
     * `building:height` in meters, else 3 m per level of `building:levels` or `levels`, the largest of the building and
     * its parts. A building without them counts 20 m in the average. A hover shows each building's name and height.
     */
    type: 'summary',
    /** Layer ID of the buildings, a pickable `buildings` layer. */
    buildings: string,
} | {
    /**
     * Renders the map's buildings, with autk-compute, from a vertical line of viewpoints through the picked building,
     * about one each 3.4 m of its height with 36 directions each, and colors every other building by the share of the
     * samples that see it.
     */
    type: 'visibility',
    /** Layer ID of the buildings, a pickable `buildings` layer. */
    buildings: string,
} | {
    /**
     * Scores the windows of the picked building, on 10 floors, by what each sees with autk-compute: 0.2 times its share
     * of water, plus 0.35 times its share of parks, plus 0.45 times its share of sky. The windows are drawn in place of
     * the building, as the layer `selected_building_windows`, colored by score.
     */
    type: 'viewScore',
    /** Layer ID of the buildings, a pickable `buildings` layer. */
    buildings: string,
    /** Layer ID of a `parks` layer, whose features the windows see as parks. */
    parks: string,
    /** Layer ID of a `water` layer, whose features the windows see as water. */
    water: string,
}

/**
 * A lens: a rectangle on the ground, outlined on the map, that people drag, by its inside to move it and by a side or a
 * corner to resize it. The map draws its layers with `isLens` inside the lens alone, so a second variable is read in its
 * place without a second map. A drag draws the map again and runs nothing. The lens stays on its ground as the view
 * zooms, turns and tilts, and lies on a `terrain`. A run refuses it with an autk-map that has no lens, such as 5.0.0.
 * @if { "type": "object", "required": ["bbox"] }
 * @then { "not": { "required": ["dataRef"] } }
 * @else { "required": ["dataRef"] }
 * @propertyNames {"enum": ["bbox", "dataRef", "isSkip"]}
 */
export type LensSpec = {
    /**
     * Where the lens starts, as `[west, south, east, north]` in degrees (WGS84), with west less than east and south less
     * than north. The lens is upright in the CRS of the map's workspace: in one where parallels slant, such as a UTM zone,
     * it is the rectangle around the box. Not with `dataRef`.
     */
    bbox?: [west: Longitude, south: Latitude, east: Longitude, north: Latitude],
    /**
     * Name of the table whose extent the lens starts at, such as a region a person drew or a raster, in the workspace the
     * map reads its layers from. No layer needs to draw it. A GeoJSON source's table counts whole, also where autk-db cut
     * it to the first one it loaded. With a table without a shape, the map has no lens. Not with `bbox`.
     * @minLength 1
     */
    dataRef?: string,
    /** Leave the lens out, and with it the layers in it. Defaults to `false`. */
    isSkip?: boolean,
}

/**
 * The `id` of a map.
 * @minLength 1
 */
type MapName = string;

/**
 * A map view.
 */
export type MapSpec = {
    /**
     * Named regions drawn over the map, each a named selection of autk-map. With `flowData` and no `flows`, a trip
     * matches when either of its ends lies in a region, on its boundary included. With `showUi: { selection: true }`
     * the user can move, add and delete them, and `flowData` follows. A run refuses them in a CRS autk-core does not
     * support. Read by the Autark adapter only.
     */
    regions?: NamedRegionSpec[],
    /**
     * Directed flows between `regions`, each drawn as an arrow. With `flowData`, a trip matches when its origin lies in a
     * flow's `from` region and its destination in its `to` region. A run refuses them in a CRS autk-core does not
     * support. Read by the Autark adapter only.
     */
    flows?: NamedFlowSpec[],
    /**
     * Trips of a table, drawn as points at the origins and destinations of the trips the `regions` and `flows` match, in
     * two layers of the map, `flow-origins` and `flow-destinations`, which no other layer may take. Without regions or
     * flows it draws no points, and `getFlowRows` returns `undefined`; with them, `getFlowRows` lists every matching row,
     * past `limit` too. A run refuses it in a CRS autk-core does not support. Read by the Autark adapter only.
     */
    flowData?: FlowDataSpec,
    /** What the map measures of the buildings the user picks. Read by the Autark adapter only. */
    buildingAnalysis?: BuildingAnalysisSpec,
    /** Live map controls in display order. Layer targets name the layer title or, without one, its dataRef. */
    params?: MapParam[],
    /**
     * Name of the map, which a link in `links` uses as its `target`. Unique among the ids of the maps and plots.
     * @minLength 1
     */
    id?: string,
    /** Workspace the map reads its layers' tables from. */
    workspace?: WorkspaceName,
    /**
     * Map style: the name of one of autk-map's styles, such as `apple`, its default, or `light` (a name autk-map does not
     * know draws in `apple`), or the colors of a style of the spec's own. A layer with a `color` is drawn in it instead,
     * and a layer colored by value in its scheme. Read by the Autark adapter; the deck.gl adapter ignores it.
     */
    style?: string | MapStyleColors,
    /**
     * The color of the features the map draws as picked, by the user, a layer's `pickedComps`, a link or a call such as
     * `highlightOnMap`, `#rrggbb`, and of the selected tiles of its basemap. Each map has its own; autk-map's is
     * `#5dade2`. Read by the Autark adapter; the deck.gl adapter ignores it.
     */
    highlightColor?: HexColor,
    /**
     * The color of the features of a layer colored by value whose value autk-map cannot color, `#rrggbb`: on a layer of
     * numbers, a feature without the value or with one that does not read as a finite number (`null` and an empty string
     * read as 0); on a layer of categories, a feature without the value or with a category outside its `colorMapDomain`.
     * A number outside the scale takes the color of the scale's nearer end. Each map has its own; autk-map's is
     * `#ffffff`. Read by the Autark adapter; the deck.gl adapter ignores it.
     */
    invalidValueColor?: HexColor,
    /**
     * Whether autk-map shows its floating controls on the map: the menu of its layers and the legend. `false` hides them,
     * and the "made with autark" credit stays. Defaults to `true`. An object sets each control apart: one it sets to
     * `false` is hidden and the menu and legend default to visible, so `{ legend: false }` hides the legend and keeps the menu. Read
     * by the Autark adapter; the deck.gl adapter ignores it.
     */
    showUi?: boolean | MapUiSpec,
    /** Where the map looks from. */
    camera?: CameraSpec,
    /**
     * A 3D ground from tiles or an elevation raster. For a raster, autk-map raises the ground the raster covers to its heights, drapes the map's
     * flat layers over it, stands its buildings on it, and fits the view to it, from which `camera` moves. Read by the
     * Autark adapter; the deck.gl adapter ignores it.
     */
    terrain?: TerrainSpec | TerrainTileSpec,
    /**
     * Web map tiles drawn under the layers. autk-map places them from the map's origin, which the first layer of a table
     * sets, else the raster terrain or an explicit camera center and zoom. autk-map draws them in the CRS of
     * the map's workspace, as it draws the layers, each tile projected into it, so a run also refuses a basemap on a map
     * whose workspace is in a CRS autk-core does not know, such as `EPSG:2263`. Read by the Autark adapter; the deck.gl
     * adapter ignores it.
     */
    basemap?: BasemapSpec,
    /**
     * A lens people drag over the map, which shows the layers with `isLens`: where it starts, or the `id` of another map
     * of the specification, whose lens it is too. Maps that share a lens show it at one place, and a drag on any of them
     * moves it on all. They read one `workspace`, and the map named gives the lens its place. Read by the Autark adapter;
     * the deck.gl adapter ignores it.
     */
    lens?: LensSpec | MapName,
    /** Layers to draw, bottom first. Each names a table with `dataRef`. */
    layerRefs: MapLayerSpec[]
}

/**
 * A d3-format specifier, such as `~s`, `,d`, `.2f` or `.0%`: d3-format's
 * `[[fill]align][sign][symbol][0][width][,][.precision][~][type]`.
 * @pattern ^(?:.?[<>=^])?[-+( ]?[$#]?0?\d*,?(?:\.\d+)?~?[a-zA-Z%]?$
 */
type TickFormat = string;

/**
 * A row of a table as a view draws it: its position among the rows the view draws, from 0.
 * @minimum 0
 * @multipleOf 1
 */
type RowPosition = number;

/**
 * A tile of a basemap, by its number among the tiles of the basemap's `pickZoom`: `y * 2 ** pickZoom + x`, for the tile
 * in column `x` and row `y`.
 * @minimum 0
 * @multipleOf 1
 */
type TileNumber = number;

/**
 * A plot's width or height in pixels, above 0.
 * @exclusiveMinimum 0
 */
type PlotPixels = number;

type PlotCoordinate = number | string;
type PlotInterval = [PlotCoordinate, PlotCoordinate];
type PlotDomain = {
    /**
     * Two increasing finite numbers, the ends of an axis of numbers, or the categories of an axis of categories, each
     * once, in the order the axis draws them.
     */
    domain: [number, number] | string[],
};

/**
 * A condition on a column of the plot's table: the plot draws only the rows that meet it, tested before its transform.
 */
export type PlotFilter = {
    /** Column to test, by name. A dot path reads a value nested in a column. */
    attribute: string,
} & (
    {
        /** `==` keeps the rows whose value is `value`, `!=` those whose value is not, both compared as strings. */
        op: '==' | '!=',
        /** Value to compare with. */
        value: PlotCoordinate,
    }
    | {
        /** Compares numbers: a row whose value is not a finite number fails. */
        op: '>' | '>=' | '<' | '<=',
        /** Number to compare with. */
        value: number,
    }
    | {
        /** `in` keeps the rows whose value is in `value`, `not-in` those whose value is not, compared as strings. */
        op: 'in' | 'not-in',
        /** Values to look for the row's value among. */
        value: PlotCoordinate[],
    }
);

/**
 * A reference mark drawn with a plot: a line, a point or a band at values of its axes. It adds no data, selects
 * nothing, and leaves the axes' domains as they are.
 */
export type PlotAnnotation = {
    /**
     * Name of the mark, unique among the plot's annotations.
     * @minLength 1
     */
    id: string,
    /** Text drawn by the mark, at a font size of 11 pixels, in its color. */
    label?: string,
    /** CSS color of the mark and its label. Defaults to the series' color for a point on a series, else `#45566f`. */
    color?: string,
} & (
    {
        /** A line across the plot, at `x` on the x axis. */
        type: 'line',
        /** Where on the x axis: a number on an axis of numbers, a category on an axis of categories. */
        x: PlotCoordinate,
    } | {
        /** A line across the plot, at `y` on the y axis. */
        type: 'line',
        /** Where on the y axis: a number on an axis of numbers, a category on an axis of categories. */
        y: PlotCoordinate,
    }
    | {
        /** A line fit to the points the plot draws, on x and y axes of numbers, as a scatterplot or bubble chart has. */
        type: 'line',
        /** `linear`: the least squares line. */
        fit: 'linear',
    }
    | {
        /** A point at `x` and `y`. */
        type: 'point',
        /** Where on the x axis: a number on an axis of numbers, a category on an axis of categories. */
        x: PlotCoordinate,
        /** Where on the y axis: a number on an axis of numbers, a category on an axis of categories. */
        y: PlotCoordinate,
    }
    | {
        /** A point on the mark of a series, at the category `x`, on a plot with `series`. */
        type: 'point',
        /** Category on the x axis. */
        x: string,
        /** Value of the plot's `series` column that names the series. */
        series: string,
    }
    | {
        /** A band across the plot, between two values of the x axis. */
        type: 'band',
        /** Ends of the band on the x axis: numbers on an axis of numbers, categories on an axis of categories. */
        x: PlotInterval,
    } | {
        /** A band across the plot, between two values of the y axis. */
        type: 'band',
        /** Ends of the band on the y axis: numbers on an axis of numbers, categories on an axis of categories. */
        y: PlotInterval,
    }
);

/**
 * A group of columns, as one entry of `axis`: every column of the table whose name starts with `startsWith`, in the
 * table's order, each titled by what follows `startsWith` in its name, or by its whole name when two titles would be
 * alike. The run finds the columns in the table's rows, so a column the data gains is drawn too. A column that `axis`
 * names itself, or that an earlier group holds, is not drawn twice. A run refuses a group no column is in.
 */
interface ColumnGroup {
    /**
     * Text the names of the group's columns start with, such as `share_`. A name is a dot path, so `measure.` takes every
     * column under `measure`.
     * @minLength 1
     */
    startsWith: string,
    /**
     * Columns the group leaves out, each by what follows `startsWith` in its name: `['water']` leaves out `share_water`. A
     * name the table lacks is no error.
     */
    except?: string[],
}

/**
 * A group of columns of parallel coordinates, each an axis of its own: every column of the table whose name starts with
 * `startsWith`, in the table's order, titled by what follows. Read by the Autark adapter only.
 * @propertyNames {"enum": ["startsWith", "domain", "except"]}
 */
export interface AxisGroup extends ColumnGroup {
    /**
     * Ends of every axis of the group, `[low, high]` with low less than high, so that one height on each means one value.
     * Without it, each axis runs from its own column's lowest value to its highest. An axis `scales.dimensions` names
     * keeps the domain given there.
     * @uniqueItems true
     */
    domain?: [low: number, high: number],
}

/**
 * A group of a table's columns: every column whose name starts with `startsWith`, in the table's order, its header what
 * follows. Read by the Autark adapter only.
 * @propertyNames {"enum": ["startsWith", "except"]}
 */
export interface TableColumnGroup extends ColumnGroup {
    /** Not on a table, whose columns have no ends. */
    domain?: undefined,
}

export interface PlotBase<Axis = string[]> {
    /**
     * Column grouping a scatter, bubble, bar or reduce-series line chart on shared scales. Read by the Autark adapter
     * only.
     */
    series?: string,
    /**
     * Domains of the plot's axes, in place of those its rows give: increasing numeric bounds or ordered category keys.
     * Read by the Autark adapter only.
     */
    scales?: {
        /** Domain of the x axis. */
        x?: PlotDomain,
        /** Domain of the y axis. */
        y?: PlotDomain,
        /** Domains of the axes of parallel coordinates, keyed by their columns. */
        dimensions?: Record<string, PlotDomain>,
    },
    /** All conditions must hold before the transform runs. Read by the Autark adapter only. */
    filter?: PlotFilter | PlotFilter[],
    /**
     * Rank bars or slices by value after transformation, and keep the `k` of highest value. Bar, pie and donut charts
     * only, and not with `series`. Read by the Autark adapter only.
     */
    topK?: {
        /**
         * How many bars or slices to keep: those of highest value, the value the plot draws them by. At least 1.
         * @type integer
         * @minimum 1
         */
        k: number,
        /**
         * Gathers the bars or slices past `k` into one more, instead of dropping them: `true` labels it `Others`, and a
         * string labels it with the string. Defaults to `false`.
         */
        others?: boolean | string,
    },
    /**
     * Reference marks drawn over the finished chart. Bar, scatter, bubble and line charts only. Read by the Autark
     * adapter only.
     */
    annotations?: PlotAnnotation[],
    /**
     * Name of the plot, which a link in `links` uses as its `source`. Unique among the ids of the maps and plots.
     * Without it a plot is known by its `dataRef`, so two plots of one table need ids: a run refuses two plots known
     * by one name.
     * @minLength 1
     */
    id?: string,
    /** Name of the table to plot. */
    dataRef: string,
    /** Workspace the table is read from. */
    workspace?: WorkspaceName,
    /**
     * Columns to plot, in axis order. At least one is required. On parallel coordinates and tables, an entry can also be
     * a group of columns, such as `{ startsWith: 'share_' }`.
     * @minItems 1
     */
    axis: Axis,
    /**
     * Column whose values color the marks: a scatter plot's points, a bar chart's bars, and the lines of parallel
     * coordinates, which a click on an axis's title colors by that axis instead on a plot with `events`. When every
     * value is a number, or a string that reads as one, the marks take `colorMapInterpolator`'s scheme; otherwise the
     * values are categories, and take `categoricalColorMapInterpolator`'s. Parallel coordinates with `events` color
     * categories in autk-plot's own scheme, `schemeObservable10`, and do not read `categoricalColorMapInterpolator`:
     * autk-plot keeps one scheme for every axis a click colors the lines by. A heat matrix colors its cells by their
     * values, which `@transform` names. Line charts and tables color no mark by value.
     */
    color?: string,
    /**
     * Color scheme of marks colored by numbers: a sequential or diverging `interpolate*` scheme, `interpolateReds` by
     * default. The scale's low end takes the scheme's first color and its high end its last: the lowest and highest
     * values, unless `colorMapRange` or `normalization` sets them. A categorical `scheme*` name is refused, since
     * categories take `categoricalColorMapInterpolator`. Read by the Autark adapter; the deck.gl adapter ignores it.
     */
    colorMapInterpolator?: ContinuousColorMapInterpolator,
    /**
     * Color scheme of marks colored by categories: a categorical `scheme*` scheme, `schemeObservable10` by default.
     * The categories take the scheme's colors in the order they first appear, or in `colorMapDomain`'s order, and those
     * past the scheme's last color take that one. A sequential or diverging `interpolate*` name is refused. Parallel
     * coordinates with `events` do not read it. Read by the Autark adapter; the deck.gl adapter ignores it.
     */
    categoricalColorMapInterpolator?: CategoricalColorMapInterpolator,
    /**
     * How the ends of the color scale of numbers are found: `minMax`, the default, takes the lowest and highest
     * values; `percentile` takes the values at the `lowerPercentile` and `upperPercentile` percentiles, 2 and 98 when
     * it gives neither, else 0 and 100 for the one it leaves out. Categories ignore it. A map layer's `normalization`
     * reads the same way. Read by the Autark adapter; the deck.gl adapter ignores it.
     */
    normalization?: MapLayerSpec['normalization'],
    /**
     * Ends of the color scale of numbers, as `[low, high]` with low less than high. The plot is colored over this range
     * instead of its lowest and highest values, so plots and map layers that set the same range color the same value
     * alike. Values that are categories ignore it, as a layer with a categorical scheme does, and it cannot be set with
     * `colorMapDomain`. Read by the Autark adapter; the deck.gl adapter ignores it.
     * @uniqueItems true
     */
    colorMapRange?: [low: number, high: number],
    /**
     * Categories the plot is colored over, in order: the first takes the categorical scheme's first color, and so on.
     * The values are read as categories, numbers too, and a mark whose value is not among them is drawn in the mark
     * color. It cannot be set with `colorMapRange`. Read by the Autark adapter; the deck.gl adapter ignores it.
     */
    colorMapDomain?: string[],
    /**
     * Color of the marks that are neither colored by value nor selected, as `#rrggbb`: `#bfbfbf` by default. autk-plot
     * keeps one mark color for the page, so every plot it draws there takes it: a run refuses two plots that set
     * different ones, and a run whose plots set none gives back autk-plot's. Read by the Autark adapter; the deck.gl
     * adapter ignores it.
     */
    markColor?: HexColor,
    /**
     * Color of the selected marks, and of a table's selected rows, as `#rrggbb`: `#5dade2` by default. autk-plot keeps
     * one highlight color for the page, so every plot it draws there takes it: a run refuses two plots that set
     * different ones, and a run whose plots set none gives back autk-plot's. Read by the Autark adapter; the deck.gl
     * adapter ignores it.
     */
    highlightColor?: HexColor,
    /**
     * d3-format specifiers of the tick labels of the plot's axes, `[x, y]`: a scatter plot's x and y axes; a bar or line
     * chart's x axis, for labels that read as numbers, and its y axis; and every axis of numbers of parallel coordinates,
     * which read only the first. Heat matrices and tables ignore it. Without it, autk-plot writes a tick with an SI
     * prefix from one up, `1.5k`, and as a decimal under one, `0.5`. Read by the Autark adapter; the deck.gl adapter
     * ignores it.
     */
    tickFormats?: [x: TickFormat, y: TickFormat],
    /**
     * Titles of the plot's axes, in the order of `axis`, in place of the column names: the x and y axes' titles of a
     * scatter plot, a bar chart, a line chart and a heat matrix, each axis's title of parallel coordinates, and a table's
     * column headers. An axis without a title keeps its column's name, and an axis that holds a transform's output,
     * `@transform`, is titled `value`. The groups of a density chart have no axis: give the titles of its numbers and of
     * their density, or one for each column of `axis`. A run refuses more titles than `axis` has columns, two titles
     * alike, and, on a table, a title that a column without one keeps, since both headers would then sort by one column.
     * It also refuses titles beside a group of columns in `axis`, which titles its own. Read by the Autark adapter; the
     * deck.gl adapter ignores it.
     * @uniqueItems true
     */
    axisLabels?: string[],
    title?: string,
    /** Interactions the plot emits. Hover highlights linked features temporarily and leaves selection intact. */
    events?: PlotEvent[],
    /**
     * Columns whose values name the rows a selection in this plot selects, so an app can link
     * the selection to other tables that hold those columns. Neither adapter reads it: the
     * Autark adapter's `plot:selection` events still report feature ids.
     * @minItems 1
     */
    selectFields?: string[],
    /**
     * Width of the plot in pixels, above 0, or `'auto'` to fill the content width of the element the plot draws in and
     * draw it again at that width whenever it changes, keeping its selection, as autk-plot's own `width: 'auto'` does. A
     * brush drawn on the plot is kept too, scaled to the new width, so it covers the same values (autk-plot's
     * `preserveBrushOnResize`), unless `events` lists two kinds of brush, of which autk-plot draws the last: that brush is
     * cleared at each new width. autk-plot draws a plot without a width 800 pixels wide, and a plot of width `'auto'` too
     * when it draws it while its element has no content width, as at its first drawing in a hidden element, or once the
     * element's padding takes all its width: a plot already drawn keeps its last width while its element is hidden. A
     * table fills the width of its element whatever its width: one of width `'auto'` is drawn once, as a table without a
     * width. The deck.gl adapter draws a plot of width `'auto'` once, at its element's width, as a plot without one. A run
     * refuses a width that is a number of 0 or less, as the schema does, and no other value: of the others the schema
     * refuses, one that JavaScript reads as false, such as `null` or `NaN`, draws the plot at autk-plot's default width,
     * and any other goes to autk-plot as it is. autk-plot draws in the width less the plot's left and right `margins`,
     * 40 and 20 pixels by default, so a plot needs a width above those, above 60 pixels by default: a run takes a smaller
     * width above 0, which leaves the plot no room to draw in.
     */
    width?: PlotPixels | 'auto',
    /**
     * Height of the plot in pixels, above 0. autk-plot draws a plot without a height 500 pixels tall. A run refuses a
     * height that is a number of 0 or less, as the schema does, and no other value: of the others the schema refuses, one
     * that JavaScript reads as false, such as `null` or `NaN`, draws the plot 500 pixels tall, and any other goes to
     * autk-plot as it is. autk-plot draws in the height less the plot's top and bottom `margins`, 80 and 50 pixels by
     * default, so a plot needs a height above those, above 130 pixels by default: a run takes a smaller height above 0,
     * which leaves the plot no room to draw in.
     */
    height?: PlotPixels,
    margins?: { left: number; right: number; top: number; bottom: number },
    /** `dataRef` of the map layer this plot links its selection to. A shorthand for a link in `links`. */
    mapRef?: string,
    /**
     * Rows selected when the plot is drawn, by their positions among the rows it draws, as `plot:selection` events and
     * `setPlotSelection` name them. The plot draws them in its highlight color (a binned plot, the part of each bin
     * they make up), and the map layers it is linked to, by `mapRef` or `links`, highlight the same rows, as after
     * `setPlotSelection`. No `plot:selection` event reports it. A run refuses a position past the plot's last row.
     * Read by the Autark adapter; the deck.gl adapter ignores it.
     */
    selection?: RowPosition[],
    /**
     * Plot an OpenStreetMap layer table as one row per OSM element it was built from, each with the element's tags,
     * `osm_type` and `osm_id` (and `building_id` in a buildings table), rather than one row per table row. A compute pass
     * that changes the table in place leaves its elements as they were: they are plotted without the pass's columns. A
     * table that is not an OSM layer, a surface, and an OSM table an update changed, an in-place `writeBack` among them,
     * are plotted row by row, as without it. A run refuses a link, in `links` or by `mapRef`, between this plot and a map
     * layer of which one reads its table one feature per element and the other one per row, since their ids differ.
     * Read by the Autark adapter only.
     */
    osmElements?: boolean,
}

/**
 * Reshapes the table before plotting.
 */
export interface PlotTransformSpec<P extends PlotTransformPreset = PlotTransformPreset> {
    preset: P;
    options?: Record<string, unknown>;
}

/** A scatterplot of two or more columns. */
export interface ScatterPlotSpec extends PlotBase {
    mark: 'scatter';
    /**
     * Columns to plot, in axis order. At least two are required.
     * @minItems 2
     */
    axis: string[];
    transform?: PlotTransformSpec;
}

/** A bar chart. A transform, when given, must be `binning-1d`. */
export interface BarPlotSpec extends PlotBase {
    mark: 'bar';
    transform?: PlotTransformSpec<'binning-1d'>;
}

/** A line chart over a `reduce-series` or `binning-events` transform, which it requires. */
export interface LinePlotSpec extends PlotBase {
    mark: 'line' | 'linechart';
    transform: PlotTransformSpec<'reduce-series' | 'binning-events'>;
}

/** Parallel coordinates over the plotted columns, each entry of `axis` a column or a group of columns. */
export interface ParallelCoordinatesPlotSpec extends PlotBase<Array<string | AxisGroup>> {
    mark: 'parallel-coordinates';
    transform?: PlotTransformSpec;
}

/** A table, each entry of `axis` a column or a group of columns. A transform, when given, must be `sort`. */
export interface TablePlotSpec extends PlotBase<Array<string | TableColumnGroup>> {
    /** D3 number formats keyed by column name. */
    columnFormats?: Record<string, TickFormat>;
    mark: 'table';
    transform?: PlotTransformSpec<'sort'>;
}

/**
 * A bubble chart: a scatterplot whose points are circles sized by a third column, one for each row. Radii run from 2 to
 * 16 pixels on a square root scale of the size, from 0 to its largest value, and a size that is not a finite number of
 * 0 or more draws at the smallest radius, 2 pixels. It takes no transform. The deck.gl adapter draws an empty frame for
 * it.
 */
export interface BubblePlotSpec extends PlotBase {
    /** Draws a bubble chart. */
    mark: 'bubble';
    /** Columns of numbers, `[x, y, size]`: the x and y axes, and the size of the circles. */
    axis: [string, string, string];
    transform?: never;
}

/**
 * A density chart: the distribution of a column of numbers as a curve that integrates to 1, a kernel density estimate
 * with the Epanechnikov kernel. With a column of groups first in `axis`, one curve for each group. It requires the
 * `density` transform. The deck.gl adapter draws an empty frame for it.
 */
export interface DensityPlotSpec extends PlotBase {
    /** Draws a density chart. */
    mark: 'density';
    /** `[value, '@transform']`, for a column of numbers, or `[group, value, '@transform']`, for one curve per group. */
    axis: [string, '@transform'] | [string, string, '@transform'];
    /** The kernel density estimate the curves draw. */
    transform: {
        /** Always `density`. */
        preset: 'density';
        /** How the curves are estimated. */
        options?: {
            /**
             * Width of the kernel, in the units of the column of numbers: each row adds to the curve within one bandwidth
             * of its value. Defaults to Silverman's rule for the Epanechnikov kernel.
             * @exclusiveMinimum 0
             */
            bandwidth?: number;
            /**
             * Points along each curve, a whole number of at least 2. Defaults to 48.
             * @minimum 2
             * @multipleOf 1
             */
            points?: number;
        };
    };
}

/**
 * A pie or donut chart: one slice for each category of a column, sized by the count of its rows, or by the sum of a
 * column over them. It requires the `binning-1d` transform. The deck.gl adapter draws an empty frame for it.
 */
export interface SlicePlotSpec extends PlotBase {
    /** `pie`, or `donut`, a pie around a hole of 55% of its radius. */
    mark: 'pie' | 'donut';
    /** `[category, '@transform']`: the column whose categories the slices are. */
    axis: [string, '@transform'];
    /** The binning that sizes the slices. */
    transform: {
        /** Always `binning-1d`. */
        preset: 'binning-1d';
        /** How each slice is sized. Defaults to the count of its rows. */
        options?: {
            /** `count`, the default: each slice is sized by the count of its rows. */
            reducer?: 'count',
        } | {
            /** `sum`: each slice is sized by the sum of `value` over its rows. */
            reducer: 'sum',
            /** Column of numbers that `sum` adds up. */
            value: string,
        };
    };
}

/**
 * A box plot: for each category of a column, a box of the quartiles of a column of numbers over its rows, with Tukey
 * whiskers and the outliers past them. Rows whose number is not finite are skipped, and clicking a box selects its rows.
 * It requires the `box-stats` transform. The deck.gl adapter draws an empty frame for it.
 */
export interface BoxPlotSpec extends PlotBase {
    /** Draws a box plot. */
    mark: 'boxplot';
    /** `[group, value, '@transform']`: the column of categories, one box each, and the column of numbers. */
    axis: [string, string, '@transform'];
    /**
     * The quartiles of each box, `{ preset: 'box-stats' }`. `options.whisker` sets the whiskers' reach, in interquartile
     * ranges from the box: 1.5 by default.
     */
    transform: PlotTransformSpec<'box-stats'>;
}

/**
 * A hexbin chart: the rows binned into hexagons by two columns of numbers, on the x and y axes, each hexagon colored by
 * the count of its rows, or by another reducer of a column. The hexagons are regular in the plot's pixels. It requires
 * the `binning-hex` transform. The deck.gl adapter draws an empty frame for it.
 */
export interface HexbinPlotSpec extends PlotBase {
    /** Draws a hexbin chart. */
    mark: 'hexbin';
    /** `[x, y]`: the columns of numbers the rows are binned by. */
    axis: [string, string];
    /**
     * The hexagons, `{ preset: 'binning-hex' }`. Its `options` take `radius`, the hexagons' radius in pixels, 14 by
     * default, and `reducer`: `count`, the default, or `sum`, `avg`, `min` or `max` of the column `value`.
     */
    transform: PlotTransformSpec<'binning-hex'>;
}

/** A heat matrix over a `binning-2d` transform, which it requires. */
export interface HeatmatrixPlotSpec extends PlotBase {
    mark: 'heatmatrix';
    transform: PlotTransformSpec<'binning-2d'>;
}

/**
 * A plot view. The `mark` field selects which transforms apply.
 * @discriminator mark
 * @if { "required": ["colorMapRange"] }
 * @then { "not": { "required": ["colorMapDomain"] } }
 */
export type PlotSpec = ScatterPlotSpec | BarPlotSpec | LinePlotSpec | ParallelCoordinatesPlotSpec | TablePlotSpec | HeatmatrixPlotSpec | HexbinPlotSpec | BoxPlotSpec | BubblePlotSpec | DensityPlotSpec | SlicePlotSpec;

/**
 * Reads a uniform's value from a feature of a loaded table instead of writing it inline.
 */
export type FromFeatureDirective = {
    fromFeature: {
        /**
         * Table to read from. The Autark adapter reads it as an earlier compute pass wrote it; else, when a GeoJSON source
         * loaded it with its coordinates in its workspace's CRS, as the source gave the features autk-db kept, in the
         * order autk-db keeps them, each building part with its own outline; else as autk-db keeps it, a buildings
         * table's geometry inside a GeometryCollection.
         */
        layer: string;
        /** Dot path from the feature root, for example `properties.height` or `geometry.coordinates.0`. */
        path: string;
        /** Feature index to read. Defaults to 0. */
        index?: number;
        /**
         * Iterate over every feature of `layer`. `all` runs the shader once per feature and sums the
         * outputs. `batched` packs every feature's value into a uniform array named after this entry
         * (matrix entries become each feature's bounding box as four corners), adds a `num_features`
         * uniform, and runs the shader once. When an entry reads the geometry (a path that starts with
         * `geometry.`), each polygon of a MultiPolygon or a GeometryCollection packs as a feature of its
         * own, with its part's properties, and `num_features` counts the polygons.
         */
        iterate?: 'all' | 'batched';
        /** With `iterate: 'batched'`, drop features whose `path` does not resolve to a finite value. */
        required?: boolean;
    };
    /** Value used when `path` does not resolve. Without it the entry is dropped. */
    default?: number | number[][];
    /** Matrix column count, for entries in `uniformMatrices`. */
    cols?: number;
}

type GpgpuComputeBase = {
    /** Workspace of the tables the pass reads and writes. */
    workspace?: WorkspaceName,
    /** Name of the table the shader runs over, one invocation per feature. */
    dataRef: string,
    /**
     * Maps WGSL variable names to feature property paths, or to `geometry`, each feature's geometry as autk-compute
     * binds it.
     */
    attributes: Record<string, string>,
    attributeArrays?: Record<string, number>,
    attributeMatrices?: Record<string, { rows: number | 'auto'; cols: number }>,
    /** Scalar constants shared by every invocation, written inline or read from a feature. */
    uniforms?: Record<string, number | FromFeatureDirective>,
    uniformArrays?: Record<string, number[]>,
    /** Matrix constants shared by every invocation, written inline or read from a feature. */
    uniformMatrices?: Record<string, { data: number[][]; cols: number } | FromFeatureDirective>,
    /** WGSL body of the compute function. An array is joined with newlines, which keeps long shaders readable in JSON. */
    wgslFunction: string | string[]
}

/**
 * Where a GPGPU or clusters pass writes its result. A render, impact, shade or windows pass declares its own `outputTableName`,
 * `layerType` and `writeBack`.
 */
type ComputeOutput = {
    /**
     * Name of a new table that receives the result, so the source table stays as it is and later passes, maps and
     * plots can read both. Without it, the pass writes into its `dataRef` table.
     */
    outputTableName?: string,
    /**
     * How the map draws the new table. Defaults to the type of the table it was computed from. Only used with
     * `outputTableName`.
     */
    layerType?: LayerType,
    /**
     * Also keep the result in autk-db, in the pass's workspace: as the table `outputTableName`, else in place of the
     * `dataRef` table. autk-db keeps every row, each coordinate on the workspace's precision grid, so the sources that
     * run after compute (`after: 'compute'`), such as a join, a heatmap, a `sql` source or an update, read the result
     * there. In place, a table that keeps its values in columns of their own, such as a CSV or JSON layer, is written
     * whole, each row's values in its `properties`. Later passes, maps and plots read the result as they do without it.
     * Read by the Autark adapter only.
     */
    writeBack?: boolean,
}

/**
 * A GPGPU compute pass over a table. Results are written to `feature.properties.compute.<column>`.
 * It needs `outputColumnName` for a single result or `outputColumns` for several.
 */
export type GpgpuComputeSpec = GpgpuComputeBase & ComputeOutput & (
    | {
        /** Column written when the shader returns one value. */
        outputColumnName: string,
        /** @minItems 1 */
        outputColumns?: string[]
    }
    | {
        outputColumnName?: string,
        /**
         * Columns written when the shader returns several values, in order.
         * @minItems 1
         */
        outputColumns: string[]
    }
) & {
    /** `gpgpu` is the default, so existing specifications need not set it. */
    type?: 'gpgpu',
}

/** A table drawn into the frames a render pass samples. */
export type RenderLayerSpec = {
    /**
     * Name given to the layer in the pass. Letters, digits and underscores, not starting with a digit.
     * @pattern ^[A-Za-z_][A-Za-z0-9_]*$
     */
    id: string,
    /** Name of the table to draw. */
    dataRef: string,
    /** How the layer is drawn into the frames. A render pass draws no points. */
    type: 'surface' | 'parks' | 'water' | 'roads' | 'buildings' | 'polygons' | 'polylines',
    /**
     * Property that holds the object's id, for `aggregation.type` `objects`. Rows that share an id, such as the pieces of
     * a building, count as one object. Ids are compared as text.
     */
    objectIdProperty?: string,
    /**
     * Column that holds the class each row counts under, such as the use of a building, when `aggregation.by` is `class`.
     * A name is a dot path, and a class is text. Without it, the layer counts as one class, its `id`.
     * @minLength 1
     */
    classProperty?: string,
}

/**
 * The way each row of a render pass's viewpoints looks, by the row's columns: `bearing`, with a `pitch` or level, or
 * `vector`. With `turns`, each row looks several times.
 * @if { "required": ["bearing"] }
 * @then { "not": { "required": ["vector"] } }
 * @else { "required": ["vector"], "not": { "required": ["pitch"] } }
 * @propertyNames {"enum": ["bearing", "pitch", "vector", "turns"]}
 */
export interface ViewDirection extends DirectionColumns {
    /**
     * The looks of each row: angles in degrees, clockwise around the vertical from the row's own direction, such as
     * `[-30, 0, 30]`. Its metrics are the mean of its looks. Defaults to `[0]`, one look its own way.
     * @minItems 1
     */
    turns?: number[],
}

/**
 * Where the frames of a pass are rendered from: the features of a table, and the directions each one looks in. With
 * `direction`, each looks its own way, and `sampling` and the `building-windows` strategy have no place beside it.
 * @if { "required": ["direction"] }
 * @then { "not": { "anyOf": [{ "required": ["sampling"] }, { "required": ["strategy"], "properties": { "strategy": { "type": "object", "properties": { "type": { "const": "building-windows" } } } } }] } }
 */
export type RenderViewpointsSpec = {
    /** Name of the table whose features are the viewpoints. */
    dataRef: string,
    /**
     * Where the viewpoints are: each feature's centroid (the default), looking in the directions `sampling` or
     * `direction` sets, or `building-windows`: windows along each building's facades, each looking out from the facade
     * and 30 degrees to either side. The result then holds one point per window instead of the table's features.
     */
    strategy?: { type: 'centroid' } | {
        type: 'building-windows',
        /** Rows of windows on each facade, spread evenly up the building's height. */
        floors: number,
    },
    /** The directions each viewpoint looks in, around the horizon. Read with the `centroid` strategy only. */
    sampling?: {
        /** Directions sampled around each viewpoint, evenly spaced. Defaults to 1. */
        directions?: number,
        /**
         * Angle of the first direction, in degrees counterclockwise from east (0 looks east, 90 north); the others
         * follow every 360 / `directions` degrees. Defaults to 0.
         */
        azimuthOffsetDeg?: number,
        /**
         * Angle of every direction above the horizontal, in degrees: up when positive, down when negative.
         * Defaults to 0.
         */
        pitchDeg?: number,
    },
    /**
     * The way each viewpoint looks, by its own columns, in place of `sampling`, such as the `normal` of a windows table.
     * The eye is the feature's point, as high as its third coordinate says, or on the ground, at z = 0, without one. The
     * viewpoints and the layers are read whole: of a GeoJSON source every row, and of any other source the rows autk-db
     * kept. A run refuses a row whose columns hold no direction, and a workspace in degrees or in feet, since heights are
     * in meters. With the autk-compute of Autark 5.0.0, which has no such looks, it refuses the key.
     */
    direction?: ViewDirection,
}

/**
 * What each feature of a pass's result receives: `classes`, the share of its frames' pixels each class covers, from 0 to
 * 1; `objects`, for each object seen, the share of its frames that show it.
 */
export type RenderAggregationSpec =
    | {
        type: 'classes',
        /**
         * What a pixel counts under: `type`, the type of the layer it shows, the default, or `class`, the class of its
         * row, by the layer's `classProperty`, or the layer's `id` without one. Layers that share a class add up. A pass
         * that sets it reads its rows whole, and needs a workspace in meters, as one with a `direction` does. A run refuses
         * a row without a class, and more than 254 classes. With the autk-compute of Autark 5.0.0, which counts by type
         * alone, it refuses `class`.
         */
        by?: 'type' | 'class',
        /** Also count the pixels where no layer is drawn, such as the sky, as one more class. */
        includeBackground?: boolean,
        /** Name of that class. Defaults to `background`, and it must not be the type of a rendered layer, or a class. */
        backgroundLayerType?: string,
    }
    | {
        type: 'objects',
        /** Not here: a pass counts each object by its id. */
        by?: undefined,
    }

/**
 * The lens of the frames each viewpoint renders. Unlike a map's `camera`, which sets where a map view looks from, it sets
 * no position or direction: `viewpoints` does.
 */
export type RenderCameraSpec = {
    /** Field of view of each square frame, in degrees. Defaults to 90. */
    fov?: number,
    /** How near and how far from the viewpoint the frames show the layers, in workspace units. */
    clip?: {
        /** Nearest distance drawn. Defaults to 1. */
        near?: number,
        /** Farthest distance drawn. Defaults to 5000. */
        far?: number,
    },
}

/**
 * A render-based compute pass: from each viewpoint of a table it renders the layers in several directions on the GPU
 * and counts what each frame shows (a visibility or sky-view metric). The result, the viewpoints table's features
 * (one point per window with the `building-windows` strategy) with the metrics in `feature.properties.compute.render`,
 * is stored as the table `outputTableName`. Read by the Autark adapter only.
 * @if { "type": "object" }
 * @then { "allOf": [{ "if": { "properties": { "aggregation": { "not": { "type": "object", "required": ["by"], "properties": { "by": { "const": "class" } } } } } }, "then": { "not": { "properties": { "layers": { "type": "array", "contains": { "type": "object", "required": ["classProperty"] } } } } } }, { "not": { "anyOf": [{ "required": ["limit"] }, { "properties": { "layers": { "type": "array", "contains": { "type": "object", "required": ["afterRef"] } } } }] } }] }
 */
export type RenderComputeSpec = {
    /** Selects a render pass. */
    type: 'render',
    /** Workspace of the tables the pass reads and writes. */
    workspace?: WorkspaceName,
    /** Name of the table that receives the result. Later passes, maps and plots read it by this name. */
    outputTableName: string,
    /**
     * How the map draws the new table. Defaults to the type of the viewpoints table, or to `points` with the
     * `building-windows` strategy, whose result holds one point per window.
     */
    layerType?: LayerType,
    /**
     * Also keep the result in autk-db as the table `outputTableName`, in the pass's workspace. autk-db keeps every row,
     * each coordinate on the workspace's precision grid, so the sources that run after compute (`after: 'compute'`),
     * such as a join, a heatmap, a `sql` source or an update, read the result there. Later passes, maps and plots read
     * the result as they do without it. Read by the Autark adapter only.
     */
    writeBack?: boolean,
    /**
     * Layers to render.
     * @minItems 1
     */
    layers: RenderLayerSpec[],
    /** Where the frames are rendered from: the features of a table, and the directions each one looks in. */
    viewpoints: RenderViewpointsSpec,
    /** What each feature of the result receives: the share of its frames each class covers, or the objects they show. */
    aggregation: RenderAggregationSpec,
    /** The lens of the frames each viewpoint renders. */
    camera?: RenderCameraSpec,
    /**
     * Frame size in pixels.
     * @minimum 8
     * @multipleOf 8
     */
    tileSize?: number,
}

/**
 * A layer of the two cities an impact pass compares. Without `afterRef` it stands in both, as a hill does.
 * @if { "properties": { "dataRef": { "type": "null" } } }
 * @then { "required": ["afterRef"], "not": { "properties": { "afterRef": { "type": "null" } } } }
 * @propertyNames {"enum": ["id", "dataRef", "afterRef", "type", "objectIdProperty", "classProperty"]}
 */
export type ImpactLayerSpec = {
    /**
     * Name given to the layer in the pass. Letters, digits and underscores, not starting with a digit.
     * @pattern ^[A-Za-z_][A-Za-z0-9_]*$
     */
    id: string,
    /**
     * Name of the layer's table in the first city, or `null` when the layer stands in the second alone.
     * @minLength 1
     */
    dataRef: string | null,
    /**
     * Name of the table that takes its place in the second city, or `null` when nothing does. Without it, the layer is the
     * same in both.
     * @minLength 1
     */
    afterRef?: string | null,
    /** How the layer is drawn into the frames. An impact pass draws no points. */
    type: RenderLayerSpec['type'],
    /**
     * Property that holds the id of each row's building, by which it is found in the other city, whatever the order of
     * their tables. Rows that share an id are the pieces of one building. Ids are compared as text. A count of `objects`
     * gives a row for each building of the layers that have it, and needs one. A run refuses a row without an id.
     * @minLength 1
     */
    objectIdProperty?: string,
    /**
     * Column that holds the class each row counts under, when `aggregation.by` is `class`, as in a render pass.
     * @minLength 1
     */
    classProperty?: string,
}

/**
 * How far a measure of an impact pass has to change to be a `loss` or a `gain`, in percentage points; a change no larger
 * is `same`. A count of classes takes `classes`, and one of objects `looks` and `pixels`.
 * @propertyNames {"enum": ["classes", "looks", "pixels"]}
 */
export type ImpactLimitSpec = {
    /**
     * For the share of a viewpoint's pixels each class covers. Defaults to 1.
     * @minimum 0
     */
    classes?: number,
    /**
     * For the share of all looks that show a building. Defaults to 1.
     * @minimum 0
     */
    looks?: number,
    /**
     * For a building's share of the pixels of all looks. Defaults to 0.001, so that the few pixels at an edge, which the
     * graphics card decides, change nothing.
     * @minimum 0
     */
    pixels?: number,
}

/**
 * What changes in view from one city to another, such as when a tower is built: the pass renders both from the same
 * looks, as a render pass does, and compares what they show. Its result is stored as the table `outputTableName`, whose
 * rows hold four columns for each measure under `compute`: `before_<measure>` and `after_<measure>`, from 0 to 1,
 * `change_<measure>`, in percentage points, and `result_<measure>`, which is `loss`, `gain` or `same`.
 *
 * Counting `classes`, the result has the viewpoints' rows, and a measure for each class of either city. Counting
 * `objects`, it has a row for each building, those of the first city and then those of the second alone, and two
 * measures: `looks`, the share of all looks that show it, and `pixels`, its share of all their pixels. `stands` then says
 * whether it stands in `both`, `before` or `after`, and `layer` names its layer. A row has the shape and the columns of the
 * second city, or of the first for a building that is gone, with each piece's own height in `parts`.
 *
 * Its tables are read whole: of a GeoJSON source every row, and of any other source the rows autk-db kept. Its workspace is in
 * meters, as heights are: a run refuses one in degrees or in feet. Read by the Autark adapter only.
 * @if { "type": "object" }
 * @then { "allOf": [{ "if": { "properties": { "aggregation": { "not": { "type": "object", "required": ["by"], "properties": { "by": { "const": "class" } } } } } }, "then": { "not": { "properties": { "layers": { "type": "array", "contains": { "type": "object", "required": ["classProperty"] } } } } } }, { "if": { "properties": { "aggregation": { "type": "object", "properties": { "type": { "const": "objects" } } } } }, "then": { "not": { "anyOf": [{ "not": { "properties": { "layers": { "type": "array", "contains": { "type": "object", "required": ["objectIdProperty"] } } } } }, { "required": ["limit"], "properties": { "limit": { "type": "object", "required": ["classes"] } } }] } }, "else": { "not": { "required": ["limit"], "properties": { "limit": { "type": "object", "anyOf": [{ "required": ["looks"] }, { "required": ["pixels"] }] } } } } }, { "not": { "properties": { "viewpoints": { "type": "object", "required": ["sampling", "strategy"], "properties": { "strategy": { "type": "object", "properties": { "type": { "const": "building-windows" } } } } } } } }, { "not": { "properties": { "aggregation": { "type": "object", "required": ["backgroundLayerType"], "not": { "required": ["includeBackground"], "properties": { "includeBackground": { "const": true } } } } } } }, { "not": { "anyOf": [{ "properties": { "viewpoints": { "type": "object", "not": { "propertyNames": { "enum": ["dataRef", "strategy", "sampling", "direction"] } } } } }, { "properties": { "aggregation": { "type": "object", "not": { "propertyNames": { "enum": ["type", "by", "includeBackground", "backgroundLayerType"] } } } } }, { "required": ["camera"], "properties": { "camera": { "type": "object", "not": { "propertyNames": { "enum": ["fov", "clip"] } } } } }] } }] }
 * @propertyNames {"enum": ["type", "workspace", "outputTableName", "layerType", "writeBack", "layers", "viewpoints", "aggregation", "limit", "camera", "tileSize"]}
 */
export type ImpactComputeSpec = {
    /** Selects an impact pass. */
    type: 'impact',
    /** Workspace of the tables the pass reads and writes. */
    workspace?: WorkspaceName,
    /**
     * Name of the table that receives the result. Later passes, maps and plots read it by this name.
     * @minLength 1
     */
    outputTableName: string,
    /**
     * How the map draws the new table. Defaults, for `classes`, to the type of the viewpoints table, or to `points` with the
     * `building-windows` strategy; for `objects`, to the type of the first layer with an `objectIdProperty`.
     */
    layerType?: LayerType,
    /**
     * Also keep the result in autk-db as the table `outputTableName`, in the pass's workspace, so the sources that run
     * after compute (`after: 'compute'`) read it there, as a render pass's.
     */
    writeBack?: boolean,
    /**
     * The layers of the two cities. One at least has an `afterRef`, or the cities are the same.
     * @minItems 1
     * @contains { "type": "object", "required": ["afterRef"] }
     */
    layers: ImpactLayerSpec[],
    /**
     * Where both cities are seen from. A building that changes is best left out of a table of windows that look out. A run
     * refuses a row without a place, such as an empty point.
     */
    viewpoints: RenderViewpointsSpec,
    /**
     * What is measured: `classes`, the share of each viewpoint's pixels each class covers, or `objects`, each building over
     * the looks of all viewpoints, which count alike. With the autk-compute of Autark 5.0.0, which counts no building's
     * pixels, a run refuses `objects`.
     */
    aggregation: RenderAggregationSpec,
    /** How far a measure has to change to be a loss or a gain. */
    limit?: ImpactLimitSpec,
    /** The lens of the frames. */
    camera?: RenderCameraSpec,
    /**
     * Frame size in pixels. Defaults to 64.
     * @minimum 8
     * @multipleOf 8
     */
    tileSize?: number,
}

/**
 * A layer of buildings that cast shade in a shade pass. Their heights and bases are read from the tags autk-core draws a
 * building by, as it reads them: a piece without a height casts no shade, and one without a base stands on the ground.
 * @propertyNames {"enum": ["id", "dataRef", "type", "objectIdProperty", "heightScale"]}
 */
export type ShadeLayerSpec = {
    /**
     * Name given to the layer in the pass. Letters, digits and underscores, not starting with a digit.
     * @pattern ^[A-Za-z_][A-Za-z0-9_]*$
     */
    id: string,
    /**
     * Name of the table of the buildings.
     * @minLength 1
     */
    dataRef: string,
    /** Only buildings cast shade. */
    type: 'buildings',
    /**
     * Property that holds the id of each row's building. Rows that share an id are the pieces of one building. Ids are
     * compared as text. Without it, each row is a building. A run refuses a row without an id.
     * @minLength 1
     */
    objectIdProperty?: string,
    /**
     * Factor the heights are multiplied by, for a city twice as tall, for example. Bases stay as they are, so that a taller
     * city never gives a street more sun. With the strategy `surfaces`, a run asks for `objectIdProperty` beside it. Defaults
     * to 1.
     * @exclusiveMinimum 0
     */
    heightScale?: number,
}

/**
 * The steps of the sun a shade pass measures: a table with a row for each, in the order of time. Its columns are
 * `azimuth`, `elevation`, `minutes` and `day`, and a key of one of these names says another column, by its dot path. The
 * rows are read in the order their source gave them.
 * @propertyNames {"enum": ["dataRef", "workspace", "tolerance", "azimuth", "elevation", "minutes", "day"]}
 */
export type SunStepsSpec = {
    /**
     * Name of the table of the steps.
     * @minLength 1
     */
    dataRef: string,
    /** Workspace of that table, where it is not the pass's own. `autk` names the default one. */
    workspace?: WorkspaceName,
    /**
     * Degrees within which the sun's directions count as one, so that a year takes few pictures. Each step then has its
     * shade from the middle of its group. Within 2 degrees a point is about 2 minutes a day off, and within 5 about 8.
     * Defaults to 0, each direction its own.
     * @minimum 0
     */
    tolerance?: number,
    /**
     * Column of the sun's compass bearing at the middle of a step, in degrees clockwise from true north. Defaults to `azimuth`.
     * @minLength 1
     */
    azimuth?: string,
    /**
     * Column of the sun's angle above the horizon there, in degrees. At 0 or below, the sun is down, and the step counts as
     * neither shade nor sun. Defaults to `elevation`.
     * @minLength 1
     */
    elevation?: string,
    /**
     * Column of a step's length, in minutes above 0. Defaults to `minutes`.
     * @minLength 1
     */
    minutes?: string,
    /**
     * Column of the day a step is on, by which the minutes of a day are averaged, and at whose end a run of shade ends. The
     * rows of a day come together. Defaults to `day`.
     * @minLength 1
     */
    day?: string,
}

/**
 * Where a shade pass measures on the rows of its receivers.
 *
 * - `cells`: on the ground of areas, in the middle of each square cell of `spacing` meters. The result is one raster over
 *   their box, without a value in a cell outside the areas or under a building.
 * - `inside`: in the same cells, area by area. The result is the areas, each with the mean of its open ground.
 * - `along`: on the ground along lines, in the middles of equal pieces, none longer than `spacing`.
 * - `points`: at each row's own point, at its own height.
 * - `surfaces`: on the walls and roofs of buildings, by the `objectIdProperty` of the receivers. The result has a row for
 *   each building.
 *
 * A `spacing` beside `points` is let be, so that one document can take any strategy.
 * @if { "type": "object", "properties": { "type": { "enum": ["cells", "inside", "along"] } } }
 * @then { "required": ["spacing"], "not": { "required": ["normal"] } }
 * @else { "not": { "required": ["normal"], "properties": { "type": { "const": "surfaces" } } } }
 * @propertyNames {"enum": ["type", "spacing", "normal"]}
 */
export type ShadeStrategySpec = {
    /** How the points lie on the rows. */
    type: 'cells' | 'inside' | 'along' | 'points' | 'surfaces',
    /**
     * Meters between points. For `surfaces`, each triangle of a wall or a roof is halved until no side is longer than twice
     * that, and without it each has one point, in its middle.
     * @exclusiveMinimum 0
     */
    spacing?: number,
    /**
     * For `points`, column of the way each point faces, a direction `[x, y, z]` along east, north and up, such as the
     * `normal` of a windows table. A point the sun is behind is in shade. Without it, a point faces up.
     * @minLength 1
     */
    normal?: string,
}

/**
 * The rows whose shade a shade pass measures. Each keeps its shape and its columns in the result.
 * @if { "type": "object", "properties": { "strategy": { "type": "object", "properties": { "type": { "const": "surfaces" } } } } }
 * @then { "required": ["objectIdProperty"] }
 * @propertyNames {"enum": ["dataRef", "objectIdProperty", "strategy"]}
 */
export type ShadeReceiversSpec = {
    /**
     * Name of their table.
     * @minLength 1
     */
    dataRef: string,
    /**
     * Property that holds the id of each building, for the strategy `surfaces`, which needs it: rows that share an id are the
     * pieces of one building, and a building stands as high as in the layer that has its id. Any other strategy lets it be.
     * @minLength 1
     */
    objectIdProperty?: string,
    /** Where the points are on each row. */
    strategy: ShadeStrategySpec,
}

/** A column a shade pass measures for each row, under `compute`, or the band of it in a raster. */
export type ShadeMeasure = 'shade_minutes' | 'longest_shade_minutes' | 'sun_minutes' | 'shade_share';

/**
 * Counts, in place of minutes for each receiver, who casts the shade on the open ground of its areas.
 * @propertyNames {"enum": ["type", "rule", "points"]}
 */
export type ShadeCastersSpec = {
    /** Counts the buildings that cast the shade. */
    type: 'casters',
    /**
     * Who is credited where several buildings stand between a point and the sun: `overlap`, all of them, the default, or
     * `nearest`, the first one from the point.
     */
    rule?: 'overlap' | 'nearest',
    /**
     * The most cells to ask from: every k-th open one is, so that no more are. Defaults to 2,000.
     * @minimum 1
     * @multipleOf 1
     */
    points?: number,
}

/**
 * Where buildings cast shade, and for how long, by pictures of the city taken from the sun, one a direction. Its result is
 * stored as the table `outputTableName`, with four measures under `compute`: `shade_minutes`, the minutes in shade a day,
 * on average over the days, `longest_shade_minutes`, the longest unbroken shade on any one day, on average over the points
 * of a row, `sun_minutes`, the other minutes with the sun up, and `shade_share`, the part in shade, from 0 to 1. A row
 * nothing measures holds `null`. Beside them, `sun_tolerance` says the tolerance the sun's directions were merged with,
 * `open_ground` the square meters measured of an area, and `faces` those of a building's walls and roofs.
 *
 * With the aggregation `casters`, it has a row for each building that shades the open ground of the areas instead, with
 * `shade_area`, the square meters it shades, on average over the time the sun is up, `shade_minutes`, `share`, its part of
 * all the shade there, and `rank`, 1 for the most.
 *
 * The pass measures in meters: tables in degrees, feet or a Mercator are moved to the UTM zone of the receivers' middle to
 * be measured, and the rows go out with the shapes they came with. Every row a GeoJSON source gave is read whole. With the
 * autk-compute of Autark 5.0.0, which takes no such pictures, a run refuses the pass. Read by the Autark adapter only.
 * @if { "type": "object", "required": ["aggregation"] }
 * @then { "type": "object", "not": { "anyOf": [{ "required": ["by"] }, { "required": ["measures"] }, { "required": ["resolution"] }, { "required": ["receivers"], "properties": { "receivers": { "type": "object", "required": ["strategy"], "properties": { "strategy": { "type": "object", "required": ["type"], "properties": { "type": { "not": { "const": "inside" } } } } } } } }, { "required": ["layers"], "properties": { "layers": { "type": "array", "contains": { "type": "object", "not": { "required": ["objectIdProperty"] } } } } }] } }
 * @propertyNames {"enum": ["type", "workspace", "outputTableName", "layerType", "writeBack", "layers", "sun", "receivers", "by", "measures", "aggregation", "resolution"]}
 */
export type ShadeComputeSpec = {
    /** Selects a shade pass. */
    type: 'shade',
    /** Workspace of the tables the pass reads and writes. */
    workspace?: WorkspaceName,
    /**
     * Name of the table that receives the result. Later passes, maps and plots read it by this name.
     * @minLength 1
     */
    outputTableName: string,
    /**
     * How the map draws the new table. Defaults to the type of the receivers' table, to `buildings` for `surfaces` and
     * `casters`, and for `cells` it is `raster`, which no other type takes the place of.
     */
    layerType?: LayerType,
    /**
     * Also keep the result in autk-db as the table `outputTableName`, in the pass's workspace, so the sources that run
     * after compute (`after: 'compute'`) read it there, as a render pass's. A run refuses it for the raster of `cells`, and
     * for the rows of several values of `by`, which have no shape.
     */
    writeBack?: boolean,
    /**
     * The buildings that cast shade.
     * @minItems 1
     */
    layers: ShadeLayerSpec[],
    /** When the sun stands where. */
    sun: SunStepsSpec,
    /** Where shade is measured. */
    receivers: ShadeReceiversSpec,
    /**
     * Column of the sun's table, by its dot path, whose values are measured apart, such as a month, a day or an hour. The
     * result then has a row for each receiver and value, with that value and each column of the sun's table that has one
     * value there, and a raster a band for each measure and value, such as `shade_minutes_7`, for 31 values at most. Rows of
     * several values have no shape. Without it, all steps are measured together.
     * @minLength 1
     */
    by?: string,
    /**
     * The measures to give. Defaults to all four, and for a raster to `shade_minutes` and `longest_shade_minutes`.
     * @minItems 1
     * @uniqueItems true
     */
    measures?: ShadeMeasure[],
    /** Set to `{ "type": "casters" }`, a row for each building that casts the shade, in place of minutes. It takes `inside`. */
    aggregation?: ShadeCastersSpec,
    /**
     * Pixels a side of the sun's pictures. Defaults to 4096, or to 2048, 1024 or 512 where a pixel is then still 25
     * centimeters or less.
     * @minimum 8
     * @maximum 8192
     * @multipleOf 1
     */
    resolution?: number,
}

/**
 * Buildings' windows as a table of their own: one point a window, placed along each building's facades as a render
 * pass's `building-windows` viewpoints are, at the middle of the window. Each point is a feature whose id is the
 * window's, with `properties` that name its building (`sourceFeatureIndex`, the building's row in `dataRef`), its
 * facade, its floor (`floorIndex`, from 0 at the bottom) and its size. It takes `floors` or `rowHeight`, one of the two.
 * Runs on the CPU. Read by the Autark adapter only.
 * @if { "required": ["floors"] }
 * @then { "not": { "required": ["rowHeight"] } }
 * @else { "required": ["rowHeight"] }
 */
export type WindowsComputeSpec = {
    /** Selects a windows pass. */
    type: 'windows',
    /** Workspace of the tables the pass reads and writes. */
    workspace?: WorkspaceName,
    /** Name of the buildings table whose windows the pass places. */
    dataRef: string,
    /** Rows of windows on each facade, spread evenly up the building's height. */
    floors?: number,
    /**
     * Height of a row of windows, in meters, in place of `floors`, so a tall building has more rows than a low one. Each
     * facade is cut into equal rows: the whole number nearest to its height divided by `rowHeight`, at least one. With
     * 3.5, a facade 10 m tall has 3 rows of 3.33 m.
     * @exclusiveMinimum 0
     */
    rowHeight?: number,
    /**
     * Column to write that gives each window a number of its own, from 0 in the table's order. Without it, the windows
     * have no such column.
     * @minLength 1
     */
    indexColumnName?: string,
    /**
     * Columns of the buildings that each window carries, such as the column of their ids, by which a map hides the
     * buildings its windows stand for (a layer's `replaces`) and a plot adds the windows up by building. A name is a dot
     * path, and a window of a building without a value there holds `null`. A run refuses a column that no building has,
     * and one that a window has of its own, such as `height`.
     */
    columns?: string[],
    /** Name of the table that receives the windows. Later passes, maps and plots read it by this name. */
    outputTableName: string,
    /** How the map draws the new table. Defaults to `points`. */
    layerType?: LayerType,
    /**
     * Also keep the windows in autk-db as the table `outputTableName`, in the pass's workspace. autk-db keeps every
     * window, each position on the workspace's precision grid, so the sources that run after compute
     * (`after: 'compute'`), such as a join, a heatmap, a `sql` source or an update, read them there. Later passes, maps
     * and plots read the windows as they do without it. Read by the Autark adapter only.
     */
    writeBack?: boolean,
}

/**
 * Cluster ids of touching geometries: rows whose geometries intersect or touch, directly or through other rows, share a
 * cluster. The id, a whole number from 0, is written to `feature.properties.compute.<outputColumnName>`; the first row's
 * cluster is 0, and each other cluster takes the next number in the order of its first row. A row without a geometry,
 * or with an empty one, is in no cluster, and its id is `null`. Runs on the CPU. Read by the Autark adapter only.
 */
export type ClustersComputeSpec = ComputeOutput & {
    /** Selects a clusters pass. */
    type: 'clusters',
    /** Workspace of the tables the pass reads and writes. */
    workspace?: WorkspaceName,
    /** Name of the table whose rows the pass clusters. */
    dataRef: string,
    /** Column written with each row's cluster id. */
    outputColumnName: string,
}

/**
 * One entry of `compute`: a {@link GpgpuComputeSpec} without a `type` or with `type: 'gpgpu'`, a {@link RenderComputeSpec}
 * with `type: 'render'`, an {@link ImpactComputeSpec} with `type: 'impact'`, a {@link ShadeComputeSpec} with
 * `type: 'shade'`, a {@link WindowsComputeSpec} with `type: 'windows'`, or a {@link ClustersComputeSpec} with
 * `type: 'clusters'`.
 */
export type ComputeSpec = GpgpuComputeSpec | RenderComputeSpec | ImpactComputeSpec | ShadeComputeSpec | WindowsComputeSpec | ClustersComputeSpec

/**
 * How the maps and plots of a specification are arranged on the page.
 *
 * The engine does not read it: the host that creates the map canvases and the plot elements does, through
 * `arrangeViews`, which gives each view its pane.
 */
export type LayoutSpec = {
    /** `vertical` stacks the views, `horizontal` puts them side by side, `grid` fills `columns` columns. Defaults to `vertical`. */
    type?: 'vertical' | 'horizontal' | 'grid',
    /**
     * Number of columns of a `grid`, a whole number. Defaults to 2.
     * @minimum 1
     * @multipleOf 1
     */
    columns?: number,
    /**
     * Space between views, in pixels. Defaults to 0.
     * @minimum 0
     */
    gap?: number,
}

/**
 * Links a plot to another plot or a map layer. Plot links and filters are directional.
 * Map highlights also forward picks back to the source. Read by the Autark adapter.
 */
export type LinkSpec = {
    /**
     * `id` of the plot, or its `dataRef` when it has no id.
     * @minLength 1
     */
    source: string,
    /**
     * Map id or target plot id (its dataRef when unnamed).
     * @minLength 1
     */
    target: string,
    /** Highlight matching rows by default, or display only matching rows until the selection clears. */
    action?: 'highlight' | 'filter',
    /**
     * Layer of the target map, by its `title`, else its `dataRef`. Defaults to the layer that draws the plot's
     * `dataRef`.
     * @minLength 1
     */
    layer?: string,
}

/**
 * An Autark grammar specification. It names at least one of `data`, `compute`, `map` or `plot`.
 */
export type UrbanSpec = {
    /** URL of the JSON Schema this specification follows. */
    $schema?: string,
    /** How the host arranges the maps and plots. */
    layout?: LayoutSpec,
    /**
     * How workspaces store their tables, one entry per workspace, set before the first source loads. A workspace
     * without an entry keeps autk-db's CRS and grid. Read by the Autark adapter only.
     */
    workspaces?: WorkspaceSpec[],
    /** Tables to load, in order: those without `after` before the compute passes, those with `after: 'compute'` after them. */
    data?: DataSourceSpec[],
    /** Compute passes, run in order once the data sources without `after` are loaded. */
    compute?: ComputeSpec[],
    /** One map, or several. */
    map?: MapSpec[] | MapSpec,
    /** One plot, or several. */
    plot?: PlotSpec[] | PlotSpec,
    /** Links from plots to other plots or map layers. The engine does not read them; the adapter wires them once the maps and plots exist. */
    links?: LinkSpec[]
}

export type EngineOptions = {
    spec: UrbanSpec,
    adapters: {
        db: DataAdapter,
        map: MapAdapter,
        plot: PlotAdapter,
        compute: ComputeAdapter
    }
}
