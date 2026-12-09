/**
 * Split a group id list into avatar requests the host can answer in one go.
 *
 * A scan can now cover up to 120 groups; sending every id at once makes one
 * large base64 response that blocks the pane, so the caller asks in pages.
 */
export function chunkIds(ids: string[], size = 40): string[][] {
  const unique = [...new Set(ids.filter((id) => Boolean(id)))];
  const step = Math.max(1, Math.floor(size));
  const batches: string[][] = [];
  for (let index = 0; index < unique.length; index += step) {
    batches.push(unique.slice(index, index + step));
  }
  return batches;
}
