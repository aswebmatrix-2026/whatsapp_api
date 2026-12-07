"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Pencil, Plus, Trash2, UsersRound } from "lucide-react";
import PageHeader from "@/components/common/PageHeader";
import Button from "@/components/common/Button";
import { Card, CardBody } from "@/components/common/Card";
import EmptyState from "@/components/common/EmptyState";
import SectionState from "@/components/common/SectionState";
import Pagination from "@/components/common/Pagination";
import Modal, { ConfirmDialog } from "@/components/common/Modal";
import Input from "@/components/forms/Input";
import Textarea from "@/components/forms/Textarea";
import { useDebounce } from "@/hooks/useDebounce";
import { apiFetch, qs, ApiError } from "@/lib/api/client";
import { formatNumber } from "@/lib/utils/format";
import { notify } from "@/lib/utils/notify";
import "@/components/contacts/Contacts.css";

export default function GroupsManager() {
  const [search, setSearch] = useState("");
  const q = useDebounce(search);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(25);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(null); // { id?, name, description }
  const [formErrors, setFormErrors] = useState({});
  const [del, setDel] = useState(null);
  const [delError, setDelError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try { setData(await apiFetch(`/api/groups${qs({ search: q, page, limit })}`)); setError(""); } catch (e) { setError(e.message); } finally { setLoading(false); }
  }, [q, page, limit]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => setPage(1), [q, limit]);

  async function save(e) {
    e.preventDefault();
    if (!form.name.trim()) return setFormErrors({ name: "Group name is required" });
    setBusy(true);
    try {
      await apiFetch(form.id ? `/api/groups/${form.id}` : "/api/groups", { method: form.id ? "PATCH" : "POST", body: { name: form.name.trim(), description: form.description.trim() } });
      notify.success(form.id ? "Group renamed" : "Group created");
      setForm(null); setFormErrors({}); load();
    } catch (err) { setFormErrors({ name: err instanceof ApiError ? (err.status === 409 ? "A group with this name already exists" : err.message) : "Could not save" }); } finally { setBusy(false); }
  }

  async function remove() {
    setBusy(true);
    setDelError("");
    try { await apiFetch(`/api/groups/${del._id}`, { method: "DELETE" }); notify.success("Group deleted. Its contacts were kept."); setDel(null); load(); } catch (err) { setDelError(err.message); } finally { setBusy(false); }
  }

  const items = data?.items ?? [];
  return (
    <>
      <PageHeader title="Groups" description="Organise contacts into groups to choose who receives a campaign." actions={<Button icon={Plus} onClick={() => setForm({ name: "", description: "" })}>New group</Button>} />
      <div className="toolbar"><div className="toolbar__search"><input className="form-control" type="search" placeholder="Search groups" aria-label="Search groups" value={search} onChange={(e) => setSearch(e.target.value)} /></div></div>
      <Card><CardBody>
        <SectionState loading={loading && !data} error={error} onRetry={load} skeletonHeight={44} rows={4} isEmpty={!loading && items.length === 0} empty={<EmptyState icon={UsersRound} title={q ? "No groups match" : "No groups yet"} description="Create a group such as Customers or VIP, then add contacts to it." action={!q && <Button icon={Plus} onClick={() => setForm({ name: "", description: "" })}>New group</Button>} />}>
          <div className="dtable__scroll"><table className="dtable" style={{ minWidth: 600 }}>
            <caption className="sr-only">Groups</caption>
            <thead><tr><th>Group</th><th>Members</th><th>Can receive campaigns</th><th>Created</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{items.map((g) => (
              <tr key={g._id}>
                <td><Link className="dtable__name" href={`/groups/${g._id}`}>{g.name}</Link>{g.description && <div className="dtable__muted">{g.description}</div>}</td>
                <td>{formatNumber(g.contactCount)}</td>
                <td>{formatNumber(g.eligibleCount)} <span className="dtable__muted">opted in</span></td>
                <td className="dtable__muted">{new Date(g.createdAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}</td>
                <td><div className="dtable__actions">
                  <button type="button" className="icon-btn" aria-label={`Rename ${g.name}`} onClick={() => setForm({ id: g._id, name: g.name, description: g.description || "" })}><Pencil size={16} aria-hidden="true" /></button>
                  <button type="button" className="icon-btn icon-btn--danger" aria-label={`Delete ${g.name}`} onClick={() => { setDel(g); setDelError(""); }}><Trash2 size={16} aria-hidden="true" /></button>
                </div></td>
              </tr>))}</tbody>
          </table></div>
          <Pagination pagination={data?.pagination} onPage={setPage} onLimit={setLimit} label="groups" />
        </SectionState>
      </CardBody></Card>

      <Modal open={Boolean(form)} title={form?.id ? "Rename group" : "New group"} onClose={() => setForm(null)} closeDisabled={busy} footer={<><Button variant="secondary" onClick={() => setForm(null)} disabled={busy}>Cancel</Button><Button type="submit" form="group-form" loading={busy}>{form?.id ? "Save" : "Create group"}</Button></>}>
        <form id="group-form" className="stack" onSubmit={save} noValidate>
          <Input id="g-name" label="Name" value={form?.name ?? ""} onChange={(e) => { setForm((f) => ({ ...f, name: e.target.value })); setFormErrors({}); }} error={formErrors.name} maxLength={80} autoFocus required />
          <Textarea id="g-desc" label="Description (optional)" rows={2} value={form?.description ?? ""} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} maxLength={300} />
        </form>
      </Modal>
      <ConfirmDialog open={Boolean(del)} title="Delete group?" danger confirmLabel="Delete group" loading={busy} onClose={() => setDel(null)} onConfirm={remove}>
        <div className="stack"><p>The group <strong>{del?.name}</strong> will be deleted. Its {formatNumber(del?.contactCount ?? 0)} contact(s) are <strong>kept</strong>; they just leave this group.</p>{delError && <p className="cform__error" role="alert">{delError}</p>}</div>
      </ConfirmDialog>
    </>
  );
}
