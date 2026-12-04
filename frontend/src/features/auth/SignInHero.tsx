import { Logo } from "@/components/brand/Logo";
import { Icon } from "@/components/sidebar/icons";
import styles from "./SignInHero.module.css";

/**
 * Every WorkEasy360 sign-in page's look (2026-12-04, the owner's reference image
 * "HRMS Login"): a green panel on the left with the logo, the portal's pill, a
 * two-tone title, one line of tagline and four features, over green waves; the
 * card on the right with the logo and the portal's badge side by side, and three
 * quick tiles at its foot. Each portal (Admin, Partner, Accounts, the customer's
 * User Admin Panel) passes its own words; the frame is AuthSplitFrame
 * (AdminLogin.tsx). Decoration only: nothing here is a link or a figure.
 */

export type SignInFeature = { icon: string; label: string };

export type SignInStory = {
  /** The pill under the logo, and the badge beside the logo on the card. */
  icon: string;
  pill: string;
  badge: string;
  /** The title: `lead` in white, `accent` in green ("WorkEasy" + "HRMS"). */
  lead: string;
  accent: string;
  tagline: string;
  features: SignInFeature[];
  /** The three tiles at the foot of the card. */
  tiles: SignInFeature[];
};

/** The green waves at the foot of the panel. */
function Waves() {
  return (
    <svg className={styles.waves} viewBox="0 0 800 220" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <path className={styles.wave1} d="M0 96C140 40 260 40 400 86s270 60 400 0v134H0Z" />
      <path className={styles.wave2} d="M0 140c150-50 290-46 420 0s250 44 380-6v86H0Z" />
      <path className={styles.wave3} d="M0 186c160-38 300-34 430 2s250 26 370-6v38H0Z" />
    </svg>
  );
}

export function SignInHero({ story }: { story: SignInStory }) {
  return (
    <aside className={styles.hero}>
      <div className={styles.inner}>
        <Logo size="lg" onBand />
        <p className={styles.pill}>
          <Icon name={story.icon} size={22} />
          {story.pill}
        </p>
        <p className={styles.title}>
          {story.lead} <span className={styles.accent}>{story.accent}</span>
        </p>
        <p className={styles.tagline}>{story.tagline}</p>
        <ul className={styles.features}>
          {story.features.map((f) => (
            <li key={f.label}>
              <span className={styles.featureIcon}>
                <Icon name={f.icon} size={26} />
              </span>
              {f.label}
            </li>
          ))}
        </ul>
      </div>
      <Waves />
    </aside>
  );
}

/** The portal's name beside the logo on the card ("HRMS" in the reference). */
export function SignInBadge({ children }: { children: React.ReactNode }) {
  return <span className={styles.badge}>{children}</span>;
}

/** The three quick tiles at the foot of the card. */
export function SignInTiles({ tiles, label }: { tiles: SignInFeature[]; label: string }) {
  return (
    <ul className={styles.tiles} aria-label={label}>
      {tiles.map((t) => (
        <li key={t.label}>
          <Icon name={t.icon} size={30} />
          <span>{t.label}</span>
        </li>
      ))}
    </ul>
  );
}
