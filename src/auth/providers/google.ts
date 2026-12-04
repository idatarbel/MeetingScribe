/**
 * Google OAuth 2.0 for a Chrome extension, with no client secret.
 *
 * A Chrome extension package is public: anyone can download it from the Chrome Web Store and read
 * every file in it. A client secret placed in the package is therefore published. Google's
 * token endpoint requires the secret for a "Web application" client, so this module does not call
 * the token endpoint at all. It uses Google's token flow for browser clients (`response_type=token`)
 * through `chrome.identity.launchWebAuthFlow`, which returns an access token directly in the
 * redirect URL.
 *
 * The token flow returns no refresh token. An expired access token is replaced by running the same
 * flow without a window (`interactive: false`, `prompt=none`). Google answers at once when the
 * account is signed in to this Chrome profile and has already granted the scopes. When it is not,
 * the refresh fails and the account is marked for the user to reconnect.
 *
 * Endpoints:
 *   Auth:   https://accounts.google.com/o/oauth2/v2/auth
 *   User:   https://www.googleapis.com/oauth2/v3/userinfo
 *   Revoke: https://oauth2.googleapis.com/revoke
 */

import type { ConnectedAccount } from '@/types';
import { generateCodeVerifier } from '../pkce';
import { upsertAccount, updateTokens } from '../storage';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

/** How long a silent refresh may take before it counts as failed. */
const SILENT_TIMEOUT_MS = 15_000;

function getClientId(): string {
  const id = import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined;
  if (!id) throw new Error('VITE_GOOGLE_CLIENT_ID is not set in .env');
  return id;
}

function getScopes(): string {
  return (
    (import.meta.env.VITE_GOOGLE_OAUTH_SCOPES as string | undefined) ??
    'openid email profile https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.readonly'
  );
}

// ---------------------------------------------------------------------------
// URL building and parsing (pure, unit-tested)
// ---------------------------------------------------------------------------

export interface GoogleAuthUrlOptions {
  clientId: string;
  redirectUri: string;
  scopes: string;
  state: string;
  /** true: a window the user signs in through. false: no window, for a refresh. */
  interactive: boolean;
  /** The account to sign in as. Required for a silent refresh. */
  loginHint?: string;
}

/** The Google authorization URL for the token flow. It never carries a client secret. */
export function buildGoogleAuthUrl(options: GoogleAuthUrlOptions): string {
  const params = new URLSearchParams({
    client_id: options.clientId,
    redirect_uri: options.redirectUri,
    response_type: 'token',
    scope: options.scopes,
    state: options.state,
    include_granted_scopes: 'true',
    // A new connection lets the user pick which Google account to add. A refresh shows nothing.
    prompt: options.interactive ? 'select_account' : 'none',
  });
  if (options.loginHint) params.set('login_hint', options.loginHint);
  return `${AUTH_URL}?${params.toString()}`;
}

export interface GoogleTokenResult {
  accessToken: string;
  expiresIn: number;
  scopes: string[];
}

/**
 * Read the access token from the redirect URL Google sent back.
 *
 * The token flow puts the result in the URL fragment (after `#`). An error can arrive in the
 * fragment or in the query string. A `state` different from the one sent means the response did
 * not come from this sign-in, and it is refused.
 */
export function parseGoogleTokenResponse(responseUrl: string, expectedState: string): GoogleTokenResult {
  const url = new URL(responseUrl);
  const fragment = new URLSearchParams(url.hash.replace(/^#/, ''));
  const error = fragment.get('error') ?? url.searchParams.get('error');
  if (error) throw new Error(`Google auth error: ${error}`);

  if (fragment.get('state') !== expectedState) {
    throw new Error('Google auth error: the response did not match this sign-in (state mismatch)');
  }

  const accessToken = fragment.get('access_token');
  if (!accessToken) throw new Error('Google auth error: no access token returned');

  const expiresIn = Number(fragment.get('expires_in') ?? '3600');
  const scope = fragment.get('scope') ?? '';
  return {
    accessToken,
    expiresIn: Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600,
    scopes: scope.split(' ').filter(Boolean),
  };
}

async function runTokenFlow(interactive: boolean, loginHint?: string): Promise<GoogleTokenResult> {
  const state = generateCodeVerifier(32);
  const url = buildGoogleAuthUrl({
    clientId: getClientId(),
    redirectUri: chrome.identity.getRedirectURL(),
    scopes: getScopes(),
    state,
    interactive,
    loginHint,
  });

  const responseUrl = await chrome.identity.launchWebAuthFlow(
    interactive
      ? { url, interactive: true }
      : {
          url,
          interactive: false,
          // Google can finish a silent sign-in with a script redirect after the page loads.
          abortOnLoadForNonInteractive: false,
          timeoutMsForNonInteractive: SILENT_TIMEOUT_MS,
        },
  );
  if (!responseUrl) throw new Error('Google sign-in was cancelled or failed.');
  return parseGoogleTokenResponse(responseUrl, state);
}

// ---------------------------------------------------------------------------
// Connect
// ---------------------------------------------------------------------------

/** Launch the interactive Google sign-in flow. Returns the new ConnectedAccount. */
export async function connectGoogleAccount(): Promise<ConnectedAccount> {
  const token = await runTokenFlow(true);
  const profile = await fetchGoogleProfile(token.accessToken);

  const account: ConnectedAccount = {
    id: `google:${profile.email}`,
    provider: 'google',
    email: profile.email,
    displayName: profile.name,
    accessToken: token.accessToken,
    // The token flow issues no refresh token. refreshGoogleToken signs in again without a window.
    refreshToken: '',
    expiresAt: Date.now() + token.expiresIn * 1000,
    scopes: token.scopes,
    addedAt: Date.now(),
  };

  await upsertAccount(account);
  return account;
}

// ---------------------------------------------------------------------------
// Token Refresh
// ---------------------------------------------------------------------------

/** Replace an expired Google access token by signing in again without a window. */
export async function refreshGoogleToken(account: ConnectedAccount): Promise<void> {
  let token: GoogleTokenResult;
  try {
    token = await runTokenFlow(false, account.email);
  } catch (err) {
    throw new Error(
      `Google token refresh failed for ${account.email}: ${(err as Error).message}. ` +
        'Reconnect the account in MeetingScribe options.',
    );
  }

  await updateTokens(account.id, {
    accessToken: token.accessToken,
    expiresAt: Date.now() + token.expiresIn * 1000,
  });
}

// ---------------------------------------------------------------------------
// Disconnect (revoke)
// ---------------------------------------------------------------------------

/** Revoke the Google token. The caller removes the account from storage. */
export async function disconnectGoogleAccount(account: ConnectedAccount): Promise<void> {
  // Best-effort revoke — don't throw if it fails (token may already be invalid).
  const token = account.refreshToken || account.accessToken;
  try {
    await fetch(REVOKE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
    });
  } catch {
    console.warn(`[MeetingScribe] Google token revocation failed for ${account.email}`);
  }
}

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------

interface GoogleProfile {
  email: string;
  name: string;
  picture?: string;
}

async function fetchGoogleProfile(accessToken: string): Promise<GoogleProfile> {
  const response = await fetch(USERINFO_URL, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch Google profile (${response.status})`);
  }

  const data = (await response.json()) as {
    email?: string;
    name?: string;
    picture?: string;
  };

  return {
    email: data.email ?? 'unknown@google.com',
    name: data.name ?? data.email ?? 'Google User',
    picture: data.picture,
  };
}
