import { describe, expect, it } from "vitest";
import { initialsFor, personInitials } from "./initials";

describe("a person's initials: one rule everywhere (QA BUG-009)", () => {
  it("is the first letters of the first and last words of the name", () => {
    // The QA account read PE on app.workeasy360.com and PT on accounts.workeasy360.com.
    expect(personInitials("Production Email Test")).toBe("PT");
    expect(personInitials("Rahul Sharma")).toBe("RS");
    expect(personInitials("  manoj   kumar ")).toBe("MK");
  });

  it("uses one word's first two letters", () => {
    expect(personInitials("Manoj")).toBe("MA");
  });

  it("falls back to the email's local part, split at dots, dashes and underscores", () => {
    expect(personInitials("", "ada.lovelace@example.com")).toBe("AL");
    expect(personInitials(null, "ops@example.com")).toBe("OP");
    expect(personInitials(undefined, undefined)).toBe("?");
  });

  it("ignores punctuation-only words and keeps a whole first letter", () => {
    expect(personInitials("Ada - Lovelace")).toBe("AL");
    expect(personInitials("Émile Zola")).toBe("ÉZ");
    expect(personInitials("(Ops) Team")).toBe("OT");
  });

  it("reads a value that is a name or an email", () => {
    expect(initialsFor("Production Email Test")).toBe("PT");
    expect(initialsFor("production.test@workeasy360.test")).toBe("PT");
  });
});
