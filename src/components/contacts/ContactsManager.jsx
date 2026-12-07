"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, Eye, Pencil, Plus, Search, ShieldOff, Trash2, Upload, Users } from "lucide-react";
import PageHeader from "@/components/common/PageHeader";
import Button from "@/components/common/Button";
import { Card, CardBody } from "@/components/common/Card";
import EmptyState from "@/components/common/EmptyState";
import SectionState from "@/components/common/SectionState";
import Pagination from "@/components/common/Pagination";
import { ConfirmDialog } from "@/components/common/Modal";
import ContactsTabs from "./ContactsTabs";
import ConsentBadge from "./ConsentBadge";
import ContactFormModal from "./ContactFormModal";
import { useDebounce } from "@/hooks/useDebounce";
import { apiFetch, qs } from "@/lib/api/client";
import { notify } from "@/lib/utils/notify";
import "./Contacts.css";

const SORTABLE = [["name", "Name"], ["phoneNumber", "Phone"], ["city", "City"], ["createdAt", "Added"]];

export default function ContactsManager() {
  const [filters, setFilters] = useState({ search: "", status: "", consent: "", group: "", tag: "", city: "" });
  const [sort, setSort] = useState("-createdAt");
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(25);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(new Set());
  const [groups, setGroups] = useState([]);
  const [options, setOptions] = useState({ tags: [], cities: [] });
  const [form, setForm] = useState({ open: false, contact: null });
  const [confirm, setConfirm] = useState(null); // { type: "delete" | "bulk-delete" | "bulk-optout", contact? }
  const [busy, setBusy] = useState(false);
  const [bulkGroup, setBulkGroup] = useState("");
  const [bulkTag, setBulkTag] = useState("");

  const search = useDebounce(filters.search);
  const query = useMemo(() => ({ search, status: filters.status, consent: filters.consent, group: filters.group, tag: filters.tag, city: filters.city, sort, page, limit }), [search, filters.status, filters.consent, filters.group, filters.tag, filters.city, sort, page, limit]);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setData(await apiFetch(`/api/contacts${qs(query)}`));
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [query]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { setPage(1); setSelected(new Set()); }, [search, filters.status, filters.consent, filters.group, filters.tag, filters.city, limit]);
  useEffect(() => {
    apiFetch("/api/groups?limit=100").then((r) => setGroups(r.items)).catch(() => {});
    apiFetch("/api/contacts?options=1").then(setOptions).catch(() => {});
  }, []);

  const items = data?.items ?? [];
  const allSelected = items.length > 0 && items.every((c) => selected.has(c._id));
  const toggle = (id) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const setFilter = (name) => (e) => setFilters((f) => ({ ...f, [name]: e.target.value }));
  const sortBy = (field) => setSort((s) => (s === field ? `-${field}` : field));
  const sortIcon = (field) => (sort === field ? <ArrowUp size={12} aria-hidden="true" /> : sort === `-${field}` ? <ArrowDown size={12} aria-hidden="true" /> : null);
  const hasFilters = Object.values(filters).some(Boolean);

  async function run(fn, success) {
    setBusy(true);
    try {
      await fn();
      if (success) notify.success(success);
      setSelected(new Set());
      setConfirm(null);
      await load();
      apiFetch("/api/groups?limit=100").then((r) => setGroups(r.items)).catch(() => {});
    } catch (e) {
      notify.error(e.message);
    } finally {
      setBusy(false);
    }
  }
  const bulk = (body) => apiFetch("/api/contacts/bulk", { method: "POST", body: { ids: [...selected], ...body } });

  return (
    <>
      <PageHeader title="Contacts" description="People you can message on WhatsApp. Only contacts who agreed to receive messages are ever included in campaigns."
        actions={<><Button variant="secondary" icon={Upload} href="/contacts/import">Import</Button><Button icon={Plus} onClick={() => setForm({ open: true, contact: null })}>Add contact</Button></>} />
      <ContactsTabs />

      <div className="toolbar" role="search">
        <div className="toolbar__search"><input className="form-control" type="search" placeholder="Search name, phone, email or city" aria-label="Search contacts" value={filters.search} onChange={setFilter("search")} /></div>
        <select className="form-control" aria-label="Consent" value={filters.consent} onChange={setFilter("consent")}><option value="">All consent</option><option value="opted_in">Opted in</option><option value="not_set">No consent recorded</option><option value="opted_out">Opted out</option></select>
        <select className="form-control" aria-label="Status" value={filters.status} onChange={setFilter("status")}><option value="">Active + inactive</option><option value="active">Active</option><option value="inactive">Inactive</option><option value="blocked">Blocked</option><option value="unsubscribed">Unsubscribed</option><option value="archived">Archived</option></select>
        <select className="form-control" aria-label="Group" value={filters.group} onChange={setFilter("group")}><option value="">All groups</option>{groups.map((g) => <option key={g._id} value={g._id}>{g.name}</option>)}</select>
        <select className="form-control" aria-label="Tag" value={filters.tag} onChange={setFilter("tag")}><option value="">All tags</option>{options.tags.map((t) => <option key={t} value={t}>{t}</option>)}</select>
        <select className="form-control" aria-label="City" value={filters.city} onChange={setFilter("city")}><option value="">All cities</option>{options.cities.map((c) => <option key={c} value={c}>{c}</option>)}</select>
        {hasFilters && <Button variant="ghost" size="sm" onClick={() => setFilters({ search: "", status: "", consent: "", group: "", tag: "", city: "" })}>Clear filters</Button>}
      </div>

      {selected.size > 0 && (
        <div className="bulkbar" role="region" aria-label="Bulk actions">
          <span className="bulkbar__count">{selected.size} selected</span>
          <select className="form-control" aria-label="Choose group" value={bulkGroup} onChange={(e) => setBulkGroup(e.target.value)}><option value="">Group...</option>{groups.map((g) => <option key={g._id} value={g._id}>{g.name}</option>)}</select>
          <Button size="sm" variant="secondary" disabled={!bulkGroup || busy} onClick={() => run(() => bulk({ action: "add_to_group", groupId: bulkGroup }), "Added to group")}>Add to group</Button>
          <Button size="sm" variant="secondary" disabled={!bulkGroup || busy} onClick={() => run(() => bulk({ action: "remove_from_group", groupId: bulkGroup }), "Removed from group")}>Remove from group</Button>
          <input className="form-control" aria-label="Tag" placeholder="Tag" value={bulkTag} onChange={(e) => setBulkTag(e.target.value)} style={{ width: 120 }} />
          <Button size="sm" variant="secondary" disabled={!bulkTag.trim() || busy} onClick={() => run(() => bulk({ action: "add_tag", tag: bulkTag }), "Tag added")}>Add tag</Button>
          <Button size="sm" variant="secondary" icon={ShieldOff} disabled={busy} onClick={() => setConfirm({ type: "bulk-optout" })}>Opt out</Button>
          <Button size="sm" variant="danger" icon={Trash2} disabled={busy} onClick={() => setConfirm({ type: "bulk-delete" })}>Delete</Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
        </div>
      )}

      <Card>
        <CardBody>
          <SectionState loading={loading && !data} error={error} onRetry={load} skeletonHeight={44} rows={6} isEmpty={!loading && items.length === 0}
            empty={hasFilters ? <EmptyState icon={Search} title="No contacts match" description="Try a different search or clear the filters." action={<Button variant="secondary" onClick={() => setFilters({ search: "", status: "", consent: "", group: "", tag: "", city: "" })}>Clear filters</Button>} /> : <EmptyState icon={Users} title="No contacts yet" description="Add your first contact or import a CSV or Excel file." action={<div className="row"><Button icon={Plus} onClick={() => setForm({ open: true, contact: null })}>Add contact</Button><Button variant="secondary" icon={Upload} href="/contacts/import">Import</Button></div>} />}>
            <div className="dtable__scroll" aria-busy={loading}>
              <table className="dtable">
                <caption className="sr-only">Contacts</caption>
                <thead><tr>
                  <th scope="col"><input type="checkbox" aria-label="Select all on this page" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(items.map((c) => c._id)))} /></th>
                  {SORTABLE.map(([f, label]) => <th key={f} scope="col" aria-sort={sort === f ? "ascending" : sort === `-${f}` ? "descending" : "none"}><button type="button" className="dtable__sort" onClick={() => sortBy(f)}>{label}{sortIcon(f)}</button></th>)}
                  <th scope="col">Groups</th><th scope="col">Consent</th><th scope="col"><span className="sr-only">Actions</span></th>
                </tr></thead>
                <tbody>
                  {items.map((c) => (
                    <tr key={c._id} className={selected.has(c._id) ? "is-selected" : undefined}>
                      <td><input type="checkbox" aria-label={`Select ${c.name}`} checked={selected.has(c._id)} onChange={() => toggle(c._id)} /></td>
                      <td><Link className="dtable__name" href={`/contacts/${c._id}`}>{c.name}</Link>{c.email && <div className="dtable__muted">{c.email}</div>}</td>
                      <td>+{c.phoneNumber}</td>
                      <td>{c.city || <span className="dtable__muted">-</span>}</td>
                      <td className="dtable__muted">{new Date(c.createdAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}</td>
                      <td><div className="chips">{(c.groups || []).slice(0, 3).map((g) => <span className="chip" key={g._id}>{g.name}</span>)}{(c.groups || []).length > 3 && <span className="chip">+{c.groups.length - 3}</span>}</div></td>
                      <td><ConsentBadge contact={c} /></td>
                      <td><div className="dtable__actions">
                        <Link className="icon-btn" href={`/contacts/${c._id}`} aria-label={`View ${c.name}`}><Eye size={16} aria-hidden="true" /></Link>
                        <button type="button" className="icon-btn" onClick={() => setForm({ open: true, contact: c })} aria-label={`Edit ${c.name}`}><Pencil size={16} aria-hidden="true" /></button>
                        <button type="button" className="icon-btn icon-btn--danger" onClick={() => setConfirm({ type: "delete", contact: c })} aria-label={`Delete ${c.name}`}><Trash2 size={16} aria-hidden="true" /></button>
                      </div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination pagination={data?.pagination} onPage={setPage} onLimit={setLimit} label="contacts" />
          </SectionState>
        </CardBody>
      </Card>

      <ContactFormModal open={form.open} contact={form.contact} groups={groups} onClose={() => setForm({ open: false, contact: null })} onSaved={() => { load(); apiFetch("/api/groups?limit=100").then((r) => setGroups(r.items)).catch(() => {}); }} />

      <ConfirmDialog open={confirm?.type === "delete"} title="Delete contact?" danger confirmLabel="Delete" loading={busy} onClose={() => setConfirm(null)}
        onConfirm={() => run(async () => { const r = await apiFetch(`/api/contacts/${confirm.contact._id}`, { method: "DELETE" }); if (r.archived) notify.info("Archived instead: this contact has message history"); }, "Contact removed")}>
        <p><strong>{confirm?.contact?.name}</strong> will be removed. If they have message history they are archived instead, so your records stay complete.</p>
      </ConfirmDialog>
      <ConfirmDialog open={confirm?.type === "bulk-delete"} title={`Delete ${selected.size} contact${selected.size === 1 ? "" : "s"}?`} danger confirmLabel={`Delete ${selected.size}`} loading={busy} onClose={() => setConfirm(null)}
        onConfirm={() => run(async () => { const r = await bulk({ action: "delete", confirm: true }); notify.info(`${r.deleted} deleted, ${r.archived} archived (had message history)`); })}>
        <p>This removes the selected contacts from your list. Contacts with message history are archived instead of deleted. This cannot be undone for contacts without history.</p>
      </ConfirmDialog>
      <ConfirmDialog open={confirm?.type === "bulk-optout"} title={`Opt out ${selected.size} contact${selected.size === 1 ? "" : "s"}?`} danger confirmLabel="Opt out" loading={busy} onClose={() => setConfirm(null)}
        onConfirm={() => run(() => bulk({ action: "opt_out", reason: "Bulk opt-out by admin" }), "Contacts opted out")}>
        <p>They will be added to the suppression list and will never receive campaigns unless you remove them from it and record new consent.</p>
      </ConfirmDialog>
    </>
  );
}
