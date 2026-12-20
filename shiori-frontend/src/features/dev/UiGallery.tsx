import { Mail, Plus } from "lucide-react";
import { useState } from "react";
import Badge from "../../shared/ui/components/Badge";
import Button from "../../shared/ui/components/Button";
import Card from "../../shared/ui/components/Card";
import ConnectionChip from "../../shared/ui/components/ConnectionChip";
import Dialog from "../../shared/ui/components/Dialog";
import EmptyState from "../../shared/ui/components/EmptyState";
import Field, { Input, Select, Textarea } from "../../shared/ui/components/Field";
import Notice from "../../shared/ui/components/Notice";
import Panel from "../../shared/ui/components/Panel";
import SectionHeader from "../../shared/ui/components/SectionHeader";
import Skeleton from "../../shared/ui/components/Skeleton";
import Spinner from "../../shared/ui/components/Spinner";
import { useToast } from "../../shared/ui/toastContext";
import Layout from "../../shared/ui/layout/Layout";

const connections = [
  { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", address: "asha@example.com", provider: "gmail" },
  { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", address: "studio@example.com", provider: "gmail", status: "needs_reconnect" as const },
  { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", address: "billing@longer-company-domain.example", provider: "gmail" },
  { id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", address: "ops@example.org", provider: "gmail" },
];

/** Development-only page that shows every shared component in one place (route /dev/ui). Not shipped in production. */
const UiGallery = () => {
  const [open, setOpen] = useState(false);
  const [nested, setNested] = useState(false);
  const { push } = useToast();

  return (
    <Layout>
      <div className="space-y-8">
        <SectionHeader title="Components" subtitle="Every shared component in its states." right={<Badge tone="accent">Development only</Badge>} />

        <Panel title="Buttons" actions={<Button size="sm"><Plus size={16} strokeWidth={1.75} aria-hidden="true" />Add</Button>}>
          <div className="flex flex-wrap gap-3">
            <Button>Connect Gmail</Button>
            <Button variant="secondary">Save schedule</Button>
            <Button variant="ghost">Cancel</Button>
            <Button variant="danger">Delete mailbox</Button>
            <Button variant="danger-outline">Remove</Button>
            <Button loading>Processing</Button>
            <Button disabled>Unavailable</Button>
          </div>
        </Panel>

        <Panel title="Connections" description="Each mailbox takes the next colour in its account's list, and always shows its address.">
          <div className="flex flex-wrap items-center gap-2">
            {connections.map((c, i) => (
              <ConnectionChip key={c.id} connection={c} colorIndex={i} />
            ))}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {connections.map((c, i) => (
              <ConnectionChip key={c.id} connection={c} colorIndex={i} compact />
            ))}
            <ConnectionChip connection={connections[0]} colorIndex={0} size="md" />
          </div>
        </Panel>

        <div className="grid gap-6 md:grid-cols-2">
          <Panel title="Fields">
            <div className="space-y-4">
              <Field label="Email" hint="The address you sign in with.">
                <Input type="email" placeholder="you@example.com" />
              </Field>
              <Field label="Password" error="Use at least 8 characters.">
                <Input type="password" defaultValue="short" />
              </Field>
              <Field label="Mailbox">
                <Select defaultValue="all">
                  <option value="all">All mailboxes</option>
                  <option value="a">asha@example.com</option>
                </Select>
              </Field>
              <Field label="Reply text" hint="Several lines; edit it before you use it.">
                <Textarea defaultValue={"Thanks for the note.\n\nBest regards,"} />
              </Field>
            </div>
          </Panel>
          <Panel title="Messages and status">
            <div className="space-y-3">
              <Notice tone="info" title="Processing runs every hour">Change this under Settings.</Notice>
              <Notice tone="ok" title="Schedule saved" />
              <Notice tone="warn" title="studio@example.com needs to reconnect" action={<Button size="sm" variant="secondary">Reconnect</Button>}>
                Gmail rejected the saved sign-in. Reconnect to resume processing.
              </Notice>
              <Notice tone="danger" title="Could not load messages">Check your connection and try again.</Notice>
              <div className="flex flex-wrap gap-2">
                <Badge>Neutral</Badge>
                <Badge tone="accent">Needs action</Badge>
                <Badge tone="ok">Connected</Badge>
                <Badge tone="warn">Needs reconnect</Badge>
                <Badge tone="danger">Failed</Badge>
              </div>
            </div>
          </Panel>
        </div>

        <div className="grid gap-6 md:grid-cols-2">
          <EmptyState icon={Mail} title="No messages processed yet" action={<Button>Connect Gmail</Button>}>
            Connect a mailbox, then run processing from Emails.
          </EmptyState>
          <Card id="loading-card" className="space-y-3">
            <p className="text-sm text-muted">Loading</p>
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
            <Spinner className="text-muted" label="Loading mailboxes" />
          </Card>
        </div>

        <div className="flex flex-wrap gap-3">
          <Button variant="secondary" onClick={() => setOpen(true)}>Open dialog</Button>
          <Button variant="secondary" onClick={() => push({ tone: "ok", message: "Schedule saved", detail: "The next run is in 55 minutes." })}>Show toast</Button>
          <Button variant="secondary" onClick={() => push({ tone: "danger", message: "Could not save the schedule", detail: "Check your connection and save again." })}>Show error toast</Button>
        </div>

        <Dialog
          open={open}
          onClose={() => setOpen(false)}
          title="Remove studio@example.com"
          description="Messages processed from this mailbox are deleted from Shiori. Your Gmail is not changed."
          footer={
            <>
              <Button variant="ghost" onClick={() => setOpen(false)}>Keep mailbox</Button>
              <Button variant="danger" onClick={() => setOpen(false)}>Remove mailbox</Button>
            </>
          }
        >
          <Field label="Type the address to confirm">
            <Input data-autofocus />
          </Field>
          <Button variant="ghost" size="sm" className="mt-3" onClick={() => setNested(true)}>Review what is deleted</Button>
        </Dialog>

        <Dialog
          open={nested}
          onClose={() => setNested(false)}
          title="What is deleted"
          description="Processed message records, labels you opted this mailbox out of, and its schedule."
          footer={<Button onClick={() => setNested(false)}>Close</Button>}
        />
      </div>
    </Layout>
  );
};

export default UiGallery;
