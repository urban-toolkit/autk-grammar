/**
 * A layer's path to a feature property, as `getFnv` and `widthBy` give it, relative to the feature's `properties`: a
 * path that starts with `properties.` names the property the rest of it names, as autk-map reads `getFnv`.
 */
export function propertyPath(path: string): string {
    return path.startsWith('properties.') ? path.slice('properties.'.length) : path;
}

/** The list a property holds, which can have come as text, as from a file, or `undefined` when it holds none. */
export function listOf(value: unknown): unknown[] | undefined {
    let list = value;
    if (typeof value === 'string') {
        try { list = JSON.parse(value); } catch { return undefined; }
    }
    return Array.isArray(list) ? list : undefined;
}

/** A copy of `obj` with `value` at the dot path `path`, where autk-core's `valueAtPath` reads it. */
export function setValueAtPath(obj: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
    const keys = path.split('.');
    const result = { ...obj };
    let current = result as Record<string, unknown>;
    for (let i = 0; i < keys.length - 1; i++) {
        current[keys[i]] = { ...(current[keys[i]] as Record<string, unknown> ?? {}) };
        current = current[keys[i]] as Record<string, unknown>;
    }
    current[keys[keys.length - 1]] = value;
    return result;
}
