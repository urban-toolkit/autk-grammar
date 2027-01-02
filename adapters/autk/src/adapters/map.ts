import type { Feature, FeatureCollection, Geometry } from 'geojson';
import { MapAdapter, MapLayerSpec, MapSpec, CameraSpec, TerrainSpec } from '@urban-toolkit/the-urban-grammar';
import { enterWorkspace, tableKey, layerOf } from '../workspace';
import { Targets, ComputeCache, ComputeLayerTypes, GeoJsonCache } from '../types';
import { DrawnLayers, LayerExports, exportKey, exportOf, exportOptions, mapIdOf, osmElementsOf } from '../drawn';
import { givenRows, givenShapes } from '../given-rows';
import { boxInWorkspace, lensRefusal } from '../lens';
import type { Box, LensMap } from '../lens';
import { propertyPath, setValueAtPath } from '../property-path';
import { loadWindows, replaceBuildings, valuesHeld, windowValues } from '../windows-layer';
import { markedTableRefusal, markRefusal, marksOf } from '../street-marks';
import { rowKeys } from '../rows';
import { AutkMap } from '@urban-toolkit/autk-map';
import { TILE_SOURCES, TERRAIN_TILE_SOURCES } from '@urban-toolkit/autk-map';
import type { LayerRenderInfo, MapStyleShape, TileSource } from '@urban-toolkit/autk-map';
// A path is read as autk-map reads getFnv: key by key, else as a key with dots in it, such as a join's `<table>.<column>`.
import { ColorMap, ColorMapDomainStrategy, ColorMapInterpolator, crsMetresPerUnit, crsScaleAt, EARTH_RADIUS, isSupportedCrs, lonLatToCrs, valueAtPath } from '@urban-toolkit/autk-core';
import type { ColorHEX, ColorMapConfig, ColorRGB, LayerType, TransferFunction } from '@urban-toolkit/autk-core';
import { AutkDb, isRenderableTable } from '@urban-toolkit/autk-db';
import { extentOf, isInMemory } from './data';
import { anyCorner, pastTheMap } from '../layer-size';
import { checkPointSize, planarPointSize } from '../point-size';
import { loadFlows } from '../flows';
import { basemapPickRefusal } from '../basemap-picks';
import { handedShowUi, hiddenLegendRefusal, showUiRefusal } from '../map-ui';
import { HEX_COLOR, buildDomainSpec, categoryColorsRefusal, colorMapRangeRefusal } from '../color-keys';
import { applyParam, checkParams } from '../params';
import { prepareRoute, routeRefusal } from '../route';
import { playRoute, centerOnMap, centerRefusal, followTileGround, groundHeight, keepStand, keepTerrainGround, leaveStand, motionRefusal, playCameraMotion, resetZoomView, resolveCameraCenter, standCamera, standRefusal, standingView } from '../camera';
import { metresPerUnitAt } from '../workspace-unit';

/** How a map draws a layer: as one of autk-map's types, or as windows, which autk-map draws as a mesh of buildings. */
type DrawnType = LayerType | 'windows';

/** Whether a layer draws windows or marks in place of its table's rows, which autk-map can hold as buildings though they are none. */
const standsIn = ({ layerType, mark }: MapLayerSpec): boolean => layerType === 'windows' || mark !== undefined;

/** The id a layer has in its map: its `title`, else its `dataRef`. */
export function layerIdOf(layerRef: MapLayerSpec): string {
    return typeof layerRef.title === 'string' && layerRef.title !== '' ? layerRef.title : layerRef.dataRef;
}

/** Refuses a map whose layers would share an id. */
function checkLayerIds(spec: MapSpec, index: number): void {
    const ids = new Set<string>();
    for (const layerRef of spec.layerRefs) {
        const id = layerIdOf(layerRef);
        if (ids.has(id))
            throw new Error(`Map ${index} draws two layers with the id "${id}". A layer's id is its title, else its dataRef: give each layer of a map its own title.`);
        ids.add(id);
    }
}

const DEFAULT_BASEMAP_TITLE = 'Basemap';

/** The title a basemap has in the layer list, its id in the map, which no layer of the map may share. */
export function basemapTitleOf(spec: MapSpec): string {
    return spec.basemap?.title ?? DEFAULT_BASEMAP_TITLE;
}

/**
 * The tile source of a map's basemap: a preset by name, or the source the spec gives. Refuses a name that is not a
 * preset, and a title another layer of the map has.
 */
function basemapSource(spec: MapSpec, index: number): TileSource {
    const basemap = spec.basemap!;
    const title = basemapTitleOf(spec);
    if (spec.layerRefs.some((layerRef) => layerIdOf(layerRef) === title))
        throw new Error(`Map ${index}: the basemap's title "${title}" is also a layer's. Give the basemap a title of its own.`);
    if (typeof basemap.source !== 'string') return basemap.source as TileSource;
    const preset = (TILE_SOURCES as Record<string, TileSource>)[basemap.source];
    if (!preset)
        throw new Error(`Map ${index}: "${basemap.source}" is not a basemap preset (${Object.keys(TILE_SOURCES).join(', ')}).`);
    return preset;
}

/**
 * Refuses a basemap on a map whose workspace is in a CRS autk-core does not know (`isSupportedCrs`). autk-map places the
 * tiles in the map's CRS, which is the workspace's only when autk-core knows it: proj4's own codes, such as EPSG:4326,
 * EPSG:3857 and the UTM zones, and EPSG:3395. autk-map bundles its own copy of autk-core and proj4, so a name registered
 * with the autk-core package's `registerCrs` does not reach it, and the remedy named is a CRS both copies define.
 */
function checkBasemapCrs(spec: MapSpec, crs: string, index: number): void {
    const known: boolean = isSupportedCrs(crs);
    if (spec.basemap && !known)
        throw new Error(`Map ${index}: autk-core does not know ${crs}, the CRS of the map's workspace, so autk-map cannot place the basemap's tiles in it: set the workspace's coordinateFormat to a CRS autk-map knows, such as EPSG:3395, autk-db's default, EPSG:3857, or a WGS 84 UTM zone, EPSG:326xx or EPSG:327xx.`);
}

/** Refuses what a map's basemap says of selecting its tiles (see `basemapPickRefusal`). */
function checkBasemapPicks(spec: MapSpec, index: number): void {
    if (!spec.basemap) return;
    const picking = spec.layerRefs.filter((layerRef) => layerRef.isPick === true).pop();
    const refused = basemapPickRefusal(spec.basemap, {
        terrain: Boolean(spec.terrain),
        pickingLayer: picking && layerIdOf(picking),
        // Read here only for the tiles pickedComps names. The source of any other basemap is checked as its tiles load.
        maxZoom: spec.basemap.pickedComps === undefined ? undefined : basemapSource(spec, index).maxZoom,
    });
    if (refused)
        throw new Error(`Map ${index}: ${refused}`);
}

/**
 * autk-map's options for a basemap's tiles, with `pickZoom`, which an autk-map whose tiles cannot be selected, such as
 * 5.0.0, does not name and ignores.
 */
type TileOptions = Parameters<AutkMap['loadTiles']>[1] & { pickZoom?: number };

/** The id of the layer of `map` that picks, or `undefined` when none does. */
function pickingLayerOf(map: AutkMap): string | undefined {
    return map.activeClickLayer?.layerInfo.id;
}

/**
 * The first layer, raster terrain or an explicit view supplies the origin for autk-map's tiles.
 *
 * With `isPick`, the basemap picks unless a layer the map drew does. autk-map lets one layer of a map pick, the last that
 * asks, and the basemap, which lies under them all, counts as the first, though it loads last.
 */
function loadBasemap(map: AutkMap, spec: MapSpec, index: number): void {
    const { opacity, isPick, pickZoom } = spec.basemap!;
    const title = basemapTitleOf(spec);
    const source = basemapSource(spec, index);
    if (!map.layerManager.hasOrigin)
        throw new Error(`Map ${index}: a basemap needs a layer, raster terrain or a camera center and zoom.`);
    const tiles: TileOptions = { source, opacity, ...(pickZoom !== undefined && { pickZoom }) };
    // autk-map 5 throws for a source it refuses, where 4.1.1 logged it and loaded nothing.
    try {
        map.loadTiles(title, tiles);
    } catch (error) {
        throw new Error(`Map ${index}: autk-map did not load the basemap "${title}": ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!map.getTileStats(title))
        throw new Error(`Map ${index}: autk-map did not load the basemap "${title}": the console says why, as for a source whose urlTemplate has neither {z}, {x} and {y} nor {bbox-epsg-3857}.`);

    if (isPick !== true || pickingLayerOf(map) !== undefined) return;
    map.updateRenderInfo(title, { isClick: true });
    // An autk-map whose tiles cannot be selected, such as 5.0.0, leaves Click off on them and says nothing.
    if (pickingLayerOf(map) !== title)
        throw new Error(`Map ${index}: the installed autk-map cannot select tiles. Take isPick out of the basemap, or install an Autark release that can.`);
}

function hexColor(value: string, key: string, layerId: string): ColorRGB {
    if (!HEX_COLOR.test(value))
        throw new Error(`Layer "${layerId}": ${key} must be a color written #rrggbb, not "${value}".`);
    return ColorMap.hexToRgb(value as ColorHEX);
}

/** What `color`, `stroke` and `width` set on the layer's autk-map render info. Marks have no outline without a `stroke`. */
function styleRenderInfo(layerRef: MapLayerSpec, layerId: string): Partial<LayerRenderInfo> {
    const renderInfo: Partial<LayerRenderInfo> = {};
    if (layerRef.color != null)
        renderInfo.color = hexColor(layerRef.color, 'color', layerId);
    if (layerRef.stroke === false || (layerRef.stroke == null && layerRef.mark !== undefined))
        renderInfo.showBorders = false;
    else if (layerRef.stroke != null)
        renderInfo.strokeColor = hexColor(layerRef.stroke, 'stroke', layerId);
    if (layerRef.width != null)
        renderInfo.polylinesWidth = layerRef.width;
    return renderInfo;
}

/**
 * Whether the layer is colored by value. An explicit `isColorMap` decides. A raster layer is colored by value
 * either way, and this only shows or hides its legend, which a scale of its own, categories of `colorMapDomain` too,
 * or `legend` shows. Otherwise a layer with a `color` is drawn in it, and a layer with a scheme or a `getFnv` value is
 * colored by value.
 */
function colorsByValue(layerRef: MapLayerSpec, type: DrawnType): boolean {
    if (layerRef.isColorMap != null) return layerRef.isColorMap;
    if (type === 'raster')
        return layerRef.colorMapInterpolator != null || layerRef.colorMapRange != null || layerRef.colorMapCenter != null
            || layerRef.colorMapReverse === true || (layerRef.colorMapDomain?.length ?? 0) > 0 || layerRef.legend === true;
    if (layerRef.color != null) return false;
    return layerRef.colorMapInterpolator != null || layerRef.colorMapCategoryColors != null || layerRef.getFnv != null;
}

/** A raster band's values, as autk-map reads them. */
function bandValues(collection: { features?: { properties?: unknown }[] }, band: string): Float32Array | null {
    const values = (collection.features?.[0]?.properties as Record<string, unknown> | undefined)?.[band];
    if (values instanceof Float32Array) return values;
    if ((ArrayBuffer.isView(values) && !(values instanceof DataView)) || Array.isArray(values))
        return Float32Array.from(values as ArrayLike<number>, (v) => (Number.isFinite(Number(v)) ? Number(v) : NaN));
    return null;
}

/**
 * Whether a color map config's scheme is categorical. autk-core 4.1.1 gives every config an interpolator. On Autark's
 * main a config can also be made of colors alone, with no interpolator and a `type` that says whether it is
 * categorical, so both are read here.
 */
function isCategoricalConfig(config: ColorMapConfig): boolean {
    if (config.interpolator !== undefined) return ColorMap.isCategorical(config.interpolator);
    return (config as unknown as { type?: string }).type === 'categorical';
}

/**
 * The colors of a categorical scheme, `#rrggbb` in the scheme's order, or `undefined` for no scheme or one that is not
 * categorical. autk-core colors the categories of a scale alike from a categorical scheme and from colors of a layer's
 * own: by index, the categories past the last color in the last.
 */
function categoricalSchemeColors(name: ColorMapInterpolator | undefined): ColorHEX[] | undefined {
    if (name === undefined || !ColorMap.isCategorical(name)) return undefined;
    const size = ColorMap.getCategoricalSchemeSize(name);
    return size ? ColorMap.getColorArray(name, size).map(ColorMap.rgbToHex) : undefined;
}

/**
 * The domain of a raster's color scale when the layer sets a range, a center or reverse, or `undefined` when it
 * sets none of them, the scheme is categorical, or, without a range, the band has no value. A range is the domain:
 * `[low, high]`, or `[low, center, high]` with a center. Without one, a scale centered on `center` runs from the
 * center less the farthest value's distance to it, to the center plus that distance; when every value is the
 * center, it is not centered. Otherwise it is the domain autk-map resolves from `config`. `reverse` turns it around.
 */
export function rasterScaleDomain(
    values: Float32Array | null, config: ColorMapConfig, center?: number, reverse?: boolean, range?: [number, number],
): number[] | undefined {
    if (isCategoricalConfig(config)) return undefined;
    if (range != null) {
        const domain = center != null ? [range[0], center, range[1]] : [range[0], range[1]];
        return reverse === true ? domain.reverse() : domain;
    }
    if (!values) return undefined;
    let reach = 0;
    let finite = 0;
    for (let i = 0; i < values.length; i++) {
        const value = values[i];
        if (!Number.isFinite(value)) continue;
        finite++;
        if (center != null) reach = Math.max(reach, Math.abs(value - center));
    }
    const centered = center != null && reach > 0;
    if (finite === 0 || (!centered && reverse !== true)) return undefined;
    const domain = centered && center != null
        ? [center - reach, center, center + reach]
        : ColorMap.resolveDomainFromData(values, config) as number[];
    return reverse === true ? [...domain].reverse() : domain;
}

/**
 * The domain of a vector layer's color scale: its range, unless the scheme is categorical. autk-map colors a vector
 * layer on the GPU from its domain's first value to its last, which must be the higher, so the domain is neither
 * centered nor reversed.
 */
function vectorScaleDomain(config: ColorMapConfig, range?: [number, number]): number[] | undefined {
    if (range == null || isCategoricalConfig(config)) return undefined;
    return [range[0], range[1]];
}

/**
 * Refuses a `colorMapRange` that is not two numbers with low less than high, one set with `colorMapDomain`, and
 * one whose layer's `colorMapCenter` lies outside it. The schema refuses the same shapes and the pairing with
 * `colorMapDomain`, but JSON Schema cannot compare two values: a low above its high and a center outside the range
 * are refused only here.
 */
function checkColorMapRange(layerRef: MapLayerSpec): void {
    const range: unknown = layerRef.colorMapRange;
    if (range === undefined) return;
    const refuse = (message: string) => new Error(`Layer "${layerIdOf(layerRef)}": ${message}`);
    const refusal = colorMapRangeRefusal(range, layerRef.colorMapDomain);
    if (refusal)
        throw refuse(refusal);
    const [low, high] = range as [number, number];
    const center = layerRef.colorMapCenter;
    if (center != null && (center < low || center > high))
        throw refuse(`colorMapCenter (${center}) must lie within colorMapRange [${low}, ${high}].`);
}

/**
 * Refuses `colorMapCategoryColors` that are not `#rrggbb`, that do not pair one to one with `colorMapDomain`, or that
 * come with a `colorMapInterpolator`, as `categoryColorsRefusal` reads them.
 */
function checkCategoryColors(layerRef: MapLayerSpec): void {
    const refusal = categoryColorsRefusal(layerRef.colorMapCategoryColors, layerRef.colorMapDomain, layerRef.colorMapInterpolator);
    if (refusal)
        throw new Error(`Layer "${layerIdOf(layerRef)}": ${refusal}`);
}

/**
 * Refuses `colorMapCenter`, and `colorMapReverse: true`, with `colorMapDomain` on a raster layer, as `checkColorMapRange`
 * refuses `colorMapRange` with it. A raster colored by the categories of its domain draws each cell by its code, in the
 * domain's order, and has no scale of numbers to center or reverse: with a categorical scheme, `rasterScaleDomain` left
 * both out, and with another, the scale of numbers they shaped took the domain's place. A vector layer ignores both.
 */
function checkRasterDomain(layerRef: MapLayerSpec, layerId: string): void {
    if (layerRef.colorMapDomain === undefined) return;
    if (layerRef.colorMapCenter != null)
        throw new Error(`Layer "${layerId}": set colorMapCenter or colorMapDomain, not both.`);
    if (layerRef.colorMapReverse === true)
        throw new Error(`Layer "${layerId}": set colorMapReverse or colorMapDomain, not both: with a categorical scheme, reverse colorMapDomain's order instead.`);
}

/** The colors a style of the spec's own gives, all of which autk-map's `setCustomStyle` takes. */
const STYLE_COLORS = ['background', 'surface', 'parks', 'water', 'roads', 'buildings', 'points', 'polylines', 'polygons'] as const;

/**
 * Refuses a `style` that is neither a name nor the nine colors of a style, each `#rrggbb`, and a `highlightColor` or an
 * `invalidValueColor` that is not `#rrggbb`. autk-map would throw at the first color a style lacks.
 */
function checkMapColors(spec: MapSpec, index: number): void {
    const refuse = (message: string) => new Error(`Map ${index}: ${message}`);
    const style: unknown = spec.style;
    if (style !== undefined && typeof style !== 'string') {
        if (style === null || typeof style !== 'object' || Array.isArray(style))
            throw refuse(`style must be the name of one of autk-map's styles or the colors of a style, not ${JSON.stringify(style)}.`);
        const missing = STYLE_COLORS.filter((key) => !(key in style));
        if (missing.length > 0)
            throw refuse(`style gives no color for ${missing.join(', ')}: a style of the spec's own gives each of ${STYLE_COLORS.join(', ')}.`);
        for (const key of STYLE_COLORS) {
            const color = (style as Record<string, unknown>)[key];
            if (typeof color !== 'string' || !HEX_COLOR.test(color))
                throw refuse(`style.${key} must be a color written #rrggbb, not ${JSON.stringify(color)}.`);
        }
    }
    for (const key of ['highlightColor', 'invalidValueColor'] as const) {
        const color: unknown = spec[key];
        if (color !== undefined && (typeof color !== 'string' || !HEX_COLOR.test(color)))
            throw refuse(`${key} must be a color written #rrggbb, not ${JSON.stringify(color)}.`);
    }
}

/** Sets a map's style, and its highlight and invalid-value colors, which autk-map keeps for each map. */
function applyMapColors(map: AutkMap, spec: MapSpec): void {
    if (typeof spec.style === 'string')
        map.style.setPredefinedStyle(spec.style);
    else if (spec.style)
        map.style.setCustomStyle(spec.style as MapStyleShape);
    if (spec.highlightColor !== undefined)
        map.style.setHighlightColor(spec.highlightColor as ColorHEX);
    if (spec.invalidValueColor !== undefined)
        map.style.setInvalidValueColor(spec.invalidValueColor as ColorHEX);
}

/** Refuses a `widthBy` that is not a path, and one set with `width`, which gives every line one width. */
function checkWidthBy(layerRef: MapLayerSpec, layerId: string): void {
    const scale = layerRef.widthScale;
    if (scale !== undefined && (!Number.isFinite(scale) || scale <= 0 || layerRef.width !== undefined || layerRef.widthBy !== undefined))
        throw new Error(`Layer "${layerId}": widthScale needs a positive factor without width or widthBy.`);
    const path: unknown = layerRef.widthBy;
    if (path === undefined) return;
    if (typeof path !== 'string' || path === '')
        throw new Error(`Layer "${layerId}": widthBy must be the dot path to each line's width, not ${JSON.stringify(path)}.`);
    if (layerRef.width !== undefined)
        throw new Error(`Layer "${layerId}": set width or widthBy, not both: width gives every line one width.`);
}

/** Refuses a `replaces` that is not a path, and one on a layer that is not drawn as windows, which replaces no building. */
function checkReplaces(layerRef: MapLayerSpec, layerId: string): void {
    const column: unknown = layerRef.replaces;
    if (column === undefined) return;
    if (typeof column !== 'string' || column === '')
        throw new Error(`Layer "${layerId}": replaces must name the column its windows and the buildings share, not ${JSON.stringify(column)}.`);
    if (layerRef.layerType !== 'windows')
        throw new Error(`Layer "${layerId}": replaces hides the buildings that windows stand for, and the layer does not draw windows: set layerType: 'windows'.`);
}

/**
 * Sets the width of each line of a roads layer from the property `widthBy` names, as autk-map's widths by feature
 * (`polylinesWidthByComponent`): a line without a positive number there keeps the width autk-map gave its kind of road.
 * autk-map gives every polylines layer one width, which wins over widths by feature and which a layer cannot clear, so
 * only a roads layer takes it.
 */
function applyWidthBy(map: AutkMap, layerId: string, path: string, type: DrawnType, data: FeatureCollection): void {
    if (type !== 'roads')
        throw new Error(`Layer "${layerId}": widthBy sets the width of each line of a roads layer, and the layer is drawn as ${type}: draw a table of lines as roads with layerType: 'roads'.`);
    const layer = map.layerManager.searchByLayerId(layerId) as unknown as
        { components?: Array<{ featureIndex?: number }>; layerRenderInfo: LayerRenderInfo } | null;
    const components = layer?.components ?? [];
    const widths = new Float32Array(components.length);
    widths.set(layer?.layerRenderInfo.polylinesWidthByComponent?.subarray(0, components.length) ?? []);
    const relative = propertyPath(path);
    let given = 0;
    components.forEach((component, position) => {
        const feature = data.features[component.featureIndex ?? position];
        const width = Number(valueAtPath(feature?.properties, relative));
        if (Number.isFinite(width) && width > 0) {
            widths[position] = width;
            given++;
        }
    });
    if (given === 0)
        throw new Error(`Layer "${layerId}": widthBy "${path}" gives no line of the layer a width: none has a positive number there.`);
    map.updateRenderInfo(layerId, { polylinesWidthByComponent: widths });
}

/**
 * Refuses marks on a map whose workspace is in a CRS autk-core does not know: autk-streets measures them in meters on the
 * ground with autk-core's transforms.
 */
function checkMarksCrs(spec: MapSpec, crs: string): void {
    const marked = spec.layerRefs.find(({ mark }) => mark !== undefined);
    if (marked && !isSupportedCrs(crs))
        throw new Error(`Layer "${layerIdOf(marked)}": autk-core does not know ${crs}, the CRS of the map's workspace, so the sizes of its marks have no length in it: set the workspace's coordinateFormat to a CRS autk-core knows, such as EPSG:3395, autk-db's default, or a WGS 84 UTM zone, EPSG:326xx or EPSG:327xx.`);
}

/**
 * Puts the flat marks of a map above its other flat layers, in the order of `layerRefs`, once every layer is loaded, its
 * basemap too: autk-map would draw those that are lines, which it takes for roads, below every area. Each of the others is
 * listed, since autk-map moves a listed layer past the fewest others, and so are the trips, whose layers come and go.
 */
function raiseMarks(map: AutkMap, spec: MapSpec): void {
    const marks = spec.layerRefs.filter(({ mark }) => mark !== undefined && mark.orientation !== 'upright').map(layerIdOf);
    if (marks.length === 0) return;
    const others = map.layerManager.layers.map(({ layerInfo }) => layerInfo.id).filter((id) => !marks.includes(id));
    map.setLayerOrder([...others, ...(spec.flowData ? ['flow-origins', 'flow-destinations'] : []), ...marks]);
}

/** Refuses `legend` on two layers of a map, which shows one legend, and on a map whose `showUi` hides its legend. */
function checkLegend(spec: MapSpec, index: number): void {
    const legends = spec.layerRefs.filter((layerRef) => layerRef.legend === true).map(layerIdOf);
    if (legends.length > 1)
        throw new Error(`Map ${index}: layers ${legends.map((id) => `"${id}"`).join(' and ')} each set legend: a map shows one legend.`);
    const hidden = legends.length === 1 ? hiddenLegendRefusal(spec.showUi, legends[0]) : undefined;
    if (hidden)
        throw new Error(hidden);
}

/** Whether the installed autk-map has a lens, as 5.0.0 does not. */
const hasLens = (map: object): map is LensMap => typeof (map as Partial<LensMap>).setLens === 'function';

/**
 * Shows the color scale of the layer that sets `legend` in the map's legend, which otherwise shows the last layer whose
 * colors autk-map set. On a map left without its lens, neither is a layer in it, since the map draws none of those: the
 * legend shows the last layer colored by value outside it, or nothing. It sets the legend's layer alone, through the map
 * UI's `activeLayer`: autk-map's `changeActiveLayer` would also make that layer the only one of the map that picks. It
 * refuses a layer drawn in one color.
 */
function showLegendOf(map: AutkMap, spec: MapSpec): void {
    const scaleOf = (layerRef: MapLayerSpec) => {
        const layer = map.layerManager.searchByLayerId(layerIdOf(layerRef));
        return layer?.layerRenderInfo.isColorMap ? layer : null;
    };
    const named = spec.layerRefs.find((candidate) => candidate.legend === true);
    if (named && !scaleOf(named))
        throw new Error(`Layer "${layerIdOf(named)}": legend shows the color scale of a layer colored by value, and the layer is drawn in one color.`);
    const isLeftOut = (layerRef: MapLayerSpec) => layerRef.isLens === true && hasLens(map) && map.lens === null;
    if (named && !isLeftOut(named)) map.ui.activeLayer = scaleOf(named);
    else if (spec.layerRefs.some(isLeftOut))
        map.ui.activeLayer = spec.layerRefs.filter((layerRef) => !isLeftOut(layerRef)).map(scaleOf).filter((layer) => layer !== null).pop() ?? null;
    else return;
    map.ui.refreshLegend(null);
}

/** Refuses a map's `lens` (see `lensRefusal`), one the installed autk-map cannot draw, and a layer in the lens of a map that has none. */
function checkLens(spec: MapSpec, index: number): void {
    const refused = lensRefusal(spec.lens)
        ?? (spec.lens && !hasLens(AutkMap.prototype) ? 'the installed autk-map has no lens. Take lens out of the map, or install an Autark release that has one.' : undefined);
    if (refused) throw new Error(`Map ${index}: ${refused}`);
    const inside = spec.lens ? undefined : spec.layerRefs.find((layerRef) => layerRef.isLens === true);
    if (inside) throw new Error(`Layer "${layerIdOf(inside)}": isLens draws the layer in the lens of its map, which has none: give the map a lens.`);
}

/** The layer types that draw each kind of geometry, and how a refusal says so. */
const LAYER_KINDS: ReadonlyArray<{ types: readonly DrawnType[]; drawn: string }> = [
    { types: ['points', 'windows'], drawn: 'a table of points is drawn as points' },
    { types: ['polylines', 'roads'], drawn: 'a table of lines is drawn as polylines or roads' },
    { types: ['polygons', 'surface', 'parks', 'water', 'buildings'], drawn: 'a table of polygons is drawn as polygons, surface, parks, water or buildings' },
    { types: ['raster'], drawn: 'a raster table is drawn as raster' },
];

/**
 * The type the map draws a layer's table as: its `layerType`, which is refused when it is not of the table's kind of
 * geometry, else the table's own type.
 */
function drawnType(layerRef: MapLayerSpec, tableType: LayerType | undefined, layerId: string): DrawnType {
    const wanted = layerRef.layerType;
    if (wanted === undefined || tableType === undefined) return (wanted ?? tableType) as DrawnType;
    const kind = LAYER_KINDS.find((candidate) => candidate.types.includes(tableType));
    if (!kind || kind.types.includes(wanted)) return wanted;
    throw new Error(`Layer "${layerId}": layerType "${wanted}" cannot draw the table "${layerRef.dataRef}", a ${tableType} table: ${kind.drawn}.`);
}

/**
 * Why the map has no layer of a layer of the spec, whose table has `count` features for autk-map, or for marks: autk-map
 * makes no layer of them (4.1.1 logged it, and 5 throws, which the map adapter catches) and the run goes on without it. autk-core 4.1.1 raises a building part only from `height`, `building:height`,
 * `levels` or `building:levels`, to a height above the part's minimum (`TriangulatorBuildings.computeBuildingHeights`),
 * and autk-map makes no buildings layer of features it raises no part of.
 */
function layerNotMade(layerRef: MapLayerSpec, type: DrawnType | undefined, count: number): string {
    if (count === 0) return `the table "${layerRef.dataRef}" has no feature to draw, so the map has no layer of it.`;
    const features = `${count} feature${count === 1 ? '' : 's'}`;
    if (layerRef.mark !== undefined)
        return `none of the ${features} of the table "${layerRef.dataRef}" has a mark to draw, so the map has no layer of them: one without a value, or with a size of 0, has none.`;
    if (type === 'buildings') {
        const remedy = layerRef.buildingsZeroHeight === true
            ? 'Each part has one of them, with a height not above its minimum.'
            : 'Give the features one of those keys, or set buildingsZeroHeight: true to raise each part without them to a random height.';
        return `autk-map drew no building of the ${features} of the table "${layerRef.dataRef}", so the map has no layer of them: `
            + `autk-core raises a building part only from height, building:height, levels or building:levels, to a height above the part's minimum. ${remedy}`;
    }
    if (type === 'raster')
        return `autk-map drew nothing of the raster table "${layerRef.dataRef}", so the map has no layer of it.`;
    return `autk-map drew none of the ${features} of the table "${layerRef.dataRef}"${type ? ` as ${type}` : ''}, so the map has no layer of them.`;
}

/**
 * Leaves out a layer the map has no layer of, as autk-map leaves it out, so the run goes on with the others, as 5.6.0
 * did: it warns why when autk-map was handed features for the layer, and refuses the keys that need the layer, `legend`
 * and `pickedComps`. The run's lookup and its links do not name the layer. It gives why the map has no layer of it.
 */
function leaveOut(layerRef: MapLayerSpec, layerId: string, type: DrawnType | undefined, count: number): string {
    const cause = layerNotMade(layerRef, type, count);
    const needs = layerRef.legend === true ? 'legend' : layerRef.pickedComps !== undefined ? 'pickedComps' : undefined;
    if (needs)
        throw new Error(`Layer "${layerId}": ${needs} needs the layer, and ${cause}`);
    if (count > 0)
        console.warn(`Layer "${layerId}": ${cause}`);
    return cause;
}

/** Refuses a list of feature positions that is not whole numbers from 0, as `key` of a layer. */
function checkPositions(positions: unknown, key: string, layerId: string): void {
    if (!Array.isArray(positions) || !positions.every((position) => Number.isInteger(position) && position >= 0))
        throw new Error(`Layer "${layerId}": ${key} must list the positions of features the layer draws, whole numbers from 0, not ${JSON.stringify(positions)}.`);
}

/**
 * The positions of the features `layer` hides now, as autk-map's own getters give them: a vector layer's `skippedIds`,
 * and on a points layer, which keeps no such list, each feature whose first point instance its `skippedVertices` hides,
 * its components holding their instances up to a running count, `nPoints`. So the calls that hide and show features,
 * autk-map's `setSkipped` and the layer's own, a host's after the run included, count.
 */
export function hiddenNow(layer: unknown): ReadonlySet<number> {
    const { skippedIds, skippedVertices, components } = (layer ?? {}) as { skippedIds?: unknown; skippedVertices?: unknown; components?: unknown };
    if (Array.isArray(skippedIds)) return new Set(skippedIds as number[]);
    const hidden = new Set<number>();
    if (!ArrayBuffer.isView(skippedVertices) || !Array.isArray(components)) return hidden;
    const vertices = skippedVertices as unknown as ArrayLike<number>;
    const counts = components as Array<{ nPoints?: number } | null>;
    counts.forEach((component, position) => {
        const first = position > 0 ? Number(counts[position - 1]?.nPoints) : 0;
        if (first < Number(component?.nPoints) && vertices[first] > 0) hidden.add(position);
    });
    return hidden;
}

/**
 * The positions of `selection`, picked on the layer `layerId` of `map`, that the layer shows as the pick arrives.
 * autk-map picks no hidden feature, but a pick reports every feature the layer holds picked, one picked before the
 * layer hid it too: the grammar leaves it out of the picks it forwards and of what it hands the plots linked to the
 * layer.
 */
export function shownPicks(map: AutkMap, layerId: string, selection: number[]): number[] {
    if (selection.length === 0) return selection;
    const hidden = hiddenNow(map.layerManager.searchByLayerId(layerId));
    return hidden.size > 0 ? selection.filter((position) => !hidden.has(position)) : selection;
}

/** Refuses positions on a raster layer, which draws no features, and positions past the last feature a layer draws. */
function checkDrawnPositions(positions: readonly number[], key: string, layerId: string, type: DrawnType, count: number): void {
    if (type === 'raster')
        throw new Error(`Layer "${layerId}": ${key} names features, and a raster layer has none.`);
    const past = positions.find((position) => position >= count);
    if (past !== undefined)
        throw new Error(`Layer "${layerId}": ${key} names position ${past}, past the ${count} features the layer draws.`);
}

/**
 * Refuses a layer's `pickedComps` when the layer does not set `isPick`, or when a later layer of its map sets it: only
 * the layer that picks takes picks, which a click there changes, and autk-map lets one layer of a map pick, the last
 * that asks.
 */
function checkPickedComps(spec: MapSpec): void {
    spec.layerRefs.forEach((layerRef, at) => {
        if (layerRef.pickedComps === undefined) return;
        const layerId = layerIdOf(layerRef);
        checkPositions(layerRef.pickedComps, 'pickedComps', layerId);
        if (layerRef.isPick !== true)
            throw new Error(`Layer "${layerId}": pickedComps draws features as picked, and only the layer that picks takes picks: set isPick: true.`);
        const later = spec.layerRefs.slice(at + 1).find((other) => other.isPick === true);
        if (later)
            throw new Error(`Layer "${layerId}": pickedComps draws features as picked on the layer that picks, but layer "${layerIdOf(later)}", after it, picks too: autk-map lets one layer of a map pick, the last.`);
    });
}

/**
 * Why a map in a workspace of the CRS `own` does not draw `raster`, or `undefined` when it does. A shade pass measures in
 * meters, and its raster names the CRS its cells are square in (`crs`), which is not the workspace's when that is in degrees
 * or a Mercator. autk-map draws a raster by its box, so it would lie far off, without a word.
 */
function rasterElsewhere(raster: FeatureCollection, own: string): string | undefined {
    const crs = (raster as { crs?: { properties?: { name?: unknown } } }).crs?.properties?.name;
    if (typeof crs !== 'string' || crs.toUpperCase() === own.toUpperCase()) return undefined;
    return `its raster was measured in ${crs}, and the map's workspace is in ${own}, where its cells have no place. Set that workspace's coordinateFormat to "${crs}" in workspaces.`;
}

/**
 * Resolves a grammar value path such as `count.noise` to the raster band that holds it, by the band's id (`band_1`, ...)
 * or its label: autk-db labels a heatmap's bands `<aggregateFn>_<table>`. Without a path, the first band. A raster of
 * one band is read whatever the path names; on a raster of several, a path that names none of them is refused, since
 * another band would show other values. `refuse` makes the error from the sentence that says so.
 */
function rasterBand(collection: { features?: { properties?: unknown }[] }, path: string | undefined, refuse: (message: string) => Error): string {
    const props = collection.features?.[0]?.properties as { bands?: { id: string; label?: string }[] } | undefined;
    const bands = props?.bands ?? [];
    if (path === undefined) return bands[0]?.id ?? '';
    const band = bands.find((b) => b.id === path || b.label === path.replace(/\./g, '_'));
    if (band) return band.id;
    if (bands.length > 1) {
        const names = bands.map((b) => (b.label && b.label !== b.id ? `${b.id} (${b.label})` : b.id));
        throw refuse(`"${path}" names none of its ${bands.length} bands: ${names.join(', ')}.`);
    }
    return bands[0]?.id ?? path;
}

/**
 * Why a run refuses `camera`, or `undefined` when it takes it: a pitch that is not at least 0 and less than 90 degrees,
 * a center that is not `[longitude, latitude]` in degrees, or a motion `motionRefusal` refuses from the view the camera
 * sets. At 90 the eye would sit on the ground, edge-on to the map's flat layers, and autk-map's pan, which moves the eye
 * by its height, would stand still. The schema refuses the same pitches and centers, and the steps of a shape it reads.
 */
function cameraRefusal(camera: CameraSpec): string | undefined {
    if (camera.standAt !== undefined) return standRefusal(camera);
    if (camera.fitBounds && (camera.center !== undefined || camera.zoom !== undefined || camera.route !== undefined))
        return 'camera.fitBounds cannot be combined with center, zoom or route.';
    if (camera.route !== undefined) return routeRefusal(camera);
    if (camera.zoom !== undefined && (!Number.isFinite(camera.zoom) || camera.zoom < 0 || camera.zoom > 30))
        return 'camera.zoom must be between 0 and 30.';
    const { pitch } = camera as { pitch?: unknown };
    if (pitch === undefined || (typeof pitch === 'number' && pitch >= 0 && pitch < 90))
        return centerRefusal(camera.center) ?? motionRefusal(camera.motion, { tilt: camera.pitch ?? 0, bank: 0 });
    const shown = typeof pitch === 'number' ? String(pitch) : JSON.stringify(pitch);
    return `camera.pitch must be at least 0 and less than 90 degrees, not ${shown}: at 90 the eye would sit on the ground, edge-on to the map's flat layers, and the map could not pan.`;
}

/**
 * The height of a map's canvas in CSS pixels, which gives a zoom level its scale, or `undefined` on a canvas with no CSS
 * height, such as one in a container hidden with `display: none`: a zoom has no scale there, and autk-map's `setView`
 * throws "View requires a nonempty viewport." Neither the canvas's `height` attribute, in device pixels, nor the
 * renderer's size, at least 1 CSS pixel, stands in for it. Every view the adapter sets from a zoom reads the height
 * here, `zoomDistance` and `setLayerlessView`, so each keeps the map's view on a hidden canvas, and a host sets the
 * camera again once the canvas shows.
 */
function zoomScaleHeight(map: AutkMap): number | undefined {
    const height = map.canvas.clientHeight;
    return height > 0 ? height : undefined;
}

/**
 * Puts the origin of a map without layers at `center`, `[longitude, latitude]`, where autk-map places its tiles from,
 * and looks at it from the distance of `zoom`, with autk-map's `setView`. On a canvas without a zoom scale (see
 * `zoomScaleHeight`) it puts the origin there alone, as `setView` does, and the map keeps its view, looking at the
 * center: `applyCamera`, which the run calls next, skips the zoom there too.
 */
function setLayerlessView(map: AutkMap, [longitude, latitude]: [number, number], zoom: number): void {
    if (zoomScaleHeight(map) !== undefined) {
        map.setView({ center: { longitude, latitude }, zoom });
        return;
    }
    const [x, y] = lonLatToCrs(map.workspaceCrs, longitude, latitude);
    map.layerManager.initializeOrigin({ type: 'FeatureCollection', features: [], bbox: [x, y, x, y] });
}

/**
 * Match AutkMap.setView's 256 CSS pixel tiles. Its initialTileView helper is private, and calling setView
 * would reset the camera and require a geographic center even when the target comes from fitBounds.
 * `undefined` on a canvas without a zoom scale (see `zoomScaleHeight`).
 */
function zoomDistance(map: AutkMap, zoom: number, x: number, y: number): number | undefined {
    const height = zoomScaleHeight(map);
    if (height === undefined) return undefined;
    const crs = map.workspaceCrs;
    let worldWidth = 2 * Math.PI * EARTH_RADIUS;
    if (crs === 'EPSG:4326') worldWidth = 360;
    else if (crs !== 'EPSG:3395' && crs !== 'EPSG:3857') {
        const [ox, oy] = map.layerManager.hasOrigin ? map.layerManager.origin : [0, 0];
        worldWidth *= crsScaleAt(crs, [x + ox, y + oy]).x;
    }
    const unitsPerPixel = worldWidth / (256 * 2 ** zoom);
    return unitsPerPixel * height / (2 * Math.tan(map.camera.getFovyRadians() / 2));
}

/**
 * Moves a map's camera as `camera` says, from the view that fits the map's layers. The camera reports each change,
 * so the map redraws without a request. It refuses a pitch that is not at least 0 and less than 90 degrees, and a
 * `center` that `resolveCameraCenter` has not put on the map. On a map whose terrain the grammar raised, it looks at
 * the ground, at the terrain's height under the point it looks at, and sets the eye's distance from that point: `zoom`'s,
 * else that of the view that fits the terrain. On a map whose terrain autk-map streams from tiles, it looks at the
 * ground of the tiles loaded so far, at 0 where none has, and the camera follows the ground as they load
 * (`followTileGround`). On a canvas with no CSS height, such as one in a hidden container, it skips `zoom` and keeps
 * the eye's distance, as without zoom: a host calls it again once the canvas shows. With `standAt`, it stands at the
 * place `resolveCameraStand` found for the map, whatever the view was, and refuses any other.
 *
 * The map adapter calls it once the map's layers are loaded and before the map's first `draw()`. A host that builds
 * its own map from a spec's `map` entry calls it at the same point, so the map looks from where the grammar's would.
 */
export function applyCamera(map: AutkMap, camera: CameraSpec): void {
    const refused = cameraRefusal(camera);
    if(refused) throw new Error(refused);
    if (camera.standAt) {
        standCamera(map, camera.standAt);
        return;
    }
    leaveStand(map);
    if (camera.fitBounds) {
        if (!map.layerManager.bounds) throw new Error('camera.fitBounds needs a layer with bounds.');
        map.fitBounds();
    }
    const center = camera.center && centerOnMap(map, camera.center);
    if(camera.zoom === undefined && !camera.pitch && !camera.bearing && !center) {
        followTileGround(map);
        return;
    }

    // Turn the view around the point it looks at, `center` or else the one the view looks at now: the eye moves on a
    // sphere around that point, so the data stays in view at any pitch. `pitch` is the angle from straight down and
    // `bearing` the compass heading of the view, clockwise from north.
    const view = map.camera;
    const [x, y] = center ?? view.getLookAt();
    // autk-map draws a terrain at its raw elevation, which can lie kilometres above z = 0: the point looked at is on the
    // ground, and the eye's distance is measured from it. Without zoom, it is the height of the eye of the view this
    // turns, as on a flat map: the view that fits the layers, or the terrain, which autk-map measures from z = 0.
    const ground = groundHeight(map, x, y);
    // On a hidden canvas `zoom` is skipped, and the eye keeps its distance as without zoom, so the run draws the map: a
    // host turns it again once the canvas shows, as with any view of a canvas that changed size.
    const zoomed = camera.zoom !== undefined ? zoomDistance(map, camera.zoom, x, y) : undefined;
    const distance = zoomed ?? Math.abs(view.getEye()[2]);
    const pitch = (camera.pitch ?? 0) * Math.PI / 180;
    const bearing = (camera.bearing ?? 0) * Math.PI / 180;
    const eye = [
        x - distance * Math.sin(pitch) * Math.sin(bearing),
        y - distance * Math.sin(pitch) * Math.cos(bearing),
        ground + distance * Math.cos(pitch),
    ];
    // The view's up direction: across the line of sight at any pitch, toward the far side of the view, as autk-map's own
    // tilt leaves it. autk-map's pan, tilt and zoom at the cursor move along it and take it to be across the line of
    // sight; a horizontal one is not, beyond a pitch of 0. The view itself is the same either way.
    const up = [Math.cos(pitch) * Math.sin(bearing), Math.cos(pitch) * Math.cos(bearing), Math.sin(pitch)];
    // Keep distant views and sub-unit views (including geographic workspaces) inside the clipping planes.
    if (zoomed === undefined) view.resetCamera(up, [x, y, ground], eye);
    else resetZoomView(view, up, [x, y, ground], eye);
    // Terrain tiles load after this, and raise the ground under the view.
    followTileGround(map);
}

/**
 * Why a map in a workspace of the CRS `crs` takes no terrain, or `undefined` when it takes one. autk-map raises a
 * terrain in the CRS it was made with, which it reads with proj4.
 *
 * The grammar makes it in the workspace's CRS when autk-core's `isSupportedCrs` takes it (see `resolveMap`). autk-map
 * refuses a terrain in such a CRS that is not projected, such as one in degrees, and divides a raster's heights by the
 * CRS's meters to its unit, where the grammar's camera keeps them as the band gives them (see camera.ts): only a CRS in
 * meters keeps the two alike. The map adapter refuses another before the map is made. autk-map bundles its own copy of
 * autk-core and proj4, so a name registered with the autk-core package's `registerCrs` does not reach it, and the
 * remedy named is a CRS both copies define.
 *
 * In a CRS `isSupportedCrs` refuses, such as EPSG:2263, autk-map is made in its default, EPSG:3395, in meters. With
 * its validation off, it reads that CRS for a raster's terrain only for its meters to its unit, 1, so it raises the
 * band's heights as they are, in the workspace's units, and places the raster by its bbox around the layers' origin,
 * both in the workspace's units too: the ground rises under the layers as the grammar's camera measures it. Such a
 * terrain is taken in a projected CRS, and `crsMetresPerUnit`, whose proj4 throws on such a CRS, is not asked:
 * `terrainUnitRefusal` measures the CRS's unit through autk-db and refuses one of angles.
 */
function terrainCrsRefusal(crs: string): string | undefined {
    if (!isSupportedCrs(crs))
        return undefined;
    const metresPerUnit = crsMetresPerUnit(crs);
    if (metresPerUnit !== 1)
        return `terrain needs the map's workspace in a projected CRS in meters, and ${crs}, its CRS, ${metresPerUnit === null ? 'is not projected' : `measures ${metresPerUnit} m to its unit`}: set the workspace's coordinateFormat to a projected CRS in meters, such as EPSG:3395, autk-db's default.`;
    return undefined;
}

/**
 * The meters a unit of the workspace `db` works in, of the CRS `crs`, spans on the ground at the middle of the raster
 * `terrain` names (`metresPerUnitAt`). `undefined` when the table is not a raster, its extent is not finite, or the
 * transform fails or gives no point.
 */
async function metresPerUnitAtTerrain(db: AutkDb, terrain: TerrainSpec, crs: string): Promise<number | undefined> {
    const table = db.getTablesMetadata().find((candidate) => candidate.name === terrain.dataRef);
    if (table?.type !== 'raster') return undefined;
    try {
        const bbox = (await db.getRaster(terrain.dataRef)).bbox ?? [];
        const [west, south, east, north] = bbox.length === 6 ? [bbox[0], bbox[1], bbox[3], bbox[4]] : [bbox[0], bbox[1], bbox[2], bbox[3]];
        return await metresPerUnitAt(db, [(Number(west) + Number(east)) / 2, (Number(south) + Number(north)) / 2], crs);
    } catch {
        return undefined;
    }
}

/**
 * Why a map in a workspace of the CRS `crs`, which autk-core does not know, takes no terrain, or `undefined` when it
 * takes one. autk-map is made in EPSG:3395 then and raises the band's heights as they are, in the workspace's units (see
 * `terrainCrsRefusal`): in a CRS of angles, such as EPSG:4258's degrees, heights in meters rise as many degrees over a
 * raster a fraction of a degree across, a spike. A unit that spans more than 1000 m on the ground at the middle of the
 * raster (`metresPerUnitAtTerrain`) is an angle: a degree of longitude spans about 111 km at the equator, 84 km at New
 * York and 19 km at 80 degrees north, and a foot or a meter far less than 1000 m. A terrain whose unit cannot be
 * measured is not refused here, as one whose dataRef names no raster table, which `loadTerrain` refuses, or one whose
 * middle the transform gives no point for.
 */
async function terrainUnitRefusal(db: AutkDb, terrain: TerrainSpec, crs: string): Promise<string | undefined> {
    if (isSupportedCrs(crs))
        return undefined;
    const metres = await metresPerUnitAtTerrain(db, terrain, crs);
    if (metres === undefined || metres <= 1000)
        return undefined;
    return `terrain needs the map's workspace in a projected CRS, and ${crs}, its CRS, is not projected, its unit spanning about ${Math.round(metres / 1000)} km at the middle of the raster: set the workspace's coordinateFormat to a projected CRS, such as EPSG:3395, autk-db's default.`;
}

/**
 * Raises the map's ground to the heights of a raster band, through autk-map's `loadTerrain`, once its layers are
 * loaded. autk-map drapes the flat layers over the ground the raster covers, and the view is fitted to that ground with
 * autk-map's `resetCamera`, which in terrain mode frames the heights: autk-map 4.1.1 also frames them as it enables the
 * terrain, while Autark's main keeps the view the map's layers set. It refuses a `dataRef` that names no raster table of
 * the map's workspace, and a `band` that names none of several bands.
 *
 * The heights are the band's own, a cell without a value at 0, as the grammar's ground, which its camera and tours are
 * measured from (`keepTerrainGround`), holds them: autk-map is handed `validation: false`. Its validation, on by
 * default, would fill a cell without a value from the nearest cell with one, and rewrite the heights it takes for
 * outliers.
 */
async function loadTerrain(map: AutkMap, context: AutkDb, terrain: TerrainSpec, index: number): Promise<void> {
    const refuse = (message: string) => new Error(`Map ${index}: terrain ${message}`);
    const table = context.getTablesMetadata().find((candidate) => candidate.name === terrain.dataRef);
    if (!table)
        throw refuse(`dataRef "${terrain.dataRef}" names no table of the map's workspace.`);
    if (table.type !== 'raster')
        throw refuse(`dataRef "${terrain.dataRef}" names a ${table.type ?? 'plain'} table, and a terrain takes its heights from a raster table, such as a geotiff source's.`);
    const collection = await context.getRaster(terrain.dataRef) as unknown as FeatureCollection;
    const band = rasterBand(collection, terrain.band, (message) => refuse(`band ${message}`));
    try {
        map.loadTerrain({ source: { collection, property: band }, validation: false });
        map.resetCamera();
    } catch (error) {
        throw refuse(`"${terrain.dataRef}": ${error instanceof Error ? error.message : String(error)}`);
    }
    // The ground the map's camera and its tours are measured from.
    keepTerrainGround(map, collection, band);
}

/**
 * Which of the `count` features a vector layer was handed it draws at each of its positions. autk-map draws each feature it
 * is handed as one component, in order, and none for a feature with nothing to draw; a component names its feature by its
 * index among those handed (`featureIndex`).
 */
function drawnFeatures(map: AutkMap, layerId: string, count: number): number[] {
    const layer = map.layerManager.searchByLayerId(layerId) as unknown as { components?: Array<{ featureIndex?: number }> } | null;
    const components = layer?.components;
    if (!Array.isArray(components)) return Array.from({ length: count }, (_, at) => at);
    return components.map((component, position) => (Number.isInteger(component?.featureIndex) ? component.featureIndex! : position));
}

/** The box a raster covers, in the CRS of its cells, or `undefined` when it comes with none. A box can hold heights too. */
function rasterBox({ bbox }: FeatureCollection): Box | undefined {
    const box = bbox?.length === 6 ? [bbox[0], bbox[1], bbox[3], bbox[4]] : bbox?.slice(0, 4);
    return box?.length === 4 && box.every(Number.isFinite) ? box as Box : undefined;
}

/**
 * Puts the origin of a map whose first layer is a raster at the middle of the raster, before autk-map loads it, so a
 * map that draws a raster alone, such as a heatmap, draws it. autk-map draws every layer of a map from one origin, the
 * middle of the geometries of the first collection it loads. A raster's one feature has no geometry, so autk-map
 * before urban-toolkit/autark#125 put the origin at [0, 0], thousands of kilometres from the raster, and drew an empty
 * canvas. The autk-map that `next` pins has #125 (`resolveCollectionBounds`), which reads a raster by its `bbox`, so
 * there this call sets the origin and bounds autk-map would set itself. It can go once package.json names autk 5.0.0.
 */
function setRasterOrigin(map: AutkMap, raster: FeatureCollection): void {
    if(map.layerManager.hasOrigin) return;
    const box = rasterBox(raster);
    if(!box) return;
    const [west, south, east, north] = box;
    map.layerManager.initializeOrigin({
        type: 'FeatureCollection',
        features: [{
            type: 'Feature',
            properties: {},
            geometry: { type: 'Polygon', coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]] },
        }],
    });
}

/**
 * Destroys a map a run made and does not keep: its layers failed to load, or `AutkGrammar` let the run go. autk-map's
 * `destroy()` unconfigures the WebGPU context of the map's canvas, which every map drawn on that canvas shares, and only
 * a resize of the window configures it again: each map of `kept` on the canvas, such as the next run's, configures it
 * again and draws a frame, or it would draw nothing more. `kept` is the grammar's list of maps, which `destroy()` empties
 * in place rather than replacing, so it holds the maps the grammar keeps now, though the run that made `map` was let go.
 */
function destroyUnkept(map: AutkMap, kept?: AutkMap[]): void {
    try {
        map.destroy();
    } catch {
        // The run reports its own error, or none, not the teardown's.
    }
    kept?.forEach((other) => {
        if (other.canvas !== map.canvas) return;
        try {
            other.renderer.configureContext();
            other.requestRender();
        } catch {
            // The run reports its own error here too, and one map that fails here stops no other from drawing again.
        }
    });
}

/** The map adapter `AutkGrammar` runs: a run hands `resolveMap` its own `live` (see {@link createMapAdapter}). */
export interface AutkMapAdapter extends MapAdapter {
    resolveMap(context: AutkDb | undefined, spec: MapSpec, index?: number, live?: () => boolean): Promise<void>;
}

/**
 * The map adapter `AutkGrammar` runs. Each map it draws goes in `maps` at its index, and each of its layers in `layers`,
 * with the rows it draws, so every map stays known, though several draw one table. A table's export is taken once a
 * run, in `exports`, which the plot adapter reads too. `resolveMap` makes no map once the `live` its run passes says
 * `AutkGrammar` let the run go, and destroys a map it was loading then, so the run leaves nothing on the page and in the
 * grammar. `sources` is the cache of the data adapter, in which a layer of windows reads its rows as a plot does, each one
 * a GeoJSON source gave (see `givenRows`), where autk-db's table can lack some.
 */
export function createMapAdapter(targets?: Targets, layers?: DrawnLayers, computeCache?: ComputeCache, maps?: AutkMap[], computeTypes?: ComputeLayerTypes, exports?: LayerExports, sources?: GeoJsonCache): AutkMapAdapter {

    /** What a layer of a map draws: the key of the row at each of its positions, and the collection they are rows of. */
    type LoadedLayer = { rows: string[]; collection: FeatureCollection };

    /**
     * Hides, on the buildings layers of `spec` that `map` drew, the buildings each layer of windows with `replaces`
     * stands for, once every layer is loaded: a layer of windows can come before the buildings or after them. `drawn` is
     * what `loadLayers` gives, and `leftOut` each buildings layer the map has no layer of, with why. It refuses a column the
     * windows do not have, and one no buildings layer has, and says so in the console when it hides no building.
     */
    function hideReplaced(map: AutkMap, spec: MapSpec, drawn: ReadonlyArray<LoadedLayer | undefined>, leftOut: ReadonlyArray<{ collection: FeatureCollection; cause: string }>): void {
        spec.layerRefs.forEach((layerRef, at) => {
            const [column, windows] = [layerRef.replaces, drawn[at]];
            if (column === undefined || !windows) return;
            const refuse = (message: string) => new Error(`Layer "${layerIdOf(layerRef)}": replaces names "${column}", ${message}`);
            const values = valuesHeld(windows.collection, propertyPath(column));
            if (values.size === 0) throw refuse(`which no row of "${layerRef.dataRef}" has: a windows pass carries a column of the buildings with columns.`);
            const buildings = spec.layerRefs.flatMap((other, index) => {
                const layerId = layerIdOf(other);
                const collection = drawn[index]?.collection;
                const typed = map.layerManager.searchByLayerId(layerId)?.layerInfo.typeLayer === 'buildings';
                return collection && typed && !standsIn(other) && valuesHeld(collection, propertyPath(column)).size > 0 ? [{ layerId, collection }] : [];
            });
            if (buildings.length === 0) {
                const unseen = leftOut.find(({ collection }) => valuesHeld(collection, propertyPath(column)).size > 0);
                throw refuse(unseen ? `which only a layer that is left out holds: ${unseen.cause}` : 'which no buildings layer of the map holds.');
            }
            const hidden = buildings.map(({ layerId, collection }) => replaceBuildings(map, layerId, collection, layerIdOf(layerRef), propertyPath(column), values));
            if (hidden.every((count) => count === 0))
                console.warn(`Layer "${layerIdOf(layerRef)}": replaces hides no building, since no window has the "${column}" of a building the map draws.`);
        });
    }

    /**
     * Loads each layer of `spec` on `map`, and gives, in the order of the layers, the keys of the rows each draws and the
     * collection it handed autk-map for it, or `undefined` for a layer the map has no layer of (see `leaveOut`).
     */
    async function loadLayers(map: AutkMap, context: AutkDb, spec: MapSpec): Promise<Array<LoadedLayer | undefined>> {
        let tableToTypeMap: {[tableName: string]: string} = {};
        for(const table of context.getTablesMetadata()) {
            if(table.type !== undefined) tableToTypeMap[table.name] = table.type;
        }

        const drawn: Array<LoadedLayer | undefined> = [];
        const leftOut: Array<{ collection: FeatureCollection; cause: string }> = [];
        for(const layerRef of spec.layerRefs){
            const name     = layerRef.dataRef;
            const layerId  = layerIdOf(layerRef);
            const key      = tableKey(spec.workspace, name);
            // With osmElements, a table a pass changed in place is drawn from autk-db's elements, as autk-db types it.
            const elements = layerRef.osmElements === true && computeCache?.has(key) ? await osmElementsOf(context, name, key, exports) : undefined;
            let type       = drawnType(layerRef, ((elements ? undefined : computeTypes?.get(key)) ?? tableToTypeMap[name]) as LayerType | undefined, layerId);
            const { mark } = layerRef;
            const unmarked = mark && markedTableRefusal(name, type);
            if (unmarked) throw new Error(`Layer "${layerId}": ${unmarked}`);
            const getFnv   = layerRef.getFnv;
            const rgb = layerRef.rgbBands;
            if (rgb !== undefined) {
                if (type !== 'raster' || !Array.isArray(rgb) || rgb.length !== 3 ||
                    rgb.some(id => typeof id !== 'string' || !id.trim()))
                    throw new Error(`Layer "${layerId}": rgbBands requires three named bands of a raster.`);
                if (getFnv != null || layerRef.colorMapInterpolator != null || layerRef.colorMapRange != null ||
                    layerRef.transferFunction != null || layerRef.normalization != null || layerRef.catchAllCategory != null ||
                    layerRef.colorMapCenter != null || layerRef.colorMapReverse || layerRef.color != null)
                    throw new Error(`Layer "${layerId}": rgbBands cannot be combined with scalar or single-color styling.`);
                if (layerRef.colorMapDomain && !layerRef.colorMapCategoryColors)
                    throw new Error(`Layer "${layerId}": RGB categories require colorMapCategoryColors.`);
                // Without categories autk-map draws the bands as they are, a true color image with no color scale.
                if (!layerRef.colorMapCategoryColors && (layerRef.legend === true || layerRef.isColorMap === true))
                    throw new Error(`Layer "${layerId}": rgbBands draws the three bands as a true color image, which has no color scale, so it takes no legend and no isColorMap: true. For an image of class colors, name the classes in colorMapDomain and their colors in colorMapCategoryColors.`);
            }
            if(type === 'raster' && !rgb && layerRef.colorMapCategoryColors !== undefined)
                throw new Error(`Layer "${layerId}": colorMapCategoryColors colors the categories of a vector layer, and the layer is a raster: color its cells with colorMapInterpolator.`);
            if(type === 'raster')
                checkRasterDomain(layerRef, layerId);
            if(layerRef.isLens === true && (type === 'buildings' || type === 'windows'))
                throw new Error(`Layer "${layerId}": the lens cuts what lies flat, and a layer of ${type} stands up: take isLens out of it.`);

            // A layer of windows draws every row its source gave, where autk-db's table can lack those of a wall.
            const given = type === 'windows' ? await givenRows(context, name, spec.workspace, { computed: computeCache, sources, exports }) : undefined;
            const rawData = given?.collection ?? elements ?? computeCache?.get(key) ?? (type === 'raster'
                ? await context.getRaster(name) as unknown as FeatureCollection
                : await exportOf(exports, exportKey(key, layerRef.osmElements), () => layerOf(context, name, exportOptions(layerRef.osmElements))));
            const elsewhere = type === 'raster' ? rasterElsewhere(rawData, context.getWorkspaceConfiguration().crs) : undefined;
            if (elsewhere) throw new Error(`Layer "${layerId}": ${elsewhere}`);
            // Raster tables (e.g. heatmaps) are a single feature with no geometry, so keep them as-is. A vector layer
            // is handed the rows with a geometry: `kept` holds the table row of each. Marks need one with a corner.
            const rows = rawData.features ?? [];
            let kept = type === 'raster' ? [] : rows.flatMap((feature, row) => (mark ? anyCorner(feature?.geometry, () => true) : feature?.geometry != null) ? [row] : []);
            let data = type === 'raster' ? rawData : { ...rawData, features: kept.map((row) => rows[row]) };
            const count = data.features?.length ?? 0;
            // Marks take the place of the rows from here on, each with the row it is of in `kept`.
            if (mark) {
                try {
                    const marks = marksOf(name, mark, data.features, context.getWorkspaceConfiguration().crs);
                    type = marks.type;
                    kept = marks.rows.map((at) => kept[at]);
                    data = { ...data, features: marks.features };
                } catch (error) {
                    throw new Error(`Layer "${layerId}": ${error instanceof Error ? error.message : String(error)}`);
                }
            }
            const band = type === 'raster'
                ? rasterBand(data, getFnv, (message) => new Error(`Layer "${layerId}": getFnv ${message}`))
                : '';

            let rgbIds: [string, string, string] | undefined;
            if (rgb) {
                const resolve = (name: string) => rasterBand(data, name, message => new Error(`Layer "${layerId}": rgbBands ${message}`));
                rgbIds = [resolve(rgb[0]), resolve(rgb[1]), resolve(rgb[2])];
                if (new Set(rgbIds).size !== 3 || rgbIds.some(id => !bandValues(data, id)))
                    throw new Error(`Layer "${layerId}": rgbBands requires three distinct raster bands.`);
            }

            // autk-map 5 throws for a layer whose features give it nothing to draw, as for buildings without a height, and
            // makes no layer of them: the run leaves the layer out, as it did when 4.1.1 logged it and went on.
            let roofs = 0;
            try {
                if(given) {
                    // Every row as it came: one without a geometry is no window, and is counted among those refused.
                    roofs = await loadWindows(map, context, layerId, name, given) ?? 0;
                } else if(type === 'raster') {
                    setRasterOrigin(map, data);
                    map.loadCollection(layerId, { collection: data, type: 'raster', property: rgbIds ?? band });
                } else {
                    // autk-map draws nothing, and says nothing, of a layer whose buffers its graphics device refuses. Buildings
                    // are counted at their most, so autk-db's, many of which may have no height and take none, are not.
                    const tooLarge = type === 'buildings' && !mark && !isInMemory(context) ? undefined : pastTheMap(data.features, type, map.renderer.device?.limits.maxBufferSize);
                    if (tooLarge) throw new Error(`Layer "${layerId}" is too large for a map: ${tooLarge}`);
                    // autk-map leaves out a building part without a height, unless it is told to give each a random one.
                    const zeroHeight = type === 'buildings' && layerRef.buildingsZeroHeight === true;
                    map.loadCollection(layerId, { collection: data, type: type as LayerType, ...(zeroHeight ? { loadConfig: { buildingsZeroHeight: true } } : {}) });
                }
            } catch (error) {
                if (!(error instanceof Error && error.message.startsWith(`Layer "${layerId}" was not created:`))) throw error;
            }
            if(!map.layerManager.searchByLayerId(layerId)) {
                const cause = leaveOut(layerRef, layerId, type, count);
                if(type === 'buildings' && !mark) leftOut.push({ collection: data, cause });
                drawn.push(undefined);
                continue;
            }

            if(layerRef.opacity != null)
                map.updateRenderInfo(layerId, { opacity: layerRef.opacity });

            const style = styleRenderInfo(layerRef, layerId);
            if(Object.keys(style).length > 0)
                map.updateRenderInfo(layerId, style);

            // Each mark that is a line comes with its width, in the units of the map.
            const widthBy = mark && type === 'roads' ? 'mark_width' : layerRef.widthBy;
            if(widthBy !== undefined)
                applyWidthBy(map, layerId, widthBy, type, data);
            const factor = layerRef.widthScale;
            if (factor !== undefined) {
                const widths = map.layerManager.searchByLayerId(layerId)?.layerRenderInfo.polylinesWidthByComponent;
                if (type !== 'roads' || !widths)
                    throw new Error(`Layer "${layerId}": widthScale requires a roads layer with component widths.`);
                map.updateRenderInfo(layerId, { polylinesWidthByComponent: widths.map(w => w * factor) });
            }

            // pointSize is in meters on the ground, and autk-map's in planar units, which Mercator stretches away
            // from the equator: the layer's points are sized at the middle of its extent.
            const crs = context.getWorkspaceConfiguration().crs;
            const pointSize = layerRef.pointSizeUnits === 'planar' && type === 'points'
                ? layerRef.pointSize
                : planarPointSize(layerRef.pointSize, type, crs, () => extentOf(data));
            if(pointSize !== undefined)
                map.updateRenderInfo(layerId, { pointSize });

            // Thematic (getFnv) vector layers are colored by value out of the box: autk-map
            // attaches a default colour ramp to every layer, and a layer with a colorMapDomain
            // takes a default scheme of categories below, so this works even when the
            // spec omits colorMapInterpolator (see colorsByValue).
            if(colorsByValue(layerRef, type))
                map.updateRenderInfo(layerId, { isColorMap: true });

            if(layerRef.isPick)
                map.updateRenderInfo(layerId, { isClick: true });

            if(layerRef.isSkip)
                map.updateRenderInfo(layerId, { isSkip: true });

            // Named in the render state of an autk-map with a lens, which checkLens asked for.
            if(layerRef.isLens === true)
                map.updateRenderInfo(layerId, { isLens: true } as Partial<LayerRenderInfo>);

            // When catchAllCategory is set, remap features whose property value is not
            // in colorMapDomain to the catch-all label, and extend the domain to include it.
            const { catchAllCategory, colorMapDomain } = layerRef;
            let thematicData: FeatureCollection<Geometry | null> = data;
            let effectiveDomain = colorMapDomain;

            if(getFnv && catchAllCategory && colorMapDomain?.length) {
                const allowed = new Set(colorMapDomain);
                // The value is read and relabeled where autk-map reads it, in the feature's properties, also from a
                // getFnv that starts with properties.
                const path = propertyPath(getFnv);
                // Each feature is handed its label as a string, as colorMapDomain writes it. autk-map reads a color map
                // of the layer's own colors by label only when the first value it samples is a string: from a number,
                // it reads every value as a number, and the catch-all's label is none.
                thematicData = {
                    ...data,
                    features: data.features.map((f: Feature<Geometry | null>) => {
                        const props = f.properties as Record<string, unknown>;
                        const val = valueAtPath(props, path);
                        const label = val === undefined || val === null || !allowed.has(String(val)) ? catchAllCategory : String(val);
                        return { ...f, properties: setValueAtPath(props, path, label) };
                    }),
                };
                effectiveDomain = allowed.has(catchAllCategory)
                    ? colorMapDomain
                    : [...colorMapDomain, catchAllCategory];
            }

            // A raster's transfer function is only stored by setTransferFunction; the
            // updateColorMap below colors the cells again with it.
            const rasterTransfer = type === 'raster' && layerRef.transferFunction != null;
            if(rasterTransfer) {
                const layer = map.layerManager.searchByLayerId(layerId) as unknown as
                    { setTransferFunction?: (transferFunction: TransferFunction) => void } | null;
                layer?.setTransferFunction?.(layerRef.transferFunction as TransferFunction);
            }

            // The scheme and its domain go through updateColorMap, which colors a raster's
            // cells again and gives the legend its labels. A vector layer keeps the domain
            // in its config, where the updateThematic below reads it.
            const range = layerRef.colorMapRange;
            const rasterScale = type === 'raster' && (range != null || layerRef.colorMapCenter != null || layerRef.colorMapReverse === true);
            // A layer colored by the categories of its colorMapDomain, with neither a scheme nor colors of its own, takes
            // schemeObservable10, the scheme a plot's categories take by default: autk-map's default ramp,
            // interpolateReds over the lowest and highest values, reads neither the domain nor its order. A vector layer
            // is colored by the value its getFnv reads, and a raster by its band's cells, which autk-map reads as codes
            // with a categorical scheme: each cell whose code an entry names, as '3' names 3, takes that entry's color,
            // and the others are not drawn. urban-grammar ColorMapInterpolator values are string-compatible with
            // autk-core ColorMapInterpolator at runtime.
            const scheme = (layerRef.colorMapInterpolator as unknown as ColorMapInterpolator | undefined)
                ?? ((type === 'raster' || getFnv) && colorMapDomain?.length && layerRef.colorMapCategoryColors === undefined
                    ? ColorMapInterpolator.CAT_OBSERVABLE10
                    : undefined);
            // A vector layer's own colors take the place of a scheme: autk-core colors a scale by one or the other. A
            // scalar raster layer is refused them above. A vector layer hands autk-map a categorical scheme, named or the
            // default, as the scheme's own colors, the colors autk-core gives the scheme's categories. autk-map matches a
            // string value to the categories of colors of the layer's own as written, and draws a feature without the
            // value in invalidValueColor. Handed the scheme, it read a string that reads as a number as that number, and
            // matched it written back as a string: '02139' as '2139', which the domain does not name, and a null value
            // as '0'; and a first label such as '0' dropped the catch-all's label. A raster layer keeps the scheme, by
            // which autk-map reads its cells as codes.
            const categoryColors = layerRef.colorMapCategoryColors
                ?? (type !== 'raster' ? categoricalSchemeColors(scheme) : undefined);
            if(scheme || categoryColors || rasterScale || range) {
                const domainSpec = buildDomainSpec(layerRef.normalization, effectiveDomain);
                const colormapConfig: ColorMapConfig = categoryColors
                    ? { type: 'categorical', colors: categoryColors as ColorHEX[], domainSpec }
                    : {
                        interpolator: scheme
                            ?? map.layerManager.searchByLayerId(layerId)?.layerRenderInfo.colormap.config.interpolator
                            ?? ColorMapInterpolator.SEQ_REDS,
                        domainSpec,
                    };
                let domain: number[] | undefined;
                if(rasterScale)
                    domain = rasterScaleDomain(bandValues(data, band), colormapConfig, layerRef.colorMapCenter, layerRef.colorMapReverse, range);
                else if(type !== 'raster')
                    domain = vectorScaleDomain(colormapConfig, range);
                if(domain)
                    colormapConfig.domainSpec = { type: ColorMapDomainStrategy.USER, params: domain };
                map.updateColorMap(layerId, { colorMap: colormapConfig });
                // An RGB layer takes no color map, so autk-map forced the isColorMap above back to false; this decode of
                // its pixels into classes then put back the flag it had as it was made, false too. The layer holds the
                // classes now, and is colored by them again, so its legend lists them.
                if(rgbIds && layerRef.colorMapCategoryColors && colorsByValue(layerRef, type))
                    map.updateRenderInfo(layerId, { isColorMap: true });
            } else if(rasterTransfer) {
                map.updateColorMap(layerId, { colorMap: {} });
            }

            if(getFnv && type !== 'raster') {
                const property = getFnv.startsWith('properties.') ? getFnv : `properties.${getFnv}`;
                // The roofs of a layer of windows are parts of it too, with no value.
                map.updateThematic(layerId, { collection: given || mark ? windowValues(thematicData, propertyPath(getFnv), roofs) : thematicData, property });
            }

            // A layer of windows draws a roof at each position past its last row's, which is no row's.
            const places = type === 'raster' ? [] : drawnFeatures(map, layerId, kept.length).slice(0, given ? kept.length : undefined);
            const keys = rowKeys(rows);
            const drawnRows = places.map((at) => keys[kept[at]] ?? '');
            // The run highlights pickedComps once the plots and links exist (see AutkGrammar).
            if(layerRef.pickedComps)
                checkDrawnPositions(layerRef.pickedComps, 'pickedComps', layerId, type, drawnRows.length);
            if(layerRef.skippedComps) {
                checkDrawnPositions(layerRef.skippedComps, 'skippedComps', layerId, type, drawnRows.length);
                // The layer's own call, which AutkMap.setSkipped makes for a vector or points layer only, hides them on
                // every type of layer.
                map.layerManager.searchByLayerId(layerId)?.setSkipped(layerRef.skippedComps);
            }
            // autk-map draws no mark that is too short for it, so the marks are kept as it numbers them.
            drawn.push({ rows: drawnRows, collection: mark ? { ...data, features: places.map((at) => data.features[at]) } : data });
        }
        hideReplaced(map, spec, drawn, leftOut);
        return drawn;
    }

    /**
     * The extent of the table `name` of `workspace`, which `context` works in, or `undefined` when none of its rows has a shape:
     * the box a raster comes with, and of any other table the one around its rows as its source gave them (see `givenShapes`).
     * autk-db keeps of each table what lies in the first one it loaded, which can be a part of a region, or none of it.
     */
    async function extentOfTable(context: AutkDb, name: string, workspace: string | undefined): Promise<Box | undefined> {
        const key = tableKey(workspace, name);
        const table = context.getTablesMetadata().find((candidate) => candidate.name === name);
        if ((computeTypes?.get(key) ?? table?.type) === 'raster')
            return rasterBox(computeCache?.get(key) ?? await context.getRaster(name) as unknown as FeatureCollection);
        // A table of plain rows, such as a CSV one without geometryColumns, which autk-db does not export as a layer.
        if (table && !isRenderableTable(table) && !computeCache?.has(key)) return undefined;
        return extentOf(await givenShapes(context, name, workspace, { computed: computeCache, sources }));
    }

    /** Puts the lens of `spec` on `map` where it starts, unless it is left out, or its table has no shape, which the console says. */
    async function loadLens(map: AutkMap, context: AutkDb, spec: MapSpec, index: number): Promise<void> {
        const { lens } = spec;
        if (typeof lens !== 'object' || lens.isSkip || !hasLens(map)) return;
        const name = lens.dataRef;
        const box = name === undefined ? await boxInWorkspace(context, lens.bbox!) : await extentOfTable(context, name, spec.workspace);
        if (!box) {
            console.warn(`Map ${index}: the map has no lens, since the table "${name}", where it starts, has no shape.`);
            return;
        }
        if (box[0] >= box[2] || box[1] >= box[3])
            throw new Error(`the table "${name}", where the lens starts, has no width or no height. A lens needs both.`);
        map.setLens(box);
    }

    return {
        async resolveMap(context: AutkDb | undefined, spec: MapSpec, index: number = 0, live: () => boolean = () => true): Promise<void> {
            if(!live()) return;
            if(targets && targets.map && context){

                checkLayerIds(spec, index);
                if (spec.flowData) {
                    const ids = spec.layerRefs.map(layerIdOf);
                    if (spec.basemap) ids.push(basemapTitleOf(spec));
                    if (ids.some(id => id === 'flow-origins' || id === 'flow-destinations'))
                        throw new Error('flowData reserves flow-origins and flow-destinations.');
                }
                if (spec.params !== undefined) checkParams(spec.params, spec.layerRefs.map(layerIdOf));
                for(const layerRef of spec.layerRefs) {
                    checkColorMapRange(layerRef);
                    checkCategoryColors(layerRef);
                    checkPointSize(layerRef.pointSize, layerIdOf(layerRef));
                    if (layerRef.pointSizeUnits !== undefined &&
                        (layerRef.pointSize === undefined || !['meters', 'planar'].includes(layerRef.pointSizeUnits)))
                        throw new Error('pointSizeUnits requires pointSize and must be meters or planar.');
                    if(layerRef.skippedComps !== undefined)
                        checkPositions(layerRef.skippedComps, 'skippedComps', layerIdOf(layerRef));
                    checkWidthBy(layerRef, layerIdOf(layerRef));
                    checkReplaces(layerRef, layerIdOf(layerRef));
                    const refusedMark = markRefusal(layerRef);
                    if (refusedMark) throw new Error(`Layer "${layerIdOf(layerRef)}": ${refusedMark}`);
                }
                checkPickedComps(spec);
                checkBasemapPicks(spec, index);
                checkMapColors(spec, index);
                const refusedUi = showUiRefusal(spec.showUi);
                if(refusedUi)
                    throw new Error(`Map ${index}: ${refusedUi}`);
                checkLegend(spec, index);
                checkLens(spec, index);
                // Refused before the map is made, so a refused camera leaves nothing on the page.
                if (spec.camera?.fitBounds && spec.terrain) throw new Error('camera.fitBounds needs a flat map.');
                if (spec.camera?.standAt && spec.terrain) throw new Error(`Map ${index}: camera.standAt needs a flat map, whose eye stands above z = 0: take terrain out.`);
                const refusedCamera = spec.camera && cameraRefusal(spec.camera);
                if(refusedCamera)
                    throw new Error(`Map ${index}: ${refusedCamera}`);

                let canvas;

                if(Array.isArray(targets.map)){
                    canvas = document.getElementById(targets.map[index]);
                }else{
                    canvas = document.getElementById(targets.map);
                }

                if(!canvas)
                    throw new Error("Could not find rendering target for map: "+targets.map);

                if(!(canvas instanceof HTMLCanvasElement))
                    throw new Error("Target for map is not a canvas: "+targets.map);

                // The map draws its layers in the CRS of its workspace, which autk-map takes only as the map is made.
                await enterWorkspace(context, spec.workspace);
                const crs = context.getWorkspaceConfiguration().crs;
                // Refused before the map is made, so a refused basemap or terrain leaves nothing on the page.
                checkBasemapCrs(spec, crs, index);
                checkMarksCrs(spec, crs);
                if ((spec.flowData || spec.regions?.length || spec.flows?.length) && !isSupportedCrs(crs))
                    throw new Error('Named regions and flows need a CRS supported by autk-core.');
                if (spec.camera?.route && (spec.terrain || !isSupportedCrs(crs)))
                    throw new Error(`Map ${index}: camera.route needs a flat map with a CRS supported by autk-core.`);
                let refusedTerrain = spec.terrain && terrainCrsRefusal(crs);
                if (spec.terrain && !refusedTerrain) {
                    if ('tileSource' in spec.terrain) {
                        if (!isSupportedCrs(crs))
                            refusedTerrain = 'terrain tiles need a CRS supported by autk-core.';
                        else if (spec.terrain.tileSource !== 'awsTerrarium' || 'dataRef' in spec.terrain || 'band' in spec.terrain)
                            refusedTerrain = 'terrain tiles require awsTerrarium without dataRef or band.';
                    } else {
                        refusedTerrain = await terrainUnitRefusal(context, spec.terrain, crs);
                    }
                }
                if(refusedTerrain)
                    throw new Error(`Map ${index}: ${refusedTerrain}`);
                // The place the camera stands at, read from its table before the map is made too: a table no row of which
                // is picked, or a row without a height, leaves nothing on the page.
                const stand = spec.camera?.standAt;
                const place = stand && await givenRows(context, stand.dataRef, spec.workspace, { computed: computeCache, sources, exports })
                    .then((rows) => standingView(context, stand, rows))
                    .catch((error: Error) => { throw new Error(`Map ${index}: ${error.message}`); });
                // AutkGrammar may have let the run go while it waited.
                if(!live()) return;
                // autk-map throws on a CRS proj4 does not know, such as EPSG:2263, which autk-db stores tables in through
                // DuckDB: it is not handed one, and keeps its default, EPSG:3395. autk-map reads its CRS only to set a view
                // by longitude and latitude and to reproject a collection handed with a sourceCrs, neither of which the
                // grammar asks of it, for tiles, which checkBasemapCrs refuses in such a CRS, and for a terrain, whose
                // heights keep the workspace's units in EPSG:3395 (see terrainCrsRefusal), so the layers and a terrain
                // draw as in any CRS, a terrain in a projected one (see terrainUnitRefusal).
                // autk-map builds its floating menu and legend as the map starts, unless it is told not to. An object
                // showUi is handed with each control named, since autk-map hides one an object leaves out, and any other
                // value as before the object form, true unless it is false (see handedShowUi).
                const map = new AutkMap(canvas, { ...(isSupportedCrs(crs) && { crs }), showUi: handedShowUi(spec.showUi) });

                // A map is known to the grammar, which destroys it, once its layers are loaded. One that fails before
                // is destroyed here, so its controls, event handlers and GPU buffers do not outlive the failed run.
                let route: ReturnType<typeof prepareRoute> | undefined;
                let drawn: Array<LoadedLayer | undefined>;
                try {
                    applyMapColors(map, spec);
                    for (const p of spec.params ?? []) if (p.target === 'style') applyParam(map, p);

                    await map.init();
                    drawn = await loadLayers(map, context, spec);
                    for (const p of spec.params ?? []) if (p.target !== 'style') applyParam(map, p);
                    if(spec.terrain && !('tileSource' in spec.terrain))
                        await loadTerrain(map, context, spec.terrain, index);
                    // Establish a geographic origin before the first tile request on a layerless map.
                    if(!map.layerManager.hasOrigin && (spec.basemap || spec.terrain) && spec.camera?.center && spec.camera.zoom !== undefined)
                        setLayerlessView(map, spec.camera.center, spec.camera.zoom);
                    if(spec.terrain && 'tileSource' in spec.terrain) {
                        if(!map.layerManager.hasOrigin)
                            throw new Error(`Map ${index}: terrain tiles need a layer or a camera center and zoom.`);
                        map.loadTerrain({ source: TERRAIN_TILE_SOURCES.awsTerrarium });
                    }
                    if(spec.basemap)
                        loadBasemap(map, spec, index);
                    if (spec.regions || spec.flows || spec.flowData)
                        await loadFlows(map, context, spec, live);
                    raiseMarks(map, spec);
                    await loadLens(map, context, spec, index)
                        .catch((error: Error) => { throw new Error(`Map ${index}: ${error.message}`); });
                    showLegendOf(map, spec);
                    if (spec.camera?.route) route = prepareRoute(map, spec.camera.route);
                    // The point the camera looks at, in the CRS of the map's workspace, which is current here.
                    if(spec.camera?.center)
                        await resolveCameraCenter(context, map, spec.camera.center)
                            .catch((error: Error) => { throw new Error(`Map ${index}: ${error.message}`); });
                    if(stand && place) keepStand(map, stand, place);
                } catch(error) {
                    destroyUnkept(map, maps);
                    throw error;
                }
                // A run AutkGrammar let go while the map loaded keeps no map either: the grammar, which destroyed the
                // run's maps, never knew this one, and the next run's are in its place.
                if(!live()) {
                    destroyUnkept(map, maps);
                    return;
                }

                const mapId = mapIdOf(spec, index);
                spec.layerRefs.forEach((layerRef, at) => {
                    const loaded = drawn[at];
                    if(loaded) layers?.push({
                        map, mapIndex: index, mapId, layerId: layerIdOf(layerRef), dataRef: layerRef.dataRef,
                        rows: loaded.rows, collection: loaded.collection, standsIn: standsIn(layerRef),
                    });
                });

                if(maps)
                    maps[index] = map;

                if (route) playRoute(map, route);
                else if (spec.camera) applyCamera(map, spec.camera);

                // A map of a run let go that was destroyed on this canvas while this one loaded unconfigured the WebGPU
                // context the two share, and destroyUnkept configured it again only for the maps the grammar kept then.
                map.renderer.configureContext();
                map.draw();

                // The camera tour starts from the view just drawn; the run does not wait for it.
                if(spec.camera?.motion?.length)
                    playCameraMotion(map, spec.camera.motion);
            }
        }
    }
}
