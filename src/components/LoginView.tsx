import { useEffect, useRef, useState } from "react";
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

export const PKCE_STORAGE_KEY = "suyori_pkce_pending";

// Module-level guard prevents React <StrictMode> double-invocation from
// redeeming a single-use OIDC authorization code twice.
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

export function LoginView({
  client,
  serverBaseUrl,
  onServerBaseUrlChange,
  onAuthenticated,
}: LoginViewProps) {
  const [providers, setProviders] = useState<AuthProviderInfo[]>([]);
  const [selectedPluginId, setSelectedPluginId] = useState("");
  const [loadingProviders, setLoadingProviders] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Device flow state (RFC 8628)
  const [deviceFlow, setDeviceFlow] = useState<BeginDeviceLoginResponse | null>(
    null,
  );
  const [pollingDevice, setPollingDevice] = useState(false);
  const pollTimerRef = useRef<number | null>(null);

  // Load configured identity plugins via AuthService.ListAuthProviders
  useEffect(() => {
    const controller = new AbortController();
    setLoadingProviders(true);
    setError(null);

    client.auth
      .listAuthProviders(controller.signal)
      .then((res) => {
        const list = res.providers ?? [];
        setProviders(list);
        if (list.length > 0 && list[0]) {
          setSelectedPluginId((prev) => prev || list[0]!.pluginId);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(
            err instanceof ConnectRpcError
              ? `${err.code}: ${err.message}`
              : "Unable to reach Suyori Public API for identity providers.",
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingProviders(false);
        }
      });

    return () => controller.abort();
  }, [client]);

  // Complete OIDC PKCE callback once when `?code=&state=` matches stored PKCE state
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    const state = params.get("state");
    const rawPending = sessionStorage.getItem(PKCE_STORAGE_KEY);
    if (!code || !state || !rawPending) {
      return;
    }

    const callbackKey = `${code}:${state}`;
    if (consumedOidcCallbacks.has(callbackKey)) {
      return;
    }

    let pending: StoredPkceState;
    try {
      pending = JSON.parse(rawPending) as StoredPkceState;
    } catch {
      sessionStorage.removeItem(PKCE_STORAGE_KEY);
      return;
    }

    if (pending.state !== state) {
      setError("OIDC state mismatch. Please restart sign-in.");
      sessionStorage.removeItem(PKCE_STORAGE_KEY);
      return;
    }

    // Consume synchronously BEFORE invoking FinishLogin so <StrictMode> never sends twice.
    consumedOidcCallbacks.add(callbackKey);
    sessionStorage.removeItem(PKCE_STORAGE_KEY);

    setBusy(true);
    setError(null);
    setStatusMessage("Completing OIDC PKCE sign-in...");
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
          setError("Identity provider returned an incomplete session.");
        }
      })
      .catch((err) => {
        const isClientError =
          err instanceof ConnectRpcError &&
          err.httpStatus >= 400 &&
          err.httpStatus < 500;
        if (!isClientError) {
          // Restore PKCE state only for transient/network failures so retry is possible.
          consumedOidcCallbacks.delete(callbackKey);
          sessionStorage.setItem(PKCE_STORAGE_KEY, rawPending);
        }
        setError(
          err instanceof Error ? err.message : "Failed to complete OIDC login.",
        );
      })
      .finally(() => {
        setBusy(false);
        setStatusMessage(null);
      });
  }, [client, onAuthenticated]);

  // Cleanup device polling interval on unmount
  useEffect(() => {
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
      }
    };
  }, []);

  const selectedProvider = providers.find(
    (p) => p.pluginId === selectedPluginId,
  );

  async function handlePkceLogin() {
    if (!selectedPluginId) return;
    setBusy(true);
    setError(null);
    setStatusMessage("Generating PKCE S256 challenge...");
    try {
      const pkce = await generatePkcePair();
      const redirectUri = `${window.location.origin}${window.location.pathname}`;
      const res = await client.auth.beginLogin({
        pluginId: selectedPluginId,
        redirectUri,
        codeChallenge: pkce.codeChallenge,
        codeChallengeMethod: pkce.method,
      });

      const pending: StoredPkceState = {
        pluginId: selectedPluginId,
        state: res.state,
        codeVerifier: pkce.codeVerifier,
        redirectUri,
      };
      sessionStorage.setItem(PKCE_STORAGE_KEY, JSON.stringify(pending));
      setStatusMessage("Redirecting to identity provider...");
      window.location.assign(res.authorizationUrl);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to start OIDC PKCE flow.",
      );
      setStatusMessage(null);
      setBusy(false);
    }
  }

  async function handleStartDeviceFlow() {
    if (!selectedPluginId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await client.auth.beginDeviceLogin({
        pluginId: selectedPluginId,
      });
      setDeviceFlow(res);
      setPollingDevice(true);

      const intervalMs = Math.max(2, res.pollIntervalSeconds ?? 5) * 1000;
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
      }

      pollTimerRef.current = window.setInterval(async () => {
        try {
          const polled = await client.auth.pollDeviceLogin({
            pluginId: selectedPluginId,
            deviceCode: res.deviceCode,
          });
          if (!polled.pending && polled.user) {
            if (pollTimerRef.current !== null) {
              window.clearInterval(pollTimerRef.current);
              pollTimerRef.current = null;
            }
            setPollingDevice(false);
            setDeviceFlow(null);
            onAuthenticated(polled.user, polled.tokens);
          }
        } catch (pollErr) {
          if (pollTimerRef.current !== null) {
            window.clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
          }
          setPollingDevice(false);
          setError(
            pollErr instanceof Error
              ? pollErr.message
              : "Device authorization polling failed.",
          );
        }
      }, intervalMs);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to start device login.",
      );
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
  }

  return (
    <section className="auth-shell" aria-label="Sign in">
      <div className="panel auth-card">
        <div className="auth-header">
          <span className="brand-mark">Suyori</span>
          <h1>Sign in to your library</h1>
          <p className="muted">
            Authenticate through your configured OIDC identity provider using
            PKCE (S256) or Device Code flow.
          </p>
        </div>

        <label className="field">
          <span>Server Public API URL</span>
          <input
            type="url"
            data-testid="server-url-input"
            value={serverBaseUrl}
            onChange={(e) => onServerBaseUrlChange(e.target.value)}
            placeholder="http://localhost:8080 (empty = same origin)"
          />
        </label>

        {loadingProviders ? (
          <p className="muted">Discovering identity providers...</p>
        ) : providers.length === 0 ? (
          <div className="banner banner-warn">
            No identity providers returned by{" "}
            <code>AuthService.ListAuthProviders</code>. Verify your Suyori
            Public API URL and configured identity plugin.
          </div>
        ) : (
          <div className="auth-providers">
            <label className="field">
              <span>Identity Provider</span>
              <select
                data-testid="auth-provider-select"
                value={selectedPluginId}
                onChange={(e) => setSelectedPluginId(e.target.value)}
                disabled={busy || pollingDevice}
              >
                {providers.map((provider) => (
                  <option key={provider.pluginId} value={provider.pluginId}>
                    {provider.displayName || provider.pluginId}
                  </option>
                ))}
              </select>
            </label>

            <div className="button-row">
              {selectedProvider?.supportsOidcPkce !== false && (
                <button
                  type="button"
                  data-testid="login-oidc-button"
                  className="btn btn-primary"
                  onClick={handlePkceLogin}
                  disabled={busy || pollingDevice}
                >
                  Continue with OIDC (PKCE S256)
                </button>
              )}
              {selectedProvider?.supportsDeviceFlow !== false && (
                <button
                  type="button"
                  data-testid="login-device-button"
                  className="btn btn-secondary"
                  onClick={handleStartDeviceFlow}
                  disabled={busy || pollingDevice}
                >
                  Use Device Code
                </button>
              )}
            </div>
          </div>
        )}

        {deviceFlow && (
          <div className="device-box" role="status">
            <p className="muted">
              Open the verification link on another device and enter this code:
            </p>
            <div className="device-code">{deviceFlow.userCode}</div>
            <p className="device-uri">
              <a
                href={
                  deviceFlow.verificationUriComplete ||
                  deviceFlow.verificationUri
                }
                target="_blank"
                rel="noreferrer"
              >
                {deviceFlow.verificationUri}
              </a>
            </p>
            <div className="button-row">
              <span className="pill pill-info">
                {pollingDevice ? "Waiting for approval..." : "Paused"}
              </span>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={handleCancelDeviceFlow}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {statusMessage && (
          <div className="banner banner-info">{statusMessage}</div>
        )}
        {error && (
          <div className="banner banner-error" role="alert">
            {error}
          </div>
        )}
      </div>
    </section>
  );
}
