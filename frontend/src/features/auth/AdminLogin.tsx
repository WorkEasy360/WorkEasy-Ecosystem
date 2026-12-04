"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Logo } from "@/components/brand/Logo";
import { Icon } from "@/components/sidebar/icons";
import { login } from "@/lib/api/auth";
import { useSession } from "@/lib/auth/useSession";
import { loginErrorMessage } from "./LoginForm";
import { destinationAfterSignIn } from "./signInMode";
import { SignInBadge, SignInHero, SignInTiles, type SignInStory } from "./SignInHero";
import { TwoStepSignIn, twoStepChallenge } from "./TwoStepSignIn";
import styles from "./AdminLogin.module.css";

/** The Admin portal's story and card (the owner's reference image "HRMS Login",
 * 2026-12-04). Words only: nothing here is a link or a figure. */
export const ADMIN_STORY: SignInStory = {
  icon: "shield",
  pill: "Admin Portal",
  badge: "Admin",
  lead: "WorkEasy360",
  accent: "Admin",
  tagline: "Run the whole platform from one console.",
  features: [
    { icon: "users", label: "Partners & Customers" },
    { icon: "box", label: "Products & Plans" },
    { icon: "receipt", label: "Orders, Billing & Payments" },
    { icon: "chart", label: "Credits & Reports" },
  ],
  tiles: [
    { icon: "handshake", label: "Manage Partners" },
    { icon: "box", label: "Products & Plans" },
    { icon: "chart", label: "Billing & Reports" },
  ],
};

/**
 * The Admin sign-in's frame: the platform's story on the left, a card on the
 * right. The forgotten-password and reset pages use it too, so the Admin host
 * never drops back to the public site's look.
 */
export function AdminAuthFrame(props: FrameProps) {
  return <AuthSplitFrame story={ADMIN_STORY} {...props} />;
}

type FrameProps = {
  title: string;
  description?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** The three quick tiles at the foot of the card (the sign-in page itself). */
  tiles?: boolean;
};

/**
 * The two-sided sign-in frame (SignInHero.tsx): a portal's story on the left, the
 * card on the right - the logo and the portal's badge side by side, the title,
 * the page's own content, then (on the sign-in page) three quick tiles. The
 * Admin, Partner, Accounts and User Admin Panel portals each pass their own story.
 */
export function AuthSplitFrame({ story, title, description, children, footer, tiles = false }: FrameProps & { story: SignInStory }) {
  // Issues the CSRF cookie every form here needs (auth_views docstring).
  useSession();
  return (
    <main id="w360-main" className={styles.page}>
      <SignInHero story={story} />
      <section className={styles.side}>
        <div className={styles.card}>
          <div className={styles.cardHead}>
            <div className={styles.brandRow}>
              <Logo size="lg" />
              <span className={styles.brandRule} aria-hidden="true" />
              <SignInBadge>{story.badge}</SignInBadge>
            </div>
            <h1 className={styles.title}>{title}</h1>
            {description && <p className={styles.description}>{description}</p>}
          </div>
          {children}
          {tiles && <SignInTiles tiles={story.tiles} label={`${story.pill}: what you can do`} />}
          {footer}
        </div>
      </section>
    </main>
  );
}

/** Validation the browser can do before asking the server. The server's answer
 * still decides everything; it just never hears an obviously empty form. */
export function fieldProblem(email: string, password: string): string | null {
  if (!email.trim()) return "Enter your email address.";
  if (!/^[^\s@]+@[^\s@]+$/.test(email.trim())) return "Enter a valid email address.";
  if (!password) return "Enter your password.";
  return null;
}

export function AdminLoginScreen() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const emailId = useId();
  const passwordId = useId();
  const errorId = useId();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [challenge, setChallenge] = useState<string | null>(null);

  const proceed = () => router.replace(destinationAfterSignIn("admin", searchParams.get("next")));

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const problem = fieldProblem(email, password);
    setError(problem);
    if (problem) return;
    setBusy(true);
    try {
      await login(email.trim(), password, { remember });
      proceed();
    } catch (err) {
      const next = twoStepChallenge(err);
      if (next) {
        setPassword("");
        setChallenge(next);
      } else {
        setError(loginErrorMessage(err));
      }
      setBusy(false);
    }
  }

  const described = error ? errorId : undefined;
  return (
    <AdminAuthFrame
      title="Admin Login"
      description="Sign in to the platform control center to manage WorkEasy360 operations."
      tiles
    >
      {challenge ? (
        <TwoStepSignIn
          look="split"
          challenge={challenge}
          onSignedIn={proceed}
          onRestart={(message) => {
            setChallenge(null);
            setError(message);
          }}
        />
      ) : (
        <form method="post" onSubmit={submit} noValidate className={styles.form}>
          <div>
            <label className={styles.label} htmlFor={emailId}>
              Email Address
            </label>
            <span className={styles.inputWrap}>
              <Icon name="mail" size={18} />
              <input
                id={emailId}
                className={styles.input}
                type="email"
                name="email"
                autoComplete="username"
                placeholder="Enter your email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                aria-describedby={described}
                aria-invalid={error ? true : undefined}
              />
            </span>
          </div>
          <div>
            <label className={styles.label} htmlFor={passwordId}>
              Password
            </label>
            <span className={styles.inputWrap}>
              <Icon name="lock" size={18} />
              <input
                id={passwordId}
                className={styles.input}
                type={show ? "text" : "password"}
                name="password"
                autoComplete="current-password"
                placeholder="Enter your password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-describedby={described}
                aria-invalid={error ? true : undefined}
              />
              <button
                type="button"
                className={styles.reveal}
                aria-pressed={show}
                aria-label={show ? "Hide password" : "Show password"}
                onClick={() => setShow((v) => !v)}
              >
                <Icon name={show ? "eye" : "eyeOff"} size={18} />
              </button>
            </span>
          </div>
          <div className={styles.row}>
            <label className={styles.check}>
              <input type="checkbox" name="remember" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              Remember Me
            </label>
            <Link href="/forgot-password?mode=admin" className={styles.forgot}>
              Forgot Password?
            </Link>
          </div>
          {error && (
            <p id={errorId} className={styles.error} role="alert">
              {error}
            </p>
          )}
          <button type="submit" className={styles.submit} disabled={busy}>
            <Icon name="login" size={20} />
            {busy ? "Signing in…" : "Log In to Admin"}
          </button>
        </form>
      )}
    </AdminAuthFrame>
  );
}
