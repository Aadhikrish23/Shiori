import Layout from "../../../shared/ui/layout/Layout";
import SectionHeader from "../../../shared/ui/components/SectionHeader";
import ConnectionsPanel from "../../connections/pages/ConnectionsPanel";
import HinaLinkPanel from "../components/HinaLinkPanel";

const Settings = () => (
  <Layout>
    <div className="space-y-8">
      <SectionHeader as="h1" title="Settings" subtitle="Your mailboxes and when Shiori processes them." />
      <ConnectionsPanel />
      <HinaLinkPanel />
    </div>
  </Layout>
);

export default Settings;
