import type { MapUiConfig } from '@urban-toolkit/autk-map';

/**
 * A map's `showUi` as the floating controls autk-map shows on the map, what the adapter hands autk-map for it, and what
 * a run refuses of it before the map is made. Nothing here needs a page or a GPU, so the unit tests run it in Node.
 */

/** The controls an object `showUi` sets apart. */
const MAP_UI_KEYS: readonly string[] = ['menu', 'legend'];

/** Whether `showUi` is an object, which sets each control apart. */
function isUiObject(showUi: unknown): showUi is Record<string, unknown> {
    return typeof showUi === 'object' && showUi !== null && !Array.isArray(showUi);
}

/**
 * Why a run refuses a map's `showUi`, or `undefined` when it takes it: an object that sets a control other than `menu`
 * and `legend`, or sets one to a value that is not `true` or `false`. A `showUi` that is not an object is not checked:
 * `false` hides both controls, and any other value shows them. So every value the type and schema accepted before the
 * object form draws as it did then; an object, which the schema refused then, is checked.
 */
export function showUiRefusal(showUi: unknown): string | undefined {
    if (!isUiObject(showUi)) return undefined;
    for (const [key, value] of Object.entries(showUi)) {
        if (!MAP_UI_KEYS.includes(key))
            return `showUi sets menu and legend, not ${JSON.stringify(key)}.`;
        if (value !== undefined && typeof value !== 'boolean')
            return `showUi.${key} must be true or false, not ${JSON.stringify(value)}.`;
    }
    return undefined;
}

/**
 * The controls autk-map shows on a map, as its `showUi` sets them: none for `false`, every control an object does not
 * set to `false`, and both for any other value, `true` and no `showUi` among them. The legend refusal reads it for any
 * `showUi`, and autk-map is handed it for an object (see `handedShowUi`): it names each control, since autk-map shows
 * only the controls an object sets to `true`. autk-map's selection editor stays hidden, as with `true`: no key of the
 * grammar reads the selections it draws.
 */
export function mapUiOf(showUi: unknown): Required<MapUiConfig> {
    if (showUi === false) return { menu: false, legend: false, selection: false };
    const set = isUiObject(showUi) ? showUi : {};
    return { menu: set.menu !== false, legend: set.legend !== false, selection: false };
}

/**
 * The `showUi` autk-map is handed for a map's `showUi`. An object goes with each control named, as `mapUiOf` resolves
 * it, since autk-map hides a control an object leaves out. Any other value goes as it went before the object form,
 * `true` unless it is `false`, so the map shows whatever autk-map shows for `true`, even a control a later autk-map
 * turns on with it.
 */
export function handedShowUi(showUi: unknown): boolean | Required<MapUiConfig> {
    return isUiObject(showUi) ? mapUiOf(showUi) : showUi !== false;
}

/**
 * Why a run refuses `legend` on the layer `layerId` of a map whose `showUi` hides the legend, naming the `showUi` that
 * hides it, or `undefined` when the map shows its legend.
 */
export function hiddenLegendRefusal(showUi: unknown, layerId: string): string | undefined {
    if (mapUiOf(showUi).legend) return undefined;
    const hides = showUi === false ? 'showUi is false' : 'showUi.legend is false';
    return `Layer "${layerId}": legend shows the layer in the map's legend, and the map's ${hides}, which hides the legend.`;
}
