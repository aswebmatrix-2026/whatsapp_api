"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, CalendarClock } from "lucide-react";
import PageHeader from "@/components/common/PageHeader";
import Button from "@/components/common/Button";
import { Card, CardBody } from "@/components/common/Card";
import { ConfirmDialog } from "@/components/common/Modal";
import Pagination from "@/components/common/Pagination";
import SectionState from "@/components/common/SectionState";
import StatusBadge from "@/components/common/StatusBadge";
import SchedulePicker, { scheduleIsValid } from "./SchedulePicker";
import { apiFetch, ApiError, qs } from "@/lib/api/client";
import { formatNumber } from "@/lib/utils/format";
import { formatInZone } from "@/lib/utils/timezone";
import { notify } from "@/lib/utils/notify";
import "@/components/contacts/Contacts.css";
import "./CampaignBuilder.css";
import "./ScheduledCampaigns.css";

const TABS = [["pending,processing", "Upcoming"], ["completed", "Started"], ["failed", "Failed"], ["cancelled", "Cancelled"]];
const TONE = { pending: "info", processing: "info", completed: "success", failed: "danger", cancelled: "neutral" };
const LABEL = { pending: "Waiting", processing: "Starting", completed: "Started", failed: "Failed", cancelled: "Cancelled" };

export default function ScheduledCampaigns() {
  const [tab, setTab] = useState(TABS[0][0]);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(25);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [edit, setEdit] = useState(null); // { campaignId, name, value }
  const [cancel, setCancel] = useState(null);
  const [busy, setBusy] = useState(false);
  const [editError, setEditError] = useState("");

  const load = useCallback(async () => {
    try { setData(await apiFetch(`/api/schedules${qs({ status: tab, page, limit })}`)); setError(""); } catch (e) { setError(e.message); }
  }, [tab, page, limit]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { const t = setInterval(load, 10_000); return () => clearInterval(t); }, [load]);
  useEffect(() => setPage(1), [tab, limit]);

  const zone = data?.displayTimezone || "Asia/Kolkata";
  const items = data?.items ?? [];
  const schedulerDown = data && !data.worker.scheduler.alive;

  async function save() {
    setBusy(true); setEditError("");
    try {
      await apiFetch(`/api/schedules/${edit.campaignId}`, { method: "PATCH", body: { scheduleLocal: edit.value.local, timezone: edit.value.timezone } });
      notify.success("Schedule updated");
      setEdit(null); load();
    } catch (e) { setEditError(e instanceof ApiError ? e.message : "Could not update the schedule"); } finally { setBusy(false); }
  }
  async function doCancel() {
    setBusy(true);
    try { await apiFetch(`/api/schedules/${cancel.campaignId}`, { method: "DELETE" }); notify.success("Campaign cancelled"); setCancel(null); load(); }
    catch (e) { notify.error(e.message); setCancel(null); } finally { setBusy(false); }
  }

  return (
    <>
      <PageHeader title="Scheduled Campaigns" description={`Campaigns waiting for their send time. Times are shown in ${zone} and stored in UTC.`} actions={<Button variant="secondary" href="/campaigns/create" icon={CalendarClock}>New campaign</Button>} />
      {schedulerDown && <div className="sched__banner" role="alert"><AlertTriangle size={16} aria-hidden="true" /> The scheduler is not running, so campaigns will not start at their time. Start it with <code>npm run scheduler</code>.</div>}
      {data && !data.worker.campaign.alive && <div className="sched__banner" role="alert"><AlertTriangle size={16} aria-hidden="true" /> The campaign worker is not running. Started campaigns will wait until you run <code>npm run worker</code>.</div>}
      <div className="sched__tabs" role="tablist" aria-label="Schedule status">{TABS.map(([value, label]) => <Button key={value} size="sm" variant={tab === value ? "primary" : "secondary"} role="tab" aria-selected={tab === value} onClick={() => setTab(value)}>{label}</Button>)}</div>
      <Card><CardBody>
        <SectionState loading={!data && !error} error={error} onRetry={load} skeletonHeight={40} rows={4} isEmpty={items.length === 0} empty={<p className="dtable__muted">Nothing here. Confirm a campaign with "Schedule for later" to see it.</p>}>
          <div className="dtable__scroll"><table className="dtable">
            <caption className="sr-only">Scheduled campaigns</caption>
            <thead><tr><th>Campaign</th><th>Starts</th><th>Recipients</th><th>Status</th><th /></tr></thead>
            <tbody>{items.map((j) => { const c = j.campaignId; if (!c) return null; const own = j.timezone || zone; return (
              <tr key={j._id}>
                <td><Link className="dtable__name" href={`/campaigns/${c._id}`}>{c.name}</Link>{c.status === "paused" && <> <StatusBadge tone="warning">Paused</StatusBadge></>}</td>
                <td><div className="sched__times"><strong>{formatInZone(j.scheduledFor, zone)}</strong>{own !== zone && <small>{formatInZone(j.scheduledFor, own)}</small>}<small>{formatInZone(j.scheduledFor, "UTC")}</small></div></td>
                <td>{formatNumber(c.eligibleCount || c.totalRecipients)}</td>
                <td><StatusBadge tone={TONE[j.status]}>{LABEL[j.status] || j.status}</StatusBadge>{j.lastError && <div className="dtable__muted">{j.lastError}</div>}</td>
                <td><div className="sched__actions">
                  {j.status === "pending" && c.status === "scheduled" && <Button size="sm" variant="secondary" onClick={() => { setEditError(""); setEdit({ campaignId: c._id, name: c.name, value: { local: j.scheduledLocal || "", timezone: own } }); }}>Edit time</Button>}
                  {["pending", "processing"].includes(j.status) && <Button size="sm" variant="danger" onClick={() => setCancel({ campaignId: c._id, name: c.name })}>Cancel</Button>}
                </div></td>
              </tr>); })}</tbody>
          </table></div>
          <Pagination pagination={data?.pagination} onPage={setPage} onLimit={setLimit} label="schedules" />
        </SectionState>
      </CardBody></Card>

      <ConfirmDialog open={Boolean(edit)} title={`Reschedule "${edit?.name ?? ""}"`} confirmLabel="Save new time" loading={busy} disabled={!edit || !scheduleIsValid(edit.value)} onClose={() => setEdit(null)} onConfirm={save}>
        {edit && <SchedulePicker idPrefix="ed" value={edit.value} onChange={(value) => setEdit({ ...edit, value })} displayZone={zone} zones={data?.timezones} />}
        {editError && <p className="form-field__error" role="alert">{editError}</p>}
      </ConfirmDialog>
      <ConfirmDialog open={Boolean(cancel)} danger title="Cancel this scheduled campaign?" confirmLabel="Cancel campaign" loading={busy} onClose={() => setCancel(null)} onConfirm={doCancel}>
        <p>"{cancel?.name}" will not be sent. Nothing has been sent yet.</p>
      </ConfirmDialog>
    </>
  );
}
