"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CheckCircle2, Download, FileSpreadsheet, Upload } from "lucide-react";
import PageHeader from "@/components/common/PageHeader";
import Button from "@/components/common/Button";
import { Card, CardBody, CardHeader } from "@/components/common/Card";
import Checkbox from "@/components/forms/Checkbox";
import Input from "@/components/forms/Input";
import ContactsTabs from "./ContactsTabs";
import { CONSENT_SOURCES } from "./ContactFormModal";
import { apiFetch, apiUpload, ApiError, qs } from "@/lib/api/client";
import { formatNumber } from "@/lib/utils/format";
import { notify } from "@/lib/utils/notify";
import { cn } from "@/lib/utils/classNames";
import "./ImportWizard.css";

const TARGETS = [
  { value: "", label: "Do not import" }, { value: "name", label: "Name" }, { value: "phoneNumber", label: "Phone number" }, { value: "countryCode", label: "Country code" },
  { value: "email", label: "Email" }, { value: "city", label: "City" }, { value: "tags", label: "Tags" }, { value: "optIn", label: "WhatsApp opt-in (yes/no)" }, { value: "optInDate", label: "Consent date" }, { value: "custom", label: "Custom field..." },
];
const STEPS = ["Upload", "Map columns", "Review", "Import"];
const PROBLEM_TABS = [["invalid", "Invalid"], ["duplicate_in_file", "Duplicates in file"], ["existing", "Already exist"], ["suppressed", "Suppressed"]];
const keyFrom = (h) => String(h).trim().replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "f_$1").slice(0, 40) || "field";

export default function ImportWizard() {
  const [step, setStep] = useState(0);
  const [job, setJob] = useState(null);
  const [sample, setSample] = useState([]);
  const [targets, setTargets] = useState([]);
  const [customKeys, setCustomKeys] = useState([]);
  const [opts, setOpts] = useState({ defaultCountryCode: "91", duplicateHandling: "skip", groupIds: [], tags: "", fallbackName: "", consentConfirmed: false, consentSource: "import", consentDate: "" });
  const [groups, setGroups] = useState([]);
  const [uploading, setUploading] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [validation, setValidation] = useState(null);
  const [tab, setTab] = useState("invalid");
  const [rows, setRows] = useState(null);
  const [progress, setProgress] = useState(null);
  const [drag, setDrag] = useState(false);
  const fileRef = useRef(null);

  useEffect(() => { apiFetch("/api/groups?limit=100").then((r) => setGroups(r.items)).catch(() => {}); }, []);

  async function onFile(file) {
    if (!file) return;
    setError("");
    setUploading(1);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await apiUpload("/api/contacts/import", fd, { onProgress: (p) => setUploading(Math.max(1, p)) });
      setJob(res.job);
      setSample(res.sample);
      const t = res.job.headers.map(() => "");
      const k = res.job.headers.map((h) => keyFrom(h));
      for (const m of res.job.mapping) t[m.column] = m.target;
      setTargets(t);
      setCustomKeys(k);
      setOpts((o) => ({ ...o, defaultCountryCode: res.job.options.defaultCountryCode || "91" }));
      setStep(1);
    } catch (e) {
      setError(e.message);
    } finally {
      setUploading(0);
    }
  }

  const mappingPayload = () => targets.map((t, column) => (t ? { column, target: t === "custom" ? `custom:${customKeys[column]}` : t } : null)).filter(Boolean);
  const hasConsentCols = targets.includes("optIn") || targets.includes("optInDate");
  const setTarget = (i, value) => setTargets((t) => t.map((x, j) => (j === i ? value : x)));

  async function saveAndValidate() {
    setBusy(true);
    setError("");
    try {
      await apiFetch(`/api/contacts/import/${job.id}`, { method: "PUT", body: { mapping: mappingPayload(), options: { defaultCountryCode: opts.defaultCountryCode, duplicateHandling: opts.duplicateHandling, groupIds: opts.groupIds, tags: opts.tags.split(",").map((t) => t.trim()).filter(Boolean), fallbackName: opts.fallbackName || undefined, consentConfirmed: opts.consentConfirmed, consentSource: opts.consentSource, consentDate: opts.consentDate || undefined } } });
      const v = await apiFetch(`/api/contacts/import/${job.id}/validate`, { method: "POST", body: {} });
      setValidation(v);
      setTab(v.job.summary.invalid ? "invalid" : v.job.summary.duplicatesInFile ? "duplicate_in_file" : v.job.summary.existing ? "existing" : "suppressed");
      setStep(2);
    } catch (e) {
      setError(e instanceof ApiError ? Object.values(e.fields || {})[0] || e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  const loadRows = useCallback(async () => {
    if (!job || step !== 2) return;
    setRows(null);
    try { setRows((await apiFetch(`/api/contacts/import/${job.id}/rows${qs({ status: tab, limit: 10 })}`))); } catch { setRows({ items: [], pagination: { total: 0 } }); }
  }, [job, tab, step]);
  useEffect(() => { loadRows(); }, [loadRows]);

  async function runImport() {
    setStep(3);
    setError("");
    setBusy(true);
    try {
      for (let guard = 0; guard < 200; guard++) {
        const r = await apiFetch(`/api/contacts/import/${job.id}/run`, { method: "POST", body: { limit: 200 } });
        setProgress(r);
        if (r.done) break;
      }
      notify.success("Import finished");
    } catch (e) {
      setError(`${e.message}. Nothing was lost: press Continue to resume.`);
    } finally {
      setBusy(false);
    }
  }

  const summary = validation?.job.summary;
  const importable = summary ? summary.valid + (opts.duplicateHandling === "update" ? summary.existing : 0) : 0;
  const pct = progress ? Math.round((progress.job.progress.processed / Math.max(1, progress.total)) * 100) : 0;
  const done = progress?.done;
  const hasPhone = targets.includes("phoneNumber");

  return (
    <>
      <PageHeader title="Import contacts" description="Upload a CSV or Excel file, match its columns, check the results, then import." />
      <ContactsTabs />
      <ol className="steps" aria-label="Import steps">{STEPS.map((s, i) => <li key={s} className={cn("steps__item", i === step && "is-current", i < step && "is-done")} aria-current={i === step ? "step" : undefined}><span className="steps__num">{i < step ? <CheckCircle2 size={16} aria-hidden="true" /> : i + 1}</span>{s}</li>)}</ol>
      {error && <p className="cform__error iw__error" role="alert">{error}</p>}

      {step === 0 && (
        <Card><CardBody>
          <div className={cn("dropzone", drag && "is-drag")} onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={(e) => { e.preventDefault(); setDrag(false); onFile(e.dataTransfer.files?.[0]); }}>
            <FileSpreadsheet size={36} aria-hidden="true" />
            <p className="dropzone__title">Drop a .csv or .xlsx file here</p>
            <p className="dtable__muted">Up to 5 MB and 5,000 rows. The first row must contain column names.</p>
            <input ref={fileRef} id="import-file" type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="sr-only" onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ""; }} />
            <Button icon={Upload} loading={uploading > 0} onClick={() => fileRef.current?.click()}>{uploading ? `Uploading ${uploading}%` : "Choose file"}</Button>
          </div>
          <p className="callout" style={{ marginTop: "var(--space-4)" }}>Importing numbers does <strong>not</strong> give consent. Contacts are imported as "No consent recorded" unless your file has an opt-in column and you confirm you hold the consent records.</p>
        </CardBody></Card>
      )}

      {step === 1 && job && (
        <div className="stack">
          <Card><CardHeader title="Match your columns" subtitle={`${job.fileName} · ${formatNumber(job.totalRows)} rows`} />
            <CardBody>
              <div className="dtable__scroll"><table className="dtable" style={{ minWidth: 640 }}>
                <thead><tr><th>Column in your file</th><th>Example</th><th>Import as</th></tr></thead>
                <tbody>{job.headers.map((h, i) => (
                  <tr key={i}><td className="dtable__name">{h}</td><td className="dtable__muted">{sample.slice(0, 2).map((r) => r[i]).filter(Boolean).join(" · ") || "-"}</td>
                    <td><div className="row"><select className="form-control" style={{ width: "auto", minWidth: 190 }} aria-label={`Import ${h} as`} value={targets[i] || ""} onChange={(e) => setTarget(i, e.target.value)}>{TARGETS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select>
                      {targets[i] === "custom" && <input className="form-control" style={{ width: 150 }} aria-label="Custom field name" value={customKeys[i]} onChange={(e) => setCustomKeys((k) => k.map((x, j) => (j === i ? e.target.value : x)))} />}</div></td></tr>))}</tbody>
              </table></div>
              {!hasPhone && <p className="callout callout--warn" style={{ marginTop: "var(--space-3)" }}>Choose which column holds the phone number.</p>}
            </CardBody></Card>

          <Card><CardHeader title="Options" />
            <CardBody><div className="iw__options">
              <Input id="iw-cc" label="Country code for numbers without one" value={opts.defaultCountryCode} onChange={(e) => setOpts((o) => ({ ...o, defaultCountryCode: e.target.value }))} hint="Numbers starting with + keep their own code" />
              <Input id="iw-fallback" label="Name to use when a row has none (optional)" value={opts.fallbackName} onChange={(e) => setOpts((o) => ({ ...o, fallbackName: e.target.value }))} placeholder="Customer" />
              <Input id="iw-tags" label="Tags for every imported contact" value={opts.tags} onChange={(e) => setOpts((o) => ({ ...o, tags: e.target.value }))} placeholder="imported-nov, expo" />
              <fieldset className="cform__fieldset"><legend>Contacts that already exist</legend>
                <label><input type="radio" name="dup" checked={opts.duplicateHandling === "skip"} onChange={() => setOpts((o) => ({ ...o, duplicateHandling: "skip" }))} /> Skip them (keep my existing data)</label>
                <label><input type="radio" name="dup" checked={opts.duplicateHandling === "update"} onChange={() => setOpts((o) => ({ ...o, duplicateHandling: "update" }))} /> Update name, email, city, tags and custom fields</label>
                <p className="dtable__muted">Imports never override an opt-out.</p>
              </fieldset>
              {groups.length > 0 && <fieldset className="cform__fieldset"><legend>Add everyone to groups</legend><div className="cform__chips">{groups.map((g) => <label key={g._id} className="cform__chip"><input type="checkbox" checked={opts.groupIds.includes(g._id)} onChange={() => setOpts((o) => ({ ...o, groupIds: o.groupIds.includes(g._id) ? o.groupIds.filter((x) => x !== g._id) : [...o.groupIds, g._id] }))} /> {g.name}</label>)}</div></fieldset>}
              {hasConsentCols && (
                <fieldset className="cform__fieldset cform__consent"><legend>Consent</legend>
                  <p className="cform__note">Rows marked "yes" are imported as opted in. Only do this if you really hold consent records for these people.</p>
                  <Checkbox id="iw-consent" label="I confirm these contacts agreed to receive WhatsApp messages and I have records" checked={opts.consentConfirmed} onChange={(e) => setOpts((o) => ({ ...o, consentConfirmed: e.target.checked }))} />
                  <div className="cform__row"><label className="form-field"><span className="form-field__label">Where did the consent come from?</span><select className="form-control" value={opts.consentSource} onChange={(e) => setOpts((o) => ({ ...o, consentSource: e.target.value }))}>{CONSENT_SOURCES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</select></label>
                    <Input id="iw-cdate" label="Consent date when the file has none" type="date" max={new Date().toISOString().slice(0, 10)} value={opts.consentDate} onChange={(e) => setOpts((o) => ({ ...o, consentDate: e.target.value }))} /></div>
                </fieldset>
              )}
            </div></CardBody></Card>
          <div className="row"><Button variant="secondary" onClick={() => { setStep(0); setJob(null); }}>Start over</Button><Button loading={busy} disabled={!hasPhone || (hasConsentCols && !opts.consentConfirmed)} onClick={saveAndValidate}>Check my file</Button></div>
        </div>
      )}

      {step === 2 && validation && (
        <div className="stack">
          <div className="iw__summary">
            {[["Ready to import", summary.valid, "ok"], ["Invalid", summary.invalid, summary.invalid ? "bad" : ""], ["Duplicates in file", summary.duplicatesInFile, summary.duplicatesInFile ? "warn" : ""], ["Already exist", summary.existing, summary.existing ? "warn" : ""], ["Suppressed", summary.suppressed, summary.suppressed ? "bad" : ""]].map(([l, n, tone]) => <div key={l} className={cn("iw__stat", tone && `iw__stat--${tone}`)}><strong>{formatNumber(n)}</strong><span>{l}</span></div>)}
          </div>
          <Card><CardHeader title="Rows that need attention" action={<Button variant="secondary" size="sm" icon={Download} href={`/api/contacts/import/${job.id}/report`}>Download report (CSV)</Button>} />
            <CardBody>
              <div className="tabs" role="tablist">{PROBLEM_TABS.map(([v, l]) => <button key={v} role="tab" aria-selected={tab === v} className={cn("tabs__tab", tab === v && "is-active")} onClick={() => setTab(v)}>{l} ({formatNumber({ invalid: summary.invalid, duplicate_in_file: summary.duplicatesInFile, existing: summary.existing, suppressed: summary.suppressed }[v])})</button>)}</div>
              {!rows ? <p className="dtable__muted">Loading...</p> : rows.items.length === 0 ? <p className="dtable__muted">Nothing here.</p> : (
                <div className="dtable__scroll"><table className="dtable" style={{ minWidth: 560 }}><thead><tr><th>Row</th><th>Data</th><th>Problem</th></tr></thead>
                  <tbody>{rows.items.map((r) => <tr key={r.index}><td>{r.index}</td><td className="dtable__muted">{r.cells.filter(Boolean).slice(0, 3).join(" · ")}</td><td>{r.problems?.join("; ") || (r.status === "existing" ? (opts.duplicateHandling === "update" ? "Will be updated" : "Will be skipped") : "")}</td></tr>)}</tbody></table>
                  {rows.pagination.total > 10 && <p className="dtable__muted" style={{ marginTop: "var(--space-2)" }}>Showing 10 of {formatNumber(rows.pagination.total)}. The CSV report lists them all.</p>}</div>
              )}
            </CardBody></Card>
          <div className="row"><Button variant="secondary" onClick={() => setStep(1)}>Back</Button><Button disabled={importable === 0} loading={busy} onClick={runImport}>Import {formatNumber(importable)} contact{importable === 1 ? "" : "s"}</Button>{importable === 0 && <span className="dtable__muted">Nothing can be imported. Fix the file and try again.</span>}</div>
        </div>
      )}

      {step === 3 && (
        <Card><CardBody>
          <div className="stack">
            <h2 className="card__title">{done ? "Import finished" : "Importing..."}</h2>
            <div className="progress" role="progressbar" aria-valuenow={done ? 100 : pct} aria-valuemin={0} aria-valuemax={100}><div className="progress__bar" style={{ width: `${done ? 100 : pct}%` }} /></div>
            <p className="dtable__muted">{progress ? `${formatNumber(progress.job.progress.processed)} of ${formatNumber(progress.total)} processed` : "Starting..."}</p>
            {progress && <div className="iw__summary">{[["Created", progress.job.progress.created], ["Updated", progress.job.progress.updated], ["Skipped", progress.job.progress.skipped], ["Failed", progress.job.progress.failed], ["Rejected rows", summary.invalid + summary.duplicatesInFile + summary.suppressed]].map(([l, n]) => <div key={l} className="iw__stat"><strong>{formatNumber(n)}</strong><span>{l}</span></div>)}</div>}
            {!busy && !done && error && <Button onClick={runImport}>Continue</Button>}
            {done && <div className="row"><Button href="/contacts">View contacts</Button><Button variant="secondary" icon={Download} href={`/api/contacts/import/${job.id}/report`}>Download report</Button><Button variant="ghost" onClick={() => { setStep(0); setJob(null); setProgress(null); setValidation(null); }}>Import another file</Button><Link href="/groups" className="dtable__muted">Groups</Link></div>}
          </div>
        </CardBody></Card>
      )}
    </>
  );
}
