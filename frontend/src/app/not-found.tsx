import type { Metadata } from "next";
import Link from "next/link";

/** The tab says what happened (QA BUG-008), in place of the layout's generic
 * "WorkEasy360". Next.js reads metadata from the root not-found page. */
export const metadata: Metadata = { title: "Page not found · WorkEasy360" };

export default function NotFound() {
  return (
    <main
      id="w360-main"
      style={{
        minHeight: "100dvh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexDirection: "column",
        gap: 16,
        padding: 24,
        textAlign: "center",
      }}
    >
      <h1 style={{ fontSize: 22 }}>Page not found</h1>
      <Link className="w360-btn w360-btn-primary" href="/">
        Back to WorkEasy360
      </Link>
    </main>
  );
}
