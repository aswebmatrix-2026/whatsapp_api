"use client";

import { useCallback, useEffect, useState } from "react";
import { Inbox, MessageSquareReply, RefreshCw, Send } from "lucide-react";
import PageHeader from "@/components/common/PageHeader";
import Button from "@/components/common/Button";
import { Card, CardBody } from "@/components/common/Card";
import EmptyState from "@/components/common/EmptyState";
import SectionState from "@/components/common/SectionState";
import Pagination from "@/components/common/Pagination";
import StatusBadge from "@/components/common/StatusBadge";
import Textarea from "@/components/forms/Textarea";
import { apiFetch, ApiError } from "@/lib/api/client";
import { formatDateTime } from "@/lib/utils/format";
import { notify } from "@/lib/utils/notify";
import "./Inbox.css";

const MAX_REPLY = 4096;
const TYPE_LABEL = { text: "Text", image: "Image", video: "Video", document: "Document", audio: "Audio", interactive: "Button or list reply", other: "Other" };

/** Incoming messages with a reply box for the ones that can be answered within WhatsApp's rules. */
export default function InboxManager() {
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(25);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [openReply, setOpenReply] = useState(null); // message id whose reply box is open
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [replyError, setReplyError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await apiFetch(`/api/inbox?page=${page}&limit=${limit}`));
      setError("");
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [page, limit]);

  useEffect(() => { load(); }, [load]);

  function toggleReply(id) {
    setOpenReply((current) => (current === id ? null : id));
    setDraft("");
    setReplyError("");
  }

  async function send(item) {
    const text = draft.trim();
    if (!text) return setReplyError("Write a message first");
    setSending(true);
    setReplyError("");
    try {
      await apiFetch("/api/inbox/reply", { method: "POST", body: { contactId: item.contactId, text } });
      notify.success("Reply accepted by WhatsApp. Delivery updates will follow.");
      setOpenReply(null);
      setDraft("");
    } catch (e) {
      setReplyError(e instanceof ApiError ? e.message : "Could not send the reply");
    } finally {
      setSending(false);
    }
  }

  const items = data?.items ?? [];
  return (
    <>
      <PageHeader
        title="Inbox"
        description="Messages people send you on WhatsApp. You can reply to saved contacts who have opted in, within 24 hours of their last message."
        actions={<Button variant="secondary" icon={RefreshCw} onClick={load} loading={loading && !!data}>Refresh</Button>}
      />
      <Card>
        <CardBody>
          <SectionState
            loading={loading && !data}
            error={error}
            onRetry={load}
            skeletonHeight={96}
            rows={3}
            isEmpty={!loading && items.length === 0}
            empty={<EmptyState icon={Inbox} title="No messages yet" description="Replies and questions from people will appear here as soon as WhatsApp delivers them." />}
          >
            <ul className="inbox-list">
              {items.map((item) => {
                const isOpen = openReply === item.id;
                return (
                  <li key={item.id} className="inbox-item">
                    <div className="inbox-item__head">
                      <div>
                        <strong>{item.contactName || `+${item.phoneNumber}`}</strong>
                        {item.contactName && <span className="dtable__muted"> +{item.phoneNumber}</span>}
                      </div>
                      <div className="inbox-item__meta">
                        <StatusBadge tone="info">{TYPE_LABEL[item.messageType] ?? "Other"}</StatusBadge>
                        <time dateTime={new Date(item.receivedAt).toISOString()}>{formatDateTime(item.receivedAt)}</time>
                      </div>
                    </div>

                    {item.content ? <p className="inbox-item__text">{item.content}</p> : null}
                    {item.media && (
                      <p className="inbox-item__media">
                        Attachment: {item.media.filename || item.media.mimeType || "file"}
                        {item.media.mimeType && item.media.filename ? ` (${item.media.mimeType})` : ""}. The file is not downloaded.
                      </p>
                    )}
                    {!item.content && !item.media && <p className="dtable__muted">No text in this message.</p>}
                    {item.contextMessageId && <p className="dtable__muted inbox-item__context">In reply to an earlier message.</p>}

                    {item.canReply ? (
                      <div className="inbox-item__actions">
                        <Button variant="secondary" size="sm" icon={MessageSquareReply} onClick={() => toggleReply(item.id)} aria-expanded={isOpen}>
                          {isOpen ? "Close reply" : "Reply"}
                        </Button>
                      </div>
                    ) : (
                      <p className="callout inbox-item__blocked">{item.replyBlockedReason}</p>
                    )}

                    {isOpen && (
                      <div className="inbox-reply">
                        <Textarea
                          id={`reply-${item.id}`}
                          label={`Reply to ${item.contactName || `+${item.phoneNumber}`}`}
                          value={draft}
                          onChange={(e) => setDraft(e.target.value)}
                          maxLength={MAX_REPLY}
                          rows={3}
                          hint={`${draft.length}/${MAX_REPLY} characters. Replies are sent as plain text.`}
                          error={replyError || undefined}
                        />
                        <div className="inbox-reply__actions">
                          <Button icon={Send} loading={sending} onClick={() => send(item)} disabled={!draft.trim()}>Send reply</Button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            <Pagination pagination={data?.pagination} onPage={setPage} onLimit={setLimit} label="messages" />
          </SectionState>
        </CardBody>
      </Card>
    </>
  );
}
