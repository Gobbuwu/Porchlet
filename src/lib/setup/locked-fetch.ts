// The setup lock as the proxy reads it (ADR 0056 decision 1, spec #147 D7): public.setup_locked()
// through the REST API with the publishable key. The proxy answers 404 for /setup itself, because
// with Cache Components a page that calls notFound() after the response has started would still
// send status 200. Fails closed: any error, status or answer but `false` counts as locked.
// No `next/*` import: the proxy runs it.
export async function setupLockedAtEdge(url: string, key: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/rest/v1/rpc/setup_locked`, {
      method: "POST",
      headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: "{}",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      console.warn(`setup: lock check failed: status=${res.status}`);
      return true;
    }
    return (await res.json()) !== false;
  } catch {
    console.warn("setup: lock check failed: no answer");
    return true;
  }
}
