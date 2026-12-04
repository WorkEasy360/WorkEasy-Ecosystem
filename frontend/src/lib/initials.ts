/**
 * A person's initials: the platform's one rule (QA BUG-009, 2026-12-04). The same
 * account read "PE" on app.workeasy360.com and "PT" on accounts.workeasy360.com,
 * because four screens each had their own rule (first + second word, first + last
 * word, first letter only). Every avatar of a person now uses this function.
 *
 * The rule: the first letters of the first and last words of the display name
 * ("Production Email Test" -> "PT", "Rahul Sharma" -> "RS"); one word gives its
 * first two letters ("Manoj" -> "MA"). With no name, the same rule over the email's
 * part before "@", split at dots, dashes and underscores ("ada.lovelace@x" -> "AL").
 * Letters are taken whole (an accented or non-Latin first letter is never split).
 * The products (CRM, Books, HRMS, Learn...) are separate apps: they follow this rule
 * by reading the same display name - see docs/qa-round1/API_CONTRACTS.md.
 */
export function personInitials(name?: string | null, email?: string | null): string {
  const fromName = words(name ?? "", /\s+/);
  const parts = fromName.length > 0 ? fromName : words((email ?? "").split("@")[0], /[\s._+-]+/);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return Array.from(parts[0]).slice(0, 2).join("").toUpperCase();
  return (first(parts[0]) + first(parts[parts.length - 1])).toUpperCase();
}

function words(text: string, separator: RegExp): string[] {
  // A "word" must hold a letter or digit: "-", "&" or "(" alone is not a name part.
  return text
    .trim()
    .split(separator)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+/u, ""))
    .filter((w) => /[\p{L}\p{N}]/u.test(w));
}

function first(word: string): string {
  return Array.from(word)[0] ?? "";
}

/** The same rule for a value that is a display name or, when there is none, an
 * email address (what most screens hold for "who is signed in"). */
export function initialsFor(nameOrEmail: string): string {
  const value = nameOrEmail.trim();
  return value.includes("@") && !/\s/.test(value) ? personInitials("", value) : personInitials(value);
}
