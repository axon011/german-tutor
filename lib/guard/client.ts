/**
 * Browser side of the identity check. The LLM routes answer 401 with
 * code "no_identity" until the browser holds a guest cookie (or a session);
 * this wrapper then asks POST /api/guest for one and retries ONCE. The
 * cookie is http-only, so this code never sees or stores it.
 */

let issuing: Promise<boolean> | null = null;

function ensureGuest(): Promise<boolean> {
  // Chat and corrector fire together on the first message; share one issue.
  issuing ??= fetch("/api/guest", { method: "POST" })
    .then((r) => r.ok)
    .catch(() => false)
    .finally(() => {
      issuing = null;
    });
  return issuing;
}

async function isNoIdentity(res: Response): Promise<boolean> {
  if (res.status !== 401) return false;
  try {
    return (await res.clone().json())?.code === "no_identity";
  } catch {
    return false;
  }
}

export async function fetchLlm(url: string, init: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  if (!(await isNoIdentity(res))) return res;
  if (!(await ensureGuest())) return res;
  return fetch(url, init);
}

/** The server's English error text for a refused request, if it sent one. */
export async function refusalMessage(res: Response): Promise<string> {
  try {
    const body = await res.json();
    if (typeof body?.error === "string") return body.error;
  } catch {
    // not JSON
  }
  return `HTTP ${res.status}`;
}
