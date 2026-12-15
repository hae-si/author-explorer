const yearSpacing = 105;
const halfBand = 29;

export function createYearLayout(authors) {
  const years = authors.flatMap(author => author.timeline ? [author.timeline.year] : []);
  const first = years.length ? Math.min(...years) : 0;
  const last = years.length ? Math.max(...years) : 0;
  const middle = (first + last) / 2;
  const at = year => (year - middle) * yearSpacing;
  const unknown = years.length ? at(last) + yearSpacing * 1.5 : 0;
  const target = node => node.timeline ? at(node.timeline.year) : unknown;
  const limit = (node, y) => Math.max(target(node) - halfBand, Math.min(target(node) + halfBand, y));
  const labels = Array.from({ length: years.length ? last - first + 1 : 0 }, (_, index) => ({
    name: String(first + index), y: at(first + index)
  }));
  if (authors.some(author => !author.timeline)) labels.push({ name: '年份未知', y: unknown });
  return { target, limit, labels };
}
