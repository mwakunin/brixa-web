/**
 * What every page tells the browser to refuse, beside what the API's own
 * answers say (brixa-api, `hardenedHeaders`). Set in `next.config.ts` when the
 * app is built, so they hold wherever it runs.
 *
 * Next's own start-up scripts are inline, and telling them apart from one
 * slipped into a page takes a page made afresh for each visit, where these
 * are made once at the build. So inline scripts stay allowed, and the rest
 * closes in on them: a page loads code from this app alone, and can send what
 * it knows to the API alone.
 */
export function securityHeaders({ apiUrl, development }: { apiUrl: string; development: boolean }): { key: string; value: string }[] {
  const policy = [
    "default-src 'self'",
    // React rebuilds the server's errors with eval while developing, never in a build.
    `script-src 'self' 'unsafe-inline'${development ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    // A hospital's logo is read from the API and shown from memory.
    "img-src 'self' blob: data:",
    `connect-src 'self' ${new URL(apiUrl).origin}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    // Nobody shows a desk inside a page of their own, to have staff press what they cannot see.
    "frame-ancestors 'none'",
  ];
  return [
    { key: "Content-Security-Policy", value: policy.join("; ") },
    // For browsers that do not know frame-ancestors.
    { key: "X-Frame-Options", value: "DENY" },
    // Once seen over HTTPS, plain HTTP is never tried again. A browser ignores it on http://localhost.
    { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    // An address here can name a patient's record by its id, or carry an invitation's token.
    { key: "Referrer-Policy", value: "no-referrer" },
  ];
}
