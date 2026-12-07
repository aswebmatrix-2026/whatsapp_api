"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CirclePause, CirclePlay, RotateCcw, XCircle } from "lucide-react";
import PageHeader from "@/components/common/PageHeader";
import Button from "@/components/common/Button";
import { Card, CardBody, CardHeader } from "@/components/common/Card";
import { ConfirmDialog } from "@/components/common/Modal";
import Pagination from "@/components/common/Pagination";
import SectionState from "@/components/common/SectionState";
import StatusBadge from "@/components/common/StatusBadge";
import CampaignPreviewPanel from "./CampaignPreviewPanel";
import { useDebounce } from "@/hooks/useDebounce";
import { apiFetch, ApiError, qs } from "@/lib/api/client";
import { CAMPAIGN_STATUS_META } from "@/constants/dashboard";
import { EXCLUDE_REASON_LABELS, RECIPIENT_FILTERS, RECIPIENT_STATUS_META } from "@/constants/campaigns";
import { formatDateTime, formatNumber, percent } from "@/lib/utils/format";
import { formatInZone } from "@/lib/utils/timezone";
import { notify } from "@/lib/utils/notify";
import "@/components/contacts/Contacts.css";
import "./CampaignDetail.css";

const LIVE = ["scheduled", "queued", "running", "paused"];

export default function CampaignDetail({ id }) {
  const router = useRouter();
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [confirm, setConfirm] = useState(null); // "cancel" | "delete" | "retry"
  const load = useCallback(async () => {
    try { setProgress(await apiFetch(`/api/campaigns/${id}/progress`)); setError(""); } catch (e) { setError(e.message); }
  }, [id]);
  useEffect(() => { load(); }, [load]);
  const status = progress?.campaign.status;
  const live = LIVE.includes(status) || (progress && (progress.stats.sending > 0 || progress.stats.submitted > progress.stats.delivered + progress.stats.failed));
  useEffect(() => {
    if (!live) return undefined;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [live, load]);

  async function control(action, label) {
    setBusy(action);
    try { await apiFetch(`/api/campaigns/${id}/control`, { method: "POST", body: { action } }); notify.success(label); await load(); }
    catch (e) { notify.error(e instanceof ApiError ? e.message : "Action failed"); }
    finally { setBusy(""); setConfirm(null); }
  }
  async function remove() {
    setBusy("delete");
    try { await apiFetch(`/api/campaigns/${id}`, { method: "DELETE" }); notify.success("Draft deleted"); router.push("/campaigns"); }
    catch (e) { notify.error(e.message); setBusy(""); setConfirm(null); }
  }

  const c = progress?.campaign;
  const s = progress?.stats;
  const meta = c ? CAMPAIGN_STATUS_META[c.status] || { label: c.status, tone: "neutral" } : null;
  return (
    <>
      <PageHeader title={c?.name || "Campaign"} description={c ? `${c.messageType} campaign` : undefined}
        actions={<div className="row">
          {c && <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>}
          {["scheduled", "queued", "running"].includes(status) && <Button variant="secondary" icon={CirclePause} loading={busy === "pause"} onClick={() => control("pause", "Campaign paused")}>Pause</Button>}
          {status === "paused" && <Button icon={CirclePlay} loading={busy === "resume"} onClick={() => control("resume", "Campaign resumed")}>Resume</Button>}
          {status === "scheduled" && <Button variant="secondary" loading={busy === "return_to_draft"} onClick={() => control("return_to_draft", "Returned to draft")}>Edit (return to draft)</Button>}
          {["scheduled", "queued", "running", "paused"].includes(status) && <Button variant="danger" icon={XCircle} onClick={() => setConfirm("cancel")}>Cancel campaign</Button>}
          <Button variant="ghost" href="/campaigns">All campaigns</Button>
        </div>} />
      <SectionState loading={!progress && !error} error={error} onRetry={load} skeletonHeight={120} rows={2}>
        {progress && status === "draft" && <CampaignPreviewPanel id={id} onStarted={load} onDelete={() => setConfirm("delete")} />}
        {progress && status !== "draft" && (
          <div className="cdet">
            {!progress.worker.campaign.alive && ["queued", "running"].includes(status) && <div className="cdet__box cdet__box--warn" role="alert"><AlertTriangle size={16} aria-hidden="true" /> The campaign worker is not running, so nothing is being sent. Start it with <code>npm run worker</code>.</div>}
            {!progress.worker.scheduler.alive && status === "scheduled" && <div className="cdet__box cdet__box--warn" role="alert"><AlertTriangle size={16} aria-hidden="true" /> The scheduler is not running, so this campaign will not start at its time. Start it with <code>npm run scheduler</code>.</div>}
            {status === "paused" && c.pauseReason && <div className="cdet__box cdet__box--warn" role="status"><AlertTriangle size={16} aria-hidden="true" /> Paused: {c.pauseReason}</div>}
            {c.throttle?.until && new Date(c.throttle.until) > new Date() && <div className="cdet__box" role="status">Waiting until {formatDateTime(c.throttle.until)}: {c.throttle.reason}</div>}
            {c.throttle?.currentPacingMs > (c.settings?.pacingMs ?? 0) && status !== "completed" && <div className="cdet__box" role="status">Sending was slowed down to one message every {formatNumber(c.throttle.currentPacingMs)} ms after WhatsApp reported a rate limit.</div>}
            {status === "scheduled" && <div className="cdet__box" role="status">Scheduled for {formatInZone(c.scheduledAt, progress.schedule?.timezone || progress.displayTimezone)}{progress.schedule?.timezone !== progress.displayTimezone ? ` (${formatInZone(c.scheduledAt, progress.displayTimezone)})` : ""}. The recipient list is already frozen and nothing is sent before then. Change the time under Scheduled Campaigns.</div>}

            <Card><CardHeader title="Progress" subtitle={`${formatNumber(s.submitted + s.failed + s.unconfirmed + s.cancelled)} of ${formatNumber(s.eligible)} handled`} /><CardBody>
              <div className="cdet__bar" role="progressbar" aria-valuenow={Math.round(progress.progressPercent)} aria-valuemin={0} aria-valuemax={100} aria-label="Campaign progress"><div className="cdet__bar-fill" style={{ width: `${Math.min(100, progress.progressPercent)}%` }} /></div>
              <div className="cdet__stats">
                {[["Total recipients", s.total], ["Eligible", s.eligible], ["Queued", s.queued + s.sending], ["Submitted", s.submitted, "Accepted by the WhatsApp API. Not a delivery confirmation."], ["Sent", s.sent], ["Delivered", s.delivered], ["Read", s.read], ["Failed", s.failed], ["Excluded", s.excluded], ["Cancelled", s.cancelled], ["Unconfirmed", s.unconfirmed, "Outcome unknown. Not retried automatically."]].map(([label, value, hint]) => (
                  <div className={`cdet__stat${label === "Unconfirmed" && value > 0 ? " cdet__stat--warn" : ""}`} key={label} title={hint}><span>{formatNumber(value)}</span>{label}{label === "Delivered" && s.sent > 0 ? <em>{percent(s.delivered, s.sent)}</em> : null}</div>
                ))}
              </div>
              {s.unconfirmed > 0 && <p className="cform__note">{s.unconfirmed} message(s) have an unknown outcome (timeout or interrupted request). They may already have been delivered, so they are never resent automatically. If WhatsApp reports on them, they update by themselves; otherwise decide for each below.</p>}
              {s.failed > 0 && ["paused", "completed"].includes(status) && <div className="row"><Button variant="secondary" icon={RotateCcw} loading={busy === "retry_failed"} onClick={() => control("retry_failed", "Failed messages queued again")}>Retry failed (never accepted only)</Button></div>}
            </CardBody></Card>
            <RecipientTable id={id} live={live} onChanged={load} />
          </div>
        )}
      </SectionState>
      <ConfirmDialog open={confirm === "cancel"} danger title="Cancel this campaign?" confirmLabel="Cancel campaign" loading={busy === "cancel"} onClose={() => setConfirm(null)} onConfirm={() => control("cancel", "Campaign cancelled")}>
        <p>Every message that has not been submitted yet is cancelled. Messages already accepted by WhatsApp cannot be recalled.</p>
      </ConfirmDialog>
      <ConfirmDialog open={confirm === "delete"} danger title="Delete this draft?" confirmLabel="Delete" loading={busy === "delete"} onClose={() => setConfirm(null)} onConfirm={remove}><p>The draft is removed. Nothing was sent.</p></ConfirmDialog>
    </>
  );
}

function RecipientTable({ id, live, onChanged }) {
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const q = useDebounce(search);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(25);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [resolve, setResolve] = useState(null);
  const load = useCallback(async () => {
    try { setData(await apiFetch(`/api/campaigns/${id}/recipients${qs({ status, search: q, page, limit })}`)); setError(""); } catch (e) { setError(e.message); }
  }, [id, status, q, page, limit]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => setPage(1), [status, q, limit]);
  useEffect(() => { if (!live) return undefined; const t = setInterval(load, 4000); return () => clearInterval(t); }, [live, load]);
  const items = data?.items ?? [];

  async function act(action) {
    try {
      await apiFetch(`/api/campaigns/${id}/recipients/${resolve.row._id}`, { method: "POST", body: { action, confirmDuplicateRisk: action === "resend" ? true : undefined } });
      notify.success(action === "resend" ? "Queued again" : "Marked as not delivered");
      setResolve(null); load(); onChanged?.();
    } catch (e) { notify.error(e.message); setResolve(null); }
  }

  return (
    <Card><CardHeader title="Recipients" subtitle="Status of every individual message" /><CardBody>
      <div className="toolbar">
        <div className="toolbar__search"><input className="form-control" type="search" placeholder="Search name or number" aria-label="Search recipients" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
        <select className="form-control" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{RECIPIENT_FILTERS.map((v) => <option key={v} value={v}>{RECIPIENT_STATUS_META[v].label}</option>)}</select>
      </div>
      <SectionState loading={!data && !error} error={error} onRetry={load} skeletonHeight={40} rows={4} isEmpty={items.length === 0} empty={<p className="dtable__muted">No recipients match.</p>}>
        <div className="dtable__scroll"><table className="dtable">
          <caption className="sr-only">Campaign recipients</caption>
          <thead><tr><th>Contact</th><th>Number</th><th>Status</th><th>Details</th><th>Updated</th><th /></tr></thead>
          <tbody>{items.map((r) => { const m = RECIPIENT_STATUS_META[r.status] || { label: r.status, tone: "neutral" }; const at = r.readAt || r.deliveredAt || r.sentAt || r.submittedAt || r.failedAt; return (
            <tr key={r._id}>
              <td className="dtable__name">{r.contactName || "-"}</td><td>{r.phoneNumber}</td>
              <td><StatusBadge tone={m.tone}>{m.label}</StatusBadge></td>
              <td className="dtable__muted">{r.status === "excluded" ? EXCLUDE_REASON_LABELS[r.excludedReason] || r.excludedReason : r.errorMessage || (r.nextAttemptAt && r.status === "queued" ? `Retry after ${formatDateTime(r.nextAttemptAt)}` : m.hint)}{r.attempts > 1 ? ` · ${r.attempts} attempts` : ""}</td>
              <td className="dtable__muted">{at ? formatDateTime(at) : "-"}</td>
              <td>{r.status === "unconfirmed" && <Button size="sm" variant="secondary" onClick={() => setResolve({ row: r })}>Resolve</Button>}</td>
            </tr>); })}</tbody>
        </table></div>
        <Pagination pagination={data?.pagination} onPage={setPage} onLimit={setLimit} label="recipients" />
      </SectionState>
      <ConfirmDialog open={Boolean(resolve)} title="Resolve unconfirmed message" confirmLabel="Mark as not delivered" onClose={() => setResolve(null)} onConfirm={() => act("mark_failed")}>
        <p>{resolve?.row.contactName} ({resolve?.row.phoneNumber}): the request to WhatsApp ended without a clear answer, so this message may already have been delivered.</p>
        <p className="dtable__muted">Check your WhatsApp Manager or the contact before choosing. Sending again can deliver a second copy.</p>
        <Button variant="danger" size="sm" onClick={() => act("resend")}>Send again anyway</Button>
      </ConfirmDialog>
    </CardBody></Card>
  );
}
