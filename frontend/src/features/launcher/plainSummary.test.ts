import { describe, expect, it } from "vitest";
import { plainSummary, stripInline } from "./plainSummary";

describe("plainSummary - a product's Markdown description as a card's plain line", () => {
  it("keeps the first paragraph of prose, skipping headings, labels and lists", () => {
    const md = [
      "## Smart HR for growing teams",
      "",
      "Run payroll, attendance and leave in **one place**.",
      "",
      "**Key Features**",
      "- Payroll",
      "- Attendance",
    ].join("\n");
    expect(plainSummary(md)).toBe("Run payroll, attendance and leave in one place.");
  });

  it("removes bold, italic, code, strikethrough and links (their text stays)", () => {
    expect(stripInline("**Bold** and *italic* and __strong__ and _em_ with `code`, ~~old~~ and [a link](https://x.example/y)")).toBe(
      "Bold and italic and strong and em with code, old and a link",
    );
    expect(stripInline("![logo](https://x.example/l.png) Hello")).toBe("logo Hello");
    // Underscores inside a word are not emphasis.
    expect(stripInline("snake_case_name")).toBe("snake_case_name");
  });

  it("drops tags rather than showing them", () => {
    expect(plainSummary("<b>Fast</b> setup<script>x</script>")).toBe("Fast setupx");
  });

  it("says the first heading when the description is only headings and lists", () => {
    expect(plainSummary("## Smart HR, simply\n**Key Features**\n- Payroll\n- Attendance")).toBe("Smart HR, simply");
  });

  it("joins the first list items when there is nothing else", () => {
    expect(plainSummary("- Payroll\n- **Attendance**\n1. Leave")).toBe("Payroll · Attendance · Leave");
  });

  it("joins a paragraph's wrapped lines and strips quote marks", () => {
    expect(plainSummary("> Bookings for\n> busy clinics.")).toBe("Bookings for busy clinics.");
  });

  it("cuts a long paragraph at a word, with an ellipsis", () => {
    const long = "Manage appointments, reminders, staff calendars and payments for every branch of your business from one screen ".repeat(3);
    const out = plainSummary(long, 80);
    expect(out.length).toBeLessThanOrEqual(80);
    expect(out.endsWith("…")).toBe(true);
    expect(out).not.toMatch(/\s…$/);
    expect(plainSummary("Short.", 80)).toBe("Short.");
  });

  it("is empty for nothing", () => {
    expect(plainSummary("")).toBe("");
    expect(plainSummary(null)).toBe("");
    expect(plainSummary("   \n\n  ")).toBe("");
  });
});
