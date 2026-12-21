import axios from "axios";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { resetSession } from "../features/auth/resetSession";
import API from "../services/api";
import Button from "../shared/ui/components/Button";
import Notice from "../shared/ui/components/Notice";
import Spinner from "../shared/ui/components/Spinner";
import { useAuthStore } from "../store/authStore";

const FORGET_LIMIT = 3;
const FORGET_WINDOW_MS = 60_000;

type Result = { attempt: number; kind: "ready" } | { attempt: number; kind: "failed"; ended: boolean };

interface MeUser {
  id?: unknown;
  email?: unknown;
  displayName?: unknown;
}

/**
 * Who the person is, inside Hina: GET /me through the host's fetcher (the host owns the sign-in, so there are no login
 * pages, no session watch and no socket here). Nothing below renders until /me has answered, so no screen ever asks
 * for data without an account id (the data hooks wait for authStore.user.id).
 *
 * The module's caches live as long as the page does, longer than one screen, so a person who signed out of Hina and was
 * replaced by another one must never see the first one's mail: when /me names another id than the store holds, and when it
 * answers 401 or 403, the account's stores and the whole query cache are cleared first. The same id again (moving
 * between screens) keeps what is cached.
 */
const PluginAuth = ({ children }: { children: ReactNode }) => {
  // One /me call per attempt; an answer counts only for the attempt that asked, so a new attempt is "pending" until it answers.
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const ready = useRef(false);
  // When /me keeps succeeding but data routes keep answering 401, asking again would loop forever: after FORGET_LIMIT re-asks
  // inside FORGET_WINDOW_MS the page stops and says so (with Try again).
  const [stuck, setStuck] = useState(false);
  const forgets = useRef<number[]>([]);

  useEffect(() => {
    let current = true;
    const controller = new AbortController();
    ready.current = false;
    API.get<{ user?: MeUser }>("/me", { signal: controller.signal }).then(
      (res) => {
        if (!current) return;
        const user = res.data.user;
        if (!user || typeof user.id !== "string" || !user.id) {
          resetSession();
          setResult({ attempt, kind: "failed", ended: false });
          return;
        }
        const known = useAuthStore.getState().user?.id;
        if (known && known !== user.id) resetSession(); // the host's person changed since this page last knew one
        useAuthStore.setState({
          user: {
            id: user.id,
            email: typeof user.email === "string" ? user.email : null,
            displayName: typeof user.displayName === "string" ? user.displayName : null,
          },
          loading: false,
        });
        ready.current = true;
        setResult({ attempt, kind: "ready" });
      },
      (err: unknown) => {
        if (!current) return;
        const status = axios.isAxiosError(err) ? err.response?.status : undefined;
        const ended = status === 401 || status === 403;
        if (ended) resetSession();
        useAuthStore.setState({ loading: false });
        setResult({ attempt, kind: "failed", ended });
      },
    );
    return () => {
      current = false;
      controller.abort();
    };
  }, [attempt]);

  // Something later forgot the account while the page was open (a request answered 401 even after the host refreshed its
  // token): ask /me again, which either brings the person back or says plainly that the session is over.
  useEffect(
    () =>
      useAuthStore.subscribe((now, before) => {
        if (!(ready.current && before.user && !now.user)) return;
        const at = Date.now();
        forgets.current = [...forgets.current.filter((t) => at - t < FORGET_WINDOW_MS), at];
        if (forgets.current.length > FORGET_LIMIT) {
          ready.current = false;
          setStuck(true);
        } else setAttempt((n) => n + 1);
      }),
    [],
  );

  const state: Result | { kind: "stuck" } | null = stuck ? { kind: "stuck" } : result?.attempt === attempt ? result : null;
  if (state?.kind === "ready") return <>{children}</>;

  if (state?.kind === "failed" || state?.kind === "stuck") {
    const ended = state.kind === "stuck" || state.ended;
    return (
      <div className="p-6">
        <Notice
          tone="danger"
          title="Could not load Shiori"
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                forgets.current = [];
                setStuck(false);
                setAttempt((n) => n + 1);
              }}
            >
              Try again
            </Button>
          }
        >
          {ended ? "Your Hina session has ended, or this account has no access here. Sign in to Hina again, then try again." : "Check your connection and try again."}
        </Notice>
      </div>
    );
  }

  return (
    <div className="p-6">
      <Spinner className="text-muted" label="Loading Shiori" />
    </div>
  );
};

export default PluginAuth;
