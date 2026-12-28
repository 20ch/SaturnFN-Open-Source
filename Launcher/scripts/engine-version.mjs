// 'YYYY.MM.DD.HHMMSS-<commit>' in UTC: versions compare as strings, and two releases on the same day keep their order.
const pad = n => String(n).padStart(2, '0');

export function formatEngineVersion(date, commit) {
  return `${date.getUTCFullYear()}.${pad(date.getUTCMonth() + 1)}.${pad(date.getUTCDate())}.`
    + `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}-${commit}`;
}
