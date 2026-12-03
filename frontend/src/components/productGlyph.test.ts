import { describe, expect, it } from "vitest";
import { productGlyph, productShortName } from "./productGlyph";

describe("productGlyph", () => {
  it("gives each live product its own icon, from its words", () => {
    expect(productGlyph({ name: "WorkEasy CRM", category: "Sales & CRM", icon: "customers" })).toBe("chart");
    expect(productGlyph({ name: "WorkEasy Books", category: "Finance & Accounting", icon: "book" })).toBe("receipt");
    expect(productGlyph({ name: "EasyBook", category: "Finance / Accounting" })).toBe("receipt");
    expect(productGlyph({ name: "WorkEasy Projects", category: "Projects & Operations", icon: "board" })).toBe("columns");
    expect(productGlyph({ name: "WorkEasy Help Desk", category: "Customer Support", icon: "headset" })).toBe("headset");
    expect(productGlyph({ name: "WorkEasy Booking", category: "Appointment & Scheduling" })).toBe("calendar");
    expect(productGlyph({ name: "WorkEasy HRMS", category: "HR & People", icon: "" })).toBe("users");
    expect(productGlyph({ name: "WorkEasy Learn", category: "Learning & Training" })).toBe("book");
  });

  it("falls back to the category, then a box", () => {
    expect(productGlyph({ name: "Zeta", category: "Customer Support" })).toBe("headset");
    expect(productGlyph({ name: "Zeta" })).toBe("box");
  });

  it("shortens a title for the hero chips", () => {
    expect(productShortName("WorkEasy CRM")).toBe("CRM");
    expect(productShortName("WorkEasy360 Booking")).toBe("Booking");
    expect(productShortName("Easy Help Desk")).toBe("Help Desk");
    expect(productShortName("HRMS")).toBe("HRMS");
  });
});
