"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import TemplatePreview from "./TemplatePreview";
import { useDebounce } from "@/hooks/useDebounce";
import { apiFetch } from "@/lib/api/client";
import { templateParameters } from "@/lib/personalization";
import "@/components/contacts/Contacts.css";
import "./TemplateSelector.css";

/**
 * Picks an APPROVED template for a campaign, fills its variables, header media and button values,
 * and shows the server's validation (status, language, variable count, header, buttons) live.
 * value: { templateId, mapping, headerMediaId, couponCode }  ·  onChange(value)  ·  onValidation(result|null)
 */
export default function TemplateSelector({ value, onChange, groupIds = [], onValidation, language = "" }) {
  const [templates, setTemplates] = useState([]);
  const [vars, setVars] = useState({ builtin: [], custom: [] });
  const [media, setMedia] = useState([]);
  const [result, setResult] = useState(null);
  const [checking, setChecking] = useState(false);
  const [local, setLocal] = useState({});

  useEffect(() => {
    apiFetch("/api/templates?status=approved&limit=100&sort=name").then((r) => setTemplates(r.items)).catch(() => {});
    apiFetch("/api/personalization/variables").then(setVars).catch(() => {});
  }, []);
  const template = templates.find((t) => t._id === value.templateId);
  const params = useMemo(() => (template ? templateParameters(template.components) : null), [template]);
  const header = template?.components.find((c) => c.type === "HEADER");
  const headerKind = header && { IMAGE: "image", VIDEO: "video", DOCUMENT: "document" }[String(header.format).toUpperCase()];
  const hasCopy = template?.components.find((c) => c.type === "BUTTONS")?.buttons?.some((b) => b.type === "COPY_CODE");
  useEffect(() => {
    if (!headerKind) { setMedia([]); return; }
    apiFetch(`/api/media?kind=${headerKind}&limit=50`).then((r) => setMedia(r.items.filter((m) => m.whatsapp.sendable))).catch(() => setMedia([]));
  }, [headerKind]);

  const allVars = [...vars.builtin, ...vars.custom.map((c) => c.key)];
  const entry = (section, name) => local[`${section}:${name}`] || { kind: "var", value: "name" };
  const mapping = useMemo(() => {
    if (!params) return {};
    const val = (section, n) => { const e = local[`${section}:${n}`] || { kind: "var", value: "name" }; return e.kind === "static" ? { static: e.value } : e.value; };
    const out = {};
    if (params.header.length) out.header = Object.fromEntries(params.header.map((n) => [n, val("header", n)]));
    if (params.body.length) out.body = Object.fromEntries(params.body.map((n) => [n, val("body", n)]));
    if (params.buttons.length) out.buttons = Object.fromEntries(params.buttons.map((b) => [b.index, Object.fromEntries(b.params.map((n) => [n, val(`btn${b.index}`, n)]))]));
    return out;
  }, [params, local]);

  const groupKey = groupIds.join(",");
  useEffect(() => { onChange({ ...value, mapping }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [mapping]);

  const debounced = useDebounce(JSON.stringify({ t: value.templateId, m: mapping, h: value.headerMediaId, c: value.couponCode, g: groupKey }), 400);
  useEffect(() => {
    if (!value.templateId) { setResult(null); onValidation?.(null); return; }
    setChecking(true);
    apiFetch(`/api/templates/${value.templateId}/validate`, { method: "POST", body: { mapping, headerMediaId: value.headerMediaId || undefined, couponCode: value.couponCode || undefined, groupIds } })
      .then((r) => { setResult(r); onValidation?.(r); }).catch((e) => { setResult({ valid: false, problems: [e.message], warnings: [] }); onValidation?.({ valid: false }); }).finally(() => setChecking(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  const row = (section, name) => {
    const e = entry(section, name);
    return (
      <div className="ts__map" key={`${section}:${name}`}>
        <code>{`{{${name}}}`}</code>
        <select className="form-control" aria-label={`Value for ${name}`} value={e.kind === "static" ? "__static" : e.value} onChange={(ev) => setLocal((l) => ({ ...l, [`${section}:${name}`]: ev.target.value === "__static" ? { kind: "static", value: "" } : { kind: "var", value: ev.target.value } }))}>
          {allVars.map((v) => <option key={v} value={v}>Contact {v}</option>)}<option value="__static">Fixed text...</option>
        </select>
        {e.kind === "static" && <input className="form-control" aria-label={`Fixed text for ${name}`} value={e.value} maxLength={1024} onChange={(ev) => setLocal((l) => ({ ...l, [`${section}:${name}`]: { kind: "static", value: ev.target.value } }))} />}
      </div>
    );
  };

  return (
    <div className="ts">
      <div className="ts__main stack">
        <label className="form-field"><span className="form-field__label">Approved template</span>
          <select className="form-control" id="ts-template" value={value.templateId || ""} onChange={(e) => { setLocal({}); onChange({ templateId: e.target.value, mapping: {}, headerMediaId: "", couponCode: "" }); }}>
            <option value="">Choose a template...</option>{templates.filter((t) => !language || t.language === language).map((t) => <option key={t._id} value={t._id}>{t.metaTemplateName} · {t.language} · {t.category}</option>)}
          </select>
          {templates.length === 0 && <span className="form-field__hint">No approved templates yet. Sync templates (or wait for Meta to approve yours) on the Templates page.</span>}
        </label>
        {params && (params.header.length > 0 || params.body.length > 0 || params.buttons.length > 0) && (
          <div className="stack"><strong>Fill the variables</strong>{params.header.map((n) => row("header", n))}{params.body.map((n) => row("body", n))}{params.buttons.flatMap((b) => b.params.map((n) => row(`btn${b.index}`, n)))}</div>
        )}
        {headerKind && (
          <label className="form-field"><span className="form-field__label">Header {headerKind}</span>
            <select className="form-control" value={value.headerMediaId || ""} onChange={(e) => onChange({ ...value, headerMediaId: e.target.value })}><option value="">Choose from the Media Library...</option>{media.map((m) => <option key={m.id} value={m.id}>{m.displayName}</option>)}</select></label>
        )}
        {hasCopy && <label className="form-field"><span className="form-field__label">Offer code (copy-code button)</span><input className="form-control" value={value.couponCode || ""} maxLength={15} placeholder="SAVE20" onChange={(e) => onChange({ ...value, couponCode: e.target.value })} /></label>}
        {value.templateId && (
          <div role="status" aria-live="polite" className="stack">
            {checking && !result && <p className="dtable__muted">Checking...</p>}
            {result && result.valid && <p className="callout callout--ok ts__line"><CheckCircle2 size={16} aria-hidden="true" /> This template can be used.</p>}
            {result && !result.valid && <div className="callout callout--danger"><strong>Fix before saving:</strong><ul className="ts__list">{result.problems.map((p) => <li key={p}>{p}</li>)}</ul></div>}
            {result?.warnings?.length > 0 && <div className="callout callout--warn"><ul className="ts__list">{result.warnings.map((w) => <li key={w}><AlertTriangle size={14} aria-hidden="true" /> {w}</li>)}</ul></div>}
            {result?.otherLanguages?.length > 0 && <p className="dtable__muted">Also approved in: {result.otherLanguages.join(", ")}</p>}
          </div>
        )}
      </div>
      {template && <TemplatePreview components={template.components} samples={{ body: Object.fromEntries((params?.body || []).map((n) => [n, entry("body", n).kind === "static" ? entry("body", n).value : `[${entry("body", n).value}]`])) }} />}
    </div>
  );
}
