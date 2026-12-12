export function levenshteinDistance(a, b) {
  const left = String(a);
  const right = String(b);
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);

  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= right.length; j += 1) {
      const insert = current[j - 1] + 1;
      const remove = previous[j] + 1;
      const replace = previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1);
      current[j] = Math.min(insert, remove, replace);
    }
    previous.splice(0, previous.length, ...current);
  }

  return previous[right.length];
}

export function suggestNameMatches(input, names, limit = 3) {
  const query = String(input ?? '').trim().toLowerCase();
  if (!query || !Array.isArray(names) || !names.length) return [];
  const bestByName = new Map();
  for (const item of names) {
    const name = String(typeof item === 'string' ? item : item?.name ?? '').trim().toLowerCase();
    if (!name) continue;
    const distance = levenshteinDistance(query, name);
    const score = Math.max(0, Math.round((1 - distance / Math.max(query.length, name.length, 1)) * 100));
    const previous = bestByName.get(name);
    if (!previous || score > previous.score) bestByName.set(name, { name, score, distance });
  }
  return [...bestByName.values()]
    .filter(({ score, distance }) => score >= 45 && distance <= Math.max(2, Math.ceil(query.length / 2)))
    .sort((a, b) => b.score - a.score || a.distance - b.distance || a.name.localeCompare(b.name))
    .slice(0, Math.max(0, limit));
}

export function suggestNames(input, names, limit = 3) {
  return suggestNameMatches(input, names, limit).map(({ name }) => name);
}
