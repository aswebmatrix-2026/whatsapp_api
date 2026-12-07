"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Megaphone, Plus } from "lucide-react";
import PageHeader from "@/components/common/PageHeader";
import Button from "@/components/common/Button";
import { Card, CardBody } from "@/components/common/Card";
import EmptyState from "@/components/common/EmptyState";
import SectionState from "@/components/common/SectionState";
import Pagination from "@/components/common/Pagination";
import StatusBadge from "@/components/common/StatusBadge";
import { useDebounce } from "@/hooks/useDebounce";
import { apiFetch, qs } from "@/lib/api/client";
import { CAMPAIGN_STATUS_META } from "@/constants/dashboard";
import { formatNumber, timeAgo } from "@/lib/utils/format";
import "@/components/contacts/Contacts.css";

export default function CampaignsManager() {
  const [search, setSearch] = useState("");
  const q = useDebounce(search);
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true);
    try { setData(await apiFetch(`/api/campaigns${qs({ search: q, status, page, limit })}`)); setError(""); } catch (e) { setError(e.message); } finally { setLoading(false); }
  }, [q, status, page, limit]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => setPage(1), [q, status, limit]);
  const items = data?.items ?? [];
  return (
    <>
      <PageHeader title="Campaigns" description="Create, confirm, send and monitor WhatsApp campaigns." actions={<Button icon={Plus} href="/campaigns/create">Create campaign</Button>} />
      <div className="toolbar">
        <div className="toolbar__search"><input className="form-control" type="search" placeholder="Search campaigns" aria-label="Search campaigns" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
        <select className="form-control" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{Object.entries(CAMPAIGN_STATUS_META).map(([v, m]) => <option key={v} value={v}>{m.label}</option>)}</select>
      </div>
      <Card><CardBody>
        <SectionState loading={loading && !data} error={error} onRetry={load} skeletonHeight={44} rows={4} isEmpty={!loading && items.length === 0} empty={<EmptyState icon={Megaphone} title="No campaigns yet" description="Create a campaign to message your opted-in contacts." action={<Button icon={Plus} href="/campaigns/create">Create campaign</Button>} />}>
          <div className="dtable__scroll"><table className="dtable" style={{ minWidth: 820 }}>
            <caption className="sr-only">Campaigns</caption>
            <thead><tr><th>Name</th><th>Type</th><th>Message</th><th>Status</th><th>Recipients</th><th>Submitted</th><th>Delivered</th><th>Failed</th><th>Created</th></tr></thead>
            <tbody>{items.map((c) => { const m = CAMPAIGN_STATUS_META[c.status] || { label: c.status, tone: "neutral" }; return (
              <tr key={c._id}><td><Link className="dtable__name" href={`/campaigns/${c._id}`}>{c.name}</Link></td><td style={{ textTransform: "capitalize" }}>{c.campaignType}</td><td>{c.messageType}</td><td><StatusBadge tone={m.tone}>{m.label}</StatusBadge></td><td>{formatNumber(c.eligibleCount || c.totalRecipients)}</td><td>{formatNumber(c.submittedCount)}</td><td>{formatNumber(c.deliveredCount)}</td><td>{formatNumber(c.failedCount)}</td><td className="dtable__muted">{timeAgo(c.createdAt)}</td></tr>); })}</tbody>
          </table></div>
          <Pagination pagination={data?.pagination} onPage={setPage} onLimit={setLimit} label="campaigns" />
        </SectionState>
      </CardBody></Card>
    </>
  );
}
