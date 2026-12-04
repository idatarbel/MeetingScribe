import { describe, expect, it } from 'vitest';
import { buildGoogleAuthUrl, parseGoogleTokenResponse } from './google';
import { findSecrets } from '../../../scripts/secretGuard';

const base = {
  clientId: 'client-1.apps.googleusercontent.com',
  redirectUri: 'https://abc.chromiumapp.org/',
  scopes: 'openid email',
  state: 'state-1',
};

describe('the Google sign-in URL', () => {
  it('asks for a token directly, so no client secret is ever needed', () => {
    const url = new URL(buildGoogleAuthUrl({ ...base, interactive: true }));
    expect(url.searchParams.get('response_type')).toBe('token');
    expect(url.searchParams.get('client_id')).toBe(base.clientId);
    expect(url.searchParams.get('state')).toBe('state-1');
    expect(url.toString()).not.toMatch(/client_secret/);
  });

  it('lets the user pick an account when connecting', () => {
    const url = new URL(buildGoogleAuthUrl({ ...base, interactive: true }));
    expect(url.searchParams.get('prompt')).toBe('select_account');
  });

  it('shows nothing and names the account when refreshing', () => {
    const url = new URL(buildGoogleAuthUrl({ ...base, interactive: false, loginHint: 'a@b.com' }));
    expect(url.searchParams.get('prompt')).toBe('none');
    expect(url.searchParams.get('login_hint')).toBe('a@b.com');
  });
});

describe('reading the token from the redirect', () => {
  const redirect = (fragment: string) => `https://abc.chromiumapp.org/#${fragment}`;

  it('returns the token, its lifetime, and its scopes', () => {
    const result = parseGoogleTokenResponse(
      redirect('access_token=tok&expires_in=3599&scope=openid%20email&state=state-1&token_type=Bearer'),
      'state-1',
    );
    expect(result).toEqual({ accessToken: 'tok', expiresIn: 3599, scopes: ['openid', 'email'] });
  });

  it('refuses a response whose state does not match this sign-in', () => {
    expect(() => parseGoogleTokenResponse(redirect('access_token=tok&state=other'), 'state-1')).toThrow(
      /state mismatch/,
    );
  });

  it('reports the error Google sent, such as a refresh that needs the user', () => {
    expect(() =>
      parseGoogleTokenResponse(redirect('error=interaction_required&state=state-1'), 'state-1'),
    ).toThrow(/interaction_required/);
    expect(() =>
      parseGoogleTokenResponse('https://abc.chromiumapp.org/?error=access_denied', 'state-1'),
    ).toThrow(/access_denied/);
  });

  it('fails when Google sent no token', () => {
    expect(() => parseGoogleTokenResponse(redirect('state=state-1'), 'state-1')).toThrow(/no access token/);
  });
});

describe('the build check for secrets', () => {
  it('finds a Google client secret in an output file', () => {
    const hits = findSecrets({ 'assets/a.js': 'x="GOCSPX-abcdefghijklmnop"' }, {});
    expect(hits).toEqual([{ file: 'assets/a.js', what: 'a Google OAuth client secret (GOCSPX-...)' }]);
  });

  it('finds the value of any SECRET variable from .env, and never repeats the value', () => {
    const hits = findSecrets(
      { 'assets/a.js': 'const k="dropbox-secret-value"' },
      { VITE_DROPBOX_APP_SECRET: 'dropbox-secret-value', VITE_GOOGLE_CLIENT_ID: 'client-1' },
    );
    expect(hits).toEqual([{ file: 'assets/a.js', what: 'the value of VITE_DROPBOX_APP_SECRET' }]);
    expect(JSON.stringify(hits)).not.toContain('dropbox-secret-value');
  });

  it('passes output that holds only the client ID', () => {
    expect(findSecrets({ 'assets/a.js': 'id="client-1.apps.googleusercontent.com"' }, {})).toEqual([]);
  });
});
