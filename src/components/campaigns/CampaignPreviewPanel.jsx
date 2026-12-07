"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Ban, Rocket, Trash2 } from "lucide-react";
import Button from "@/components/common/Button";
import { Card, CardBody, CardHeader } from "@/components/common/Card";
import { ConfirmDialog } from "@/components/common/Modal";
import SectionState from "@/components/common/SectionState";
import StatusBadge from "@/components/common/StatusBadge";
import TemplatePreview from "@/components/whatsapp/TemplatePreview";
import SchedulePicker, { scheduleIsValid } from "./SchedulePicker";
import { DEFAULT_DISPLAY_TIMEZONE, formatInZone, localToUtc } from "@/lib/utils/timezone";
import { apiFetch, ApiError } from "@/lib/api/client";
import { EXCLUDE_REASON_LABELS } from "@/constants/campaigns";
import { formatNumber } from "@/lib/utils/format";
import { notify } from "@/lib/utils/notify";
import "./CampaignPreview.css";

/** Review before sending: message, media, template, recipient numbers, excluded people with reasons, account limits. Then final confirmation. */
export default function CampaignPreviewPanel({ id, onStarted, onDelete }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [agree, setAgree] = useState(false);
  const [schedule, setSchedule] = useState(false);
  const [when, setWhen] = useState({ local: "", timezone: DEFAULT_DISPLAY_TIMEZONE });
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState("");
  const [cap, setCap] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try { setData(await apiFetch(`/api/campaigns/${id}/preview`)); setError(""); } catch (e) { setError(e.message); } finally { setLoading(false); }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  const a = data?.audience;
  const scheduledAt = schedule && when.local ? localToUtc(when.local, when.timezone) : null;
  const scheduleInvalid = schedule && !scheduleIsValid(when);

  async function start() {
    setStarting(true); setStartError("");
    try {
      await apiFetch(`/api/campaigns/${id}/start`, { method: "POST", body: { confirm: true, expectedEligible: a.eligible, scheduleLocal: schedule ? when.local : undefined, timezone: schedule ? when.timezone : undefined } });
      notify.success(scheduledAt ? "Campaign scheduled" : "Campaign confirmed and queued");
      setConfirmOpen(false);
      onStarted?.();
    } catch (e) {
      setStartError(e instanceof ApiError ? e.message : "Could not start the campaign");
      if (e.status === 409) load(); // the audience changed: show the new numbers
    } finally { setStarting(false); }
  }

  async function saveCap() {
    try {
      await apiFetch("/api/campaigns/limits", { method: "PUT", body: { dailyCap: cap === "" ? null : Number(cap) } });
      notify.success(cap === "" ? "Daily limit cleared" : "Daily limit saved");
      load();
    } catch (e) { notify.error(e.message); }
  }

  const m = data?.message;
  return (
    <SectionState loading={loading && !data} error={error} onRetry={load} skeletonHeight={120} rows={3}>
      {data && (
        <div className="cprev">
          {data.blockers.length > 0 && <div className="cprev__box cprev__box--danger" role="alert"><strong><Ban size={16} aria-hidden="true" /> Fix before sending</strong><ul>{data.blockers.map((b) => <li key={b}>{b}</li>)}</ul></div>}
          {data.warnings.length > 0 && <div className="cprev__box cprev__box--warn"><strong><AlertTriangle size={16} aria-hidden="true" /> Please read</strong><ul>{data.warnings.map((w) => <li key={w}>{w}</li>)}</ul></div>}

          <div className="cprev__numbers" aria-label="Recipient counts">
            <div className="cprev__num cprev__num--ok"><span>{formatNumber(a.eligible)}</span>Will receive it</div>
            <div className="cprev__num"><span>{formatNumber(a.invalid)}</span>Invalid numbers</div>
            <div className="cprev__num"><span>{formatNumber(a.excluded)}</span>Excluded</div>
            <div className="cprev__num"><span>{formatNumber(a.duplicates)}</span>Duplicates merged</div>
            <div className="cprev__num"><span>{formatNumber(a.removed)}</span>Removed by you</div>
          </div>

          <div className="cprev__cols">
            <Card><CardHeader title="Message preview" subtitle={m.sampleContact ? `Shown as ${m.sampleContact} would see it` : undefined} /><CardBody>
              {m.kind === "template" && m.template && (<><p className="dtable__muted">{m.template.name} · {m.template.language} · {m.template.category}</p><TemplatePreview components={m.template.components} samples={m.samples || {}} headerMediaUrl={m.headerMedia?.thumbnailUrl || m.headerMedia?.secureUrl} /></>)}
              {m.kind === "text" && <div className="cprev__bubble">{m.text}</div>}
              {m.kind === "media" && (<div className="cprev__bubble">{m.media?.thumbnailUrl && m.mediaType === "image" ? <img src={m.media.thumbnailUrl} alt="Media preview" className="cprev__img" /> : <p className="dtable__muted">{m.mediaType}: {m.media?.displayName}</p>}{m.caption && <p>{m.caption}</p>}</div>)}
              <p className="dtable__muted cprev__meta">Groups: {data.groups.map((g) => g.name).join(", ") || "none"}{data.individualCount ? ` · ${data.individualCount} individual contact(s)` : ""}</p>
            </CardBody></Card>

            <Card><CardHeader title="Who is left out" subtitle="Every excluded contact is recorded with its reason" /><CardBody>
              {Object.keys(a.byReason).length === 0 ? <p className="dtable__muted">Nobody is excluded.</p> : (
                <>
                  <ul className="cprev__reasons">{Object.entries(a.byReason).map(([r, n]) => <li key={r}><span>{EXCLUDE_REASON_LABELS[r] || r}</span><strong>{formatNumber(n)}</strong></li>)}</ul>
                  <details><summary>Examples</summary>
                    <ul className="cprev__samples">{[...a.samples.invalid, ...a.samples.excluded].map((s) => <li key={s.contactId}>{s.name} <span className="dtable__muted">{s.phoneNumber}</span> <StatusBadge tone="warning">{EXCLUDE_REASON_LABELS[s.reason] || s.reason}</StatusBadge></li>)}</ul>
                  </details>
                </>
              )}
            </CardBody></Card>
          </div>

          <Card><CardHeader title="Sending limits" subtitle="Read from your Meta account where possible; nothing here is assumed" /><CardBody>
            <dl className="facts">
              <div><dt>Messaging limit (Meta)</dt><dd>{data.limits.account.available ? (data.limits.account.messagingLimit.unlimited ? "Unlimited" : data.limits.account.messagingLimit.max ? `${formatNumber(data.limits.account.messagingLimit.max)} people / 24 hours` : data.limits.account.messagingLimit.raw || "Not reported") : "Could not be read"}</dd></div>
              <div><dt>Throughput level</dt><dd>{data.limits.account.throughputLevel || "Not reported"}</dd></div>
              <div><dt>Quality rating</dt><dd>{data.limits.account.qualityRating || "Not reported"}</dd></div>
              <div><dt>Daily limit enforced</dt><dd>{data.limits.daily.cap ? `${formatNumber(data.limits.daily.used)} of ${formatNumber(data.limits.daily.cap)} used (${data.limits.daily.source === "manual" ? "your setting" : "from Meta"})` : "None"}</dd></div>
              <div><dt>Speed</dt><dd>{data.sending.settings.concurrency} parallel · {data.sending.settings.pacingMs} ms gap · {data.sending.settings.maxAttempts} attempts</dd></div>
              <div><dt>Shortest possible time</dt><dd>{data.sending.minimumMinutes > 0 ? `about ${data.sending.minimumMinutes} min at this gap` : "no pacing delay"}</dd></div>
            </dl>
            <div className="cprev__cap"><label className="form-field__label" htmlFor="cp-cap">Set your own daily limit (people / 24 hours)</label><input id="cp-cap" className="form-control" type="number" min="1" placeholder={data.limits.daily.source === "manual" ? String(data.limits.daily.cap) : "No limit"} value={cap} onChange={(e) => setCap(e.target.value)} /><Button variant="secondary" size="sm" onClick={saveCap}>Save limit</Button></div>
          </CardBody></Card>

          <Card><CardHeader title="Send" /><CardBody><div className="stack">
            <label className="cform__chip cprev__schedule"><input type="checkbox" checked={schedule} onChange={(e) => setSchedule(e.target.checked)} /> Schedule for later</label>
            {schedule && <SchedulePicker idPrefix="cp" value={when} onChange={setWhen} />}
            {schedule && <p className="dtable__muted">Nothing is sent before that time. The scheduler (npm run scheduler) starts it, and the campaign worker (npm run worker) sends it.</p>}
            <div className="row">
              <Button icon={Rocket} disabled={!data.canStart || scheduleInvalid} onClick={() => { setAgree(false); setStartError(""); setConfirmOpen(true); }}>{schedule ? "Review and schedule" : "Review and send"}</Button>
              <Button variant="ghost" onClick={load}>Refresh numbers</Button>
              {onDelete && <Button variant="ghost" icon={Trash2} onClick={onDelete}>Delete draft</Button>}
            </div>
          </div></CardBody></Card>

          <ConfirmDialog open={confirmOpen} title={schedule ? "Confirm and schedule" : "Confirm and send"} confirmLabel={schedule ? "Schedule campaign" : "Send campaign"} loading={starting} disabled={!agree} onClose={() => setConfirmOpen(false)} onConfirm={start}>
            <p><strong>{formatNumber(a.eligible)}</strong> {a.eligible === 1 ? "person" : "people"} will be messaged{scheduledAt ? ` at ${formatInZone(scheduledAt, when.timezone)}` : " now"}. {formatNumber(a.invalid + a.excluded)} {a.invalid + a.excluded === 1 ? "contact is" : "contacts are"} excluded.</p>
            <p className="dtable__muted">Once started, messages cannot be recalled. You can pause or cancel the campaign, which stops everything not yet submitted.</p>
            <label className="cform__chip cprev__agree"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> I confirm these recipients opted in to receive this message.</label>
            {startError && <p className="form-field__error" role="alert">{startError}</p>}
          </ConfirmDialog>
        </div>
      )}
    </SectionState>
  );
}
