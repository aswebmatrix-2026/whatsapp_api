"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight } from "lucide-react";
import PageHeader from "@/components/common/PageHeader";
import Button from "@/components/common/Button";
import { Card, CardBody, CardHeader } from "@/components/common/Card";
import Input from "@/components/forms/Input";
import Select from "@/components/forms/Select";
import Textarea from "@/components/forms/Textarea";
import TemplateSelector from "@/components/whatsapp/TemplateSelector";
import ContactPicker from "./ContactPicker";
import { apiFetch, ApiError } from "@/lib/api/client";
import { notify } from "@/lib/utils/notify";
import "@/components/contacts/Contacts.css";
import "./CampaignBuilder.css";

const TYPES = [{ value: "template", label: "Approved template (works for anyone who opted in)" }, { value: "text", label: "Text (only people who messaged you in the last 24 hours)" }, { value: "image", label: "Image (24-hour window only)" }, { value: "video", label: "Video (24-hour window only)" }, { value: "document", label: "Document (24-hour window only)" }];
const newToken = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40).padEnd(8, "0");

/**
 * Creates a campaign DRAFT, then opens it so the audience and message can be reviewed and confirmed.
 * Nothing is sent from this screen.
 */
export default function CampaignBuilder() {
  const router = useRouter();
  const token = useMemo(newToken, []); // the same token on a double click: the server returns the same draft
  const [form, setForm] = useState({ name: "", description: "", campaignType: "marketing", messageType: "template", language: "", messageContent: "", mediaId: "" });
  const [groups, setGroups] = useState([]);
  const [picked, setPicked] = useState([]);
  const [individuals, setIndividuals] = useState([]);
  const [removed, setRemoved] = useState([]);
  const [languages, setLanguages] = useState([]);
  const [media, setMedia] = useState([]);
  const [tpl, setTpl] = useState({ templateId: "", mapping: {}, headerMediaId: "", couponCode: "" });
  const [validation, setValidation] = useState(null);
  const [speed, setSpeed] = useState({ concurrency: "", pacingMs: "", maxAttempts: "" });
  const [defaults, setDefaults] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState({});
  const set = (key) => (e) => { setForm((f) => ({ ...f, [key]: e.target.value })); setFieldErrors((x) => ({ ...x, [key]: undefined })); };
  const isMedia = ["image", "video", "document"].includes(form.messageType);

  useEffect(() => {
    apiFetch("/api/groups?limit=100").then((r) => setGroups(r.items)).catch(() => {});
    apiFetch("/api/templates?status=approved&limit=100").then((r) => setLanguages([...new Set(r.items.map((t) => t.language))].sort())).catch(() => {});
    apiFetch("/api/campaigns/limits").then((r) => setDefaults(r.defaults)).catch(() => {});
  }, []);
  useEffect(() => {
    if (!isMedia) { setMedia([]); return; }
    apiFetch(`/api/media?kind=${form.messageType}&limit=50`).then((r) => setMedia(r.items.filter((m) => m.whatsapp.sendable))).catch(() => setMedia([]));
  }, [form.messageType, isMedia]);

  async function save(e) {
    e.preventDefault();
    setError(""); setFieldErrors({});
    if (form.name.trim().length < 2) return setFieldErrors({ name: "Give the campaign a name" });
    if (picked.length === 0 && individuals.length === 0) return setError("Choose at least one group or contact");
    if (form.messageType === "template" && !tpl.templateId) return setError("Choose an approved template");
    if (form.messageType === "text" && !form.messageContent.trim()) return setFieldErrors({ messageContent: "Write the message" });
    if (isMedia && !form.mediaId) return setFieldErrors({ mediaId: "Choose a file from the Media Library" });
    setSaving(true);
    try {
      const settings = Object.fromEntries(Object.entries(speed).filter(([, v]) => v !== "").map(([k, v]) => [k, Number(v)]));
      const body = { clientToken: token, name: form.name.trim(), description: form.description.trim(), campaignType: form.campaignType, messageType: form.messageType, targetGroups: picked, individualContacts: individuals.map((c) => c.id), excludedContacts: removed.map((c) => c.id), settings };
      if (form.messageType === "template") Object.assign(body, { templateId: tpl.templateId, language: form.language || undefined, templateConfig: { mapping: tpl.mapping, headerMediaId: tpl.headerMediaId || undefined, couponCode: tpl.couponCode || undefined } });
      else Object.assign(body, { messageContent: form.messageContent.trim() || undefined, mediaId: isMedia ? form.mediaId : undefined });
      const { campaign } = await apiFetch("/api/campaigns", { method: "POST", body });
      notify.success("Draft saved. Review it before sending.");
      router.push(`/campaigns/${campaign._id}`);
    } catch (err) {
      if (err instanceof ApiError && err.fields) setFieldErrors(err.fields);
      setError(err instanceof ApiError ? err.message : "Could not save the campaign");
    } finally { setSaving(false); }
  }

  const togglePicked = (id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  return (
    <>
      <PageHeader title="Create campaign" description="Choose the audience and the message. This saves a draft; you review the exact recipients and confirm on the next screen." actions={<Button variant="secondary" href="/campaigns">Cancel</Button>} />
      <form className="stack cbuild" onSubmit={save} noValidate>
        {error && <p className="cform__error" role="alert">{error}</p>}
        <Card><CardHeader title="Details" /><CardBody>
          <div className="cbuild__grid">
            <Input id="cb-name" label="Campaign name" value={form.name} onChange={set("name")} error={fieldErrors.name} maxLength={120} required />
            <Select id="cb-type" label="Category" value={form.campaignType} onChange={set("campaignType")} options={[{ value: "marketing", label: "Marketing" }, { value: "utility", label: "Utility" }, { value: "service", label: "Service" }]} />
          </div>
          <Textarea id="cb-desc" label="Description (optional)" rows={2} maxLength={500} value={form.description} onChange={set("description")} hint="For your team only. It is never sent." />
        </CardBody></Card>

        <Card><CardHeader title="Audience" subtitle="Only active contacts who opted in, never opted out and are not suppressed are messaged. You will see exactly who is excluded and why." /><CardBody>
          <div className="stack">
            <div>
              <strong className="cbuild__label">Contact groups</strong>
              {groups.length === 0 ? <p className="dtable__muted">Create a group and add contacts first, or pick individual contacts below.</p> : <div className="cform__chips">{groups.map((g) => <label key={g._id} className="cform__chip"><input type="checkbox" checked={picked.includes(g._id)} onChange={() => togglePicked(g._id)} /> {g.name} <span className="dtable__muted">({g.eligibleCount} can receive)</span></label>)}</div>}
            </div>
            <ContactPicker id="cb-indiv" label="Individual contacts" hint="Added on top of the groups. A contact in several places is only messaged once." value={individuals} onChange={setIndividuals} />
            <ContactPicker id="cb-remove" label="Remove contacts from this campaign" hint="These people are skipped even if a group includes them." value={removed} onChange={setRemoved} />
          </div>
        </CardBody></Card>

        <Card><CardHeader title="Message" /><CardBody><div className="stack">
          <Select id="cb-mtype" label="Message type" value={form.messageType} onChange={(e) => { set("messageType")(e); setValidation(null); }} options={TYPES} />
          {form.messageType === "template" && (
            <>
              <Select id="cb-lang" label="Template language" value={form.language} onChange={(e) => { set("language")(e); setTpl({ templateId: "", mapping: {}, headerMediaId: "", couponCode: "" }); }} options={[{ value: "", label: "Any language" }, ...languages.map((l) => ({ value: l, label: l }))]} hint="Each language is a separate approved template in Meta." />
              <TemplateSelector value={tpl} onChange={setTpl} groupIds={picked} onValidation={setValidation} language={form.language} />
            </>
          )}
          {form.messageType !== "template" && (
            <Textarea id="cb-content" label={isMedia ? "Caption (optional)" : "Message"} rows={5} maxLength={isMedia ? 1024 : 4096} value={form.messageContent} onChange={set("messageContent")} error={fieldErrors.messageContent} hint="Use {{name}}, {{city}} or {{city|there}} (fallback after the bar) to personalise." />
          )}
          {isMedia && <Select id="cb-media" label={`${form.messageType[0].toUpperCase()}${form.messageType.slice(1)} file`} value={form.mediaId} onChange={set("mediaId")} error={fieldErrors.mediaId} options={[{ value: "", label: "Choose from the Media Library..." }, ...media.map((m) => ({ value: m.id, label: m.displayName }))]} />}
        </div></CardBody></Card>

        <Card><CardHeader title="Sending speed" subtitle="Optional. Leave empty to use the account defaults." /><CardBody>
          <div className="cbuild__grid cbuild__grid--3">
            <Input id="cb-conc" type="number" min="1" max="50" label="Parallel sends" value={speed.concurrency} onChange={(e) => setSpeed((s) => ({ ...s, concurrency: e.target.value }))} placeholder={defaults ? String(defaults.concurrency) : ""} />
            <Input id="cb-pace" type="number" min="0" max="60000" label="Minimum gap between sends (ms)" value={speed.pacingMs} onChange={(e) => setSpeed((s) => ({ ...s, pacingMs: e.target.value }))} placeholder={defaults ? String(defaults.pacingMs) : ""} />
            <Input id="cb-att" type="number" min="1" max="8" label="Max attempts per message" value={speed.maxAttempts} onChange={(e) => setSpeed((s) => ({ ...s, maxAttempts: e.target.value }))} placeholder={defaults ? String(defaults.maxAttempts) : ""} />
          </div>
          <p className="cform__note">These are cautious starting values, not Meta recommendations. The right speed depends on your account's messaging limit, quality rating and throughput. The engine slows down by itself when WhatsApp answers with a rate limit, and shows your account's limits before you confirm.</p>
        </CardBody></Card>

        <div className="row"><Button type="submit" icon={ArrowRight} loading={saving} disabled={form.messageType === "template" && validation ? !validation.valid : false}>Save draft and review</Button></div>
      </form>
    </>
  );
}
