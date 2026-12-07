"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Eye, MessageSquareText, Pencil, Plus, RefreshCw, Send, Trash2 } from "lucide-react";
import PageHeader from "@/components/common/PageHeader";
import Button from "@/components/common/Button";
import { Card, CardBody } from "@/components/common/Card";
import EmptyState from "@/components/common/EmptyState";
import SectionState from "@/components/common/SectionState";
import Pagination from "@/components/common/Pagination";
import StatusBadge from "@/components/common/StatusBadge";
import { Skeleton } from "@/components/common/Loader";
import Modal, { ConfirmDialog } from "@/components/common/Modal";
import TemplatePreview from "./TemplatePreview";
import { useDebounce } from "@/hooks/useDebounce";
import { apiFetch, qs } from "@/lib/api/client";
import { templateParameters } from "@/lib/personalization";
import { formatDateTime, formatNumber, timeAgo } from "@/lib/utils/format";
import { notify } from "@/lib/utils/notify";
import { cn } from "@/lib/utils/classNames";
import "@/components/contacts/Contacts.css";
import "./TemplatesManager.css";

const TONE = { approved: "success", pending: "warning", rejected: "danger", paused: "warning", disabled: "neutral", draft: "info" };
const LABEL = { draft: "Local draft" };
const CARDS = [["total", "Total templates", "neutral"], ["approved", "Approved", "success"], ["pending", "Pending", "warning"], ["rejected", "Rejected", "danger"], ["paused", "Paused", "warning"]];

export default function TemplatesManager() {
  const [stats, setStats] = useState(null);
  const [filters, setFilters] = useState({ search: "", status: "", category: "", language: "", origin: "" });
  const q = useDebounce(filters.search);
  const [sort, setSort] = useState("-updatedAt");
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState(null);
  const [view, setView] = useState(null);
  const [samples, setSamples] = useState({});
  const [del, setDel] = useState(null);
  const [busyId, setBusyId] = useState("");

  const loadStats = useCallback(() => apiFetch("/api/templates/stats").then(setStats).catch(() => {}), []);
  const load = useCallback(async () => {
    setLoading(true);
    try { setData(await apiFetch(`/api/templates${qs({ search: q, status: filters.status, category: filters.category, language: filters.language, origin: filters.origin, sort, page, limit })}`)); setError(""); } catch (e) { setError(e.message); } finally { setLoading(false); }
  }, [q, filters.status, filters.category, filters.language, filters.origin, sort, page, limit]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { loadStats(); }, [loadStats]);
  useEffect(() => setPage(1), [q, filters.status, filters.category, filters.language, filters.origin, sort, limit]);

  async function sync() {
    setSyncing(true);
    setSyncResult(null);
    try {
      const r = await apiFetch("/api/templates/sync", { method: "POST", body: {} });
      setSyncResult({ ok: true, ...r });
      notify.success(`${r.fetched} templates found: ${r.created} new, ${r.changes.filter((c) => c.from).length} status change(s)`);
    } catch (e) { setSyncResult({ ok: false, error: e.message }); notify.error(e.message); } finally { setSyncing(false); load(); loadStats(); }
  }

  async function act(id, fn, success) {
    setBusyId(id);
    try { await fn(); notify.success(success); } catch (e) { notify.error(e.message); } finally { setBusyId(""); load(); loadStats(); }
  }
  const submit = (t) => act(t._id, () => apiFetch(`/api/templates/${t._id}/submit`, { method: "POST", body: {} }), "Submitted to Meta. Status: pending");
  const refresh = (t) => act(t._id, () => apiFetch(`/api/templates/${t._id}/refresh`, { method: "POST", body: {} }), "Status refreshed");
  async function remove() {
    const t = del;
    setDel(null);
    act(t._id, () => apiFetch(`/api/templates/${t._id}`, { method: "DELETE" }), "Draft deleted");
  }

  const set = (name) => (e) => setFilters((f) => ({ ...f, [name]: e.target.value }));
  const items = data?.items ?? [];
  const bodyOf = (t) => t.components?.find((c) => c.type === "BODY")?.text || "";
  const params = useMemo(() => (view ? templateParameters(view.components) : null), [view]);
  const last = stats?.lastSync;
  const hasFilters = Object.values(filters).some(Boolean);

  return (
    <>
      <PageHeader title="Templates" description="WhatsApp message templates. Only templates approved by Meta can start conversations or be used in campaigns."
        actions={<><Button variant="secondary" icon={RefreshCw} loading={syncing} onClick={sync}>Sync from Meta</Button><Button icon={Plus} href="/templates/new">New template</Button></>} />

      <section className="tm__cards" aria-label="Template summary">
        {CARDS.map(([key, label, tone]) => (
          <button type="button" key={key} className={cn("tm__card", `tm__card--${tone}`, (key === "total" ? !filters.status : filters.status === key) && "is-active")} onClick={() => setFilters((f) => ({ ...f, status: key === "total" ? "" : key }))} aria-pressed={key === "total" ? !filters.status : filters.status === key}>
            <span className="tm__card-label">{label}</span>
            {stats ? <strong className="tm__card-value">{formatNumber(stats[key])}</strong> : <Skeleton height={28} width={40} />}
          </button>
        ))}
      </section>
      {stats && (stats.drafts > 0 || stats.disabled > 0) && <p className="dtable__muted tm__extra">{stats.drafts > 0 && <>{stats.drafts} local draft{stats.drafts === 1 ? "" : "s"} not sent to Meta yet. </>}{stats.disabled > 0 && <>{stats.disabled} disabled or deleted in Meta.</>}</p>}

      <div className={cn("callout tm__sync", last && !last.ok && "callout--danger")} role="status">
        {last ? (last.ok ? <><CheckCircle2 size={16} aria-hidden="true" /> Last sync {timeAgo(last.at)}: {last.fetched} templates, {last.changed} change(s){last.disabled ? `, ${last.disabled} no longer in Meta` : ""}.</> : <><AlertTriangle size={16} aria-hidden="true" /> The last sync ({timeAgo(last.at)}) failed: {last.error}</>) : "Not synced yet. Connect WhatsApp in WhatsApp Settings, then press Sync from Meta."}
      </div>
      {syncResult?.ok && syncResult.changes.length > 0 && (
        <div className="callout callout--ok" style={{ marginBottom: "var(--space-4)" }}><strong>Status changes</strong><ul className="tm__changes">{syncResult.changes.map((c, i) => <li key={i}><code>{c.name}</code> ({c.language}): {c.from ?? "new"} → <strong>{c.to}</strong></li>)}</ul></div>
      )}

      <div className="toolbar">
        <div className="toolbar__search"><input className="form-control" type="search" placeholder="Search templates" aria-label="Search templates" value={filters.search} onChange={set("search")} /></div>
        <select className="form-control" aria-label="Status" value={filters.status} onChange={set("status")}><option value="">All statuses</option><option value="approved">Approved</option><option value="pending">Pending</option><option value="rejected">Rejected</option><option value="paused">Paused</option><option value="disabled">Disabled</option><option value="draft">Local drafts</option></select>
        <select className="form-control" aria-label="Category" value={filters.category} onChange={set("category")}><option value="">All categories</option><option value="MARKETING">Marketing</option><option value="UTILITY">Utility</option><option value="AUTHENTICATION">Authentication</option></select>
        <select className="form-control" aria-label="Language" value={filters.language} onChange={set("language")}><option value="">All languages</option>{(stats?.languages || []).map((l) => <option key={l} value={l}>{l}</option>)}</select>
        {hasFilters && <Button variant="ghost" size="sm" onClick={() => setFilters({ search: "", status: "", category: "", language: "", origin: "" })}>Clear</Button>}
      </div>

      <Card><CardBody>
        <SectionState loading={loading && !data} error={error} onRetry={load} skeletonHeight={44} rows={5} isEmpty={!loading && items.length === 0}
          empty={<EmptyState icon={MessageSquareText} title={hasFilters ? "No templates match" : "No templates yet"} description={hasFilters ? "Try different filters." : "Press Sync from Meta to load your templates, or prepare a new one."} action={!hasFilters && <div className="row"><Button icon={RefreshCw} loading={syncing} onClick={sync}>Sync from Meta</Button><Button variant="secondary" icon={Plus} href="/templates/new">New template</Button></div>} />}>
          <div className="dtable__scroll"><table className="dtable" style={{ minWidth: 900 }}>
            <caption className="sr-only">Message templates</caption>
            <thead><tr><th>Template</th><th>Category</th><th>Language</th><th>Status</th><th>Meta template ID</th><th>Last updated</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{items.map((t) => (
              <tr key={t._id}>
                <td><button type="button" className="dtable__name tm__link" onClick={() => { setView(t); setSamples({}); }}>{t.metaTemplateName}</button><div className="dtable__muted">{bodyOf(t).slice(0, 70)}{bodyOf(t).length > 70 ? "…" : ""}</div></td>
                <td>{t.category}</td><td>{t.language}</td>
                <td><StatusBadge tone={TONE[t.status] || "neutral"}>{LABEL[t.status] || t.status}</StatusBadge>{t.rejectedReason && <div className="dtable__muted">{t.rejectedReason}</div>}{t.submissionError && <div className="dtable__muted tm__err">{t.submissionError}</div>}</td>
                <td className="dtable__muted">{t.metaTemplateId || "Not submitted"}</td>
                <td className="dtable__muted" title={formatDateTime(t.updatedAt)}>{timeAgo(t.updatedAt)}</td>
                <td><div className="dtable__actions">
                  <button type="button" className="icon-btn" aria-label={`Preview ${t.metaTemplateName}`} onClick={() => { setView(t); setSamples({}); }}><Eye size={16} aria-hidden="true" /></button>
                  {t.origin === "local" && t.status === "draft" && !t.metaTemplateId && <>
                    <Link className="icon-btn" href={`/templates/${t._id}/edit`} aria-label={`Edit ${t.metaTemplateName}`}><Pencil size={16} aria-hidden="true" /></Link>
                    <button type="button" className="icon-btn" disabled={busyId === t._id} aria-label={`Submit ${t.metaTemplateName} to Meta`} title="Submit to Meta" onClick={() => submit(t)}><Send size={16} aria-hidden="true" /></button>
                    <button type="button" className="icon-btn icon-btn--danger" aria-label={`Delete ${t.metaTemplateName}`} onClick={() => setDel(t)}><Trash2 size={16} aria-hidden="true" /></button>
                  </>}
                  {t.metaTemplateId && <button type="button" className="icon-btn" disabled={busyId === t._id} aria-label={`Refresh status of ${t.metaTemplateName}`} title="Refresh status from Meta" onClick={() => refresh(t)}><RefreshCw size={16} aria-hidden="true" /></button>}
                </div></td>
              </tr>))}</tbody>
          </table></div>
          <Pagination pagination={data?.pagination} onPage={setPage} onLimit={setLimit} label="templates" />
        </SectionState>
      </CardBody></Card>

      <Modal open={Boolean(view)} title={view?.metaTemplateName ?? ""} size="lg" onClose={() => setView(null)}>
        {view && (
          <div className="tm__view">
            <div className="stack">
              <div className="row"><StatusBadge tone={TONE[view.status]}>{LABEL[view.status] || view.status}</StatusBadge><StatusBadge tone="neutral">{view.category}</StatusBadge><StatusBadge tone="neutral">{view.language}</StatusBadge></div>
              {view.status !== "approved" && <p className="callout callout--warn">{view.status === "draft" ? "This is a local draft. It cannot be sent until Meta approves it." : `This template is ${view.status}. It cannot be used in campaigns.`}</p>}
              <dl className="facts"><div><dt>Meta template ID</dt><dd>{view.metaTemplateId || "Not submitted"}</dd></div><div><dt>Last updated</dt><dd>{formatDateTime(view.updatedAt)}</dd></div>{view.lastSyncedAt && <div><dt>Last synced</dt><dd>{formatDateTime(view.lastSyncedAt)}</dd></div>}</dl>
              {params && (params.header.length + params.body.length > 0) && (
                <div className="stack"><strong>Try sample values</strong>
                  {[["header", params.header], ["body", params.body]].flatMap(([section, names]) => names.map((n) => (
                    <label className="tm__sample" key={`${section}${n}`}><code>{`{{${n}}}`}</code><input className="form-control" value={samples[section]?.[n] || ""} placeholder={section === "header" ? "Header value" : "Body value"} onChange={(e) => setSamples((s) => ({ ...s, [section]: { ...s[section], [n]: e.target.value } }))} /></label>)))}
                </div>
              )}
            </div>
            <TemplatePreview components={view.components} samples={samples} />
          </div>
        )}
      </Modal>
      <ConfirmDialog open={Boolean(del)} title="Delete this draft?" danger confirmLabel="Delete" onClose={() => setDel(null)} onConfirm={remove}><p><strong>{del?.metaTemplateName}</strong> has not been sent to Meta. It will be deleted from this app.</p></ConfirmDialog>
    </>
  );
}
