"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Copy, Download, File as FileIcon, FileAudio, FileText, Film, Image as ImageIcon, Pencil, Trash2, Upload } from "lucide-react";
import PageHeader from "@/components/common/PageHeader";
import Button from "@/components/common/Button";
import { Card, CardBody } from "@/components/common/Card";
import EmptyState from "@/components/common/EmptyState";
import SectionState from "@/components/common/SectionState";
import Pagination from "@/components/common/Pagination";
import StatusBadge from "@/components/common/StatusBadge";
import Modal, { ConfirmDialog } from "@/components/common/Modal";
import Input from "@/components/forms/Input";
import { useDebounce } from "@/hooks/useDebounce";
import { apiFetch, apiUpload, qs, ApiError } from "@/lib/api/client";
import { formatDateTime } from "@/lib/utils/format";
import { notify } from "@/lib/utils/notify";
import { cn } from "@/lib/utils/classNames";
import "@/components/contacts/Contacts.css";
import "./MediaLibrary.css";

const KINDS = [["", "All"], ["image", "Images"], ["video", "Videos"], ["audio", "Audio"], ["document", "Documents"]];
const ICON = { image: ImageIcon, video: Film, audio: FileAudio, document: FileText };
const size = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

function Preview({ media, large = false }) {
  const Icon = ICON[media.kind] || FileIcon;
  if (media.kind === "image") return <img className={cn("mpreview", large && "mpreview--large")} src={large ? media.secureUrl : media.thumbnailUrl || media.secureUrl} alt={media.displayName} loading="lazy" />;
  if (media.kind === "video" && large) return <video className="mpreview mpreview--large" src={media.secureUrl} controls preload="metadata" />;
  if (media.kind === "audio" && large) return <audio className="mpreview__audio" src={media.secureUrl} controls preload="none" />;
  if (media.mimeType === "application/pdf" && large) return <iframe className="mpreview mpreview--pdf" src={media.secureUrl} title={media.displayName} />;
  if (media.kind === "video" && media.thumbnailUrl) return <img className="mpreview" src={media.thumbnailUrl} alt={media.displayName} loading="lazy" />;
  return <div className="mpreview mpreview--icon" aria-hidden="true"><Icon size={large ? 56 : 40} /><span>{(media.format || media.mimeType || "file").toUpperCase().slice(0, 6)}</span></div>;
}

export default function MediaLibrary() {
  const [config, setConfig] = useState(null);
  const [search, setSearch] = useState("");
  const q = useDebounce(search);
  const [kind, setKind] = useState("");
  const [sort, setSort] = useState("-uploadedAt");
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(24);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [uploads, setUploads] = useState([]); // { name, progress, error, done }
  const [view, setView] = useState(null); // media + usage
  const [rename, setRename] = useState(null);
  const [del, setDel] = useState(null);
  const [delError, setDelError] = useState("");
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const fileRef = useRef(null);

  const load = useCallback(async () => {
    setLoading(true);
    try { setData(await apiFetch(`/api/media${qs({ search: q, kind, sort, page, limit })}`)); setError(""); } catch (e) { setError(e.message); } finally { setLoading(false); }
  }, [q, kind, sort, page, limit]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => setPage(1), [q, kind, sort, limit]);
  useEffect(() => { apiFetch("/api/media/config").then(setConfig).catch(() => {}); }, []);

  async function uploadFiles(fileList) {
    const files = [...fileList];
    if (!files.length) return;
    setUploads(files.map((f) => ({ name: f.name, progress: 0 })));
    for (let i = 0; i < files.length; i++) {
      const update = (patch) => setUploads((u) => u.map((x, j) => (j === i ? { ...x, ...patch } : x)));
      try {
        const fd = new FormData();
        fd.append("file", files[i]);
        await apiUpload("/api/media", fd, { onProgress: (p) => update({ progress: p }) });
        update({ progress: 100, done: true });
      } catch (e) {
        update({ error: e instanceof ApiError ? e.message : "Upload failed" });
      }
    }
    notify.success("Upload finished");
    setPage(1);
    load();
    setTimeout(() => setUploads((u) => u.filter((x) => x.error)), 4000);
  }

  async function open(m) {
    setView({ media: m, usage: null });
    try { setView(await apiFetch(`/api/media/${m.id}`)); } catch { /* keep basic view */ }
  }
  const copy = async (text) => { try { await navigator.clipboard.writeText(text); notify.success("Copied"); } catch { notify.error("Could not copy"); } };

  async function saveRename() {
    if (!rename.name.trim()) return setRename((r) => ({ ...r, error: "Name cannot be empty" }));
    setBusy(true);
    try { await apiFetch(`/api/media/${rename.id}`, { method: "PATCH", body: { displayName: rename.name } }); notify.success("Renamed"); setRename(null); setView(null); load(); } catch (e) { setRename((r) => ({ ...r, error: e.message })); } finally { setBusy(false); }
  }
  async function remove() {
    setBusy(true);
    setDelError("");
    try { const r = await apiFetch(`/api/media/${del.id}`, { method: "DELETE" }); notify.success(r.affectedInactiveCampaigns ? `Deleted. ${r.affectedInactiveCampaigns} finished campaign(s) used it.` : "File deleted"); setDel(null); setView(null); load(); } catch (e) { setDelError(e.message); } finally { setBusy(false); }
  }

  const items = data?.items ?? [];
  const notConfigured = config && !config.configured;
  return (
    <>
      <PageHeader title="Media Library" description="Images, videos, audio and documents you can reuse in campaigns." actions={<Button icon={Upload} disabled={notConfigured} onClick={() => fileRef.current?.click()}>Upload</Button>} />
      <input ref={fileRef} type="file" multiple className="sr-only" aria-label="Upload files" accept=".jpg,.jpeg,.png,.webp,.pdf,.mp4,.3gp,.aac,.m4a,.mp3,.amr,.ogg,.opus,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt" onChange={(e) => { uploadFiles(e.target.files); e.target.value = ""; }} />

      {notConfigured && <p className="callout callout--warn" style={{ marginBottom: "var(--space-4)" }}><AlertTriangle size={16} style={{ display: "inline", verticalAlign: "-3px" }} aria-hidden="true" /> Cloudinary is not configured. Add CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET to .env.local and restart the app.</p>}
      <div className={cn("mdrop", drag && "is-drag", notConfigured && "is-disabled")} onDragOver={(e) => { e.preventDefault(); if (!notConfigured) setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={(e) => { e.preventDefault(); setDrag(false); if (!notConfigured) uploadFiles(e.dataTransfer.files); }}>
        <Upload size={20} aria-hidden="true" /> <span>Drag files here, or use Upload. {config && <span className="dtable__muted">Max: image {config.limitsMb.image} MB · video {config.limitsMb.video} MB · audio {config.limitsMb.audio} MB · document {config.limitsMb.document} MB</span>}</span>
      </div>
      {uploads.length > 0 && <ul className="uplist" aria-live="polite">{uploads.map((u, i) => <li key={i} className={cn("uplist__item", u.error && "is-error")}><span className="uplist__name">{u.name}</span>{u.error ? <span role="alert">{u.error}</span> : <span className="uplist__bar" role="progressbar" aria-valuenow={u.progress}><span style={{ width: `${u.progress}%` }} /></span>}</li>)}</ul>}

      <div className="toolbar" style={{ marginTop: "var(--space-4)" }}>
        <div className="toolbar__search"><input className="form-control" type="search" placeholder="Search by name" aria-label="Search media" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
        <div className="mkinds" role="group" aria-label="File type">{KINDS.map(([v, l]) => <button key={v} type="button" className={cn("mkinds__btn", kind === v && "is-active")} aria-pressed={kind === v} onClick={() => setKind(v)}>{l}</button>)}</div>
        <select className="form-control" aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value)}><option value="-uploadedAt">Newest first</option><option value="uploadedAt">Oldest first</option><option value="displayName">Name A-Z</option><option value="-displayName">Name Z-A</option><option value="-bytes">Largest first</option><option value="bytes">Smallest first</option></select>
      </div>

      <SectionState loading={loading && !data} error={error} onRetry={load} skeletonHeight={220} rows={2} isEmpty={!loading && items.length === 0}
        empty={<Card><CardBody><EmptyState icon={ImageIcon} title={q || kind ? "No files match" : "No media yet"} description={q || kind ? "Try a different search or file type." : "Upload your first image, video or document to reuse it in campaigns."} action={!q && !kind && !notConfigured && <Button icon={Upload} onClick={() => fileRef.current?.click()}>Upload</Button>} /></CardBody></Card>}>
        <div className="mgrid" aria-busy={loading}>
          {items.map((m) => (
            <article key={m.id} className="mcard">
              <button type="button" className="mcard__preview" onClick={() => open(m)} aria-label={`Preview ${m.displayName}`}><Preview media={m} /></button>
              <div className="mcard__body">
                <p className="mcard__name" title={m.displayName}>{m.displayName}</p>
                <p className="dtable__muted">{size(m.bytes)} · {new Date(m.uploadedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}</p>
                <div className="row"><StatusBadge tone="neutral">{m.kind}</StatusBadge>{m.status === "deleting" && <StatusBadge tone="warning">Deleting</StatusBadge>}{!m.whatsapp.sendable && <StatusBadge tone="warning">Not for WhatsApp</StatusBadge>}</div>
              </div>
              <div className="mcard__actions">
                <button type="button" className="icon-btn" aria-label={`Copy URL of ${m.displayName}`} onClick={() => copy(m.secureUrl)}><Copy size={16} aria-hidden="true" /></button>
                <button type="button" className="icon-btn" aria-label={`Rename ${m.displayName}`} onClick={() => setRename({ id: m.id, name: m.displayName })}><Pencil size={16} aria-hidden="true" /></button>
                <button type="button" className="icon-btn icon-btn--danger" aria-label={`Delete ${m.displayName}`} onClick={() => { setDel(m); setDelError(""); }}><Trash2 size={16} aria-hidden="true" /></button>
              </div>
            </article>
          ))}
        </div>
        <Pagination pagination={data?.pagination} onPage={setPage} onLimit={setLimit} label="files" />
      </SectionState>

      <Modal open={Boolean(view)} title={view?.media?.displayName ?? "File"} size="lg" onClose={() => setView(null)}
        footer={view && <><Button variant="secondary" icon={Download} href={view.media.secureUrl} target="_blank" rel="noopener noreferrer">Open original</Button><Button variant="secondary" icon={Pencil} onClick={() => setRename({ id: view.media.id, name: view.media.displayName })}>Rename</Button><Button variant="danger" icon={Trash2} onClick={() => { setDel(view.media); setDelError(""); }}>Delete</Button></>}>
        {view && (
          <div className="stack">
            <div className="mview"><Preview media={view.media} large /></div>
            {view.media.whatsapp.note && <p className="callout callout--warn">{view.media.whatsapp.note}</p>}
            <dl className="facts">
              <div><dt>Type</dt><dd>{view.media.mimeType} ({view.media.kind})</dd></div>
              <div><dt>Size</dt><dd>{size(view.media.bytes)}</dd></div>
              <div><dt>Uploaded</dt><dd>{formatDateTime(view.media.uploadedAt)}</dd></div>
              <div><dt>Original name</dt><dd>{view.media.originalName}</dd></div>
            </dl>
            <div><span className="dtable__muted">Cloudinary URL</span><div className="murl"><code>{view.media.secureUrl}</code><Button size="sm" variant="secondary" icon={Copy} onClick={() => copy(view.media.secureUrl)}>Copy</Button></div></div>
            <p className="dtable__muted">WhatsApp does not use this URL directly. The file is uploaded to WhatsApp automatically when it is sent.</p>
            {view.usage && <div><span className="dtable__muted">Used in {view.usage.total} campaign{view.usage.total === 1 ? "" : "s"}{view.usage.active ? ` (${view.usage.active} active)` : ""}</span>{view.usage.campaigns.length > 0 && <div className="chips" style={{ marginTop: 4 }}>{view.usage.campaigns.map((c) => <span key={c.id} className="chip">{c.name} · {c.status}</span>)}</div>}</div>}
          </div>
        )}
      </Modal>

      <Modal open={Boolean(rename)} title="Rename file" size="sm" onClose={() => setRename(null)} closeDisabled={busy} footer={<><Button variant="secondary" onClick={() => setRename(null)} disabled={busy}>Cancel</Button><Button loading={busy} onClick={saveRename}>Save</Button></>}>
        <Input id="rn" label="Display name" value={rename?.name ?? ""} onChange={(e) => setRename((r) => ({ ...r, name: e.target.value, error: undefined }))} error={rename?.error} maxLength={150} autoFocus hint="Only changes the name shown here. The file itself is not touched." />
      </Modal>
      <ConfirmDialog open={Boolean(del)} title="Delete this file?" danger confirmLabel="Delete" loading={busy} onClose={() => setDel(null)} onConfirm={remove}>
        <div className="stack"><p><strong>{del?.displayName}</strong> will be removed from Cloudinary and from your library. This cannot be undone. Files used by an active campaign cannot be deleted.</p>{delError && <p className="cform__error" role="alert">{delError}</p>}</div>
      </ConfirmDialog>
    </>
  );
}
