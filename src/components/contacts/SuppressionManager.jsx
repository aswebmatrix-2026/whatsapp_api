"use client";

import { useCallback, useEffect, useState } from "react";
import { ShieldOff } from "lucide-react";
import PageHeader from "@/components/common/PageHeader";
import Button from "@/components/common/Button";
import { Card, CardBody, CardHeader } from "@/components/common/Card";
import EmptyState from "@/components/common/EmptyState";
import SectionState from "@/components/common/SectionState";
import Pagination from "@/components/common/Pagination";
import Modal from "@/components/common/Modal";
import Input from "@/components/forms/Input";
import Textarea from "@/components/forms/Textarea";
import Checkbox from "@/components/forms/Checkbox";
import Link from "next/link";
import ContactsTabs from "./ContactsTabs";
import { useDebounce } from "@/hooks/useDebounce";
import { apiFetch, qs, ApiError } from "@/lib/api/client";
import { formatDateTime } from "@/lib/utils/format";
import { notify } from "@/lib/utils/notify";
import "./Contacts.css";

const SOURCE = { manual: "Added by admin", whatsapp_reply: "Replied STOP", link: "Unsubscribe link", import: "Import", api: "API" };

export default function SuppressionManager() {
  const [search, setSearch] = useState("");
  const q = useDebounce(search);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(25);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [add, setAdd] = useState({ open: false, phone: "", cc: "", reason: "", error: "" });
  const [remove, setRemove] = useState(null);
  const [removeNote, setRemoveNote] = useState("");
  const [removeConfirm, setRemoveConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try { setData(await apiFetch(`/api/suppression${qs({ search: q, page, limit })}`)); setError(""); } catch (e) { setError(e.message); } finally { setLoading(false); }
  }, [q, page, limit]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => setPage(1), [q, limit]);

  async function submitAdd(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await apiFetch("/api/suppression", { method: "POST", body: { phoneNumber: add.phone, countryCode: add.cc || undefined, reason: add.reason || undefined } });
      notify.success("Number added to the suppression list");
      setAdd({ open: false, phone: "", cc: "", reason: "", error: "" });
      load();
    } catch (err) { setAdd((s) => ({ ...s, error: err instanceof ApiError ? err.message : "Could not add the number" })); } finally { setBusy(false); }
  }

  async function submitRemove() {
    setBusy(true);
    try {
      await apiFetch(`/api/suppression/${remove.phoneNumber}`, { method: "DELETE", body: { confirm: true, note: removeNote || undefined } });
      notify.success("Removed. Record a new opt-in before messaging this contact.");
      setRemove(null); setRemoveNote(""); setRemoveConfirm(false);
      load();
    } catch (err) { notify.error(err.message); } finally { setBusy(false); }
  }

  const items = data?.items ?? [];
  return (
    <>
      <PageHeader title="Suppression list" description="Numbers that must never be messaged. Anyone who opts out, or replies STOP, is added automatically." actions={<Button icon={ShieldOff} onClick={() => setAdd((s) => ({ ...s, open: true }))}>Add number</Button>} />
      <ContactsTabs />
      {data?.blockedContacts > 0 && <p className="callout" style={{ marginBottom: "var(--space-4)" }}>{data.blockedContacts} blocked contact{data.blockedContacts === 1 ? " is" : "s are"} also never messaged. <Link href="/contacts" style={{ color: "var(--color-primary)" }}>View contacts</Link> and filter by status "Blocked".</p>}
      <div className="toolbar"><div className="toolbar__search"><input className="form-control" type="search" placeholder="Search by number" aria-label="Search suppression list" value={search} onChange={(e) => setSearch(e.target.value)} /></div></div>
      <Card>
        <CardBody>
          <SectionState loading={loading && !data} error={error} onRetry={load} skeletonHeight={44} rows={4} isEmpty={!loading && items.length === 0} empty={<EmptyState icon={ShieldOff} title="Nobody is suppressed" description="People who opt out or reply STOP will appear here and are never included in campaigns." />}>
            <div className="dtable__scroll"><table className="dtable" style={{ minWidth: 620 }}>
              <caption className="sr-only">Suppression list</caption>
              <thead><tr><th>Number</th><th>Contact</th><th>How</th><th>Since</th><th>Reason</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>{items.map((i) => (
                <tr key={i._id}>
                  <td>+{i.phoneNumber}</td>
                  <td>{i.contactId ? <Link className="dtable__name" href={`/contacts/${i.contactId}`}>{i.contactName}</Link> : <span className="dtable__muted">Not a contact</span>}</td>
                  <td>{SOURCE[i.source] || i.source}</td>
                  <td className="dtable__muted">{formatDateTime(i.unsubscribedAt)}</td>
                  <td className="dtable__muted">{i.reason || "-"}</td>
                  <td><div className="dtable__actions"><Button size="sm" variant="secondary" onClick={() => setRemove(i)}>Remove</Button></div></td>
                </tr>))}</tbody>
            </table></div>
            <Pagination pagination={data?.pagination} onPage={setPage} onLimit={setLimit} label="numbers" />
          </SectionState>
        </CardBody>
      </Card>

      <Modal open={add.open} title="Add number to suppression list" onClose={() => setAdd((s) => ({ ...s, open: false }))} closeDisabled={busy} footer={<><Button variant="secondary" onClick={() => setAdd((s) => ({ ...s, open: false }))} disabled={busy}>Cancel</Button><Button type="submit" form="supp-form" loading={busy}>Add</Button></>}>
        <form id="supp-form" className="stack" onSubmit={submitAdd}>
          {add.error && <p className="cform__error" role="alert">{add.error}</p>}
          <Input id="sp-phone" label="Phone number" value={add.phone} onChange={(e) => setAdd((s) => ({ ...s, phone: e.target.value }))} placeholder="98765 43210 or +44 7700 900123" required />
          <Input id="sp-cc" label="Country code (optional)" value={add.cc} onChange={(e) => setAdd((s) => ({ ...s, cc: e.target.value }))} placeholder="91" />
          <Textarea id="sp-reason" label="Reason" rows={2} value={add.reason} onChange={(e) => setAdd((s) => ({ ...s, reason: e.target.value }))} maxLength={300} />
        </form>
      </Modal>

      <Modal open={Boolean(remove)} title="Remove from suppression list" onClose={() => setRemove(null)} closeDisabled={busy} footer={<><Button variant="secondary" onClick={() => setRemove(null)} disabled={busy}>Cancel</Button><Button loading={busy} disabled={!removeConfirm} onClick={submitRemove}>Remove</Button></>}>
        <div className="stack">
          <p className="callout callout--warn">+{remove?.phoneNumber} will no longer be blocked, but is NOT opted in. Record new consent on the contact page before messaging.</p>
          <Textarea id="rm-note" label="Why? (kept in history)" rows={2} value={removeNote} onChange={(e) => setRemoveNote(e.target.value)} maxLength={200} />
          <Checkbox id="rm-confirm" label="This person asked to hear from us again" checked={removeConfirm} onChange={(e) => setRemoveConfirm(e.target.checked)} />
        </div>
      </Modal>
    </>
  );
}
