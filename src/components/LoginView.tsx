import { useCallback, useEffect, useRef, useState } from "react";
import {
  ConnectRpcError,
  generatePkcePair,
  type SuyoriConnectClient,
} from "../api/connectClient.ts";
import type {
  AuthProviderInfo,
  BeginDeviceLoginResponse,
  SessionTokens,
  UserAccount,
} from "../api/types.ts";
import { SuyoriLogo } from "../ui/Icons.tsx";

export const PKCE_STORAGE_KEY = "suyori_pkce_pending";

// Module-level guard prevents React <StrictMode> double-invocation from
// redeeming a single-use authorization code twice.
const consumedOidcCallbacks = new Set<string>();

interface StoredPkceState {
  pluginId: string;
  state: string;
  codeVerifier: string;
  redirectUri: string;
}

export interface LoginViewProps {
  client: SuyoriConnectClient;
  serverBaseUrl: string;
  onServerBaseUrlChange: (url: string) => void;
  onAuthenticated: (user: UserAccount, tokens?: SessionTokens) => void;
}

function providerLabel(provider: AuthProviderInfo): string {
  const raw = provider.displayName?.trim();
  if (!raw || raw.toLowerCase() === "oidc") return "Sign in";
  return `Sign in with ${raw}`;
}

export function LoginView({ client, onAuthenticated }: LoginViewProps) {
  const [providers, setProviders] = useState<AuthProviderInfo[]>([]);
  const [loadingProviders, setLoadingProviders] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [deviceOpen, setDeviceOpen] = useState(false);
  const [deviceFlow, setDeviceFlow] = useState<BeginDeviceLoginResponse | null>(
    null,
  );
  const [pollingDevice, setPollingDevice] = useState(false);
  const pollTimerRef = useRef<number | null>(null);

  const loadProviders = useCallback(
    async (signal?: AbortSignal) => {
      setLoadingProviders(true);
      setError(null);
      try {
        const res = await client.auth.listAuthProviders(signal);
        if (signal?.aborted) return;
        setProviders(res.providers ?? []);
      } catch {
        if (!signal?.aborted) {
          setError("Can't reach the server right now.");
        }
      } finally {
        if (!signal?.aborted) {
          setLoadingProviders(false);
        }
      }
    },
    [client],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadProviders(controller.signal);
    return () => controller.abort();
  }, [loadProviders]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    const state = params.get("state");
    const rawPending = sessionStorage.getItem(PKCE_STORAGE_KEY);
    if (!code || !state || !rawPending) return;

    const callbackKey = `${code}:${state}`;
    if (consumedOidcCallbacks.has(callbackKey)) return;

    let pending: StoredPkceState;
    try {
      pending = JSON.parse(rawPending) as StoredPkceState;
    } catch {
      sessionStorage.removeItem(PKCE_STORAGE_KEY);
      return;
    }

    if (pending.state !== state) {
      setError("Sign-in wasn't completed. Try again.");
      sessionStorage.removeItem(PKCE_STORAGE_KEY);
      return;
    }

    consumedOidcCallbacks.add(callbackKey);
    sessionStorage.removeItem(PKCE_STORAGE_KEY);

    setBusy(true);
    setError(null);
    setStatusMessage("Signing you in…");
    client.auth
      .finishLogin({
        pluginId: pending.pluginId,
        code,
        state,
        redirectUri: pending.redirectUri,
        codeVerifier: pending.codeVerifier,
      })
      .then((res) => {
        window.history.replaceState({}, document.title, window.location.pathname);
        if (res.user) {
          onAuthenticated(res.user, res.tokens);
        } else {
          setError("Sign-in wasn't completed. Try again.");
        }
      })
      .catch((err) => {
        const isClientError =
          err instanceof ConnectRpcError &&
          err.httpStatus >= 400 &&
          err.httpStatus < 500;
        if (!isClientError) {
          consumedOidcCallbacks.delete(callbackKey);
          sessionStorage.setItem(PKCE_STORAGE_KEY, rawPending);
        }
        setError("Sign-in wasn't completed. Try again.");
      })
      .finally(() => {
        setBusy(false);
        setStatusMessage(null);
      });
  }, [client, onAuthenticated]);

  useEffect(() => {
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
      }
    };
  }, []);

  async function handleSignIn(pluginId: string) {
    setBusy(true);
    setError(null);
    setStatusMessage("Opening sign-in…");
    try {
      const pkce = await generatePkcePair();
      const redirectUri = `${window.location.origin}${window.location.pathname}`;
      const res = await client.auth.beginLogin({
        pluginId,
        redirectUri,
        codeChallenge: pkce.codeChallenge,
        codeChallengeMethod: pkce.method,
      });

      const pending: StoredPkceState = {
        pluginId,
        state: res.state,
        codeVerifier: pkce.codeVerifier,
        redirectUri,
      };
      sessionStorage.setItem(PKCE_STORAGE_KEY, JSON.stringify(pending));
      window.location.assign(res.authorizationUrl);
    } catch {
      setError("Sign-in wasn't completed. Try again.");
      setStatusMessage(null);
      setBusy(false);
    }
  }

  async function handleStartDeviceFlow(pluginId: string) {
    setBusy(true);
    setError(null);
    setDeviceOpen(true);
    try {
      const res = await client.auth.beginDeviceLogin({ pluginId });
      setDeviceFlow(res);
      setPollingDevice(true);

      const intervalMs = Math.max(2, res.pollIntervalSeconds ?? 5) * 1000;
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
      }

      pollTimerRef.current = window.setInterval(async () => {
        try {
          const polled = await client.auth.pollDeviceLogin({
            pluginId,
            deviceCode: res.deviceCode,
          });
          if (!polled.pending && polled.user) {
            if (pollTimerRef.current !== null) {
              window.clearInterval(pollTimerRef.current);
              pollTimerRef.current = null;
            }
            setPollingDevice(false);
            setDeviceFlow(null);
            setDeviceOpen(false);
            onAuthenticated(polled.user, polled.tokens);
          }
        } catch {
          if (pollTimerRef.current !== null) {
            window.clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
          }
          setPollingDevice(false);
          setError("Sign-in wasn't completed. Try again.");
        }
      }, intervalMs);
    } catch {
      setError("Couldn't start device sign-in. Try again.");
      setDeviceOpen(false);
    } finally {
      setBusy(false);
    }
  }

  function handleCancelDeviceFlow() {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    setPollingDevice(false);
    setDeviceFlow(null);
    setDeviceOpen(false);
  }

  const deviceProvider = providers.find((p) => p.supportsDeviceFlow);

  return (
    <section className="auth-gate" aria-label="Sign in">
      <div className="auth-column">
        <div className="auth-brand">
          <SuyoriLogo size={36} />
          <h1 className="auth-brand-title">Suyori</h1>
        </div>

        {loadingProviders ? (
          <p className="muted" role="status">
            Connecting…
          </p>
        ) : error && providers.length === 0 ? (
          <div className="auth-actions" role="alert">
            <p className="muted">{error}</p>
            <button
              type="button"
              className="action-pill action-pill-secondary"
              onClick={() => void loadProviders()}
            >
              Retry
            </button>
          </div>
        ) : providers.length === 0 ? (
          <div className="auth-actions" role="status">
            <p className="muted">Sign-in isn't set up on this server yet.</p>
            <button
              type="button"
              className="action-pill action-pill-secondary"
              onClick={() => void loadProviders()}
            >
              Retry
            </button>
          </div>
        ) : (
          <div className="auth-actions">
            {providers.map((provider, index) => (
              <button
                key={provider.pluginId}
                type="button"
                data-testid={index === 0 ? "login-oidc-button" : undefined}
                className={`action-pill ${
                  index === 0 ? "action-pill-primary" : "action-pill-secondary"
                }`}
                disabled={busy || pollingDevice}
                onClick={() => void handleSignIn(provider.pluginId)}
              >
                {providerLabel(provider)}
              </button>
            ))}

            {deviceProvider && !deviceOpen && (
              <button
                type="button"
                data-testid="login-device-button"
                className="auth-device-toggle"
                disabled={busy || pollingDevice}
                onClick={() =>
                  void handleStartDeviceFlow(deviceProvider.pluginId)
                }
              >
                Sign in on another device
              </button>
            )}
          </div>
        )}

        {deviceFlow && deviceOpen && (
          <div className="auth-device-card" role="status">
            <p className="muted">Enter this code on your other device</p>
            <div className="auth-device-code">{deviceFlow.userCode}</div>
            <a
              href={
                deviceFlow.verificationUriComplete || deviceFlow.verificationUri
              }
              target="_blank"
              rel="noreferrer"
            >
              {deviceFlow.verificationUri}
            </a>
            <button
              type="button"
              className="action-pill action-pill-ghost action-pill-sm"
              onClick={handleCancelDeviceFlow}
            >
              Cancel
            </button>
          </div>
        )}

        {statusMessage && (
          <p className="muted" role="status">
            {statusMessage}
          </p>
        )}
        {error && providers.length > 0 && (
          <p role="alert" style={{ color: "var(--suyori-status-error)" }}>
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
