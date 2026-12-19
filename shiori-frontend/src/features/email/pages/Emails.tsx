import Layout from "../../../shared/ui/layout/Layout";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useEmailList } from "../hooks/useEmailList";
import { useEmail } from "../hooks/useEmail";
import Button from "../../../shared/ui/components/Button";
import Card from "../../../shared/ui/components/Card";

import EmailRow from "../components/EmailRow";
import EmailFilters from "../components/EmailFilters";
import Pagination from "../components/Pagination";
import ProcessModal from "../components/ProcessModal";
import EmailDrawer from "../components/EmailDrawer";
import { archiveall, getSingleEmail } from "../../../services/emailService";
import SectionHeader from "../../../shared/ui/components/SectionHeader";
import { Link } from "react-router-dom";
import Notice from "../../../shared/ui/components/Notice";

const Emails = () => {
  const { emails, pagination, loading, fetchEmails, setEmails } =
    useEmailList();
  const { stats, fetchStats, job,  processBulk } = useEmail();
  const [selectedEmail, setSelectedEmail] = useState<any>(null);

  // =========================
  // FILTERS
  // =========================
  const [filters, setFilters] = useState({
    page: 1,
    limit: 12,
    label: "",
    action: "",
    type: "",
  });

  const [openModal, setOpenModal] = useState(false);

  // =========================
  // INITIAL LOAD
  // =========================
  useEffect(() => {
    const t = setTimeout(() => {
      fetchEmails(filters);
    }, 300);

    return () => clearTimeout(t);
  }, [filters]);
  useEffect(() => {
    fetchStats();
  }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!selectedEmail) return;

      if (e.key === "Escape") {
        setSelectedEmail(null);
      }
    };

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [selectedEmail]);
  // =========================
  // 🔥 REFRESH AFTER COMPLETE
  // =========================
  const [hasRefetched, setHasRefetched] = useState(false);

  useEffect(() => {
    if (job?.status === "completed" && !hasRefetched) {
      setHasRefetched(true);

      fetchEmails(filters);
      fetchStats();
    }

    if (job?.status !== "completed") {
      setHasRefetched(false);
    }
  }, [job?.status]);

  const handleEmailClick = useCallback(async (email: any) => {
    setSelectedEmail({ ...email, loading: true });

    try {
      const full = await getSingleEmail(email.messageId);

      setSelectedEmail({
        ...email,
        ...full,
        loading: false,
      });
    } catch {
      setSelectedEmail({
        ...email,
        loading: false,
      });
    }
  }, []);
  const emailListUI = useMemo(() => {
    if (loading) {
      return (
        <div className="p-6 space-y-3 animate-pulse">
          <div className="h-4 bg-[var(--border)] rounded w-1/3" />
          <div className="h-4 bg-[var(--border)] rounded w-1/2" />
          <div className="h-4 bg-[var(--border)] rounded w-full" />
        </div>
      );
    }

    if (emails.length === 0) {
      return <p className="p-6 text-[var(--muted)]">No emails found</p>;
    }

    return emails.map((email) => (
      <EmailRow key={email.id} email={email} onClick={handleEmailClick} />
    ));
  }, [emails, loading, handleEmailClick]);
  // =========================
  // UI
  // =========================
  return (
    <Layout>
      <div className="space-y-6">
        {/* HEADER */}
        <SectionHeader
          title="Emails"
          subtitle="AI-powered email classification"
          right={
            <div className="flex gap-3">
              <Button onClick={() => setOpenModal(true)}>Custom Process</Button>

              <Button variant="secondary" onClick={processBulk}>
                Bulk Process
              </Button>
            </div>
          }
        />

        {/* 🔥 PROGRESS
        {job?.status === "active" && (
          <div className="bg-white border rounded-xl p-5">
            <div className="flex justify-between mb-2">
              <span className="font-medium">Processing...</span>
              <span>{job.progress || 0}%</span>
            </div>

            <div className="h-2 bg-gray-200 rounded">
              <div
                className="h-2 bg-blue-600 transition-all duration-300"
                style={{ width: `${job.progress || 0}%` }}
              />
            </div>

            <button
              onClick={() => emailService.cancelJob()}
              className="mt-3 px-3 py-1 bg-red-500 text-white rounded"
            >
              Cancel
            </button>
          </div>
        )} */}

        {/* Schedules belong to each mailbox now and are set in Settings (rebuilt here in the next task). */}
        <Notice tone="info" title="Schedules are set per mailbox">
          Choose when each mailbox is processed under <Link className="font-medium text-accent underline underline-offset-2" to="/settings">Settings, Connections</Link>.
        </Notice>

        {/* 🔥 STATS */}
        <div className="grid grid-cols-3 gap-4">
          <Card>
            <p className="text-xs text-[var(--muted)]">Total</p>
            <p className="text-2xl font-semibold text-[var(--text)]">
              {stats?.totalProcessed || 0}
            </p>
          </Card>

          <Card>
            <p className="text-xs text-[var(--muted)]">Today</p>
            <p className="text-2xl font-semibold text-[var(--text)]">
              {stats?.processedToday || 0}
            </p>
          </Card>

          <Card>
            <p className="text-xs text-[var(--muted)]">Last Processed</p>
            <p className="text-2xl font-semibold text-[var(--text)]">
              {stats?.lastProcessedAt
                ? new Date(stats.lastProcessedAt).toLocaleString()
                : "Never"}
            </p>
          </Card>
        </div>

        {/* FILTERS */}
        <EmailFilters
          filters={filters}
          setFilters={setFilters}
          onBulkArchive={async () => {
            await archiveall();
            fetchEmails(filters); // 🔥 refresh list after bulk archive
          }}
        />

        {/* LIST */}
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden shadow-sm">
          {emailListUI}
        </div>
        <Pagination
          pagination={pagination}
          onPageChange={(page) => setFilters({ ...filters, page })}
        />
      </div>

      <ProcessModal
        open={openModal}
        onClose={() => setOpenModal(false)}
        onComplete={() => {
          fetchEmails(filters);
          fetchStats();
        }}
      />
      <EmailDrawer
        email={selectedEmail}
        open={!!selectedEmail}
        onClose={() => setSelectedEmail(null)}
        onUpdate={(updated) => {
          setSelectedEmail(updated);

          setEmails((prev) =>
            prev.map((e) => (e.messageId === updated.messageId ? updated : e)),
          );
        }}
      />
    </Layout>
  );
};

export default Emails;
