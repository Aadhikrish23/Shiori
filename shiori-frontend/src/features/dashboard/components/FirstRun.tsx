import LinkButton from "../../../shared/ui/components/LinkButton";
import { cn } from "../../../shared/ui/cn";
import { useAppPath } from "../../../plugin/useAppPath";
import { useGoogleSetup } from "../../connections/hooks/useConnections";

const SAMPLES = [
  { who: "Priya Nair", subject: "Can you confirm Thursday's review at 4?", sorted: "Needs action" },
  { who: "Arjun Rao", subject: "Re: Deposit for the flat", sorted: "Waiting" },
  { who: "Myntra", subject: "New year sale: up to 70% off", sorted: "Noise" },
];

/** What a person with no mailbox sees: the steps to the first sorted message, and what it will look like. */
const FirstRun = () => {
  const appPath = useAppPath();
  // Only inside Hina is the Google app something the person adds.
  const google = useGoogleSetup();
  const steps = [
    ...(google ? [{ title: "Add your Google app", text: "Once for this server: upload the file Google gives you.", done: google.configured }] : []),
    { title: "Connect your first mailbox", text: "Shiori reads, labels and archives the mail. It never sends any.", done: false },
    { title: "Sort your mail", text: "Run processing once. After that it follows your schedule.", done: false },
  ];
  const current = steps.findIndex((s) => !s.done);

  return (
    <div className="flex flex-col gap-8">
      <ol className="divide-y divide-line overflow-hidden rounded-panel border border-line bg-surface">
        {steps.map((step, i) => (
          <li key={step.title} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
            <div className="flex min-w-0 flex-1 gap-4">
              <span aria-hidden="true" className={cn("font-serif text-xl font-semibold", i === current ? "text-accent" : "text-faint")}>
                {i + 1}
              </span>
              <div className="min-w-0">
                <h3 className="font-serif text-md font-semibold text-ink">{step.title}</h3>
                <p className="text-base text-muted">
                  {step.text}
                  {step.done && " Done."}
                </p>
              </div>
            </div>
            {i === current && <LinkButton to={appPath("/settings")}>Open Settings</LinkButton>}
          </li>
        ))}
      </ol>

      <section aria-labelledby="sample-heading">
        <h2 id="sample-heading" className="text-lg text-ink">
          What you will see
        </h2>
        <p className="text-base text-muted">Made-up messages, sorted the way yours will be.</p>
        <ul className="mt-3 divide-y divide-line rounded-panel border border-dashed border-line-strong">
          {SAMPLES.map((s) => (
            <li key={s.subject} className="flex flex-wrap items-baseline gap-x-3 px-4 py-2.5 text-base text-muted">
              <span className="font-semibold">{s.who}</span>
              <span className="min-w-0 flex-1">{s.subject}</span>
              <span className="text-sm">{s.sorted}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
};

export default FirstRun;
