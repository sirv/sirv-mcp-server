/**
 * The connect screen shown during the OAuth authorization step. Because Sirv
 * has no user-facing login endpoint yet, this page asks for the API client
 * credentials the user creates in the Sirv app (Settings > API access). They
 * are verified against Sirv immediately, sealed, and never shown again.
 */

export interface ConsentPageOptions {
  /** Opaque id of the parked authorization request. */
  pendingId: string;
  /** Display name of the MCP client asking for access (e.g. "ChatGPT"). */
  clientName: string;
  /** Path the form posts to. */
  action: string;
  /** Error to surface above the form after a failed attempt. */
  error?: string;
  /** Values to repopulate after a failed attempt (never the secret). */
  clientId?: string;
  accountAlias?: string;
}

export function renderConsentPage(options: ConsentPageOptions): string {
  const { pendingId, clientName, action, error, clientId = "", accountAlias = "" } = options;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Connect Sirv</title>
<style>
  :root { color-scheme: light dark; --bg:#f6f7f9; --card:#fff; --fg:#14161a; --muted:#5b6472;
          --line:#e2e6ec; --accent:#0a7cff; --accent-fg:#fff; --err-bg:#fdeaea; --err-fg:#9b1c1c; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#0e1116; --card:#161a21; --fg:#e7eaee; --muted:#9aa4b2;
            --line:#262c36; --err-bg:#3a1c1c; --err-fg:#f5b5b5; }
  }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
         padding:24px; background:var(--bg); color:var(--fg);
         font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; }
  .card { width:100%; max-width:420px; background:var(--card); border:1px solid var(--line);
          border-radius:14px; padding:28px; }
  h1 { margin:0 0 6px; font-size:19px; }
  p.sub { margin:0 0 22px; color:var(--muted); font-size:14px; }
  label { display:block; margin:0 0 6px; font-size:13px; font-weight:600; }
  input { width:100%; padding:10px 12px; margin:0 0 16px; font-size:14px; color:var(--fg);
          background:transparent; border:1px solid var(--line); border-radius:8px; }
  input:focus { outline:2px solid var(--accent); outline-offset:-1px; border-color:transparent; }
  .hint { margin:-12px 0 16px; font-size:12px; color:var(--muted); }
  button { width:100%; padding:11px; font-size:15px; font-weight:600; color:var(--accent-fg);
           background:var(--accent); border:0; border-radius:8px; cursor:pointer; }
  button:hover { filter:brightness(1.05); }
  .error { padding:10px 12px; margin:0 0 18px; border-radius:8px; font-size:13px;
           background:var(--err-bg); color:var(--err-fg); }
  .foot { margin:18px 0 0; font-size:12px; color:var(--muted); text-align:center; }
  a { color:var(--accent); }
</style>
</head>
<body>
  <main class="card">
    <h1>Connect your Sirv account</h1>
    <p class="sub"><strong>${escapeHtml(clientName)}</strong> is requesting access to your Sirv media library.</p>
    ${error ? `<div class="error">${escapeHtml(error)}</div>` : ""}
    <form method="post" action="${escapeHtml(action)}">
      <input type="hidden" name="pending_id" value="${escapeHtml(pendingId)}">

      <label for="client_id">Client ID</label>
      <input id="client_id" name="client_id" value="${escapeHtml(clientId)}"
             autocomplete="off" spellcheck="false" required>

      <label for="client_secret">Client secret</label>
      <input id="client_secret" name="client_secret" type="password"
             autocomplete="off" spellcheck="false" required>
      <p class="hint">Create an API client in the Sirv app under
        <a href="https://app.sirv.com/settings/api" target="_blank" rel="noopener noreferrer">Settings &rarr; API access</a>
        (in the classic app:
        <a href="https://my.sirv.com/#/account/settings/api" target="_blank" rel="noopener noreferrer">Settings &rarr; API</a>).</p>

      <label for="account_alias">Account alias <span style="font-weight:400">(optional)</span></label>
      <input id="account_alias" name="account_alias" value="${escapeHtml(accountAlias)}"
             autocomplete="off" spellcheck="false" placeholder="Auto-detected">

      <label for="jwt_secret">JWT secret <span style="font-weight:400">(optional)</span></label>
      <input id="jwt_secret" name="jwt_secret" type="password"
             autocomplete="off" spellcheck="false" placeholder="Only for JWT-protected folders">
      <p class="hint">Needed only to create signed links for a folder with JWT protection
        (a paid-plan feature, set per folder). Entering it here keeps it out of your chats.</p>

      <button type="submit">Connect</button>
    </form>
    <p class="foot">Your credentials are encrypted at rest and used only to call the Sirv API on your behalf.</p>
  </main>
</body>
</html>`;
}

/** Minimal error page for cases where we cannot safely redirect back to the client. */
export function renderErrorPage(title: string, detail: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; }
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
         padding:24px; font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; }
  main { max-width:420px; text-align:center; }
  h1 { font-size:18px; margin:0 0 8px; }
  p { margin:0; opacity:.7; font-size:14px; }
</style></head>
<body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p></main></body></html>`;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
