"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Save, Send, Trash2 } from "lucide-react";
import PageHeader from "@/components/common/PageHeader";
import Button from "@/components/common/Button";
import { Card, CardBody, CardHeader } from "@/components/common/Card";
import SectionState from "@/components/common/SectionState";
import Input from "@/components/forms/Input";
import Select from "@/components/forms/Select";
import Textarea from "@/components/forms/Textarea";
import TemplatePreview from "./TemplatePreview";
import { apiFetch, ApiError } from "@/lib/api/client";
import { BUILDER_CATEGORIES, HEADER_TYPES, LANGUAGES, TEMPLATE_LIMITS, emptyDraft, placeholders, slugifyName, toMetaComponents, validateDraft } from "@/lib/templates/builder";
import { notify } from "@/lib/utils/notify";
import "@/components/contacts/Contacts.css";
import "./TemplateBuilder.css";

const HEADER_LABEL = { NONE: "No header", TEXT: "Text", IMAGE: "Image", VIDEO: "Video", DOCUMENT: "Document (PDF)" };
const BUTTON_LABEL = { QUICK_REPLY: "Quick reply", URL: "Link (URL)", PHONE_NUMBER: "Call phone number", COPY_CODE: "Copy offer code" };
const MEDIA_KIND = { IMAGE: "image", VIDEO: "video", DOCUMENT: "document" };

/** Prepares a template locally. It is saved as a draft and NEVER approved here: only Meta approves templates. */
export default function TemplateBuilder({ id }) {
  const router = useRouter();
  const [draft, setDraft] = useState(emptyDraft());
  const [slugLocked, setSlugLocked] = useState(false);
  const [loaded, setLoaded] = useState(!id);
  const [loadError, setLoadError] = useState("");
  const [serverErrors, setServerErrors] = useState({});
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState("");
  const [mediaList, setMediaList] = useState([]);

  useEffect(() => {
    if (!id) return;
    apiFetch(`/api/templates/${id}`).then(({ template }) => {
      if (!template.builder) throw new Error("This template was not created in the builder and cannot be edited here.");
      setDraft({ ...emptyDraft(), ...template.builder });
      setSlugLocked(true);
      setLoaded(true);
    }).catch((e) => setLoadError(e.message));
  }, [id]);

  const kind = MEDIA_KIND[draft.header.type];
  useEffect(() => {
    if (!kind) { setMediaList([]); return; }
    apiFetch(`/api/media?kind=${kind}&limit=50`).then((r) => setMediaList(r.items)).catch(() => setMediaList([]));
  }, [kind]);

  const check = useMemo(() => validateDraft(draft), [draft]);
  const errors = showErrors ? { ...check.errors, ...serverErrors } : serverErrors;
  const components = useMemo(() => { try { return toMetaComponents({ ...draft, header: { ...draft.header, text: draft.header.text || "" }, body: { ...draft.body, text: draft.body.text || "" }, buttons: draft.buttons.map((b) => ({ ...b, text: b.text || "", url: b.url || "", example: b.example || "", phoneNumber: b.phoneNumber || "" })) }); } catch { return []; } }, [draft]);
  const bodyVars = [...new Set(placeholders(draft.body.text).numbers)].sort((a, b) => a - b);
  const headerVars = placeholders(draft.header.text).numbers;
  const chosenMedia = mediaList.find((m) => m.id === draft.header.mediaId);

  const patch = (changes) => { setDraft((d) => ({ ...d, ...changes })); setServerErrors({}); };
  const patchHeader = (changes) => { setDraft((d) => ({ ...d, header: { ...d.header, ...changes } })); setServerErrors({}); };
  const patchBody = (text) => setDraft((d) => ({ ...d, body: { text, examples: d.body.examples } }));
  const setExample = (i, v) => setDraft((d) => { const ex = [...d.body.examples]; ex[i] = v; return { ...d, body: { ...d.body, examples: ex } }; });
  const setButton = (i, changes) => setDraft((d) => ({ ...d, buttons: d.buttons.map((b, j) => (j === i ? { ...b, ...changes } : b)) }));
  const addVariable = () => patchBody(`${draft.body.text}{{${(bodyVars.at(-1) || 0) + 1}}}`);
  const addButton = (type) => setDraft((d) => ({ ...d, buttons: [...d.buttons, { type, text: "", url: "", example: "", phoneNumber: "" }] }));

  async function save(thenSubmit) {
    setShowErrors(true);
    if (!check.valid) { notify.error("Please fix the highlighted fields"); return; }
    setBusy(thenSubmit ? "submit" : "save");
    try {
      const res = await apiFetch(id ? `/api/templates/${id}` : "/api/templates", { method: id ? "PATCH" : "POST", body: draft });
      if (thenSubmit) {
        try {
          await apiFetch(`/api/templates/${res.template._id}/submit`, { method: "POST", body: {} });
          notify.success("Submitted to Meta for review. Status: pending");
        } catch (e) {
          notify.error(`Saved as a draft, but Meta did not accept it: ${e.message}`);
        }
      } else notify.success("Draft saved. It is not approved and cannot be sent yet.");
      router.push("/templates");
    } catch (e) {
      if (e instanceof ApiError && e.fields) setServerErrors(e.fields);
      notify.error(e.status === 409 ? "A template with this name and language already exists" : e.message);
    } finally { setBusy(""); }
  }

  if (loadError) return <SectionState error={loadError} />;
  if (!loaded) return <SectionState loading skeletonHeight={120} rows={3} />;
  const hint = (n) => `${draft[n].length}/${TEMPLATE_LIMITS[n]}`;

  return (
    <>
      <PageHeader title={id ? "Edit template draft" : "New template"} description="Prepare a template here, then submit it to Meta. It stays a draft until Meta approves it."
        actions={<Button variant="secondary" href="/templates">Cancel</Button>} />
      <div className="tb">
        <div className="tb__form">
          <Card aria-labelledby="tb-basic"><CardHeader titleId="tb-basic" title="Basics" />
            <CardBody><div className="tb__grid">
              <Input id="tb-name" label="Template name" value={draft.name} onChange={(e) => { const name = e.target.value; setDraft((d) => ({ ...d, name, ...(slugLocked ? {} : { metaTemplateName: slugifyName(name) }) })); }} error={errors.name} maxLength={120} placeholder="Summer sale" />
              <Input id="tb-meta" label="Meta template name" value={draft.metaTemplateName} onChange={(e) => { setSlugLocked(true); patch({ metaTemplateName: e.target.value.toLowerCase() }); }} error={errors.metaTemplateName} hint="Lowercase letters, numbers and underscores. Cannot be changed after Meta accepts it." />
              <Select id="tb-cat" label="Category" value={draft.category} onChange={(e) => patch({ category: e.target.value })} error={errors.category} options={BUILDER_CATEGORIES.map((c) => ({ value: c, label: c === "MARKETING" ? "Marketing (offers, promotions)" : "Utility (orders, updates)" }))} />
              <Select id="tb-lang" label="Language" value={draft.language} onChange={(e) => patch({ language: e.target.value })} error={errors.language} options={LANGUAGES.map((l) => ({ value: l.code, label: `${l.label} (${l.code})` }))} />
            </div></CardBody></Card>

          <Card aria-labelledby="tb-header"><CardHeader titleId="tb-header" title="Header (optional)" />
            <CardBody><div className="stack">
              <Select id="tb-htype" label="Header type" value={draft.header.type} onChange={(e) => patchHeader({ type: e.target.value, mediaId: "" })} options={HEADER_TYPES.map((t) => ({ value: t, label: HEADER_LABEL[t] }))} />
              {draft.header.type === "TEXT" && <>
                <Input id="tb-htext" label={`Header text (${hint("header").replace(/\d+\//, `${draft.header.text.length}/`)})`} value={draft.header.text} onChange={(e) => patchHeader({ text: e.target.value })} error={errors.headerText} placeholder="Sale starts today" />
                {headerVars.length > 0 && <Input id="tb-hex" label="Example for {{1}} in the header" value={draft.header.example} onChange={(e) => patchHeader({ example: e.target.value })} error={errors.headerExample} />}
              </>}
              {kind && (
                <label className="form-field"><span className="form-field__label">Example {kind} (from the Media Library)</span>
                  <select className="form-control" id="tb-hmedia" value={draft.header.mediaId} onChange={(e) => patchHeader({ mediaId: e.target.value })} aria-invalid={Boolean(errors.headerMedia)}><option value="">Choose a file...</option>{mediaList.map((m) => <option key={m.id} value={m.id}>{m.displayName}</option>)}</select>
                  {errors.headerMedia ? <span className="form-field__error">{errors.headerMedia}</span> : <span className="form-field__hint">Meta reviews this example. The actual file for each campaign is chosen later. {mediaList.length === 0 && `You have no ${kind} files yet: upload one in the Media Library.`}</span>}
                </label>
              )}
            </div></CardBody></Card>

          <Card aria-labelledby="tb-body"><CardHeader titleId="tb-body" title="Message body" subtitle="Use {{1}}, {{2}} for variables that change per person" />
            <CardBody><div className="stack">
              <Textarea id="tb-btext" label={`Body text (${draft.body.text.length}/${TEMPLATE_LIMITS.body})`} rows={6} value={draft.body.text} onChange={(e) => patchBody(e.target.value)} error={errors.body} placeholder="Hi {{1}}, enjoy {{2}} off this week. Shop now!" />
              <div className="row"><Button variant="secondary" size="sm" icon={Plus} onClick={addVariable}>Add variable {`{{${(bodyVars.at(-1) || 0) + 1}}}`}</Button></div>
              {bodyVars.length > 0 && <fieldset className="cform__fieldset"><legend>Example values (shown to Meta reviewers)</legend>
                {bodyVars.map((n, i) => <label className="tb__example" key={n}><code>{`{{${n}}}`}</code><input className="form-control" aria-label={`Example for ${n}`} value={draft.body.examples[i] || ""} onChange={(e) => setExample(i, e.target.value)} placeholder={i === 0 ? "Asha" : "20%"} /></label>)}
                {errors.bodyExamples && <p className="form-field__error">{errors.bodyExamples}</p>}</fieldset>}
              <Input id="tb-footer" label={`Footer (optional, ${draft.footer.length}/${TEMPLATE_LIMITS.footer})`} value={draft.footer} onChange={(e) => patch({ footer: e.target.value })} error={errors.footer} placeholder="Reply STOP to opt out" />
            </div></CardBody></Card>

          <Card aria-labelledby="tb-buttons"><CardHeader titleId="tb-buttons" title="Buttons (optional)" subtitle="Up to 10. Quick replies must stay together." />
            <CardBody><div className="stack">
              {draft.buttons.map((b, i) => (
                <fieldset className="cform__fieldset" key={i}><legend>{BUTTON_LABEL[b.type]}</legend>
                  {b.type !== "COPY_CODE" && <Input id={`tb-b${i}-t`} label="Button text" value={b.text} onChange={(e) => setButton(i, { text: e.target.value })} error={errors[`button.${i}.text`]} maxLength={TEMPLATE_LIMITS.buttonText} />}
                  {b.type === "URL" && <>
                    <Input id={`tb-b${i}-u`} label="Link" value={b.url} onChange={(e) => setButton(i, { url: e.target.value })} error={errors[`button.${i}.url`]} placeholder="https://example.com/offers/{{1}}" hint="Add {{1}} at the very end for a link that changes per person." />
                    {/\{\{1\}\}$/.test(b.url.trim()) && <Input id={`tb-b${i}-e`} label="Example link" value={b.example} onChange={(e) => setButton(i, { example: e.target.value })} error={errors[`button.${i}.example`]} placeholder="https://example.com/offers/summer" />}
                  </>}
                  {b.type === "PHONE_NUMBER" && <Input id={`tb-b${i}-p`} label="Phone number" value={b.phoneNumber} onChange={(e) => setButton(i, { phoneNumber: e.target.value })} error={errors[`button.${i}.phoneNumber`]} placeholder="+919876543210" />}
                  {b.type === "COPY_CODE" && <Input id={`tb-b${i}-c`} label="Example offer code" value={b.example} onChange={(e) => setButton(i, { example: e.target.value })} error={errors[`button.${i}.example`]} placeholder="SAVE20" />}
                  <div><Button variant="ghost" size="sm" icon={Trash2} onClick={() => setDraft((d) => ({ ...d, buttons: d.buttons.filter((_, j) => j !== i) }))}>Remove button</Button></div>
                </fieldset>
              ))}
              {errors.buttons && <p className="form-field__error">{errors.buttons}</p>}
              <div className="row">{Object.keys(BUTTON_LABEL).map((t) => <Button key={t} variant="secondary" size="sm" icon={Plus} disabled={draft.buttons.length >= TEMPLATE_LIMITS.buttons} onClick={() => addButton(t)}>{BUTTON_LABEL[t]}</Button>)}</div>
            </div></CardBody></Card>

          <div className="row tb__actions">
            <Button icon={Save} variant="secondary" loading={busy === "save"} disabled={Boolean(busy)} onClick={() => save(false)}>Save draft</Button>
            <Button icon={Send} loading={busy === "submit"} disabled={Boolean(busy)} onClick={() => save(true)}>Save and submit to Meta</Button>
          </div>
        </div>

        <aside className="tb__side" aria-label="Preview">
          <Card><CardHeader title="Preview" subtitle="How the message will look" />
            <CardBody>
              <TemplatePreview components={components} headerMediaUrl={chosenMedia?.thumbnailUrl || (chosenMedia?.kind === "image" ? chosenMedia.secureUrl : undefined)} samples={{ header: { 1: draft.header.example }, body: Object.fromEntries(bodyVars.map((n, i) => [n, draft.body.examples[i]])) }} />
              {check.warnings.length > 0 && <ul className="tb__warnings" role="status">{check.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
              <p className="dtable__muted" style={{ marginTop: "var(--space-3)" }}>Saving never marks a template as approved. Meta reviews it, usually within minutes to a day.</p>
            </CardBody></Card>
        </aside>
      </div>
    </>
  );
}
