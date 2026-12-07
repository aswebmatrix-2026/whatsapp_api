"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Pencil, ShieldCheck, ShieldOff, Trash2, X } from "lucide-react";
import PageHeader from "@/components/common/PageHeader";
import Button from "@/components/common/Button";
import { Card, CardBody, CardHeader } from "@/components/common/Card";
import SectionState from "@/components/common/SectionState";
import StatusBadge from "@/components/common/StatusBadge";
import Modal, { ConfirmDialog } from "@/components/common/Modal";
import Select from "@/components/forms/Select";
import Input from "@/components/forms/Input";
import Textarea from "@/components/forms/Textarea";
import Checkbox from "@/components/forms/Checkbox";
import ConsentBadge from "./ConsentBadge";
import ContactFormModal, { CONSENT_SOURCES } from "./ContactFormModal";
import { apiFetch, ApiError } from "@/lib/api/client";
import { formatDateTime, timeAgo } from "@/lib/utils/format";
import { notify } from "@/lib/utils/notify";
import "./Contacts.css";

export default function ContactDetailView({ id }) {
  const router = useRouter();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [groups, setGroups] = useState([]);
  const [modal, setModal] = useState(null); // edit | optin | optout | unsuppress | delete
  const [busy, setBusy] = useState(false);
  const [optIn, setOptIn] = useState({ source: "website", consentedAt: "", note: "", confirm: false });
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);
  const [formError, setFormError] = useState("");
  const [addGroup, setAddGroup] = useState("");

  const load = useCallback(async () => {
    try {
      setData(await apiFetch(`/api/contacts/${id}`));
      setError("");
    } catch (e) {
      setError(e.status === 404 ? "This contact does not exist (it may have been deleted)." : e.message);
    }
  }, [id]);
  useEffect(() => { load(); apiFetch("/api/groups?limit=100").then((r) => setGroups(r.items)).catch(() => {}); }, [load]);

  async function act(fn, success) {
    setBusy(true);
    setFormError("");
    try {
      await fn();
      notify.success(success);
      setModal(null);
      setConfirmReset(false);
      await load();
    } catch (e) {
      setFormError(e instanceof ApiError ? Object.values(e.fields || {})[0] || e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }
  const consent = (body) => apiFetch(`/api/contacts/${id}/consent`, { method: "POST", body });
  const patchGroups = (groupIds) => apiFetch(`/api/contacts/${id}`, { method: "PATCH", body: { groups: groupIds } });

  if (error) return <Card><CardBody><SectionState error={error} onRetry={load} /><div className="row"><Button variant="secondary" icon={ArrowLeft} href="/contacts">Back to contacts</Button></div></CardBody></Card>;
  if (!data) return <SectionState loading skeletonHeight={120} rows={4} />;

  const { contact: c, activity, messages, suppression, eligibility } = data;
  const memberGroups = c.groups || [];
  const customVars = Object.entries(c.customFields || {});
  const archived = c.status === "archived";

  return (
    <>
      <PageHeader title={c.name} description={`+${c.phoneNumber}`}
        actions={<><Button variant="secondary" icon={ArrowLeft} href="/contacts">All contacts</Button>{!archived && <Button variant="secondary" icon={Pencil} onClick={() => setModal("edit")}>Edit</Button>}<Button variant="danger" icon={Trash2} onClick={() => setModal("delete")}>Delete</Button></>} />

      <div className="detail">
        <div className="detail__col">
          <Card aria-labelledby="consent-title">
            <CardHeader titleId="consent-title" title="WhatsApp consent" action={<ConsentBadge contact={c} />} />
            <CardBody>
              <div className="stack">
                {eligibility.ok ? <p className="callout callout--ok">This contact can receive campaigns.</p> : <p className="callout callout--warn">Not included in campaigns: {eligibility.reason}.</p>}
                <dl className="facts">
                  <div><dt>Status</dt><dd>{c.whatsappOptIn ? "Opted in" : c.optOutAt ? "Opted out" : "No consent recorded"}</dd></div>
                  <div><dt>Source</dt><dd>{CONSENT_SOURCES.find((s) => s.value === c.optInSource)?.label || (c.optInSource ?? "-")}</dd></div>
                  <div><dt>Consent given</dt><dd>{c.optInAt ? formatDateTime(c.optInAt) : "-"}</dd></div>
                  <div><dt>Opted out</dt><dd>{c.optOutAt ? formatDateTime(c.optOutAt) : "-"}</dd></div>
                </dl>
                {c.consentNote && <p className="dtable__muted">Proof: {c.consentNote}</p>}
                {suppression && <p className="callout callout--danger">On the suppression list since {formatDateTime(suppression.at)}{suppression.reason ? `: ${suppression.reason}` : ""}.</p>}
                <div className="row">
                  {suppression ? <Button variant="secondary" icon={ShieldCheck} onClick={() => setModal("unsuppress")}>Remove from suppression list</Button>
                    : !archived && c.status !== "blocked" && (<>
                      {!c.whatsappOptIn && <Button icon={ShieldCheck} onClick={() => setModal("optin")}>Record opt-in</Button>}
                      <Button variant="secondary" icon={ShieldOff} onClick={() => setModal("optout")}>Opt out</Button>
                    </>)}
                </div>
              </div>
            </CardBody>
          </Card>

          <Card aria-labelledby="activity-title">
            <CardHeader titleId="activity-title" title="Activity history" subtitle="Everything that changed on this contact" />
            <CardBody>
              {activity.length === 0 ? <p className="dtable__muted">No activity recorded yet.</p> : (
                <ul className="timeline">{activity.map((a, i) => <li key={i}><span className={`timeline__dot timeline__dot--${a.tone}`} aria-hidden="true" /><div><p className="timeline__text">{a.description}</p><p className="timeline__time">{timeAgo(a.createdAt)} · {formatDateTime(a.createdAt)}</p></div></li>)}</ul>
              )}
            </CardBody>
          </Card>

          <Card aria-labelledby="msgs-title">
            <CardHeader titleId="msgs-title" title="Recent messages" />
            <CardBody>
              {messages.length === 0 ? <p className="dtable__muted">No messages sent or received yet.</p> : (
                <div className="dtable__scroll"><table className="dtable" style={{ minWidth: 420 }}><thead><tr><th>When</th><th>Direction</th><th>Type</th><th>Status</th></tr></thead>
                  <tbody>{messages.map((m, i) => <tr key={i}><td>{formatDateTime(m.timestamp)}</td><td>{m.direction}</td><td>{m.messageType}</td><td><StatusBadge tone={m.status === "failed" ? "danger" : m.status === "read" || m.status === "delivered" ? "success" : "neutral"}>{m.status}</StatusBadge>{m.errorMessage && <div className="dtable__muted">{m.errorMessage}</div>}</td></tr>)}</tbody></table></div>
              )}
            </CardBody>
          </Card>
        </div>

        <div className="detail__col">
          <Card aria-labelledby="details-title">
            <CardHeader titleId="details-title" title="Details" />
            <CardBody>
              <dl className="facts">
                <div><dt>Email</dt><dd>{c.email || "-"}</dd></div>
                <div><dt>City</dt><dd>{c.city || "-"}</dd></div>
                <div><dt>Country code</dt><dd>+{c.countryCode}</dd></div>
                <div><dt>Status</dt><dd style={{ textTransform: "capitalize" }}>{c.status}</dd></div>
                <div><dt>Added</dt><dd>{formatDateTime(c.createdAt)}</dd></div>
                <div><dt>Tags</dt><dd><div className="chips">{c.tags?.length ? c.tags.map((t) => <span className="chip" key={t}>{t}</span>) : "-"}</div></dd></div>
              </dl>
            </CardBody>
          </Card>

          <Card aria-labelledby="groups-title">
            <CardHeader titleId="groups-title" title="Groups" subtitle="A contact can be in several groups" />
            <CardBody>
              <div className="stack">
                <div className="chips">{memberGroups.length === 0 && <span className="dtable__muted">Not in any group.</span>}
                  {memberGroups.map((g) => <span className="chip chip--removable" key={g._id}><Link href={`/groups/${g._id}`}>{g.name}</Link><button type="button" aria-label={`Remove from ${g.name}`} onClick={() => act(() => patchGroups(memberGroups.filter((x) => x._id !== g._id).map((x) => x._id)), "Removed from group")}><X size={12} aria-hidden="true" /></button></span>)}</div>
                {!archived && (
                  <div className="row">
                    <select className="form-control" style={{ width: "auto" }} aria-label="Add to group" value={addGroup} onChange={(e) => setAddGroup(e.target.value)}><option value="">Add to group...</option>{groups.filter((g) => !memberGroups.some((m) => m._id === g._id)).map((g) => <option key={g._id} value={g._id}>{g.name}</option>)}</select>
                    <Button size="sm" variant="secondary" disabled={!addGroup || busy} onClick={() => act(async () => { await patchGroups([...memberGroups.map((x) => x._id), addGroup]); setAddGroup(""); }, "Added to group")}>Add</Button>
                  </div>
                )}
              </div>
            </CardBody>
          </Card>

          <Card aria-labelledby="vars-title">
            <CardHeader titleId="vars-title" title="Message variables" subtitle="What {{variables}} resolve to for this contact" />
            <CardBody>
              <ul className="vars">
                {["name", "phoneNumber", "email", "city"].map((v) => <li key={v}><code>{`{{${v}}}`}</code> {c[v] ? c[v] : <span className="vars__missing">empty - messages using it need a fallback like {`{{${v}|there}}`}</span>}</li>)}
                {customVars.map(([k, val]) => <li key={k}><code>{`{{${k}}}`}</code> {val}</li>)}
              </ul>
            </CardBody>
          </Card>
        </div>
      </div>

      <ContactFormModal open={modal === "edit"} contact={c} groups={groups} onClose={() => setModal(null)} onSaved={load} />

      <Modal open={modal === "optin"} title="Record WhatsApp opt-in" onClose={() => setModal(null)} closeDisabled={busy}
        footer={<><Button variant="secondary" onClick={() => setModal(null)} disabled={busy}>Cancel</Button><Button loading={busy} disabled={!optIn.confirm} onClick={() => act(() => consent({ action: "opt_in", source: optIn.source, consentedAt: optIn.consentedAt || undefined, note: optIn.note || undefined, confirm: true }), "Opt-in recorded")}>Record opt-in</Button></>}>
        <div className="stack">
          {formError && <p className="cform__error" role="alert">{formError}</p>}
          <p className="callout callout--warn">Only record this if the person clearly agreed to receive WhatsApp messages from you. It is saved in their history.</p>
          <Select id="oi-source" label="How did they agree?" value={optIn.source} onChange={(e) => setOptIn((s) => ({ ...s, source: e.target.value }))} options={CONSENT_SOURCES} />
          <Input id="oi-date" label="Date of consent" type="date" max={new Date().toISOString().slice(0, 10)} value={optIn.consentedAt} onChange={(e) => setOptIn((s) => ({ ...s, consentedAt: e.target.value }))} hint="Leave empty for today" />
          <Textarea id="oi-note" label="Proof / note" rows={2} maxLength={300} value={optIn.note} onChange={(e) => setOptIn((s) => ({ ...s, note: e.target.value }))} placeholder="e.g. Replied YES to our message on 3 March" />
          <Checkbox id="oi-confirm" label="I confirm I have a record of this consent" checked={optIn.confirm} onChange={(e) => setOptIn((s) => ({ ...s, confirm: e.target.checked }))} />
        </div>
      </Modal>

      <ConfirmDialog open={modal === "optout"} title="Opt this contact out?" danger confirmLabel="Opt out" loading={busy} onClose={() => setModal(null)} onConfirm={() => act(() => consent({ action: "opt_out", reason: reason || undefined }), "Contact opted out")}>
        <div className="stack"><p>{c.name} will be added to the suppression list and will not receive campaigns.</p><Input id="oo-reason" label="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></div>
      </ConfirmDialog>

      <Modal open={modal === "unsuppress"} title="Remove from suppression list" onClose={() => setModal(null)} closeDisabled={busy}
        footer={<><Button variant="secondary" onClick={() => setModal(null)} disabled={busy}>Cancel</Button><Button loading={busy} disabled={!confirmReset} onClick={() => act(() => apiFetch(`/api/suppression/${c.phoneNumber}`, { method: "DELETE", body: { confirm: true, note: note || undefined } }), "Removed from suppression list")}>Remove</Button></>}>
        <div className="stack">
          {formError && <p className="cform__error" role="alert">{formError}</p>}
          <p className="callout callout--warn">Removing the number does not give consent back. You must record a new opt-in afterwards.</p>
          <Textarea id="us-note" label="Why? (kept in history)" rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
          <Checkbox id="us-confirm" label="This person asked to hear from us again" checked={confirmReset} onChange={(e) => setConfirmReset(e.target.checked)} />
        </div>
      </Modal>

      <ConfirmDialog open={modal === "delete"} title="Delete contact?" danger confirmLabel="Delete" loading={busy} onClose={() => setModal(null)}
        onConfirm={async () => { setBusy(true); try { const r = await apiFetch(`/api/contacts/${id}`, { method: "DELETE" }); notify.success(r.archived ? "Archived (message history kept)" : "Contact deleted"); router.replace("/contacts"); } catch (e) { notify.error(e.message); setBusy(false); } }}>
        <p>{c.name} will be removed. Contacts with message history are archived instead.</p>
      </ConfirmDialog>
    </>
  );
}
