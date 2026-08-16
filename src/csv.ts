/** RFC 4180: quote a field when it contains a delimiter, a quote or a newline. */
export function csvField(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Render rows as CSV.
 *
 * Columns are the union of every row's keys, in first-seen order, so a row with
 * extra fields widens the table instead of being silently truncated.
 */
export function toCsv(data: unknown): string {
  const rows = Array.isArray(data) ? data : [data];
  if (rows.length === 0) return '';

  const columns: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (row === null || typeof row !== 'object') continue;
    for (const key of Object.keys(row as object)) {
      if (!seen.has(key)) {
        seen.add(key);
        columns.push(key);
      }
    }
  }

  // A list of scalars has no columns to name; emit one value per line.
  if (columns.length === 0) return rows.map(csvField).join('\n');

  const lines = [columns.map(csvField).join(',')];
  for (const row of rows) {
    lines.push(columns.map((column) => csvField((row as Record<string, unknown>)?.[column])).join(','));
  }
  return lines.join('\n');
}
