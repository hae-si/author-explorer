function versionTuple(value) {
  const semantic = /^0\.(\d+)\.(\d+)$/.exec(value.trim());
  if (semantic) return [Number(semantic[1]), Number(semantic[2]), 0];
  const match = /^0\.(\d+)([a-z])?(?:\s+patch\s+(\d+))?$/i.exec(value.trim());
  if (!match) return null;
  return [Number(match[1]), match[2]?.toLowerCase().charCodeAt(0) ?? 0, Number(match[3] ?? 0)];
}

function compare(left, right) {
  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) return Math.sign(left[index] - right[index]);
  }
  return 0;
}

export function compareVersions(left, right) {
  const first = versionTuple(left);
  const second = versionTuple(right);
  return first && second ? compare(first, second) : null;
}

export function worldVersionStatus(world, version) {
  const date = versionTuple(version);
  const added = versionTuple(world.added.replace(/^pre-/i, ''));
  if (!date || !added) return 'unknown';
  if (compare(added, date) > 0) return /^pre-/i.test(world.added) ? 'unknown' : 'absent';
  if (world.removed) {
    const removed = versionTuple(world.removed);
    if (!removed) return 'unknown';
    if (compare(removed, date) <= 0) return 'absent';
  } else if (world.removedFlag) return 'unknown';
  for (const gap of world.gaps) {
    if (/^0\.\d+\.\d+$/.test(gap)) {
      if (compare(versionTuple(gap), date) === 0) return 'absent';
      continue;
    }
    const [start, end] = gap.split('-').map(versionTuple);
    if (!start || !end) return 'unknown';
    if (compare(start, date) <= 0 && compare(end, date) > 0) return 'absent';
  }
  return 'present';
}
