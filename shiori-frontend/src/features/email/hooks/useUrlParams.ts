import { useCallback, useEffect, useRef } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

/**
 * The URL query for a page whose controls live in it. `change` builds the new query from the URL as it is at the
 * moment of the call: `setSearchParams(prev => ...)` hands over the query of the render that created the callback,
 * so two changes in a row before React has rendered in between (the router applies a navigation as a transition) would
 * both start from the same old query and the second would erase the first. So the latest query is kept in a ref that
 * `change` updates at once and that follows the router's location whenever that changes. It is the router's query, not
 * `window.location`, so it is right under any router (a host's router need not own the address bar).
 */
export const useUrlParams = () => {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { search } = useLocation();
  const latest = useRef(search);
  useEffect(() => {
    latest.current = search;
  }, [search]);
  const change = useCallback(
    (build: (latest: URLSearchParams) => void, options?: { replace?: boolean }) => {
      const next = new URLSearchParams(latest.current);
      build(next);
      latest.current = next.toString();
      navigate({ search: next.toString() }, { replace: options?.replace ?? false });
    },
    [navigate],
  );
  return { params, change };
};
