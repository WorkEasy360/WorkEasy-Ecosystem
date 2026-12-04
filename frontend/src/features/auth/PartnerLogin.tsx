"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Icon } from "@/components/sidebar/icons";
import { login } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/client";
import { publicApi } from "@/lib/api/public";
import { AuthSplitFrame, fieldProblem } from "./AdminLogin";
import { loginErrorMessage } from "./LoginForm";
import type { SignInStory } from "./SignInHero";
import { destinationAfterSignIn } from "./signInMode";
import { TwoStepSignIn, twoStepChallenge } from "./TwoStepSignIn";
import adminStyles from "./AdminLogin.module.css";
import styles from "./PartnerLogin.module.css";

/**
 * The Partner portal's sign-in (2026-11-11, the owner's reference image): the partner
 * programme's story on the left, the sign-in card on the right - the Admin sign-in's
 * frame with the partner's words. The request is the same email and password as every
 * other sign-in; what the person may do once inside is the server's decision.
 */

export const PARTNER_SIGN_IN = "/login?mode=partner";
export const PARTNER_SIGN_UP = "/partner/apply";

/** The Partner portal's story and card (the owner's reference image "HRMS Login",
 * 2026-12-04). Words only: no figure, price or customer appears on this page. */
export const PARTNER_STORY: SignInStory = {
  icon: "handshake",
  pill: "Partner Portal",
  badge: "Partner",
  lead: "WorkEasy360",
  accent: "Partners",
  tagline: "Promote, resell and earn recurring income.",
  features: [
    { icon: "megaphone", label: "Promote Products" },
    { icon: "layers", label: "Resell & Activate" },
    { icon: "users", label: "Manage Customers" },
    { icon: "coins", label: "Earn Commissions" },
  ],
  tiles: [
    { icon: "megaphone", label: "Promote Products" },
    { icon: "layers", label: "Resell & Activate" },
    { icon: "coins", label: "Earn Commission" },
  ],
};

/** The Partner portal's frame: its sign-in, sign-up and password pages. */
export function PartnerAuthFrame(props: {
  title: string;
  description?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  tiles?: boolean;
}) {
  return <AuthSplitFrame story={PARTNER_STORY} {...props} />;
}

export function PartnerLoginScreen() {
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
  const [unverified, setUnverified] = useState(false);
  const [resent, setResent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [challenge, setChallenge] = useState<string | null>(null);

  const proceed = () => router.replace(destinationAfterSignIn("partner", searchParams.get("next")));

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const problem = fieldProblem(email, password);
    setError(problem);
    setUnverified(false);
    setResent(false);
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
        setUnverified(err instanceof ApiError && err.code === "email_not_verified");
      }
      setBusy(false);
    }
  }

  const described = error ? errorId : undefined;
  return (
    <PartnerAuthFrame
      title="Partner Login"
      description="Sign in to your partner dashboard to promote, resell, manage customers and track earnings."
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
        <form method="post" onSubmit={submit} noValidate className={adminStyles.form}>
          <div>
            <label className={adminStyles.label} htmlFor={emailId}>
              Email Address
            </label>
            <span className={adminStyles.inputWrap}>
              <Icon name="mail" size={18} />
              <input
                id={emailId}
                className={adminStyles.input}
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
            <label className={adminStyles.label} htmlFor={passwordId}>
              Password
            </label>
            <span className={adminStyles.inputWrap}>
              <Icon name="lock" size={18} />
              <input
                id={passwordId}
                className={adminStyles.input}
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
                className={adminStyles.reveal}
                aria-pressed={show}
                aria-label={show ? "Hide password" : "Show password"}
                onClick={() => setShow((v) => !v)}
              >
                <Icon name={show ? "eye" : "eyeOff"} size={18} />
              </button>
            </span>
          </div>
          <div className={adminStyles.row}>
            <label className={adminStyles.check}>
              <input type="checkbox" name="remember" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              Remember me
            </label>
            <Link href="/forgot-password?mode=partner" className={adminStyles.forgot}>
              Forgot Password?
            </Link>
          </div>
          {error && (
            <p id={errorId} className={adminStyles.error} role="alert">
              {error}
            </p>
          )}
          {unverified && (
            <p className={styles.resend}>
              <button
                type="button"
                className="w360-btn w360-btn-secondary"
                onClick={() => publicApi.resendVerification(email.trim()).then(() => setResent(true), () => setResent(true))}
              >
                Email me the link again
              </button>
              {resent && <span role="status"> Sent - only the newest link works.</span>}
            </p>
          )}
          <button type="submit" className={adminStyles.submit} disabled={busy}>
            <Icon name="login" size={20} />
            {busy ? "Signing in…" : "Log In to Partner Portal"}
          </button>
        </form>
      )}
      <p className={styles.divider}>
        <span>New to WorkEasy360?</span>
      </p>
      <Link href={PARTNER_SIGN_UP} className={styles.outline}>
        <Icon name="userPlus" size={22} />
        Create Partner Account
      </Link>
      {/* 2026-11-10: a read-only preview with example data. A guest is never a
          partner: no account, no session, no partner rights. */}
      <p className={styles.guest}>
        <Link href="/partner/preview">Continue as Guest</Link> - a read-only preview. Not a partner account.
      </p>
    </PartnerAuthFrame>
  );
}
