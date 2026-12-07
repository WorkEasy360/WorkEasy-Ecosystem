"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { getAppDirectory } from "@/lib/api/launcher";
import { SeatTable } from "@/features/launcher/SeatTable";
import { launchDenialMessage } from "@/features/launcher/launchCopy";
import { MyProductsScreen } from "./MyProductsScreen";
import { LoadGate, useLoad } from "@/features/controlplane/ui";
import { Alert, Card, EmptyState, Page } from "@/features/controlplane/kit";
import styles from "./Console.module.css";
import { PageHeader } from "./consoleUi";
import { useOrgAccess } from "./OrgAccess";

/** Why a launch the person just tried was refused (`?launch_error=`) - the
 * pre-JS fallback path (a bookmarked or shared link); the button itself
 * shows the same message inline without a redirect. Never the raw code. */
function LaunchErrorBanner() {
  const error = useSearchParams().get("launch_error");
  if (!error) return null;
  return <Alert tone="danger">{launchDenialMessage(error)}</Alert>;
}

/** My Products (2026-11-11: held, trial, expired and pending-setup products, with
 * filters and details), with why a launch the person just tried was refused. */
export function MyAppsScreen() {
  return <MyProductsScreen banner={<LaunchErrorBanner />} />;
}

/** Product access: who holds a seat for each per-seat product the
 * organization owns (ADR-084: seat breakdown, search, filters, bulk assign and
 * remove). A product nobody has bought has no seats to assign. */
export function ProductAccessScreen() {
  const { slug } = useOrgAccess();
  const [load] = useLoad(async () => {
    const { apps } = await getAppDirectory(slug);
    return apps.filter((a) => a.licensing_mode === "per_seat" && (a.state === "active" || a.state === "no_seat"));
  }, [slug]);
  const [chosen, setChosen] = useState<string | null>(null);

  return (
    <Page>
      <PageHeader
        title="Product Access & Seats"
        lead="See the seats each product includes, and choose who has access - one member, or many at once."
      />
      <LoadGate load={load} what="products">
        {(apps) => {
          if (apps.length === 0) {
            return (
              <EmptyState
                icon="users"
                title="Your organization doesn't hold any per-seat products yet."
                hint="Products bought per seat appear here, so you can choose who uses them."
              />
            );
          }
          const selected = apps.find((a) => a.product_code === chosen) ?? apps[0];
          return (
            <>
              {apps.length > 1 && (
                <div>
                  <div className={styles.segmented} role="group" aria-label="Product">
                    {apps.map((app) => (
                      <button
                        key={app.product_code}
                        type="button"
                        aria-pressed={selected.product_code === app.product_code}
                        onClick={() => setChosen(app.product_code)}
                      >
                        {app.display_name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <Card title={selected.display_name} description="Included, purchased and free seats, and who has access.">
                <SeatTable key={selected.product_code} orgSlug={slug} productCode={selected.product_code} />
              </Card>
            </>
          );
        }}
      </LoadGate>
    </Page>
  );
}
