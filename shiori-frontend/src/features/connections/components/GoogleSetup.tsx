import { useState } from "react";
import type { ChangeEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import Button from "../../../shared/ui/components/Button";
import Notice from "../../../shared/ui/components/Notice";
import { removeGoogleApp, uploadGoogleApp } from "../../../services/connectionService";
import type { GoogleSetupStatus } from "../../../services/connectionService";
import { apiStatus } from "../apiError";

/** Google's downloaded client file is well under a kilobyte; anything this large is something else. */
const MAX_FILE_BYTES = 10_000;

type Outcome = { tone: "ok" | "warn" | "danger"; text: string };

/**
 * Inside Hina only: the Google app Shiori signs in to Gmail with, uploaded once as the file Google gives. Without one the
 * steps are shown; with one, the account that uploaded it can replace or remove it.
 */
const GoogleSetup = ({ status }: { status: GoogleSetupStatus }) => {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [copied, setCopied] = useState(false);

  const run = async (work: () => Promise<Outcome | null>) => {
    setBusy(true);
    setOutcome(null);
    try {
      setOutcome(await work());
      await queryClient.invalidateQueries({ queryKey: ["google-setup"] });
    } catch (err) {
      const text =
        apiStatus(err) === 400
          ? "That is not the file of a Web application client. Download it from Google again and choose it here."
          : apiStatus(err) === 403
            ? "Another account set up the Google app, so only it can change it."
            : "Could not save. Nothing was changed. Try again.";
      setOutcome({ tone: "danger", text });
    } finally {
      setBusy(false);
    }
  };

  const choose = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    void run(async () => {
      if (file.size > MAX_FILE_BYTES) return { tone: "danger", text: "That file is too large to be Google's client file." };
      const { redirectListed } = await uploadGoogleApp(await file.text());
      return redirectListed
        ? { tone: "ok", text: "Google app saved. You can add a mailbox now." }
        : { tone: "warn", text: `Saved, but the file does not list ${status.redirectUri}. Add it under Authorised redirect URIs in Google, or connecting will fail.` };
    });
  };

  const picker = (label: string) => (
    <label className="flex flex-col gap-1.5 text-sm text-ink">
      {label}
      <input type="file" accept=".json,application/json" disabled={busy} onChange={choose} className="text-sm text-muted" />
    </label>
  );

  return (
    <div className="mb-4 space-y-3">
      {outcome && <Notice tone={outcome.tone}>{outcome.text}</Notice>}

      {!status.configured && (
        <div className="space-y-3 rounded-panel border border-line bg-surface p-4">
          <h3 className="font-semibold text-ink">Set up Google once</h3>
          {status.canChange ? (
            <>
              <ol className="list-decimal space-y-1 pl-5 text-sm text-muted">
                <li>Open console.cloud.google.com, create a project and turn on the Gmail API.</li>
                <li>Under Google Auth Platform, name the app and add yourself as its audience.</li>
                <li>Create a client of type Web application and add the address below under Authorised redirect URIs.</li>
                <li>Download the client's JSON file and choose it here.</li>
              </ol>
              {status.redirectUri && (
                <div className="flex flex-wrap items-center gap-2">
                  <code className="break-all text-sm text-ink">{status.redirectUri}</code>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void navigator.clipboard?.writeText(status.redirectUri!).then(() => setCopied(true))}
                  >
                    {copied ? "Copied" : "Copy address"}
                  </Button>
                </div>
              )}
              {picker("Google's JSON file")}
            </>
          ) : (
            <p className="text-sm text-muted">Waiting for the account that manages the Google app to set it up.</p>
          )}
        </div>
      )}

      {status.configured && status.source === "file" && status.canChange && (
        <details className="rounded-panel border border-line bg-surface p-3 text-sm">
          <summary className="cursor-pointer text-ink">Google app</summary>
          <div className="mt-3 space-y-3">
            <p className="text-muted">Changing or removing it means every mailbox has to be reconnected.</p>
            {picker("Replace with another JSON file")}
            <Button size="sm" variant="secondary" loading={busy} onClick={() => void run(async () => (await removeGoogleApp(), null))}>
              Remove Google app
            </Button>
          </div>
        </details>
      )}
    </div>
  );
};

export default GoogleSetup;
