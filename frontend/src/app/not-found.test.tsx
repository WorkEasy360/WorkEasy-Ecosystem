import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import NotFound, { metadata } from "./not-found";

describe("the 404 page (QA BUG-008)", () => {
  it("titles the tab through Next.js metadata, not the layout's generic name", () => {
    // A <title> rendered by the page lands after the layout's own and loses: the
    // browser check of 2026-12-04 saw "WorkEasy360" on the tab. Metadata replaces it.
    expect(metadata.title).toBe("Page not found · WorkEasy360");
  });

  it("says what happened and leads back", () => {
    render(<NotFound />);
    expect(screen.getByRole("heading", { level: 1, name: "Page not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to WorkEasy360" })).toHaveAttribute("href", "/");
  });
});
