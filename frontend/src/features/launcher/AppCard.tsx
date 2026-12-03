import Link from "next/link";
import type { AppDirectoryEntry } from "@/lib/api/types";
import { productGlyph } from "@/components/productGlyph";
import { Icon } from "@/components/sidebar/icons";
import { Menu, type MenuItem } from "@/features/controlplane/kit";
import { whatHappens } from "@/features/signin/signInCopy";
import { LaunchButton } from "./LaunchButton";
import { plainSummary } from "./plainSummary";
import styles from "./AppCard.module.css";

/**
 * What each *access* state says, and why the hint is its own line rather than
 * a fallback for a missing description.
 *
 * It used to be `{app.description || copy.hint}` - so the hint appeared only
 * for a product whose catalog entry had no description, which no real
 * product has. The result was a "Not activated" card that named no next step
 * at all, and a "No seat" card that never told anyone to ask an
 * administrator. Task 41's rule ("the UI must not lie", and must offer a
 * real call to action) is only met if the call to action is actually
 * rendered.
 */
const STATE_COPY: Record<AppDirectoryEntry["state"], { badge: string; tone: string; hint?: string }> = {
  active: { badge: "", tone: "" },
  no_seat: {
    badge: "No seat",
    tone: "w360-badge-warning",
    hint: "Your organization owns this product, but you haven't been assigned a seat. Ask an administrator.",
  },
  no_entitlement: {
    badge: "Not activated",
    tone: "w360-badge-neutral",
    hint: "Your organization doesn't have this product yet. Explore products to buy it or start a trial.",
  },
  integration_suspended: {
    badge: "Temporarily unavailable",
    tone: "w360-badge-danger",
    hint: "This product is temporarily unavailable. Please try again shortly.",
  },
  product_unavailable: {
    badge: "Coming soon",
    tone: "w360-badge-neutral",
    hint: "This product isn't available on Workeasy360 yet.",
  },
};

const SELF_ASSIGN_HINT =
  "Your organization owns this product, but you don't hold a seat yet. Assign one - to yourself or a teammate - in Product access.";

/**
 * The *commercial* status (Phase 9/11) - a second, independent axis from the
 * access state above: an organization can hold a product (this badge) while
 * one particular member cannot open it yet (that one). "Suspended" here means
 * read-only, not revoked - the platform's policy is that a suspended
 * subscription still opens; it restricts what happens inside.
 */
function statusBadge(entitlementStatus: string | null): { label: string; tone: string; hint?: string } | null {
  switch (entitlementStatus) {
    case "trial":
      return { label: "Trial", tone: "w360-badge-neutral" };
    case "active":
      return { label: "Active", tone: "w360-badge-success" };
    case "past_due":
      return { label: "Active", tone: "w360-badge-success", hint: "Payment is overdue. Update your billing details." };
    case "grace":
      return { label: "Active", tone: "w360-badge-success", hint: "Payment is overdue. Update your billing details." };
    case "suspended":
      return { label: "Suspended", tone: "w360-badge-danger", hint: "Read-only until payment resumes." };
    case "cancelled":
      return { label: "Active", tone: "w360-badge-success", hint: "Ending - won't renew." };
    default:
      return null;
  }
}

/** Task 23: no external image URL - an inline SVG this app draws. 2026-12-03
 * (the owner's review): the icon comes from `productGlyph`, the Store's one
 * icon system, so every product has a fitting icon here too - HRMS, Booking
 * and Learn have no icon key and used to show a bare monogram tile. */
function ProductGlyph({ app }: { app: AppDirectoryEntry }) {
  const glyph = productGlyph({ name: app.display_name, category: app.category, icon: app.icon });
  return (
    <span className={styles.icon} aria-hidden="true" data-glyph={glyph}>
      <Icon name={glyph} size={22} />
    </span>
  );
}

function when(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function AppCard({
  orgSlug,
  app,
  manageHref,
  seatsHref,
  onDetails,
  setup,
  expired = false,
  lapsed = false,
  exploreHref,
}: {
  orgSlug: string;
  app: AppDirectoryEntry;
  /** Where "Manage subscription" goes, for those who may manage it. */
  manageHref?: string;
  /** Product access (seat assignment), for those who may assign seats - so
   * the person who *is* the administrator is not told to ask one. */
  seatsHref?: string;
  /** "View details" (My Products, 2026-11-11): the product's plan, seats, validity and setup. */
  onDetails?: () => void;
  /** Where the product's setup stands, when it asks the organization for details. */
  setup?: { label: string; tone: string } | null;
  /** The organization's trial of it ran out (Explore's state): "Trial expired" and a way to buy. */
  expired?: boolean;
  /** ADR-073: the organization paid for it and its access has ended: "Expired" and
   * a way to renew - never "Explore", as if it had never been held. */
  lapsed?: boolean;
  /** Where a product the organization does not hold is bought (default: Explore). */
  exploreHref?: string;
}) {
  const copy = lapsed
    ? { badge: "Expired", tone: "w360-badge-warning", hint: "Your subscription to it has ended. Renew it or buy it again to keep using it." }
    : expired
      ? { badge: "Trial expired", tone: "w360-badge-warning", hint: "Your free trial has ended. Upgrade or buy to keep using it." }
      : STATE_COPY[app.state];
  const ended = lapsed || expired;
  const status = statusBadge(app.entitlement_status);
  const assignsSeats = app.state === "no_seat" && Boolean(seatsHref);
  const hint = assignsSeats ? SELF_ASSIGN_HINT : (copy.hint ?? status?.hint);
  const summary = plainSummary(app.description);
  const more: MenuItem[] = [
    { label: "View details", icon: "eye", onSelect: onDetails, when: Boolean(onDetails) },
    {
      label: "Sign-in preference",
      icon: "key",
      href: `/o/${orgSlug}/settings/sign-in-preferences`,
      when: app.state === "active" && app.sign_in?.sso === "enabled",
    },
  ];

  return (
    <article className={`w360-card ${styles.card}`} aria-labelledby={`app-${app.product_code}`}>
      <div className={styles.top}>
        <ProductGlyph app={app} />
        <div className={styles.titleBlock}>
          <h2 id={`app-${app.product_code}`} className={styles.name}>
            {app.display_name}
          </h2>
          {app.category && <p className={styles.category}>{app.category}</p>}
          {(status || copy.badge || setup) && (
            <ul className={styles.badgeRow} aria-label="Status">
              {status && <li className={`w360-badge ${status.tone}`}>{status.label}</li>}
              {copy.badge && <li className={`w360-badge ${copy.tone}`}>{copy.badge}</li>}
              {setup && <li className={`w360-badge ${setup.tone}`}>{setup.label}</li>}
            </ul>
          )}
        </div>
      </div>
      {summary && (
        // The catalog's description is Markdown written for the product's own
        // page; a card says its first paragraph as plain text, three lines at most.
        <p className={styles.description}>{summary}</p>
      )}
      {(app.plan || app.seats || app.trial || app.renews_at || app.cancel_at) && (
        <dl className={styles.facts}>
          {app.plan && (
            <div>
              <dt>Plan</dt>
              <dd>{app.plan.name}</dd>
            </div>
          )}
          {app.trial && (
            <div>
              <dt>Trial</dt>
              <dd>{app.trial.days_left === 1 ? "1 day left" : `${app.trial.days_left} days left`}</dd>
            </div>
          )}
          {app.seats && (
            <div>
              <dt>Seats</dt>
              <dd>
                {app.seats.used} of {app.seats.total}
              </dd>
            </div>
          )}
          {app.renews_at && !app.cancel_at && (
            <div>
              <dt>Renews</dt>
              <dd>{when(app.renews_at)}</dd>
            </div>
          )}
          {app.cancel_at && (
            <div>
              <dt>Ends</dt>
              <dd>{when(app.cancel_at)}</dd>
            </div>
          )}
        </dl>
      )}
      {hint && <p className={styles.hint}>{hint}</p>}
      {app.state === "active" && app.sign_in && (
        // ADR-044: what opening it will do, in the server's words of the
        // person's own preference - never inferred here.
        <p className={styles.signIn}>{whatHappens(app.sign_in, app.display_name)}</p>
      )}
      <div className={styles.footer}>
        {app.state === "active" && (
          <LaunchButton orgSlug={orgSlug} productCode={app.product_code} productName={app.display_name} />
        )}
        {assignsSeats && seatsHref && (
          <Link
            className="w360-btn w360-btn-primary"
            href={seatsHref}
            aria-label={`Assign a seat: ${app.display_name}`}
          >
            Assign a seat
          </Link>
        )}
        {app.state === "no_seat" && !assignsSeats && (
          <span className="w360-badge w360-badge-neutral">Ask an admin</span>
        )}
        {app.state === "no_entitlement" && (
          <Link
            className={ended ? "w360-btn w360-btn-primary" : "w360-btn w360-btn-secondary"}
            href={exploreHref ?? `/o/${orgSlug}/store`}
            aria-label={lapsed ? `Renew or buy again: ${app.display_name}` : expired ? `Upgrade or buy: ${app.display_name}` : undefined}
          >
            {lapsed ? "Renew / Buy again" : expired ? "Upgrade / Buy now" : "Explore products"}
          </Link>
        )}
        {manageHref && app.state !== "no_entitlement" && app.state !== "product_unavailable" && (
          <Link
            className="w360-btn w360-btn-secondary"
            href={manageHref}
            aria-label={`Manage subscription: ${app.display_name}`}
          >
            Manage
          </Link>
        )}
        {/* Everything else a card offers sits behind one "⋯" (the kit's menu
            button: arrow keys, Escape and an outside click close it, focus goes
            back to it), so a card has one main action and one secondary. */}
        {more.some((item) => item.when !== false) && (
          <span className={styles.more}>
            <Menu
              label={`More actions for ${app.display_name}`}
              items={more}
              icon="more"
              showLabel={false}
              align="end"
              triggerClassName={`w360-btn w360-btn-secondary ${styles.moreButton}`}
            />
          </span>
        )}
      </div>
    </article>
  );
}
