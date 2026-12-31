/**
 * Markdown comparison that ignores formatting.
 *
 * Projects run formatters over their Markdown, and a formatter rewrites list
 * markers, table padding, quotes and the code inside fences. None of that is an
 * edit the user made, so Payo compares a file with what it wrote on the text
 * that remains once formatting is removed.
 */

/** The text of a Markdown file with everything a formatter may change removed. */
export function normalizeMarkdown(text: string): string {
  return (
    text
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => {
        // A rule may be written ---, *** or ___.
        if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) return '---';
        return line.replace(/^[\s>]*(?:[-*+]|\d+[.)])\s+/, '').replace(/-{2,}/g, '-');
      })
      .join('')
      .replace(/_/g, '*')
      // Formatters swap quote styles, escape characters, and add or drop
      // semicolons, trailing commas and arrow-function parentheses in code.
      .replace(/['"]/g, '"')
      .replace(/[\\;,()\s]/g, '')
  );
}

/** True when two Markdown texts differ in formatting at most. */
export function sameMarkdown(a: string, b: string): boolean {
  return a === b || normalizeMarkdown(a) === normalizeMarkdown(b);
}
