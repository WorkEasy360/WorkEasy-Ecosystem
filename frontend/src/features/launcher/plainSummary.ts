/**
 * A product's description as one short line of plain text, for a card
 * (2026-12-03, the owner's review of My Products: the HRMS card showed its raw
 * Markdown - "## Smart HR… **Key Features** - …").
 *
 * The Product Publisher writes a description in the small Markdown subset
 * `features/console/MarkdownLite.tsx` draws in full on a product's own page. A
 * card has room for a sentence, not a page, so this keeps the first paragraph
 * of prose and drops the marks around it: headings, `**bold**`, `*italic*`,
 * list markers, quotes, code ticks, and links (their text stays). A description
 * that is only headings and lists says its first heading, else its first few
 * list items. Nothing here builds markup: the answer is a string React escapes.
 */

const HEADING = /^\s{0,3}#{1,6}\s+/;
const LIST_ITEM = /^\s*(?:[-*+•]|\d+[.)])\s+/;
// A line that is nothing but bold text ("**Key Features**") is a label for what
// follows it, not a sentence about the product.
const LABEL_LINE = /^\s*(?:\*\*|__)[^*_]+(?:\*\*|__)\s*:?\s*$/;

/** One line's Markdown marks removed. */
export function stripInline(text: string): string {
  return (
    text
      // Images, then links: their words stay, their address goes.
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/(\*\*|__)(.+?)\1/g, "$2")
      .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/g, "$1$2")
      .replace(/~~(.+?)~~/g, "$1")
      .replace(/`([^`]*)`/g, "$1")
      // Tags someone pasted are shown as nothing rather than as characters.
      .replace(/<[^>]+>/g, "")
      // Marks left alone by the rules above (an unclosed "**").
      .replace(/\*{2,}|_{2,}/g, "")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/** Cut at a word, under `max` characters, with an ellipsis when cut. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.–-]+$/, "")}…`;
}

/** The first paragraph of prose in a Markdown description, as plain text of at most `max` characters. */
export function plainSummary(markdown: string | null | undefined, max = 180): string {
  const source = (markdown ?? "").replace(/\r\n?/g, "\n").trim();
  if (!source) return "";
  const blocks = source.split(/\n\s*\n/);
  let heading = "";
  const items: string[] = [];
  for (const block of blocks) {
    const prose: string[] = [];
    for (const raw of block.split("\n")) {
      const line = raw.replace(/^\s*>\s?/, "");
      if (!line.trim()) continue;
      if (HEADING.test(line)) {
        heading ||= stripInline(line.replace(HEADING, "").replace(/\s#+\s*$/, ""));
      } else if (LIST_ITEM.test(line)) {
        items.push(stripInline(line.replace(LIST_ITEM, "")));
      } else if (!LABEL_LINE.test(line)) {
        prose.push(line);
      }
    }
    const text = stripInline(prose.join(" "));
    if (text) return clip(text, max);
  }
  if (heading) return clip(heading, max);
  return clip(items.filter(Boolean).slice(0, 4).join(" · "), max);
}
