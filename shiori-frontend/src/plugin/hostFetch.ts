/** The fetch the Hina shell gives a module: a path (a full URL here) and an init, no Request objects. */
export type HostFetcher = (path: string, init?: RequestInit) => Promise<Response>;

/**
 * Makes the host's fetcher usable as axios' transport. Axios calls `fetch(request, options)` with a Request object that
 * already holds the method, headers (content type included) and body; a host fetcher that builds its own `headers` for
 * the init it is given would then replace all of them with just its authorization header. So the Request is taken apart
 * first and the host's fetcher only ever sees a URL and a plain init.
 */
export function hostFetch(fetcher: HostFetcher): typeof fetch {
  return async (input, init) => {
    if (!(input instanceof Request)) return fetcher(String(input), init);
    const headers: Record<string, string> = {};
    input.headers.forEach((value, key) => {
      headers[key] = value;
    });
    const hasBody = input.method !== "GET" && input.method !== "HEAD";
    return fetcher(input.url, {
      ...init,
      method: input.method,
      headers,
      body: hasBody ? await input.arrayBuffer() : undefined,
      signal: input.signal,
      credentials: input.credentials,
    });
  };
}
