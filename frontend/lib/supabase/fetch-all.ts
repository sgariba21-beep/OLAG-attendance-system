import 'server-only'

type Page<T> = { data: T[] | null; error: { message: string } | null; count?: number | null }

/** Requests sent at the same time, so a term of attendance doesn't take one round trip after another. */
const PARALLEL = 6

/**
 * Every row of a query. The API returns at most max_rows (1000) per request
 * without saying it cut anything off, so anything that adds rows up has to ask
 * for the rest. `page` must build a fresh query each time, with
 * `{ count: 'exact' }`, a unique order (id) and `.range(from, to)`.
 *
 * Null if any request fails: a partial answer would look like a real one.
 */
export async function fetchAllRows<T>(
  page: (from: number, to: number) => PromiseLike<Page<T>>,
): Promise<T[] | null> {
  const first = await page(0, 999)
  if (first.error || !first.data || first.count == null) {
    console.error(`fetchAllRows: ${first.error?.message ?? 'no data or count'}`)
    return null
  }
  const rows = [...first.data]
  const size = first.data.length // what the API really gives per request
  if (size === 0) return rows

  const starts: number[] = []
  for (let from = size; from < first.count; from += size) starts.push(from)

  for (let i = 0; i < starts.length; i += PARALLEL) {
    const batch = await Promise.all(starts.slice(i, i + PARALLEL).map((from) => page(from, from + size - 1)))
    for (const { data, error } of batch) {
      if (error || !data) {
        console.error(`fetchAllRows: ${error?.message ?? 'no data'}`)
        return null
      }
      rows.push(...data)
    }
  }
  return rows
}
