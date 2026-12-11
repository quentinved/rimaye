// The owner's rules for this project, checked by `npm run typecheck`:
// - no `any`. tsc's strict mode already refuses the implicit ones; this refuses the written ones
//   (`: any`, `as any`, `any[]`, `<any>`, `<T = any>`), comments aside;
// - no JavaScript: the app, its tests and its scripts are TypeScript;
// - no `fetch(` outside web/src/sites: each outside site, and our own API, is called from its own file there. The
//   service worker (web/src/sw.ts) is the exception: it passes the page's own requests on.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ANY = /\b(as|extends)\s+any\b|[:<|&,(=]\s*any\s*(\[\]|[>|&,;)={]|$)/;
const JAVASCRIPT = /\.(js|mjs|cjs|jsx)$/;

/** What breaks the rules in one TypeScript file, `file` being its path from the project's root. */
export function problems(file: string, text: string): string[] {
  const noFetch = file.startsWith('web/src/') && !file.startsWith('web/src/sites/') && file !== 'web/src/sw.ts';
  return text.split('\n').flatMap((line, i) => {
    // A `//` after a colon is a URL in a string, not a comment.
    const code = line.replace(/(^|[^:])\/\/.*$/, '$1').replace(/^\s*\*.*$/, '');
    return [
      ANY.test(code) && `${file}:${i + 1}: \`any\` is not allowed: ${line.trim()}`,
      noFetch &&
        /\bfetch\(/.test(code) &&
        `${file}:${i + 1}: fetch belongs in the site's file under web/src/sites: ${line.trim()}`,
    ].filter((p): p is string => !!p);
  });
}

// Run by `npm run typecheck`; test/no-any.test.ts imports `problems` alone.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const found: string[] = [];
  for (const [dir, recursive] of [
    ['web/src', true],
    ['test', true],
    ['e2e', true],
    ['.', false],
  ] as const) {
    for (const name of readdirSync(dir, { recursive, encoding: 'utf8' })) {
      const file = dir === '.' ? name : `${dir}/${name}`;
      if (JAVASCRIPT.test(name))
        found.push(`${file}: JavaScript; this project is TypeScript, rename it to .ts and type it`);
      if (name.endsWith('.ts')) found.push(...problems(file, readFileSync(file, 'utf8')));
    }
  }
  if (found.length) {
    console.error(found.join('\n'));
    process.exit(1);
  }
}
