/**
 * A build check that stops a secret from being shipped inside the extension.
 *
 * Every file in a Chrome extension package is public in the Chrome Web Store. Google scans
 * published packages and reports any OAuth client secret it finds as exposed. The build fails
 * when an output file contains a Google client secret (`GOCSPX-...`) or the value of any
 * environment variable whose name contains SECRET.
 */
import type { Plugin } from 'vite';

export interface SecretHit {
  file: string;
  what: string;
}

const GOOGLE_SECRET = /GOCSPX-[A-Za-z0-9_-]{10,}/;

/** The values of every environment variable whose name contains SECRET, ignoring short ones. */
export function secretValues(env: Record<string, string | undefined>): Array<[string, string]> {
  return Object.entries(env)
    .filter(([name, value]) => /SECRET/i.test(name) && typeof value === 'string' && value.length >= 8)
    .map(([name, value]) => [name, value as string]);
}

/** Every output file that contains a secret. The secret itself is never part of the result. */
export function findSecrets(
  files: Record<string, string>,
  env: Record<string, string | undefined>,
): SecretHit[] {
  const hits: SecretHit[] = [];
  const named = secretValues(env);
  for (const [file, text] of Object.entries(files)) {
    if (GOOGLE_SECRET.test(text)) hits.push({ file, what: 'a Google OAuth client secret (GOCSPX-...)' });
    for (const [name, value] of named) {
      if (text.includes(value)) hits.push({ file, what: `the value of ${name}` });
    }
  }
  return hits;
}

/** Vite plugin: fails the build when any emitted file contains a secret. */
export function secretGuard(env: Record<string, string | undefined>): Plugin {
  return {
    name: 'meetingscribe-secret-guard',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const files: Record<string, string> = {};
      for (const [name, item] of Object.entries(bundle)) {
        if (item.type === 'chunk') files[name] = item.code;
        else if (typeof item.source === 'string') files[name] = item.source;
        else files[name] = Buffer.from(item.source).toString('latin1');
      }
      const hits = findSecrets(files, env);
      if (hits.length > 0) {
        const lines = hits.map((h) => `  ${h.file}: ${h.what}`).join('\n');
        this.error(
          `The build output contains a secret, and the Chrome Web Store would publish it:\n${lines}\n` +
            'Remove the import.meta.env reference that brings it into the code.',
        );
      }
    },
  };
}
