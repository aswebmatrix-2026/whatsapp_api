"use client";

import { useState } from "react";
import { Users, UserCheck, Megaphone, Send, CheckCheck, Eye, TriangleAlert, CalendarClock, RefreshCw, Inbox, Activity, BarChart3 } from "lucide-react";
import PageHeader from "@/components/common/PageHeader";
import Button from "@/components/common/Button";
import EmptyState from "@/components/common/EmptyState";
import SectionState from "@/components/common/SectionState";
import { Card, CardBody, CardHeader } from "@/components/common/Card";
import DemoBadge from "@/components/common/DemoBadge";
import DemoNotice from "./DemoNotice";
import DateRangeFilter from "./DateRangeFilter";
import StatCard from "./StatCard";
import MessagePerformanceChart from "./MessagePerformanceChart";
import CampaignPerformanceChart from "./CampaignPerformanceChart";
import ContactGrowthChart from "./ContactGrowthChart";
import StatusDistributionChart from "./StatusDistributionChart";
import DeliveryStats from "./DeliveryStats";
import RecentCampaigns from "./RecentCampaigns";
import RecentActivity from "./RecentActivity";
import { useDashboardData } from "@/hooks/useDashboardData";
import { formatNumber, formatDateTime } from "@/lib/utils/format";
import { notify } from "@/lib/utils/notify";
import "./DashboardView.css";

const NO_DATA = (icon, title, description) => <EmptyState icon={icon} title={title} description={description} />;

export default function DashboardView() {
  const [filter, setFilter] = useState({ range: "30d" });
  const { stats, charts, recent, refreshing, updatedAt, refresh } = useDashboardData(filter);

  const cards = stats.data?.cards;
  const loadingStats = stats.loading;
  const statsFailed = Boolean(stats.error) && !cards;
  const hasMessages = (charts.data?.messagePerformance ?? []).some((r) => r.sent || r.failed);

  async function onRefresh() {
    const outcome = await refresh();
    if (outcome === "ok") notify.success("Dashboard updated");
    else if (outcome === "partial") notify.error("Some sections could not be refreshed");
  }

  const stat = (props) => <StatCard key={props.label} loading={loadingStats} error={statsFailed} {...props} />;
  const periodLabel = stats.data ? `${stats.data.range.from} to ${stats.data.range.to}` : "selected period";

  return (
    <>
      <PageHeader
        title="Dashboard"
        description={updatedAt ? `Live data from your database. Updated ${updatedAt.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", second: "2-digit" })}.` : "Live data from your database."}
        actions={<Button variant="secondary" icon={RefreshCw} loading={refreshing} onClick={onRefresh}>Refresh</Button>}
      />

      <div className="dash__filter">
        <DateRangeFilter value={filter} onChange={setFilter} disabled={refreshing} />
        {stats.data && <p className="dash__period">Message and campaign figures cover {periodLabel} ({stats.data.range.timezone}).</p>}
      </div>

      {stats.data?.containsDemoData && <DemoNotice />}
      {stats.error && !statsFailed && <p className="dash__stale" role="alert">Showing earlier numbers: {stats.error}</p>}

      <section className="dash__cards" aria-label="Key numbers">
        {stat({ label: "Total Contacts", icon: Users, tone: "primary", value: cards?.totalContacts, hint: cards && `${formatNumber(cards.newContacts)} new in period` })}
        {stat({ label: "WhatsApp Opted-in", icon: UserCheck, tone: "primary", value: cards?.optedInContacts, hint: cards && `${cards.optInRate}% of contacts` })}
        {stat({ label: "Total Campaigns", icon: Megaphone, tone: "info", value: cards?.totalCampaigns, hint: "Created in period" })}
        {stat({ label: "Messages Sent", icon: Send, tone: "neutral", value: cards?.messagesSent, hint: "In period" })}
        {stat({ label: "Delivered", icon: CheckCheck, tone: "primary", value: cards?.messagesDelivered, hint: stats.data && `${stats.data.delivery.deliveryRate}% delivery rate` })}
        {stat({ label: "Read", icon: Eye, tone: "info", value: cards?.messagesRead, hint: stats.data && `${stats.data.delivery.readRate}% of delivered` })}
        {stat({ label: "Failed", icon: TriangleAlert, tone: "danger", value: cards?.messagesFailed, hint: stats.data && `${stats.data.delivery.failureRate}% failure rate` })}
        {stat({ label: "Scheduled Campaigns", icon: CalendarClock, tone: "warning", value: cards?.scheduledCampaigns, hint: cards && (cards.nextScheduledAt ? `Next: ${formatDateTime(cards.nextScheduledAt)}` : "None upcoming") })}
      </section>

      <div className="dash__grid dash__grid--wide">
        <Card aria-labelledby="msg-perf">
          <CardHeader titleId="msg-perf" title="Message performance" subtitle="Sent, delivered, read and failed messages" action={stats.data?.containsDemoData && <DemoBadge label="Includes demo data" />} />
          <CardBody>
            <SectionState loading={charts.loading} error={charts.error && !charts.data ? charts.error : ""} onRetry={refresh} skeletonHeight={300} isEmpty={!hasMessages} empty={NO_DATA(BarChart3, "No messages in this period", "Messages appear here once campaigns are sent. Try a longer date range.")}>
              {charts.data && <MessagePerformanceChart data={charts.data.messagePerformance} bucket={charts.data.range.bucket} />}
            </SectionState>
          </CardBody>
        </Card>

        <Card aria-labelledby="delivery-stats">
          <CardHeader titleId="delivery-stats" title="Delivery statistics" subtitle="Rates for the selected period" />
          <CardBody>
            <SectionState loading={stats.loading} error={statsFailed ? stats.error : ""} onRetry={refresh} skeletonHeight={56} rows={3} isEmpty={!cards?.messagesSent && !cards?.messagesFailed} empty={NO_DATA(Send, "Nothing to measure yet", "Delivery rates are calculated from sent messages.")}>
              {stats.data && <DeliveryStats cards={stats.data.cards} delivery={stats.data.delivery} />}
            </SectionState>
          </CardBody>
        </Card>
      </div>

      <div className="dash__grid dash__grid--even">
        <Card aria-labelledby="camp-perf">
          <CardHeader titleId="camp-perf" title="Campaign performance" subtitle="Latest campaigns created in the period" />
          <CardBody>
            <SectionState loading={charts.loading} error={charts.error && !charts.data ? charts.error : ""} onRetry={refresh} isEmpty={!charts.data?.campaignPerformance.length} empty={NO_DATA(Megaphone, "No campaigns in this period", "Campaigns that are no longer drafts will be compared here.")}>
              {charts.data && <CampaignPerformanceChart data={charts.data.campaignPerformance} />}
            </SectionState>
          </CardBody>
        </Card>

        <Card aria-labelledby="growth">
          <CardHeader titleId="growth" title="Contact growth" subtitle="New and total contacts" />
          <CardBody>
            <SectionState loading={charts.loading} error={charts.error && !charts.data ? charts.error : ""} onRetry={refresh} isEmpty={!charts.data?.contactGrowth.some((r) => r.total > 0)} empty={NO_DATA(Users, "No contacts yet", "Contacts you add or import will be charted here.")}>
              {charts.data && <ContactGrowthChart data={charts.data.contactGrowth} bucket={charts.data.range.bucket} />}
            </SectionState>
          </CardBody>
        </Card>
      </div>

      <div className="dash__grid dash__grid--thirds">
        <Card aria-labelledby="status-dist">
          <CardHeader titleId="status-dist" title="Campaign status" subtitle="Campaigns created in the period" />
          <CardBody>
            <SectionState loading={charts.loading} error={charts.error && !charts.data ? charts.error : ""} onRetry={refresh} isEmpty={!charts.data?.statusDistribution.length} empty={NO_DATA(Megaphone, "No campaigns", "The status mix appears after you create campaigns.")}>
              {charts.data && <StatusDistributionChart data={charts.data.statusDistribution} />}
            </SectionState>
          </CardBody>
        </Card>

        <Card aria-labelledby="recent-activity" className="dash__span-2">
          <CardHeader titleId="recent-activity" title="Recent activity" subtitle="Sign-ins and account events" />
          <CardBody>
            <SectionState loading={recent.loading} error={recent.error && !recent.data ? recent.error : ""} onRetry={refresh} skeletonHeight={48} rows={4} isEmpty={!recent.data?.activity.length} empty={NO_DATA(Activity, "No activity yet", "Actions in your workspace will show up here.")}>
              {recent.data && <RecentActivity items={recent.data.activity} />}
            </SectionState>
          </CardBody>
        </Card>
      </div>

      <div className="dash__section">
        <Card aria-labelledby="recent-campaigns">
          <CardHeader titleId="recent-campaigns" title="Recent campaigns" subtitle="Your latest campaigns, newest first" />
          <CardBody>
            <SectionState loading={recent.loading} error={recent.error && !recent.data ? recent.error : ""} onRetry={refresh} skeletonHeight={44} rows={4} isEmpty={!recent.data?.campaigns.length} empty={NO_DATA(Inbox, "No campaigns yet", "Create your first campaign to see it here.")}>
              {recent.data && <RecentCampaigns campaigns={recent.data.campaigns} />}
            </SectionState>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
