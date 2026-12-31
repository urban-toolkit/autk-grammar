import type { PlotSpec } from '@urban-toolkit/the-urban-grammar';
import type { Feature } from 'geojson';
import { unknownKeyRefusal } from './unknown-keys';

/**
 * The groups of columns of a plot's `axis`, such as `{ startsWith: 'share_' }`: what a run refuses of them before it draws
 * a view, and the columns each one holds, which only the table's rows give. Nothing here needs a page or a GPU, so the
 * unit tests run it in Node.
 */

/** A group of columns, as an entry of `axis` gives one. */
type Group = { startsWith: string; domain?: [number, number]; except?: string[] };

/** The marks whose `axis` takes groups: each of their axes, or columns, is one column of the table. */
const GROUPED_MARKS: ReadonlyArray<PlotSpec['mark']> = ['parallel-coordinates', 'table'];

function isGroup(entry: unknown): entry is Group {
    return entry !== null && typeof entry === 'object';
}

/** The groups of columns a plot's `axis` holds, none for a plot that names each of its columns. */
export function columnGroups(spec: PlotSpec): Group[] {
    const axis: unknown = spec.axis;
    return Array.isArray(axis) ? axis.filter(isGroup) : [];
}

/**
 * Why a plot refuses the groups of columns of its `axis`, or `undefined` when it takes them or has none: a mark whose axes
 * are not a column each, titles beside a group, which titles its own columns, and a group of another shape. A table's
 * columns have no ends, so it takes no `domain`.
 */
export function columnGroupRefusal(spec: PlotSpec): string | undefined {
    const groups = columnGroups(spec);
    if (groups.length === 0) return undefined;
    if (!GROUPED_MARKS.includes(spec.mark)) return 'axis takes a group of columns on parallel coordinates and tables only.';
    if (spec.axisLabels !== undefined) return 'axisLabels cannot be set beside a group of columns in axis, which titles its own.';
    for (const group of groups) {
        const unknown = unknownKeyRefusal('a group of columns in axis', group, ['startsWith', 'domain', 'except']);
        if (unknown) return unknown;
        const { startsWith, domain, except }: { startsWith: unknown; domain?: unknown; except?: unknown } = group;
        if (typeof startsWith !== 'string' || startsWith === '')
            return `a group of columns in axis needs startsWith, the text the names of its columns start with, not ${JSON.stringify(startsWith)}.`;
        const named = `the group of columns ${JSON.stringify(startsWith)}`;
        if (except !== undefined && !(Array.isArray(except) && except.every((name) => typeof name === 'string')))
            return `except of ${named} must list what follows ${JSON.stringify(startsWith)} in the names of the columns it leaves out, not ${JSON.stringify(except)}.`;
        if (domain === undefined) continue;
        if (spec.mark === 'table') return `domain gives axes their ends, and the columns of a table have none: take it out of ${named}.`;
        if (!Array.isArray(domain) || domain.length !== 2 || !domain.every(Number.isFinite) || !(domain[0] < domain[1]))
            return `domain of ${named} must hold two numbers, [low, high], with low less than high, not ${JSON.stringify(domain)}.`;
    }
    return undefined;
}

/**
 * The names of a table's columns, in the order its rows first hold them. A name is the dot path to a value: the keys of a
 * nested object, such as a compute pass's `compute`, are columns under its name, and a list is one value.
 */
function columnNames(rows: readonly (Feature | null | undefined)[]): string[] {
    const names = new Set<string>();
    const collect = (values: object, path: string): void => {
        for (const [key, value] of Object.entries(values)) {
            if (value !== null && Object.prototype.toString.call(value) === '[object Object]') collect(value, `${path}${key}.`);
            else names.add(path + key);
        }
    };
    for (const row of rows) collect(row?.properties ?? {}, '');
    return [...names];
}

/** A plot's `axis` with its groups open: its columns, each one's title, and the ends a group's `domain` gives them. */
export type OpenAxis = {
    columns: string[];
    /** `undefined` for a column `axis` names itself, which takes the title it has without a group. */
    titles: Array<string | undefined>;
    domains: Record<string, { domain: [number, number] }>;
};

/**
 * Opens the groups of columns of a plot's `axis` on the rows of its table, or says why it cannot. A group gives every
 * column whose name starts with its `startsWith`, in the table's order, but those it leaves out by `except` and those the
 * axis has already: a column is drawn once. Each is titled by what follows `startsWith` in its name. When two titles would
 * be alike, as those of `before_sky` and `after_sky` in two groups, the groups' columns are titled by their whole names.
 */
export function openColumnGroups(spec: PlotSpec, rows: readonly (Feature | null | undefined)[]): OpenAxis | string {
    const names = columnNames(rows);
    const entries = spec.axis as Array<string | Group>;
    const taken = new Set<unknown>(entries);
    const open: Array<{ column: string; title?: string }> = [];
    const domains: OpenAxis['domains'] = {};
    for (const entry of entries) {
        if (!isGroup(entry)) {
            open.push({ column: entry });
            continue;
        }
        const { startsWith, domain, except = [] } = entry;
        const found = names.filter((name) => name.startsWith(startsWith));
        if (found.length === 0) return `no column of "${spec.dataRef}" starts with "${startsWith}".`;
        for (const column of found) {
            const rest = column.slice(startsWith.length);
            if (except.includes(rest) || taken.has(column)) continue;
            taken.add(column);
            open.push({ column, title: rest === '' ? column : rest });
            if (domain) domains[column] = { domain };
        }
    }
    if (open.length === 0) return `except leaves no column of "${spec.dataRef}" to draw.`;
    const alike = new Set(open.map(({ column, title }) => title ?? column)).size < open.length;
    return {
        columns: open.map(({ column }) => column),
        titles: open.map(({ column, title }) => (title === undefined ? undefined : alike ? column : title)),
        domains,
    };
}
