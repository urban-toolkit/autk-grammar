import { NormalizationMode } from '@urban-toolkit/the-urban-grammar';
import type { MapLayerSpec } from '@urban-toolkit/the-urban-grammar';
import { ColorMapDomainStrategy } from '@urban-toolkit/autk-core';
import type { ColorMapDomainSpec } from '@urban-toolkit/autk-core';

/**
 * The color keys a map layer and a plot share, read alike for both: `colorMapRange`, `colorMapDomain` and
 * `normalization`, and colors written `#rrggbb`. Nothing here needs a page or a GPU, so the unit tests run it in Node.
 */

/** A color as the schema's `HexColor` takes it, `#rrggbb`. */
export const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/**
 * Why a layer or a plot refuses its `colorMapRange`, or `undefined` when it takes it: a range that is not two numbers
 * with low less than high, or one set with `colorMapDomain`. The schema refuses the same shapes and the pairing, but
 * JSON Schema cannot compare two values: a low above its high is refused only here.
 */
export function colorMapRangeRefusal(range: unknown, colorMapDomain: unknown): string | undefined {
    if (range === undefined) return undefined;
    if (!Array.isArray(range) || range.length !== 2 || !range.every((value) => typeof value === 'number' && Number.isFinite(value)))
        return 'colorMapRange must hold two numbers, [low, high].';
    const [low, high] = range as [number, number];
    if (low >= high)
        return `colorMapRange low (${low}) must be less than high (${high}).`;
    if (colorMapDomain !== undefined)
        return 'set colorMapRange or colorMapDomain, not both.';
    return undefined;
}

/**
 * How autk-core finds the domain of a color scale: the categories `colorMapDomain` names, when it names some; else the
 * percentiles `normalization` gives, 2 and 98 when it gives neither, else 0 and 100 for the one it leaves out; else the
 * lowest and highest values.
 */
export function buildDomainSpec(
    normalization: MapLayerSpec['normalization'],
    colorMapDomain?: string[],
): ColorMapDomainSpec {
    if (colorMapDomain && colorMapDomain.length > 0)
        return { type: ColorMapDomainStrategy.USER, params: colorMapDomain };
    if (normalization?.mode === NormalizationMode.PERCENTILE) {
        const hasExplicitBounds =
            normalization.lowerPercentile !== undefined || normalization.upperPercentile !== undefined;
        if (hasExplicitBounds)
            return {
                type: ColorMapDomainStrategy.PERCENTILE,
                params: [normalization.lowerPercentile ?? 0, normalization.upperPercentile ?? 100],
            };
        return { type: ColorMapDomainStrategy.PERCENTILE };
    }
    return { type: ColorMapDomainStrategy.MIN_MAX };
}

/**
 * Why a layer refuses its `colorMapCategoryColors`, or `undefined` when it takes them: colors that are not a list of
 * `#rrggbb`, no `colorMapDomain` to pair them with, a domain of another length, or a `colorMapInterpolator` beside
 * them, since autk-core colors a scale by a scheme or by colors of its own, not both. The schema refuses the shapes,
 * the missing domain and the interpolator, but JSON Schema cannot compare the lengths of two lists.
 */
export function categoryColorsRefusal(colors: unknown, colorMapDomain: unknown, interpolator: unknown): string | undefined {
    if (colors === undefined) return undefined;
    if (!Array.isArray(colors) || colors.length === 0 || !colors.every((color) => typeof color === 'string' && HEX_COLOR.test(color)))
        return 'colorMapCategoryColors must be a list of #rrggbb colors.';
    if (!Array.isArray(colorMapDomain) || colorMapDomain.length === 0)
        return 'colorMapCategoryColors needs colorMapDomain, which names the category each color marks.';
    if (colorMapDomain.length !== colors.length)
        return `colorMapCategoryColors has ${colors.length} colors for ${colorMapDomain.length} colorMapDomain entries; they pair one to one.`;
    if (interpolator !== undefined)
        return 'set colorMapInterpolator or colorMapCategoryColors, not both.';
    return undefined;
}
