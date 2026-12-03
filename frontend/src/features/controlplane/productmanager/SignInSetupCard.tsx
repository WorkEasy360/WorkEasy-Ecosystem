"use client";

import { useId, useState } from "react";
import { Icon } from "@/components/sidebar/icons";
import { adminApi, type SignInConnection, type SignInConnectionStatus, type SignInSetup } from "@/lib/api/controlPlane";
import { LoadGate, describeError, useLoad } from "../ui";
import { Alert, Badge, Button, Card, CopyButton, KeyText, formatDateTime, type Tone } from "../kit";
import styles from "./ProductManager.module.css";

/** The five connection states (2026-12-03), as the server named them. */
const CONNECTION: Record<SignInConnectionStatus, { tone: Tone; icon: string; summary: string }> = {
  not_connected: {
    tone: "neutral",
    icon: "info",
    summary: "No WorkEasy360 sign-in is prepared for this product yet.",
  },
  configuration_required: {
    tone: "warning",
    icon: "alert",
    summary: "The product needs a change before its sign-in can be verified: see the first problem below.",
  },
  verification_in_progress: {
    tone: "info",
    icon: "refresh",
    summary: "WorkEasy360 is verifying the product's sign-in. It is activated by itself once every check passes.",
  },
  connected: {
    tone: "success",
    icon: "checkCircle",
    summary: "Customers open this product with their WorkEasy360 account. It can be published.",
  },
  verification_failed: {
    tone: "danger",
    icon: "xCircle",
    summary: "A check found a problem, so nothing was activated. Resolve it, then retry the connection.",
  },
};

const LABELS: Record<SignInConnectionStatus, string> = {
  not_connected: "Not Connected",
  configuration_required: "Configuration Required",
  verification_in_progress: "Verification in Progress",
  connected: "Connected",
  verification_failed: "Verification Failed",
};

const CHECK: Record<SignInSetup["checks"][number]["status"], { tone: Tone; icon: string; label: string }> = {
  passed: { tone: "success", icon: "check", label: "Passed" },
  pending: { tone: "warning", icon: "alert", label: "Waiting" },
  failed: { tone: "danger", icon: "xCircle", label: "Failed" },
};

const CONNECTOR: Record<NonNullable<SignInSetup["connector_status"]>, string> = {
  detected: "Detected",
  not_detected: "Not detected",
  outdated: "Outdated: update to 0.4.0 or later",
};

/** The connection for a server older than 2026-12-03, from its recorded state. */
function connectionOf(setup: SignInSetup): SignInConnection {
  if (setup.connection) return setup.connection;
  const status: SignInConnectionStatus =
    setup.integration_status === "active" || setup.integration_status === "suspended"
      ? "connected"
      : !setup.client_id
        ? "not_connected"
        : setup.state === "failed"
          ? "verification_failed"
          : setup.state === "verification_required"
            ? "verification_in_progress"
            : "configuration_required";
  return {
    status,
    label: LABELS[status],
    connected: status === "connected",
    suspended: setup.integration_status === "suspended",
    local_only: false,
    problems: setup.checks
      .filter((c) => c.status !== "passed")
      .map((c) => ({ key: c.key, label: c.label, status: c.status, detail: c.detail, fix: "" })),
  };
}

/**
 * Super Admin > Products > a product > Integration: the product's WorkEasy360
 * sign-in (ADR-074, redesigned 2026-12-03). One connection status - Not
 * Connected, Configuration Required, Verification in Progress, Connected or
 * Verification Failed - that the server computes from the same facts as the
 * publish gate, the facts a product is configured with, every check with its
 * exact reason, and how to resolve each problem. Connect, Run verification and
 * Retry all ask the server to run every check now; this card never decides a
 * state itself. `onReconfigure` opens the integration's own settings.
 */
export function SignInSetupCard({
  code,
  manage,
  onChecked,
  onReconfigure,
}: {
  code: string;
  manage: boolean;
  onChecked?: () => void;
  onReconfigure?: () => void;
}) {
  const [load, reload] = useLoad(() => adminApi.signInSetup(code), [code]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const verify = async () => {
    setBusy(true);
    setError(null);
    try {
      await adminApi.checkSignInSetup(code);
      reload();
      onChecked?.();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title="WorkEasy360 Sign-in"
      description="Customers open every product with their WorkEasy360 account. WorkEasy360 registers, verifies and activates this product's sign-in automatically; the Store sells the product once it is Connected."
    >
      {error && <Alert tone="danger">{error}</Alert>}
      <LoadGate load={load} what="the sign-in setup">
        {(setup) => (
          <SetupBody
            key={`${setup.state}-${setup.last_checked_at}`}
            setup={setup}
            manage={manage}
            busy={busy}
            onVerify={() => void verify()}
            onReconfigure={onReconfigure}
          />
        )}
      </LoadGate>
    </Card>
  );
}

function SetupBody({
  setup,
  manage,
  busy,
  onVerify,
  onReconfigure,
}: {
  setup: SignInSetup;
  manage: boolean;
  busy: boolean;
  onVerify: () => void;
  onReconfigure?: () => void;
}) {
  const connection = connectionOf(setup);
  const status: SignInConnectionStatus = busy ? "verification_in_progress" : connection.status;
  const shown = CONNECTION[status];
  const label = busy ? LABELS.verification_in_progress : connection.label;
  const problems = connection.problems;
  const [showErrors, setShowErrors] = useState(connection.status === "verification_failed");
  const errorsId = useId();
  const first = problems[0];
  const verifyLabel =
    connection.status === "not_connected"
      ? "Connect WorkEasy360 Sign-in"
      : connection.status === "verification_failed"
        ? "Retry connection"
        : "Run verification";
  const productUrl = setup.product_url ?? setup.application_url;
  const callbacks = setup.callback_urls ?? [];
  const lastVerified = setup.last_verified_at ?? setup.last_checked_at;
  const errorsToggle = problems.length > 0 && (
    <Button
      size="sm"
      variant="ghost"
      icon="alert"
      aria-expanded={showErrors}
      aria-controls={errorsId}
      onClick={() => setShowErrors((v) => !v)}
    >
      {showErrors ? "Hide integration errors" : `View integration errors (${problems.length})`}
    </Button>
  );

  return (
    <>
      <p className={styles.verdict}>
        <Badge tone={shown.tone} icon={shown.icon}>
          {label}
        </Badge>
        <span className={styles.muted}>
          {connection.suspended && !busy ? "Suspended by staff: customers cannot open the product until it is resumed." : shown.summary}
        </span>
      </p>

      {!busy && first && !connection.connected && (
        <Alert tone={connection.status === "verification_failed" ? "danger" : "warning"} title={first.label}>
          {first.detail}
          {first.fix && (
            <>
              <br />
              <strong>To resolve: </strong>
              {first.fix}
            </>
          )}
        </Alert>
      )}

      {(manage || errorsToggle) && (
        <div className={styles.toolbar}>
          {manage && (
            <Button
              variant={connection.connected ? "secondary" : "primary"}
              size="sm"
              icon="refresh"
              loading={busy}
              disabled={busy}
              onClick={onVerify}
              aria-label={`${verifyLabel}: run every sign-in check now`}
            >
              {busy ? "Verifying…" : verifyLabel}
            </Button>
          )}
          {manage && onReconfigure && (
            <Button size="sm" icon="settings" disabled={busy} onClick={onReconfigure}>
              Reconfigure integration
            </Button>
          )}
          {errorsToggle}
        </div>
      )}

      {showErrors && problems.length > 0 && (
        <ul id={errorsId} className={styles.readiness} aria-label="Integration errors">
          {problems.map((problem) => (
            <li key={problem.key} className={styles.readinessItem}>
              <span className={styles.readinessIcon} data-state={problem.status === "failed" ? "action" : "warning"} aria-hidden="true">
                <Icon name={problem.status === "failed" ? "xCircle" : "alert"} size={16} />
              </span>
              <span className={styles.readinessText}>
                <span className={styles.readinessLabel}>{problem.label}</span>
                {problem.detail && <span className={styles.readinessDetail}>{problem.detail}</span>}
                {problem.fix && <span className={styles.readinessDetail}>To resolve: {problem.fix}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}

      <dl className={styles.facts}>
        <div>
          <dt>Product URL</dt>
          <dd className={styles.url}>{productUrl || "Not set: add the Application URL"}</dd>
        </div>
        <div>
          <dt>Product code</dt>
          <dd>
            <KeyText>{setup.product_code}</KeyText>
          </dd>
        </div>
        <div>
          <dt>Client ID</dt>
          <dd>
            {setup.client_id ? (
              <>
                <KeyText>{setup.client_id}</KeyText> <CopyButton value={setup.client_id} label="Copy client id" />
              </>
            ) : (
              "Prepared once there is a product URL"
            )}
          </dd>
        </div>
        <div>
          <dt>Callback URL</dt>
          <dd className={styles.url}>
            {callbacks.length === 0
              ? "Registered from the product's document"
              : callbacks.map((c) => (
                  <span key={c.url}>
                    {c.url}
                    {c.placeholder && <span className={styles.muted}> (until the product&apos;s document names its own)</span>}
                    <br />
                  </span>
                ))}
          </dd>
        </div>
        <div>
          <dt>Authentication server</dt>
          <dd className={styles.url}>
            {setup.auth_server ? (
              <>
                {setup.auth_server} <CopyButton value={setup.auth_server} label="Copy authentication server" />
              </>
            ) : (
              "—"
            )}
          </dd>
        </div>
        <div>
          <dt>Connector status</dt>
          <dd>
            {setup.connector_status ? CONNECTOR[setup.connector_status] : setup.connector?.name ? "Detected" : "Not detected"}
            {setup.connector?.name && <span className={styles.muted}> ({`${setup.connector.name} ${setup.connector.version}`.trim()})</span>}
          </dd>
        </div>
        <div>
          <dt>Integration status</dt>
          <dd>{label}</dd>
        </div>
        <div>
          <dt>Last verified</dt>
          <dd>{lastVerified ? formatDateTime(lastVerified) : "Not yet"}</dd>
        </div>
        <div>
          <dt>Compatibility document</dt>
          <dd className={styles.url}>{setup.document_url || "—"}</dd>
        </div>
        {!connection.connected && setup.next_check_at && (
          <div>
            <dt>Next automatic check</dt>
            <dd>{formatDateTime(setup.next_check_at)}</dd>
          </div>
        )}
      </dl>

      {setup.checks.length > 0 ? (
        <>
          <p className={styles.sectionLabel}>Verification results</p>
          <ul className={styles.readiness} aria-label="Sign-in setup checks">
            {setup.checks.map((check) => {
              const mark = CHECK[check.status] ?? CHECK.pending;
              return (
                <li key={check.key} className={styles.readinessItem}>
                  <span
                    className={styles.readinessIcon}
                    data-state={check.status === "passed" ? "ok" : check.status === "failed" ? "action" : "warning"}
                    aria-hidden="true"
                  >
                    <Icon name={mark.icon} size={16} />
                  </span>
                  <span className={styles.readinessText}>
                    <span className={styles.readinessLabel}>{check.label}</span>
                    {check.detail && <span className={styles.readinessDetail}>{check.detail}</span>}
                  </span>
                  <Badge tone={mark.tone}>{mark.label}</Badge>
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        !setup.automatic && (
          <p className={styles.muted}>
            This product&apos;s sign-in was set up by hand. Run verification to start automatic checks: a product that is
            already live is never switched off by them.
          </p>
        )
      )}
    </>
  );
}
