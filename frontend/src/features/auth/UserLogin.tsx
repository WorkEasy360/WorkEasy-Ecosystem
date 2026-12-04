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
import partnerStyles from "./PartnerLogin.module.css";

/**
 * The customer portal's sign-in (2026-11-11, the owner's reference image "User
 * Admin Login"): the User Admin Panel's story on the left, the sign-in card on the
 * right - the Admin and Partner sign-ins' frame with the customer's words. The
 * request is the same email and password as every other sign-in; which
 * organization the person may open is the server's decision once they are in.
 *
 * A product sign-in (`?resume=`) and a partner's branded sign-in (`?brand=`) never
 * come here: they keep the plain sign-in page (LoginScreen.tsx).
 */

export const USER_SIGN_UP = "/signup";

/** The User Admin Panel's story and card (the owner's reference image "HRMS
 * Login", 2026-12-04). Labels only: nothing here is a link or a number. */
export const USER_STORY: SignInStory = {
  icon: "monitor",
  pill: "User Admin Panel",
  badge: "User Admin",
  lead: "WorkEasy360",
  accent: "User Admin",
  tagline: "Manage your organization's products, billing and team.",
  features: [
    { icon: "gauge", label: "Business Overview" },
    { icon: "layers", label: "Products & Subscriptions" },
    { icon: "wallet", label: "Wallets & Credits" },
    { icon: "users", label: "Organization & Team" },
  ],
  tiles: [
    { icon: "box", label: "Manage Products" },
    { icon: "wallet", label: "Wallets & Credits" },
    { icon: "users", label: "Team Access" },
  ],
};

/** The customer portal's frame: its sign-in and password pages. */
export function UserAuthFrame(props: {
  title: string;
  description?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  tiles?: boolean;
}) {
  return <AuthSplitFrame story={USER_STORY} {...props} />;
}

export function UserLoginScreen() {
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

  const proceed = () => router.replace(destinationAfterSignIn("user", searchParams.get("next")));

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
    <UserAuthFrame
      title="User Admin Login"
      description="Access your organization's control center to manage WorkEasy360 products and operations."
      tiles
    >
      {searchParams.get("switched") === "1" && (
        // ADR-066: arrived from Switch Account - the previous account is signed out here and for products.
        <p role="status" className={adminStyles.label}>
          You&apos;re signed out. Sign in with the account you want to use.
        </p>
      )}
      {searchParams.get("closed") === "1" && (
        <p role="status" className={adminStyles.label}>
          Your account is closed.
        </p>
      )}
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
            <Link href="/forgot-password?mode=user" className={adminStyles.forgot}>
              Forgot Password?
            </Link>
          </div>
          {error && (
            <p id={errorId} className={adminStyles.error} role="alert">
              {error}
            </p>
          )}
          {unverified && (
            <p className={partnerStyles.resend}>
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
            {busy ? "Signing in…" : "Log In to User Admin Panel"}
          </button>
        </form>
      )}
      <p className={partnerStyles.divider}>
        <span>New to WorkEasy360?</span>
      </p>
      <Link href={USER_SIGN_UP} className={partnerStyles.outline}>
        <Icon name="userPlus" size={22} />
        Create Organization Account
      </Link>
    </UserAuthFrame>
  );
}
