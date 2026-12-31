/**
 * The tag groups a building part sets as a whole. autk-core 4.1.1 draws a part from the building's tags with the part's
 * over them, but a part that sets any tag of a group takes none of the building's tags of that group: its building
 * triangulators read a part's tags from `getBuildingParts` (autk-core/src/building-feature.ts), which autk-core does
 * not export, so {@link partProperties} follows it here.
 */
export const PART_TAG_GROUPS = [
    ['height', 'building:height', 'levels', 'building:levels'],
    ['min_height', 'min_level', 'building:min_level'],
];

/**
 * The properties autk-core draws a building part from: the building's, `building` (its properties without `parts`), with
 * `part`'s over them, less the building's tags of each group in {@link PART_TAG_GROUPS} of which `part` sets a tag.
 */
export function partProperties(building: Record<string, unknown>, part: Record<string, unknown>): Record<string, unknown> {
    const properties: Record<string, unknown> = { ...building, ...part };
    const sets = (key: string) => Object.prototype.hasOwnProperty.call(part, key);
    for (const group of PART_TAG_GROUPS) {
        if (!group.some(sets)) continue;
        for (const key of group) if (!sets(key)) delete properties[key];
    }
    return properties;
}
