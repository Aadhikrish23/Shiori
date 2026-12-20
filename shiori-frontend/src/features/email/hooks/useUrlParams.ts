import { useCallback } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

/**
 * The URL query for a page whose controls live in it. `change` builds the new query from the URL as it is at the
 * moment of the call: `setSearchParams(prev => ...)` hands over the query of the render that created the callback,
 * so two changes in a row before React has rendered in between (the router applies a navigation as a transition) would
 * both start from the same old query and the second would erase the first. The browser's own location is updated
 * synchronously by every navigation, so it is always the latest.
 */
export const useUrlParams = () => {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const change = useCallback(
    (build: (latest: URLSearchParams) => void, options?: { replace?: boolean }) => {
      const next = new URLSearchParams(window.location.search);
      build(next);
      navigate({ search: next.toString() }, { replace: options?.replace ?? false });
    },
    [navigate],
  );
  return { params, change };
};
