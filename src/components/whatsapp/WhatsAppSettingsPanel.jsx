"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, Copy, KeyRound, Plug, RefreshCw, Save, Send, XCircle, AlertTriangle } from "lucide-react";
import Button from "@/components/common/Button";
import { Card, CardBody, CardHeader } from "@/components/common/Card";
import StatusBadge from "@/components/common/StatusBadge";
import { ConfirmDialog } from "@/components/common/Modal";
import SectionState from "@/components/common/SectionState";
import Input from "@/components/forms/Input";
import PasswordInput from "@/components/forms/PasswordInput";
import Textarea from "@/components/forms/Textarea";
import { useDebounce } from "@/hooks/useDebounce";
import { apiFetch, qs, ApiError } from "@/lib/api/client";
import { templateParameters } from "@/lib/personalization";
import { formatDateTime } from "@/lib/utils/format";
import { notify } from "@/lib/utils/notify";
import { cn } from "@/lib/utils/classNames";
import "@/components/contacts/Contacts.css";
import "./WhatsApp.css";

const SECRETS = { accessToken: "Access Token", appSecret: "App Secret", webhookVerifyToken: "Webhook Verify Token" };

function SecretState({ s }) {
  return s.isSet ? <span className="wa__saved"><CheckCircle2 size={14} aria-hidden="true" /> Saved (ending {s.last4}). Leave blank to keep.</span> : <span className="wa__unset">Not set</span>;
}

export default function WhatsAppSettingsPanel() {
  const [settings, setSettings] = useState(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState({ appId: "", businessAccountId: "", phoneNumberId: "", apiVersion: "", accessToken: "", appSecret: "" });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [check, setCheck] = useState(null);
  const [subscribing, setSubscribing] = useState(false);
  const [generated, setGenerated] = useState("");
  const [clear, setClear] = useState(null);

  const load = useCallback(async () => {
    try {
      const { settings: s } = await apiFetch("/api/whatsapp/settings");
      setSettings(s);
      setForm((f) => ({ ...f, appId: s.appId, businessAccountId: s.businessAccountId, phoneNumberId: s.phoneNumberId, apiVersion: s.apiVersion, accessToken: "", appSecret: "" }));
      setError("");
    } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const set = (name) => (e) => { setForm((f) => ({ ...f, [name]: e.target.value })); setErrors((x) => ({ ...x, [name]: undefined })); };

  async function save(e) {
    e.preventDefault();
    setSaving(true);
    setErrors({});
    try {
      const body = { appId: form.appId, businessAccountId: form.businessAccountId, phoneNumberId: form.phoneNumberId, apiVersion: form.apiVersion };
      if (form.accessToken.trim()) body.accessToken = form.accessToken.trim();
      if (form.appSecret.trim()) body.appSecret = form.appSecret.trim();
      const res = await apiFetch("/api/whatsapp/settings", { method: "PUT", body });
      setSettings(res.settings);
      setForm((f) => ({ ...f, accessToken: "", appSecret: "" }));
      notify.success("WhatsApp settings saved");
    } catch (err) {
      if (err instanceof ApiError && err.fields) setErrors(err.fields);
      notify.error(err.message);
    } finally { setSaving(false); }
  }

  async function testConnection() {
    setTesting(true);
    try { const r = await apiFetch("/api/whatsapp/connection", { method: "POST", body: {} }); setCheck(r); r.ok ? notify.success("Connected to WhatsApp") : notify.error("Connection problem. See the details below."); load(); }
    catch (err) { setCheck({ ok: false, steps: [{ name: "request", ok: false, message: err.message }] }); } finally { setTesting(false); }
  }
  async function subscribe() {
    setSubscribing(true);
    try { await apiFetch("/api/whatsapp/subscribe", { method: "POST", body: {} }); notify.success("Subscribed to webhooks"); testConnection(); } catch (err) { notify.error(err.message); } finally { setSubscribing(false); }
  }
  async function genToken() {
    try { const r = await apiFetch("/api/whatsapp/settings/verify-token", { method: "POST", body: {} }); setGenerated(r.webhookVerifyToken); setSettings(r.settings); } catch (err) { notify.error(err.message); }
  }
  async function doClear() {
    try { const r = await apiFetch("/api/whatsapp/settings", { method: "PUT", body: { clear: [clear] } }); setSettings(r.settings); notify.success(`${SECRETS[clear]} removed`); } catch (err) { notify.error(err.message); } finally { setClear(null); }
  }
  const copy = async (t) => { try { await navigator.clipboard.writeText(t); notify.success("Copied"); } catch { notify.error("Could not copy"); } };

  if (error) return <SectionState error={error} onRetry={load} />;
  if (!settings) return <SectionState loading skeletonHeight={140} rows={3} />;
  const last = settings.lastCheck;

  return (
    <div className="wa">
      <Card aria-labelledby="wa-status">
        <CardHeader titleId="wa-status" title="Connection" subtitle="Checks your token, phone number and business account with Meta" action={<StatusBadge tone={settings.configured ? (last ? (last.ok ? "success" : "danger") : "warning") : "neutral"}>{!settings.configured ? "Not configured" : !last ? "Not tested" : last.ok ? "Connected" : "Problem"}</StatusBadge>} />
        <CardBody>
          <div className="stack">
            {last && <p className="dtable__muted">Last check {formatDateTime(last.checkedAt)}{last.displayPhoneNumber ? ` · ${last.displayPhoneNumber}` : ""}{last.verifiedName ? ` · ${last.verifiedName}` : ""}{last.qualityRating ? ` · quality ${last.qualityRating}` : ""}</p>}
            {check && (
              <ul className="wa__steps" aria-live="polite">
                {check.steps.map((s) => <li key={s.name} className={cn(s.ok ? "is-ok" : s.optional ? "is-warn" : "is-bad")}>{s.ok ? <CheckCircle2 size={16} aria-hidden="true" /> : s.optional ? <AlertTriangle size={16} aria-hidden="true" /> : <XCircle size={16} aria-hidden="true" />}<span>{s.message}</span></li>)}
              </ul>
            )}
            <div className="row">
              <Button icon={Plug} loading={testing} disabled={!settings.configured} onClick={testConnection}>Test connection</Button>
              <Button variant="secondary" icon={RefreshCw} loading={subscribing} disabled={!settings.configured} onClick={subscribe}>Subscribe webhooks</Button>
            </div>
            {!settings.configured && <p className="callout callout--warn">Save the Access Token, Phone Number ID and Business Account ID below, then test the connection.</p>}
          </div>
        </CardBody>
      </Card>

      <Card aria-labelledby="wa-creds">
        <CardHeader titleId="wa-creds" title="API credentials" subtitle="Tokens are encrypted before they are stored and can never be shown again" />
        <CardBody>
          <form className="wa__form" onSubmit={save} noValidate>
            <Input id="wa-app" label="Meta App ID" value={form.appId} onChange={set("appId")} error={errors.appId} inputMode="numeric" autoComplete="off" />
            <Input id="wa-waba" label="WhatsApp Business Account ID" value={form.businessAccountId} onChange={set("businessAccountId")} error={errors.businessAccountId} inputMode="numeric" autoComplete="off" />
            <Input id="wa-phone" label="Phone Number ID" value={form.phoneNumberId} onChange={set("phoneNumberId")} error={errors.phoneNumberId} inputMode="numeric" autoComplete="off" hint="The ID of the number (not the phone number itself). Found under WhatsApp > API Setup." />
            <Input id="wa-ver" label="API Version" value={form.apiVersion} onChange={set("apiVersion")} error={errors.apiVersion} placeholder="v25.0" autoComplete="off" hint="Meta retires old versions every couple of years. Use a current one." />
            <PasswordInput id="wa-token" label="Access Token" value={form.accessToken} onChange={set("accessToken")} error={errors.accessToken} autoComplete="off" placeholder={settings.accessToken.isSet ? `•••••••• ${settings.accessToken.last4}` : "Paste your permanent token"} hint={<SecretState s={settings.accessToken} />} />
            <PasswordInput id="wa-secret" label="App Secret" value={form.appSecret} onChange={set("appSecret")} error={errors.appSecret} autoComplete="off" placeholder={settings.appSecret.isSet ? `•••••••• ${settings.appSecret.last4}` : "From App settings > Basic"} hint={<><SecretState s={settings.appSecret} /> Needed to verify that webhook calls really come from Meta.</>} />
            <div className="row"><Button type="submit" icon={Save} loading={saving}>Save settings</Button>
              {settings.accessToken.isSet && <Button variant="ghost" onClick={() => setClear("accessToken")}>Remove token</Button>}
              {settings.appSecret.isSet && <Button variant="ghost" onClick={() => setClear("appSecret")}>Remove app secret</Button>}</div>
          </form>
        </CardBody>
      </Card>

      <Card aria-labelledby="wa-hook">
        <CardHeader titleId="wa-hook" title="Webhook" subtitle="How WhatsApp tells you a message was sent, delivered, read or failed" action={<StatusBadge tone={settings.webhookReady ? "success" : "warning"}>{settings.webhookReady ? "Ready" : "Needs setup"}</StatusBadge>} />
        <CardBody>
          <div className="stack">
            <div><span className="dtable__muted">Callback URL</span><div className="murl"><code>{settings.webhookCallbackUrl}</code><Button size="sm" variant="secondary" icon={Copy} onClick={() => copy(settings.webhookCallbackUrl)}>Copy</Button></div>
              {!settings.webhookCallbackUrl.startsWith("https://") && <p className="callout callout--warn" style={{ marginTop: 8 }}>Meta only accepts https URLs. Set NEXT_PUBLIC_APP_URL to your public https address (or use a tunnel such as ngrok while testing).</p>}</div>
            <div>
              <span className="dtable__muted">Verify token</span>
              <p className="wa__row"><SecretState s={settings.webhookVerifyToken} /> <Button size="sm" variant="secondary" icon={KeyRound} onClick={genToken}>{settings.webhookVerifyToken.isSet ? "Generate new token" : "Generate token"}</Button></p>
              {generated && <div className="callout callout--ok"><strong>Copy this now, it will not be shown again.</strong><div className="murl"><code>{generated}</code><Button size="sm" variant="secondary" icon={Copy} onClick={() => copy(generated)}>Copy</Button></div></div>}
            </div>
            <ol className="wa__how">
              <li>In Meta, open your app, then <strong>WhatsApp, Configuration</strong>.</li>
              <li>Under Webhook choose <strong>Edit</strong>, paste the Callback URL and the Verify token, and press <strong>Verify and save</strong>.</li>
              <li>Subscribe to the <strong>messages</strong> field. Optionally also <strong>message_template_status_update</strong>.</li>
              <li>Press <strong>Subscribe webhooks</strong> above, then <strong>Test connection</strong>.</li>
            </ol>
          </div>
        </CardBody>
      </Card>

      <TestMessage enabled={settings.configured} />

      <ConfirmDialog open={Boolean(clear)} title={`Remove ${SECRETS[clear] || ""}?`} danger confirmLabel="Remove" onClose={() => setClear(null)} onConfirm={doClear}>
        <p>WhatsApp features that need it will stop working until you save a new one.</p>
      </ConfirmDialog>
    </div>
  );
}

function TestMessage({ enabled }) {
  const [mode, setMode] = useState("template");
  const [search, setSearch] = useState("");
  const q = useDebounce(search);
  const [contacts, setContacts] = useState([]);
  const [contactId, setContactId] = useState("");
  const [templates, setTemplates] = useState([]);
  const [templateId, setTemplateId] = useState("");
  const [vars, setVars] = useState({ builtin: [], custom: [] });
  const [map, setMap] = useState({});
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!enabled) return;
    apiFetch(`/api/contacts${qs({ consent: "opted_in", status: "active", search: q, limit: 6 })}`).then((r) => setContacts(r.items)).catch(() => {});
  }, [q, enabled]);
  useEffect(() => {
    if (!enabled) return;
    apiFetch("/api/templates?status=approved&limit=100").then((r) => setTemplates(r.items)).catch(() => {});
    apiFetch("/api/personalization/variables").then(setVars).catch(() => {});
  }, [enabled]);

  const template = templates.find((t) => t._id === templateId);
  const params = useMemo(() => (template ? templateParameters(template.components) : null), [template]);
  const contact = contacts.find((c) => c._id === contactId);
  const allVars = [...vars.builtin, ...vars.custom.map((c) => c.key)];

  function buildMapping() {
    if (!params) return {};
    const entry = (section, name) => { const m = map[`${section}:${name}`] || { kind: "var", value: "name" }; return m.kind === "static" ? { static: m.value || "" } : m.value; };
    const out = {};
    if (params.header.length) out.header = Object.fromEntries(params.header.map((n) => [n, entry("header", n)]));
    if (params.body.length) out.body = Object.fromEntries(params.body.map((n) => [n, entry("body", n)]));
    if (params.buttons.length) out.buttons = Object.fromEntries(params.buttons.map((b) => [b.index, Object.fromEntries(b.params.map((n) => [n, entry(`btn${b.index}`, n)]))]));
    return out;
  }

  async function send() {
    setSending(true);
    setResult(null);
    try {
      const body = mode === "text" ? { contactId, mode, text } : { contactId, mode, templateId, mapping: buildMapping() };
      setResult({ ok: true, ...(await apiFetch("/api/whatsapp/test-message", { method: "POST", body })) });
    } catch (err) { setResult({ ok: false, error: err.message, code: err.code }); } finally { setSending(false); }
  }

  const rowFor = (section, name) => {
    const m = map[`${section}:${name}`] || { kind: "var", value: "name" };
    return (
      <div className="wa__map" key={`${section}:${name}`}>
        <code>{`{{${name}}}`}</code>
        <select className="form-control" aria-label={`Value for ${name}`} value={m.kind === "static" ? "__static" : m.value} onChange={(e) => setMap((x) => ({ ...x, [`${section}:${name}`]: e.target.value === "__static" ? { kind: "static", value: "" } : { kind: "var", value: e.target.value } }))}>
          {allVars.map((v) => <option key={v} value={v}>Contact {v}</option>)}<option value="__static">Fixed text...</option>
        </select>
        {m.kind === "static" && <input className="form-control" aria-label={`Fixed text for ${name}`} value={m.value} onChange={(e) => setMap((x) => ({ ...x, [`${section}:${name}`]: { kind: "static", value: e.target.value } }))} maxLength={1024} />}
      </div>
    );
  };

  return (
    <Card aria-labelledby="wa-test">
      <CardHeader titleId="wa-test" title="Send a test message" subtitle="Admin only. Goes to one contact who has opted in" />
      <CardBody>
        {!enabled ? <p className="callout callout--warn">Save your credentials first.</p> : (
          <div className="stack">
            <div className="mkinds" role="group" aria-label="Message type"><button type="button" className={cn("mkinds__btn", mode === "template" && "is-active")} aria-pressed={mode === "template"} onClick={() => setMode("template")}>Template</button><button type="button" className={cn("mkinds__btn", mode === "text" && "is-active")} aria-pressed={mode === "text"} onClick={() => setMode("text")}>Text (24-hour window)</button></div>
            <div>
              <input className="form-control" type="search" placeholder="Find an opted-in contact" aria-label="Find contact" value={search} onChange={(e) => setSearch(e.target.value)} />
              <ul className="wa__contacts">{contacts.length === 0 && <li className="dtable__muted">No opted-in contacts found. Record consent on a contact first.</li>}
                {contacts.map((c) => <li key={c._id}><label><input type="radio" name="tc" checked={contactId === c._id} onChange={() => setContactId(c._id)} /> {c.name} <span className="dtable__muted">+{c.phoneNumber}</span></label></li>)}</ul>
            </div>
            {mode === "text" ? (
              <>
                <p className="callout">Free-form text only works if this contact messaged you in the last 24 hours. Otherwise use a template.</p>
                <Textarea id="wa-text" label="Message" rows={3} value={text} onChange={(e) => setText(e.target.value)} maxLength={4096} />
              </>
            ) : (
              <>
                <label className="form-field"><span className="form-field__label">Approved template</span>
                  <select className="form-control" value={templateId} onChange={(e) => { setTemplateId(e.target.value); setMap({}); }}><option value="">Choose a template...</option>{templates.map((t) => <option key={t._id} value={t._id}>{t.metaTemplateName} ({t.language})</option>)}</select></label>
                {templates.length === 0 && <p className="dtable__muted">No approved templates. Sync them on the Templates page.</p>}
                {template && <p className="wa__tpl">{template.components.find((c) => c.type === "BODY")?.text}</p>}
                {params && (params.header.length > 0 || params.body.length > 0 || params.buttons.length > 0) && <div className="stack"><strong className="dtable__muted">Fill the template values</strong>{params.header.map((n) => rowFor("header", n))}{params.body.map((n) => rowFor("body", n))}{params.buttons.flatMap((b) => b.params.map((n) => rowFor(`btn${b.index}`, n)))}</div>}
              </>
            )}
            <div className="row"><Button icon={Send} loading={sending} disabled={!contactId || (mode === "text" ? !text.trim() : !templateId)} onClick={send}>Send test</Button>{contact && <span className="dtable__muted">to {contact.name}</span>}</div>
            {result?.ok && <div className="callout callout--ok" role="status"><strong>Accepted by the WhatsApp API.</strong> {result.note}<div className="dtable__muted">Message id: {result.messageId}</div></div>}
            {result && !result.ok && <p className="callout callout--danger" role="alert">{result.error}</p>}
          </div>
        )}
      </CardBody>
    </Card>
  );
}
