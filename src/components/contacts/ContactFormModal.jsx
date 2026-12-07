"use client";

import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import Modal from "@/components/common/Modal";
import Button from "@/components/common/Button";
import Input from "@/components/forms/Input";
import Select from "@/components/forms/Select";
import Textarea from "@/components/forms/Textarea";
import Checkbox from "@/components/forms/Checkbox";
import { apiFetch, ApiError } from "@/lib/api/client";
import { notify } from "@/lib/utils/notify";
import "./Contacts.css";

export const CONSENT_SOURCES = [
  { value: "website", label: "Website / form" },
  { value: "whatsapp", label: "Replied on WhatsApp" },
  { value: "manual", label: "Told us in person / by phone" },
  { value: "import", label: "Existing consent records" },
  { value: "api", label: "Another system" },
  { value: "other", label: "Other" },
];

const empty = { name: "", countryCode: "91", phoneNumber: "", email: "", city: "", tags: "", groups: [], custom: [], optIn: false, optInSource: "website", optInAt: "", consentNote: "", confirm: false };

/** Add or edit a contact. Consent can only be recorded when ADDING; changes later go through the contact page. */
export default function ContactFormModal({ open, contact, groups = [], onClose, onSaved }) {
  const editing = Boolean(contact);
  const [v, setV] = useState(empty);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setFormError("");
    setV(editing ? { ...empty, name: contact.name, phoneNumber: contact.phoneNumber, countryCode: contact.countryCode, email: contact.email || "", city: contact.city || "", tags: (contact.tags || []).join(", "), groups: (contact.groups || []).map((g) => g._id || g), custom: Object.entries(contact.customFields || {}).map(([key, value]) => ({ key, value })) } : empty);
  }, [open, contact, editing]);

  const set = (name) => (e) => { setV((s) => ({ ...s, [name]: e.target.type === "checkbox" ? e.target.checked : e.target.value })); setErrors((s) => ({ ...s, [name]: undefined })); };
  const toggleGroup = (id) => setV((s) => ({ ...s, groups: s.groups.includes(id) ? s.groups.filter((g) => g !== id) : [...s.groups, id] }));

  async function submit(e) {
    e.preventDefault();
    const found = {};
    if (!v.name.trim()) found.name = "Name is required";
    if (!editing && !v.phoneNumber.trim()) found.phoneNumber = "Phone number is required";
    if (v.optIn && !v.confirm) found.confirm = "Confirm that this person agreed to receive WhatsApp messages";
    setErrors(found);
    if (Object.keys(found).length) return;

    const body = { name: v.name.trim(), email: v.email.trim() || undefined, city: v.city.trim() || undefined, tags: v.tags.split(",").map((t) => t.trim()).filter(Boolean), groups: v.groups, customFields: Object.fromEntries(v.custom.filter((c) => c.key.trim()).map((c) => [c.key.trim(), c.value])) };
    if (editing) { body.email = v.email.trim(); body.city = v.city.trim(); }
    if (!editing) {
      body.phoneNumber = v.phoneNumber.trim();
      body.countryCode = v.countryCode.trim() || undefined;
      if (v.optIn) Object.assign(body, { whatsappOptIn: true, optInSource: v.optInSource, optInAt: v.optInAt || undefined, consentNote: v.consentNote.trim() || undefined });
    }
    setSaving(true);
    setFormError("");
    try {
      const res = await apiFetch(editing ? `/api/contacts/${contact._id}` : "/api/contacts", { method: editing ? "PATCH" : "POST", body });
      notify.success(editing ? "Contact updated" : "Contact added");
      onSaved?.(res.contact);
      onClose();
    } catch (error) {
      if (error instanceof ApiError) {
        const d = error.fields || {};
        setErrors({ phoneNumber: d.phoneNumber, name: d.name, email: d.email, optInSource: d.optInSource, customFields: d.customFields });
        setFormError(error.status === 409 && d.existingId ? `A contact with this number already exists: ${d.existingName || "open it from the list"}.` : error.message);
      } else setFormError("Something went wrong. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open={open} title={editing ? "Edit contact" : "Add contact"} onClose={onClose} closeDisabled={saving} size="md"
      footer={<><Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button><Button type="submit" form="contact-form" loading={saving}>{editing ? "Save changes" : "Add contact"}</Button></>}>
      <form id="contact-form" className="cform" onSubmit={submit} noValidate>
        {formError && <p className="cform__error" role="alert">{formError}</p>}
        <Input id="cf-name" label="Name" value={v.name} onChange={set("name")} error={errors.name} maxLength={120} required />
        <div className="cform__row">
          <Input id="cf-cc" label="Country code" value={v.countryCode} onChange={set("countryCode")} disabled={editing} inputMode="numeric" maxLength={4} />
          <Input id="cf-phone" label="WhatsApp number" value={v.phoneNumber} onChange={set("phoneNumber")} error={errors.phoneNumber} disabled={editing} placeholder="98765 43210" hint={editing ? "The number cannot be changed. Add a new contact instead." : "Spaces, dashes and a leading 0 are fine."} required />
        </div>
        <div className="cform__row">
          <Input id="cf-email" label="Email" type="email" value={v.email} onChange={set("email")} error={errors.email} />
          <Input id="cf-city" label="City" value={v.city} onChange={set("city")} maxLength={80} />
        </div>
        <Input id="cf-tags" label="Tags" value={v.tags} onChange={set("tags")} hint="Separate with commas, e.g. vip, delhi" />

        {groups.length > 0 && (
          <fieldset className="cform__fieldset"><legend>Groups</legend>
            <div className="cform__chips">{groups.map((g) => <label key={g._id} className="cform__chip"><input type="checkbox" checked={v.groups.includes(g._id)} onChange={() => toggleGroup(g._id)} /> {g.name}</label>)}</div>
          </fieldset>
        )}

        <fieldset className="cform__fieldset"><legend>Custom fields (usable as message variables)</legend>
          {v.custom.map((c, i) => (
            <div className="cform__custom" key={i}>
              <input className="form-control" aria-label="Field name" placeholder="company" value={c.key} onChange={(e) => setV((s) => ({ ...s, custom: s.custom.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)) }))} />
              <input className="form-control" aria-label="Field value" placeholder="Acme" value={c.value} onChange={(e) => setV((s) => ({ ...s, custom: s.custom.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) }))} />
              <button type="button" className="cform__icon" onClick={() => setV((s) => ({ ...s, custom: s.custom.filter((_, j) => j !== i) }))} aria-label="Remove field"><Trash2 size={16} aria-hidden="true" /></button>
            </div>
          ))}
          {errors.customFields && <p className="form-field__error">{errors.customFields}</p>}
          {v.custom.length < 20 && <Button variant="ghost" size="sm" icon={Plus} onClick={() => setV((s) => ({ ...s, custom: [...s.custom, { key: "", value: "" }] }))}>Add field</Button>}
        </fieldset>

        {editing ? (
          <p className="cform__note">WhatsApp consent is managed on the contact page, so every change is recorded.</p>
        ) : (
          <fieldset className="cform__fieldset cform__consent"><legend>WhatsApp consent</legend>
            <p className="cform__note">Leave this unticked unless this person has clearly agreed to receive WhatsApp messages from you. Having their number is not consent.</p>
            <Checkbox id="cf-optin" label="This person agreed to receive WhatsApp messages" checked={v.optIn} onChange={set("optIn")} />
            {v.optIn && (
              <div className="cform__consent-fields">
                <Select id="cf-source" label="How did they agree?" value={v.optInSource} onChange={set("optInSource")} options={CONSENT_SOURCES} error={errors.optInSource} />
                <Input id="cf-date" label="Date of consent" type="date" value={v.optInAt} max={new Date().toISOString().slice(0, 10)} onChange={set("optInAt")} hint="Leave empty for today" />
                <Textarea id="cf-note" label="Proof / note" rows={2} value={v.consentNote} onChange={set("consentNote")} maxLength={300} placeholder="e.g. Ticked the box on the checkout form, order #1234" />
                <Checkbox id="cf-confirm" label="I confirm I have a record of this consent" checked={v.confirm} onChange={set("confirm")} />
                {errors.confirm && <p className="form-field__error">{errors.confirm}</p>}
              </div>
            )}
          </fieldset>
        )}
      </form>
    </Modal>
  );
}
