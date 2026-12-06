export function normalizeNameKey(rawName) {
  return String(rawName || '')
    .replace(/（.*?）|\(.*?\)/g, '')
    .replace(/[\s　]+/g, '')
    .trim()
    .toLowerCase();
}
