"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Plus, UserMinus } from "lucide-react";
import PageHeader from "@/components/common/PageHeader";
import Button from "@/components/common/Button";
import { Card, CardBody, CardHeader } from "@/components/common/Card";
import EmptyState from "@/components/common/EmptyState";
import SectionState from "@/components/common/SectionState";
import Pagination from "@/components/common/Pagination";
import Modal from "@/components/common/Modal";
import ConsentBadge from "@/components/contacts/ConsentBadge";
import { useDebounce } from "@/hooks/useDebounce";
import { apiFetch, qs } from "@/lib/api/client";
import { formatNumber } from "@/lib/utils/format";
import { notify } from "@/lib/utils/notify";
import "@/components/contacts/Contacts.css";

export default function GroupDetailView({ id }) {
  const [search, setSearch] = useState("");
  const q = useDebounce(search);
  const [consent, setConsent] = useState("");
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(25);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(new Set());
  const [adding, setAdding] = useState(false);
  const [cand, setCand] = useState({ search: "", items: [], picked: new Set(), loading: false });
  const candQ = useDebounce(cand.search);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try { setData(await apiFetch(`/api/groups/${id}/contacts${qs({ search: q, consent, page, limit })}`)); setError(""); } catch (e) { setError(e.status === 404 ? "This group does not exist." : e.message); } finally { setLoading(false); }
  }, [id, q, consent, page, limit]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setPage(1); setSelected(new Set()); }, [q, consent, limit]);

  useEffect(() => {
    if (!adding) return;
    setCand((c) => ({ ...c, loading: true }));
    apiFetch(`/api/contacts${qs({ search: candQ, limit: 20 })}`).then((r) => setCand((c) => ({ ...c, items: r.items.filter((x) => !(x.groups || []).some((g) => g._id === id)), loading: false }))).catch(() => setCand((c) => ({ ...c, loading: false })));
  }, [adding, candQ, id]);

  async function membership(action, ids, success) {
    setBusy(true);
    try { await apiFetch(`/api/groups/${id}/contacts`, { method: "POST", body: { action, ids } }); notify.success(success); setSelected(new Set()); setAdding(false); setCand({ search: "", items: [], picked: new Set(), loading: false }); await load(); } catch (e) { notify.error(e.message); } finally { setBusy(false); }
  }

  const items = data?.items ?? [];
  const group = data?.group;
  const toggle = (set, setter, v) => { const n = new Set(set); n.has(v) ? n.delete(v) : n.add(v); setter(n); };

  if (error) return <Card><CardBody><SectionState error={error} onRetry={load} /><Button variant="secondary" icon={ArrowLeft} href="/groups">All groups</Button></CardBody></Card>;
  return (
    <>
      <PageHeader title={group?.name ?? "Group"} description={group ? `${formatNumber(group.contactCount)} member${group.contactCount === 1 ? "" : "s"}${group.description ? ` · ${group.description}` : ""}` : undefined}
        actions={<><Button variant="secondary" icon={ArrowLeft} href="/groups">All groups</Button><Button icon={Plus} onClick={() => setAdding(true)}>Add contacts</Button></>} />
      <div className="toolbar">
        <div className="toolbar__search"><input className="form-control" type="search" placeholder="Search members" aria-label="Search members" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
        <select className="form-control" aria-label="Consent" value={consent} onChange={(e) => setConsent(e.target.value)}><option value="">All consent</option><option value="opted_in">Opted in</option><option value="not_set">No consent recorded</option><option value="opted_out">Opted out</option></select>
        {selected.size > 0 && <Button variant="secondary" icon={UserMinus} loading={busy} onClick={() => membership("remove", [...selected], "Removed from group")}>Remove {selected.size} from group</Button>}
      </div>
      <Card><CardBody>
        <SectionState loading={loading && !data} onRetry={load} skeletonHeight={44} rows={4} isEmpty={!loading && items.length === 0} empty={<EmptyState icon={Plus} title="No members" description={q || consent ? "No members match these filters." : "Add contacts to start using this group in campaigns."} action={!q && !consent && <Button icon={Plus} onClick={() => setAdding(true)}>Add contacts</Button>} />}>
          <div className="dtable__scroll"><table className="dtable" style={{ minWidth: 560 }}>
            <caption className="sr-only">Group members</caption>
            <thead><tr><th><input type="checkbox" aria-label="Select all" checked={items.length > 0 && items.every((c) => selected.has(c._id))} onChange={() => setSelected(items.every((c) => selected.has(c._id)) ? new Set() : new Set(items.map((c) => c._id)))} /></th><th>Name</th><th>Phone</th><th>City</th><th>Consent</th></tr></thead>
            <tbody>{items.map((c) => (
              <tr key={c._id} className={selected.has(c._id) ? "is-selected" : undefined}>
                <td><input type="checkbox" aria-label={`Select ${c.name}`} checked={selected.has(c._id)} onChange={() => toggle(selected, setSelected, c._id)} /></td>
                <td><Link className="dtable__name" href={`/contacts/${c._id}`}>{c.name}</Link></td><td>+{c.phoneNumber}</td><td>{c.city || "-"}</td><td><ConsentBadge contact={c} /></td>
              </tr>))}</tbody>
          </table></div>
          <Pagination pagination={data?.pagination} onPage={setPage} onLimit={setLimit} label="members" />
        </SectionState>
      </CardBody></Card>

      <Modal open={adding} title="Add contacts to this group" size="lg" onClose={() => setAdding(false)} closeDisabled={busy}
        footer={<><Button variant="secondary" onClick={() => setAdding(false)} disabled={busy}>Cancel</Button><Button loading={busy} disabled={cand.picked.size === 0} onClick={() => membership("add", [...cand.picked], "Contacts added")}>Add {cand.picked.size || ""} contact{cand.picked.size === 1 ? "" : "s"}</Button></>}>
        <div className="stack">
          <input className="form-control" type="search" placeholder="Search contacts to add" aria-label="Search contacts to add" value={cand.search} onChange={(e) => setCand((c) => ({ ...c, search: e.target.value }))} autoFocus />
          {cand.loading ? <p className="dtable__muted">Searching...</p> : cand.items.length === 0 ? <p className="dtable__muted">No contacts found that are not already in this group.</p> : (
            <div className="dtable__scroll"><table className="dtable" style={{ minWidth: 420 }}><tbody>{cand.items.map((c) => <tr key={c._id}><td style={{ width: 36 }}><input type="checkbox" aria-label={`Select ${c.name}`} checked={cand.picked.has(c._id)} onChange={() => setCand((s) => { const n = new Set(s.picked); n.has(c._id) ? n.delete(c._id) : n.add(c._id); return { ...s, picked: n }; })} /></td><td className="dtable__name">{c.name}</td><td>+{c.phoneNumber}</td><td><ConsentBadge contact={c} /></td></tr>)}</tbody></table></div>
          )}
        </div>
      </Modal>
    </>
  );
}
