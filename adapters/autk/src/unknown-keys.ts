/**
 * Why a run refuses the object `where` of a spec for a key it does not take, or `undefined` when each of its keys is
 * among `known`. The schema refuses it too, but a spec that was not checked against it reaches a run, which would ignore a
 * misspelled key without a word.
 */
export function unknownKeyRefusal(where: string, given: object, known: readonly string[]): string | undefined {
    const unknown = Object.keys(given).find((key) => !known.includes(key));
    if (unknown === undefined) return undefined;
    return `${where} has no key ${JSON.stringify(unknown)}: it takes ${known.slice(0, -1).join(', ')} and ${known[known.length - 1]}.`;
}
