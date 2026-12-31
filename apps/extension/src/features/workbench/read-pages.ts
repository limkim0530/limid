interface RecordPage<Item, Cursor> {
    items: Item[]
    nextCursor?: Cursor | undefined
    truncated: boolean
}

/**
 * Read up to `count` pages one after another, each from the cursor of the one before.
 * The last page decides whether more rows follow. Stops early once the read is no longer `wanted`.
 */
export async function readPages<Item, Cursor>(
    read: (cursor: Cursor | undefined) => Promise<RecordPage<Item, Cursor>>,
    start: Cursor | undefined,
    count: number,
    wanted: () => boolean,
): Promise<RecordPage<Item, Cursor> & { pages: number }> {
    const items: Item[] = []
    let cursor = start
    for (let pages = 1; ; pages += 1) {
        const page = await read(cursor)
        items.push(...page.items)
        cursor = page.nextCursor
        if (cursor === undefined || pages >= count || !wanted()) return { items, nextCursor: cursor, truncated: page.truncated, pages }
    }
}
