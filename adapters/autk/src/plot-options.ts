import type { PlotSpec } from '@urban-toolkit/the-urban-grammar';
import { ColorMap, ColorMapDomainStrategy, ColorMapInterpolator, valueAtPath } from '@urban-toolkit/autk-core';
import type { ColorMapDomainSpec, ColorMapOptions } from '@urban-toolkit/autk-core';
import type { PlotConfig } from '@urban-toolkit/autk-plot';
import type { Feature } from 'geojson';
import { columnGroupRefusal, columnGroups, openColumnGroups } from './axis-columns';
import { HEX_COLOR, buildDomainSpec, colorMapRangeRefusal } from './color-keys';

/**
 * What a plot spec sets of autk-plot's config, and what a run refuses of it before any view is drawn. Nothing here needs
 * a page or a GPU, so the unit tests run it in Node.
 */

/** How a plot is known to links and to `AutkGrammar`: its `id`, else its `dataRef`. */
export function plotKey(spec: PlotSpec): string {
    return spec.id ?? spec.dataRef;
}

/** What a plot spec sets of autk-plot's config, beside the plot's type, rows, columns, events and size. */
export type PlotOptions = Pick<PlotConfig, 'labels' | 'style' | 'ticks'>;

const SCHEMES = new Set<string>(Object.values(ColorMapInterpolator));

/**
 * Why a plot refuses the scheme `key` names, or `undefined` when it takes it. `categorical` says which kind the key
 * takes. autk-plot takes one scheme, which `plotOptions` picks from the two keys: it reads a categorical scheme handed
 * for numbers as one category per value, and colors categories handed a scheme of numbers in its own categorical scheme.
 */
function schemeRefusal(key: 'colorMapInterpolator' | 'categoricalColorMapInterpolator', scheme: unknown, categorical: boolean): string | undefined {
    if (scheme === undefined) return undefined;
    if (typeof scheme !== 'string' || !SCHEMES.has(scheme)) return `${key} ${JSON.stringify(scheme)} is not a color scheme.`;
    if (ColorMap.isCategorical(scheme as ColorMapInterpolator) === categorical) return undefined;
    return categorical
        ? `${key} "${scheme}" is not a categorical scheme: categories take a scheme* scheme, such as schemeTableau10.`
        : `${key} "${scheme}" is a categorical scheme: numbers take an interpolate* scheme, and categories take categoricalColorMapInterpolator.`;
}

/** The specifiers d3-format reads: its own pattern, `[[fill]align][sign][symbol][0][width][,][.precision][~][type]`. */
const D3_FORMAT = /^(?:.?[<>=^])?[-+( ]?[$#]?0?\d*,?(?:\.\d+)?~?[a-zA-Z%]?$/;

/**
 * Why a plot refuses its `tickFormats`, or `undefined` when it takes them: autk-plot formats the x axis with the first
 * and the y axis with the second, and d3-format throws on a specifier it cannot read, `undefined` among them.
 */
function tickFormatsRefusal(tickFormats: unknown): string | undefined {
    if (tickFormats === undefined) return undefined;
    if (!Array.isArray(tickFormats) || tickFormats.length !== 2)
        return 'tickFormats must hold two d3-format specifiers, [x, y].';
    const unread = tickFormats.findIndex((format) => typeof format !== 'string' || !D3_FORMAT.test(format));
    if (unread >= 0)
        return `tickFormats[${unread}] ${JSON.stringify(tickFormats[unread])} is not a d3-format specifier, such as "~s", ",d" or ".0%".`;
    return undefined;
}

/**
 * The title of an axis without one: its column's name, and `value`, autk-plot's own title, for the axis that holds a
 * transform's output, `@transform`.
 */
function columnTitle(column: string): string {
    return column === '@transform' ? 'value' : column;
}

/**
 * Why a plot refuses its `axisLabels`, or `undefined` when it takes them: titles that are not strings, more titles than
 * `axis` has columns, which a table would show as headers over no cells, two titles alike, and, on a table, a title
 * that a column without one keeps (see {@link columnTitle}), since a table finds the column a click on a header sorts
 * by its title. A chart only draws each title by its axis, so it takes such a title.
 */
function axisLabelsRefusal(axisLabels: unknown, axis: readonly string[], mark: PlotSpec['mark']): string | undefined {
    if (axisLabels === undefined) return undefined;
    if (!Array.isArray(axisLabels) || !axisLabels.every((title) => typeof title === 'string'))
        return 'axisLabels must be a list of titles, one for each column of axis.';
    if (axisLabels.length > axis.length)
        return `axisLabels has ${axisLabels.length} titles for the ${axis.length} columns of axis.`;
    const twice = axisLabels.find((title, at) => axisLabels.indexOf(title) !== at);
    if (twice !== undefined)
        return `axisLabels gives two axes the title ${JSON.stringify(twice)}.`;
    if (mark !== 'table') return undefined;
    const untitled = axis.slice(axisLabels.length);
    for (let at = 0; at < axisLabels.length; at++) {
        const kept = untitled.find((column) => columnTitle(column) === axisLabels[at]);
        if (kept !== undefined)
            return `axisLabels gives the axis of ${JSON.stringify(axis[at])} the title ${JSON.stringify(axisLabels[at])}, which the axis of ${JSON.stringify(kept)} keeps without a title.`;
    }
    return undefined;
}

/** Why a plot refuses the color `key` names, or `undefined` when it takes it: a color not written `#rrggbb`. */
function hexColorRefusal(key: 'markColor' | 'highlightColor', color: unknown): string | undefined {
    if (color === undefined || (typeof color === 'string' && HEX_COLOR.test(color))) return undefined;
    return `${key} must be a color written #rrggbb, not ${JSON.stringify(color)}.`;
}

/**
 * Why a plot refuses its `width` or `height`, or `undefined` when it takes it: a number of 0 or less, which the schema
 * refuses too, and which autk-plot draws at its default size when it is 0. autk-plot draws a plot in its width less its
 * left and right margins and in its height less its top and bottom margins (40, 20, 80 and 50 pixels by default), so
 * any size up to those leaves the plot no room to draw in, a negative one among them. A run takes such a size above 0,
 * as a host that fits its plots to its panes hands one for a small pane. Any other value is taken too, though the
 * schema refuses one that is neither a number above 0 nor, for the width, `'auto'`: a spec not checked against the
 * schema can carry such a value, `null`, `NaN` or a number written as a string, and it drew before a run checked
 * sizes, so `plotSize` hands it to autk-plot as it did then.
 */
function sizeRefusal(key: 'width' | 'height', size: unknown): string | undefined {
    if (typeof size !== 'number' || Number.isNaN(size) || size > 0) return undefined;
    return `${key} must be a number of pixels above 0${key === 'width' ? ', or "auto"' : ''}, not ${size}.`;
}

/** Why a plot refuses its `selection`, or `undefined` when it takes it: positions that are not whole numbers from 0. */
function selectionRefusal(selection: unknown): string | undefined {
    if (selection === undefined) return undefined;
    if (!Array.isArray(selection) || !selection.every((position) => Number.isInteger(position) && position >= 0))
        return 'selection must list the positions of rows, whole numbers from 0.';
    return undefined;
}

/** The columns a plot's `axis` names, once its groups of columns are open (see {@link openAxis}). */
function axisColumns(spec: PlotSpec): readonly string[] {
    return spec.axis as readonly string[];
}

/** Refuses a table's `columnFormats` that name a column its `axis` does not, or hold a format d3-format cannot read. */
function checkColumnFormats(spec: PlotSpec): void {
    if (spec.mark !== 'table' || spec.columnFormats === undefined) return;
    const formats = spec.columnFormats;
    if (!formats || typeof formats !== 'object' || Array.isArray(formats) ||
        Object.entries(formats).some(([key, value]) => !axisColumns(spec).includes(key) ||
            typeof value !== 'string' || !D3_FORMAT.test(value)))
        throw new Error('columnFormats needs a D3 format for each named table column.');
}

/**
 * Opens the groups of columns of a plot's `axis` on the rows it draws, `rows`: the plot's `axis` then names every column,
 * each with its title, and `scales.dimensions` gives the ends a group's `domain` sets, unless the spec gives that axis its
 * own. A plot without a group comes back as it is. The plot adapter calls it once it has the rows, before it draws the
 * plot. It refuses a group that no column is in, and `columnFormats` of a column no group holds, naming the plot.
 */
export function openAxis(spec: PlotSpec, rows: readonly (Feature | null | undefined)[]): PlotSpec {
    if (columnGroups(spec).length === 0) return spec;
    const open = openColumnGroups(spec, rows);
    if (typeof open === 'string') throw new Error(`Plot "${plotKey(spec)}": ${open}`);
    const { columns, titles, domains } = open;
    const opened = {
        ...spec, axis: columns, axisLabels: titles,
        ...(Object.keys(domains).length > 0 && { scales: { ...spec.scales, dimensions: { ...domains, ...spec.scales?.dimensions } } }),
    } as PlotSpec;
    checkColumnFormats(opened);
    return opened;
}

/**
 * Refuses what a plot spec sets that autk-plot cannot draw, with a sentence that names the plot. `AutkGrammar.run` calls
 * it for each plot before it draws any view. The schema refuses the same values, and more of a plot's size (see
 * `sizeRefusal`); a host that skips it gets the sentence. The columns of a group in `axis` are not known yet: `openAxis`
 * checks what names them.
 */
export function checkPlotKeys(spec: PlotSpec): void {
    const refusedGroup = columnGroupRefusal(spec);
    if (refusedGroup) throw new Error(`Plot "${plotKey(spec)}": ${refusedGroup}`);
    if (spec.mark === 'density') {
        const { bandwidth, points } = spec.transform?.options ?? {};
        if (bandwidth !== undefined && (!Number.isFinite(bandwidth) || bandwidth <= 0))
            throw new Error('Density bandwidth must be positive and finite.');
        if (points !== undefined && (!Number.isSafeInteger(points) || points < 2))
            throw new Error('Density points must be an integer of at least two.');
    }
    if (spec.series !== undefined) {
        if (typeof spec.series !== 'string' || !spec.series.trim() || spec.color !== undefined || spec.topK !== undefined)
            throw new Error('Plot series needs a field and cannot be combined with color or topK.');
        const supported = spec.mark === 'line' || spec.mark === 'linechart'
            ? spec.transform?.preset === 'reduce-series'
            : (spec.mark === 'scatter' || spec.mark === 'bubble' || spec.mark === 'bar') && !spec.transform;
        if (!supported) throw new Error('Plot series requires scatter, bubble, untransformed bars or reduce-series lines.');
    }
    if (columnGroups(spec).length === 0) checkColumnFormats(spec);
    if (spec.topK !== undefined && (!['bar', 'pie', 'donut'].includes(spec.mark) || !Number.isInteger(spec.topK?.k) || spec.topK.k < 1))
        throw new Error('Plot topK requires a bar, pie or donut chart and a positive integer k.');
    const refusal = schemeRefusal('colorMapInterpolator', spec.colorMapInterpolator, false)
        ?? schemeRefusal('categoricalColorMapInterpolator', spec.categoricalColorMapInterpolator, true)
        ?? colorMapRangeRefusal(spec.colorMapRange, spec.colorMapDomain)
        ?? tickFormatsRefusal(spec.tickFormats)
        ?? axisLabelsRefusal(spec.axisLabels, axisColumns(spec), spec.mark)
        ?? selectionRefusal(spec.selection)
        ?? hexColorRefusal('markColor', spec.markColor)
        ?? hexColorRefusal('highlightColor', spec.highlightColor)
        ?? sizeRefusal('width', spec.width)
        ?? sizeRefusal('height', spec.height);
    if (refusal) throw new Error(`Plot "${plotKey(spec)}": ${refusal}`);
}

/** The colors autk-plot keeps for the whole page, as the plots of a spec set them. */
export type PlotColors = { markColor?: string; highlightColor?: string };

/**
 * The mark and highlight colors the plots of a spec set. autk-plot keeps one of each for the whole page, so the plots of
 * one spec cannot differ: it refuses two plots that set different ones, with a sentence that names them. A plot that
 * sets neither takes the others'.
 */
export function plotColorsOf(plots: readonly PlotSpec[]): PlotColors {
    const colors: PlotColors = {};
    for (const [key, kind] of [['markColor', 'mark'], ['highlightColor', 'highlight']] as const) {
        let setter: PlotSpec | undefined;
        for (const plot of plots) {
            const color = plot[key];
            if (color === undefined) continue;
            if (setter && setter[key]!.toLowerCase() !== color.toLowerCase())
                throw new Error(`Plots "${plotKey(setter)}" and "${plotKey(plot)}" set different ${key} values, "${setter[key]}" and "${color}": autk-plot draws every plot of a page in one ${kind} color.`);
            setter ??= plot;
        }
        if (setter) colors[key] = setter[key];
    }
    return colors;
}

/**
 * Refuses a `selection` that names a row past the plot's last, of the `rowCount` it draws, with a sentence that names
 * the plot. The plot adapter calls it once it has the rows, before it draws the plot. JSON Schema cannot know the rows.
 */
export function checkPlotSelection(spec: PlotSpec, rowCount: number): void {
    const past = spec.selection?.find((position) => position >= rowCount);
    if (past !== undefined)
        throw new Error(`Plot "${plotKey(spec)}": selection names row ${past}, but the plot draws ${rowCount === 1 ? '1 row' : `${rowCount} rows`}.`);
}

/**
 * Whether autk-plot colors a plot's marks by categories: when a value of its `color` column is a string that does not
 * read as a number. A heat matrix's cells, which `@transform` names, hold counts or sums.
 */
function colorsByCategories(color: string | undefined, rows: readonly (Feature | null | undefined)[]): boolean {
    if (color === undefined || color === '@transform') return false;
    return rows.some((row) => {
        const value = valueAtPath(row?.properties ?? {}, color);
        return typeof value === 'string' && isNaN(Number(value));
    });
}

/**
 * How autk-plot finds the domain of the plot's color scale, or `undefined` to leave it autk-plot's, the lowest and
 * highest values. `colorMapRange` sets the ends of a scale of numbers, and a plot colored by categories ignores it, as a
 * layer with a categorical scheme does: autk-core would read the range's two numbers as the only categories. Otherwise
 * a layer's rule applies (`buildDomainSpec`): `colorMapDomain`'s categories, else `normalization`'s percentiles.
 */
function domainSpecOf(spec: PlotSpec, rows: readonly (Feature | null | undefined)[]): ColorMapDomainSpec | undefined {
    const range = spec.colorMapRange;
    if (range !== undefined && !colorsByCategories(spec.color, rows))
        return { type: ColorMapDomainStrategy.USER, params: [range[0], range[1]] };
    if (spec.normalization === undefined && spec.colorMapDomain === undefined) return undefined;
    return buildDomainSpec(spec.normalization, spec.colorMapDomain);
}

/**
 * The title of each axis: its `axisLabels` entry, else its column's name, and `value`, autk-plot's own title, for the
 * axis that holds a transform's output, `@transform`. autk-plot titles the axes by the list it is handed, a table's
 * headers too, so the list holds a title for every column. Only the groups of a density get none: its two axes hold the
 * numbers and their density. `axisLabels` titles those two, by its last two titles when it titles the groups as well.
 */
function axisTitles(spec: PlotSpec): string[] {
    const axis = spec.mark === 'density' ? spec.axis.slice(-2) : axisColumns(spec);
    const given = spec.axisLabels?.slice(-axis.length);
    return axis.map((column, at) => given?.[at] ?? columnTitle(column));
}

/**
 * The part of autk-plot's config a plot spec sets, beside its type, rows, columns, events and size. `rows` are the
 * features the plot draws.
 */
export function plotOptions(spec: PlotSpec, rows: readonly (Feature | null | undefined)[]): PlotOptions {
    const domainSpec = domainSpecOf(spec, rows);
    // autk-plot takes one scheme, and colors by categories as colorsByCategories finds: the spec's scheme for that kind
    // is the one handed over. Parallel coordinates with events are handed the scheme of numbers alone: autk-plot keeps
    // the one scheme for every axis a click on its title colors the lines by, and would read a scheme of categories as
    // one category per value of an axis of numbers. They color categories in autk-plot's own categorical scheme.
    // autk-plot listens for that click only on a plot with events, so parallel coordinates without them keep their
    // color column, and take the scheme of its kind, as every other mark does. The grammar's scheme names are
    // autk-core's, as strings.
    const recolorsByAxis = spec.mark === 'parallel-coordinates' && (spec.events ?? []).length > 0;
    const scheme = !recolorsByAxis && (spec.series !== undefined || colorsByCategories(spec.color, rows))
        ? spec.categoricalColorMapInterpolator
        : spec.colorMapInterpolator;
    const interpolator = scheme as unknown as ColorMapInterpolator | undefined;
    const colorMap: ColorMapOptions | undefined = interpolator !== undefined || domainSpec
        ? { ...(interpolator !== undefined && { interpolator }), ...(domainSpec && { domainSpec }) } as ColorMapOptions
        : undefined;
    const columnFormats = spec.mark === 'table' && spec.columnFormats;
    return {
        labels: { axis: axisTitles(spec), title: spec.title },
        ...((colorMap || columnFormats) && { style: {
            ...(colorMap && { colorMap }),
            ...(columnFormats && { columnFormats }),
        } }),
        ...(spec.tickFormats !== undefined && { ticks: ticksOf(spec, spec.tickFormats) }),
    };
}

/** What a plot spec sets of autk-plot's size. */
export type PlotSize = Pick<PlotConfig, 'width' | 'height' | 'preserveBrushOnResize'>;

/** The kinds of brush a plot's `events` can list. */
const BRUSHES = new Set<string>(['brush', 'brushX', 'brushY']);

/**
 * The size of autk-plot's config a plot spec sets: its `width`, in pixels or `'auto'`, and its `height`. A plot of width
 * `'auto'` follows the width of its element, and autk-plot clears a brush drawn on it at each new width unless it is
 * told to scale the brush to it (`preserveBrushOnResize`), which suits a plot whose rows and axes stay as they were at
 * any width. A plot of width `'auto'` keeps its brush unless it recomputes pixel bins (hexbin) or its
 * events list two kinds of brush: autk-plot draws the brush of the last kind listed, and scales a brush back as a `brush`, else
 * a `brushX`, else a `brushY`, which would place another kind wrongly, or nowhere. Such a plot's brush is cleared.
 *
 * A table is handed no width for `'auto'`: it fills its element at any width, so autk-plot would only draw it again at
 * each new width, rebuilding its rows scrolled back to the first.
 *
 * A `width` or `height` that JavaScript reads as false, such as `null` or `NaN`, is left out, so autk-plot draws the plot
 * at its default size, and any other value a run takes goes to autk-plot as it is (see `sizeRefusal`).
 */
export function plotSize(spec: PlotSpec): PlotSize {
    const width = spec.mark === 'table' && spec.width === 'auto' ? undefined : spec.width;
    const brushKinds = new Set((spec.events ?? []).filter((event) => BRUSHES.has(event)));
    return {
        ...(width && { width }),
        ...(spec.height && { height: spec.height }),
        ...(width === 'auto' && spec.mark !== 'hexbin' && brushKinds.size <= 1 && { preserveBrushOnResize: true }),
    };
}

/**
 * autk-plot's tick options for `tickFormats`: the first formats the x axis of numbers and a bar or line chart's
 * categories that read as numbers, and every axis of parallel coordinates, which autk-plot reads by field, leaving
 * those of categories alone. The second formats the y axis.
 */
function ticksOf(spec: PlotSpec, [x, y]: readonly [string, string]): NonNullable<PlotConfig['ticks']> {
    return {
        x: { format: x },
        y: { format: y },
        dimensions: Object.fromEntries(axisColumns(spec).map((column) => [column, { format: x }])),
    };
}
