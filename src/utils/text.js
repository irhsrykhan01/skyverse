/**
 * Text helpers shared by message parsing and message rendering.
 */

/**
 * Normalize platform line endings without flattening or trimming text.
 */
export function normalizeLineEndings(input) {
  return String(input ?? '').replace(/\r\n?/g, '\n');
}

/**
 * Preserve multiline structure and indentation while removing trailing
 * horizontal whitespace from each line. Empty lines remain empty lines.
 */
export function preserveMultilineText(input) {
  return normalizeLineEndings(input).replace(/[ \t]+(?=\n|$)/g, '');
}

/**
 * Convert literal escaped line-ending sequences only when the text does not
 * look like a URL or filesystem path. This intentionally avoids broad
 * backslash replacement and leaves doubled backslashes untouched.
 */
export function unescapeLiteralNewlines(input) {
  const text = String(input ?? '');
  if (!text.includes('\\n') && !text.includes('\\r')) return text;

  const containsUrl = /(?:https?:\/\/|www\.)/i.test(text);
  const containsPath = /(?:^|[\s"'])(?:\/(?:[^\s"']+)|[A-Za-z]:[\\/][^\s"']*)/.test(text);
  if (containsUrl || containsPath) return text;

  return text.replace(/(?<!\\)\\r\\n|(?<!\\)\\n|(?<!\\)\\r/g, '\n');
}

/**
 * Prepare display text without collapsing multiline formatting.
 */
export function normalizeDisplayText(input) {
  return preserveMultilineText(unescapeLiteralNewlines(input));
}
