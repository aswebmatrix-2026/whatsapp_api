"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Webhook } from "lucide-react";
import PageHeader from "@/components/common/PageHeader";
import Button from "@/components/common/Button";
import { Card, CardBody } from "@/components/common/Card";
import EmptyState from "@/components/common/EmptyState";
import SectionState from "@/components/common/SectionState";
import Pagination from "@/components/common/Pagination";
import StatusBadge from "@/components/common/StatusBadge";
import Modal from "@/components/common/Modal";
import Input from "@/components/forms/Input";
import Select from "@/components/forms/Select";
import { useDebounce } from "@/hooks/useDebounce";
import { apiFetch, qs, ApiError } from "@/lib/api/client";
import { formatDateTime } from "@/lib/utils/format";
import { notify } from "@/lib/utils/notify";
import "@/components/contacts/Contacts.css";
import "./WebhookEventLog.css";

const STATUS_OPTIONS = [
  { value: "all", label: "All statuses" },
  { value: "processed", label: "Processed" },
  { value: "processing", label: "Processing" },
  { value: "retrying", label: "Will retry" },
  { value: "failed", label: "Failed, gave up" },
];
const TYPE_OPTIONS = [
  { value: "", label: "All event types" },
  { value: "messages", label: "Messages and statuses" },
  { value: "message_template_status_update", label: "Template status" },
];
const TONE = { processed: "success", processing: "info", retrying: "warning", failed: "danger" };
const LABEL = { processed: "Processed", processing: "Processing", retrying: "Will retry", failed: "Failed" };
const KIND = { status: "Delivery status", message: "Incoming message", template: "Template status", other: "Other" };

export default function WebhookEventLog() {
  const [status, setStatus] = useState("all");
  const [eventType, setEventType] = useState("");
  const [phone, setPhone] = useState("");
  const [messageId, setMessageId] = useState("");
  const debouncedPhone = useDebounce(phone);
  const debouncedMessageId = useDebounce(messageId);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(25);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState({ open: false, loading: false, data: null, error: "" });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await apiFetch(`/api/whatsapp/webhook-events${qs({ status, eventType, phone: debouncedPhone, messageId: debouncedMessageId, page, limit })}`));
      setError("");
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [status, eventType, debouncedPhone, debouncedMessageId, page, limit]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => setPage(1), [status, eventType, debouncedPhone, debouncedMessageId, limit]);

  async function openDetail(id) {
    setDetail({ open: true, loading: true, data: null, error: "" });
    try {
      setDetail({ open: true, loading: false, data: await apiFetch(`/api/whatsapp/webhook-events/${id}`), error: "" });
    } catch (e) {
      setDetail({ open: true, loading: false, data: null, error: e instanceof ApiError ? e.message : "Could not load this event" });
    }
  }

  const items = data?.items ?? [];
  const d = detail.data;
  return (
    <>
      <PageHeader
        title="Webhook events"
        description="Every delivery Meta sends to this app: delivery statuses, incoming messages and template updates. Message text is not shown here."
        actions={<Button variant="secondary" icon={RefreshCw} onClick={load} loading={loading && !!data}>Refresh</Button>}
      />
      <div className="toolbar webhook-filters">
        <Select id="we-status" label="Status" value={status} onChange={(e) => setStatus(e.target.value)} options={STATUS_OPTIONS} />
        <Select id="we-type" label="Event type" value={eventType} onChange={(e) => setEventType(e.target.value)} options={TYPE_OPTIONS} />
        <Input id="we-phone" label="Contact number" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="919876543210" inputMode="numeric" />
        <Input id="we-msg" label="Message ID" value={messageId} onChange={(e) => setMessageId(e.target.value)} placeholder="wamid..." />
      </div>

      <Card>
        <CardBody>
          <SectionState
            loading={loading && !data}
            error={error}
            onRetry={load}
            skeletonHeight={44}
            rows={4}
            isEmpty={!loading && items.length === 0}
            empty={<EmptyState icon={Webhook} title="No webhook events yet" description="Once Meta sends a status or message, it appears here. Check that the callback URL and subscriptions are set up in WhatsApp Settings." />}
          >
            <div className="dtable__scroll">
              <table className="dtable" style={{ minWidth: 980 }}>
                <caption className="sr-only">Webhook events</caption>
                <thead>
                  <tr>
                    <th>Received</th><th>Event type</th><th>Message ID</th><th>Contact number</th><th>Event time</th><th>Items</th><th>Status</th><th>Error</th><th><span className="sr-only">Details</span></th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((row) => (
                    <tr key={row.id}>
                      <td>{formatDateTime(row.receivedAt)}</td>
                      <td><code className="webhook-code">{row.eventType}</code></td>
                      <td><code className="webhook-code">{row.messageId ?? "—"}</code></td>
                      <td>{row.contactNumber ? `+${row.contactNumber}` : "—"}</td>
                      <td>{formatDateTime(row.eventTimestamp)}</td>
                      <td>{row.itemCount}</td>
                      <td><StatusBadge tone={TONE[row.processingStatus] ?? "neutral"}>{LABEL[row.processingStatus] ?? row.processingStatus}</StatusBadge></td>
                      <td className="webhook-error" title={row.processingError ?? ""}>{row.processingError ? <>{row.processingError}<span className="dtable__muted"> (attempt {row.attempts})</span></> : <span className="dtable__muted">None</span>}</td>
                      <td><Button variant="ghost" size="sm" onClick={() => openDetail(row.id)}>Details</Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination pagination={data?.pagination} onPage={setPage} onLimit={setLimit} label="events" />
          </SectionState>
        </CardBody>
      </Card>

      <Modal open={detail.open} title="Webhook event" onClose={() => setDetail({ open: false, loading: false, data: null, error: "" })} size="lg">
        {detail.loading && <p className="dtable__muted">Loading…</p>}
        {detail.error && <p className="callout callout--danger" role="alert">{detail.error}</p>}
        {d && (
          <div className="stack">
            <dl className="webhook-meta">
              <dt>Event type</dt><dd><code className="webhook-code">{d.eventType}</code></dd>
              <dt>Received</dt><dd>{formatDateTime(d.receivedAt)}</dd>
              <dt>Processing</dt><dd><StatusBadge tone={TONE[d.processingStatus]}>{LABEL[d.processingStatus]}</StatusBadge> <span className="dtable__muted">{d.attempts} attempt{d.attempts === 1 ? "" : "s"}</span></dd>
              {d.processedAt && <><dt>Finished</dt><dd>{formatDateTime(d.processedAt)}</dd></>}
            </dl>
            {d.processingError && <p className="callout callout--danger">{d.processingError}</p>}
            <h3 className="webhook-subhead">Contents ({d.items.length})</h3>
            <div className="dtable__scroll">
              <table className="dtable" style={{ minWidth: 520 }}>
                <caption className="sr-only">Items in this delivery</caption>
                <thead><tr><th>Kind</th><th>Message ID</th><th>Contact number</th><th>Status</th><th>Time</th></tr></thead>
                <tbody>
                  {d.items.map((it, i) => (
                    <tr key={i}>
                      <td>{KIND[it.kind] ?? it.kind}{it.messageType ? ` (${it.messageType})` : ""}</td>
                      <td><code className="webhook-code">{it.messageId ?? "—"}</code></td>
                      <td>{it.phoneNumber ? `+${it.phoneNumber}` : "—"}</td>
                      <td>{it.status ?? "—"}{it.errorCode ? <span className="dtable__muted"> code {it.errorCode}</span> : null}</td>
                      <td>{it.at ? formatDateTime(it.at) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <h3 className="webhook-subhead">Payload (message text and names removed)</h3>
            <pre className="webhook-json">{JSON.stringify(d.payload, null, 2)}</pre>
          </div>
        )}
      </Modal>
    </>
  );
}
