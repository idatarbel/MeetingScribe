/**
 * MeetingScribe — Auth Manager
 *
 * Unified API for connecting, disconnecting, refreshing, and retrieving
 * accounts across all three OAuth providers.
 */

import type { ConnectedAccount, OAuthProvider } from '@/types';
import {
  loadAccounts,
  loadProviderAccounts,
  findAccount,
  removeAccount,
  isTokenExpired,
  clearNeedsReAuth as clearNeedsReAuthStorage,
} from './storage';
import {
  connectGoogleAccount,
  refreshGoogleToken,
  disconnectGoogleAccount,
} from './providers/google';
import {
  connectMicrosoftAccount,
  refreshMicrosoftToken,
  disconnectMicrosoftAccount,
} from './providers/microsoft';
import {
  connectDropboxAccount,
  refreshDropboxToken,
  disconnectDropboxAccount,
} from './providers/dropbox';

// Re-export storage utilities for convenience
export { loadAccounts, loadProviderAccounts, findAccount, isTokenExpired };
export { clearNeedsReAuth } from './storage';

// ---------------------------------------------------------------------------
// Connect
// ---------------------------------------------------------------------------

/** Launch the interactive sign-in flow for a provider. */
export async function connectAccount(provider: OAuthProvider): Promise<ConnectedAccount> {
  let account: ConnectedAccount;
  switch (provider) {
    case 'google':
      account = await connectGoogleAccount();
      break;
    case 'microsoft':
      account = await connectMicrosoftAccount();
      break;
    case 'dropbox':
      account = await connectDropboxAccount();
      break;
  }

  // Clear needsReAuth flag if this account was marked for re-auth
  await clearNeedsReAuthStorage(account.id);

  // Clear the badge if no accounts still need re-auth
  await clearBadgeIfAllGood();

  return account;
}

/** Clear the extension badge if no accounts need re-auth. */
async function clearBadgeIfAllGood(): Promise<void> {
  const store = await loadAccounts();
  const anyNeedReAuth = Object.values(store).flat().some((a) => a.needsReAuth);
  if (!anyNeedReAuth) {
    try {
      await chrome.action.setBadgeText({ text: '' });
      await chrome.action.setTitle({ title: 'MeetingScribe' });
    } catch {
      // Badge API may not be available in all contexts
    }
  }
}

// ---------------------------------------------------------------------------
// Disconnect
// ---------------------------------------------------------------------------

/** Revoke tokens (best-effort) and remove the account from storage. */
export async function disconnectAccount(accountId: string): Promise<void> {
  const account = await findAccount(accountId);
  if (!account) return;

  switch (account.provider) {
    case 'google':
      await disconnectGoogleAccount(account);
      break;
    case 'microsoft':
      await disconnectMicrosoftAccount(account);
      break;
    case 'dropbox':
      await disconnectDropboxAccount(account);
      break;
  }

  await removeAccount(accountId);
}

// ---------------------------------------------------------------------------
// Token Refresh
// ---------------------------------------------------------------------------

/** Refresh the access token for an account if it's expired. Returns the account. */
export async function ensureFreshToken(accountId: string): Promise<ConnectedAccount> {
  const account = await findAccount(accountId);
  if (!account) {
    throw new Error(`Account ${accountId} not found. Has it been disconnected?`);
  }

  // Skip refresh attempt if the account is already flagged for manual re-auth.
  // This prevents repeated failed refresh attempts on every polling cycle.
  if (account.needsReAuth) {
    throw new Error(
      `Account ${account.email} needs manual re-authentication. Open MeetingScribe options to re-connect.`,
    );
  }

  if (!isTokenExpired(account)) {
    return account;
  }

  switch (account.provider) {
    case 'google':
      await refreshGoogleToken(account);
      break;
    case 'microsoft':
      await refreshMicrosoftToken(account);
      break;
    case 'dropbox':
      await refreshDropboxToken(account);
      break;
  }

  // Re-read from storage after refresh to get the updated tokens.
  const refreshed = await findAccount(accountId);
  if (!refreshed) {
    throw new Error(`Account ${accountId} disappeared during token refresh.`);
  }
  return refreshed;
}

/**
 * Get a fresh access token for an account — the most common call site.
 * Handles refresh transparently. Returns just the token string.
 */
export async function getAccessToken(accountId: string): Promise<string> {
  const account = await ensureFreshToken(accountId);
  return account.accessToken;
}
