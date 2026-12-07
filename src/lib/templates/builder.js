/**
 * Template builder rules (pure functions, shared by the browser form and the server).
 * They follow Meta's template rules: https://developers.facebook.com/docs/whatsapp/business-management-api/message-templates
 * Meta makes the final decision on approval; these checks catch the common mistakes before submission.
 */
export const TEMPLATE_LIMITS = { name: 100, body: 1024, header: 60, footer: 60, buttonText: 25, buttons: 10, urlButtons: 2, phoneButtons: 1, copyButtons: 1, url: 2000, example: 150 };
export const BUILDER_CATEGORIES = ["MARKETING", "UTILITY"]; // AUTHENTICATION templates have a fixed format and are created in Meta
export const HEADER_TYPES = ["NONE", "TEXT", "IMAGE", "VIDEO", "DOCUMENT"];
export const BUTTON_TYPES = ["QUICK_REPLY", "URL", "PHONE_NUMBER", "COPY_CODE"];
export const LANGUAGES = [
  ["en", "English"], ["en_US", "English (US)"], ["en_GB", "English (UK)"], ["hi", "Hindi"], ["bn", "Bengali"], ["ta", "Tamil"], ["te", "Telugu"], ["mr", "Marathi"], ["gu", "Gujarati"],
  ["kn", "Kannada"], ["ml", "Malayalam"], ["pa", "Punjabi"], ["ur", "Urdu"], ["es", "Spanish"], ["pt_BR", "Portuguese (Brazil)"], ["fr", "French"], ["de", "German"], ["it", "Italian"], ["id", "Indonesian"], ["ar", "Arabic"],
].map(([code, label]) => ({ code, label }));

const VAR_ANY = /\{\{\s*([^{}]*?)\s*\}\}/g;
const MEDIA_HEADER_KIND = { IMAGE: "image", VIDEO: "video", DOCUMENT: "document" };

export const emptyDraft = () => ({ name: "", metaTemplateName: "", category: "MARKETING", language: "en", header: { type: "NONE", text: "", example: "", mediaId: "" }, body: { text: "", examples: [] }, footer: "", buttons: [] });

/** "Summer Sale 2026!" -> "summer_sale_2026" */
export const slugifyName = (name) => String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, TEMPLATE_LIMITS.name);

/** Numbers used as {{n}} in text, in order of appearance. Returns { numbers, invalid } where invalid are non-numeric placeholders. */
export function placeholders(text = "") {
  const numbers = [];
  const invalid = [];
  for (const m of String(text).matchAll(VAR_ANY)) (/^\d+$/.test(m[1]) ? numbers : invalid).push(/^\d+$/.test(m[1]) ? Number(m[1]) : m[1]);
  return { numbers, invalid };
}

function checkSequence(text, label, errors, key, { max = Infinity } = {}) {
  const { numbers, invalid } = placeholders(text);
  const stray = (String(text).match(/\{\{|\}\}/g) || []).length !== (numbers.length + invalid.length) * 2;
  if (invalid.length) errors[key] = `${label}: use numbered variables like {{1}}, not {{${invalid[0]}}}`;
  else if (stray) errors[key] = `${label}: a {{ }} placeholder is not closed`;
  else {
    const distinct = [...new Set(numbers)].sort((a, b) => a - b);
    if (distinct.some((n, i) => n !== i + 1)) errors[key] = `${label}: variables must be numbered in order {{1}}, {{2}}, {{3}}... without gaps`;
    else if (distinct.length > max) errors[key] = `${label}: at most ${max} variable${max === 1 ? "" : "s"} allowed`;
    else if (/\}\}\s*\{\{/.test(text)) errors[key] = `${label}: two variables cannot be next to each other. Put words between them`;
  }
  return [...new Set(numbers)].length;
}

/**
 * @returns {{ errors: Record<string,string>, warnings: string[], valid: boolean, variableCount: number }}
 * `errors` are keyed by form field so the UI can show each message next to its input.
 */
export function validateDraft(draft) {
  const errors = {};
  const warnings = [];
  const d = draft || {};

  if (!String(d.name || "").trim()) errors.name = "Give the template a name";
  const meta = String(d.metaTemplateName || "");
  if (!/^[a-z0-9_]+$/.test(meta)) errors.metaTemplateName = "Use only lowercase letters, numbers and underscores";
  else if (meta.length > TEMPLATE_LIMITS.name) errors.metaTemplateName = `Max ${TEMPLATE_LIMITS.name} characters`;
  if (!BUILDER_CATEGORIES.includes(d.category)) errors.category = "Choose Marketing or Utility. Authentication templates are created in Meta";
  if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(String(d.language || ""))) errors.language = "Choose a language";

  // Header
  const header = d.header || { type: "NONE" };
  if (!HEADER_TYPES.includes(header.type)) errors.headerType = "Choose a header type";
  if (header.type === "TEXT") {
    const text = String(header.text || "");
    if (!text.trim()) errors.headerText = "Header text is required";
    else if (text.length > TEMPLATE_LIMITS.header) errors.headerText = `Header is limited to ${TEMPLATE_LIMITS.header} characters`;
    else {
      const count = checkSequence(text, "Header", errors, "headerText", { max: 1 });
      if (count === 1 && !errors.headerText && !String(header.example || "").trim()) errors.headerExample = "Give an example value for the header variable";
    }
  }
  if (MEDIA_HEADER_KIND[header.type] && !header.mediaId) errors.headerMedia = `Choose an example ${MEDIA_HEADER_KIND[header.type]} from the Media Library. Meta needs it to review the template`;

  // Body
  const body = d.body || {};
  const bodyText = String(body.text || "");
  let bodyVars = 0;
  if (!bodyText.trim()) errors.body = "Body text is required";
  else if (bodyText.length > TEMPLATE_LIMITS.body) errors.body = `Body is limited to ${TEMPLATE_LIMITS.body} characters (now ${bodyText.length})`;
  else {
    bodyVars = checkSequence(bodyText, "Body", errors, "body");
    if (!errors.body) {
      const examples = Array.isArray(body.examples) ? body.examples : [];
      for (let i = 0; i < bodyVars; i++) {
        const v = String(examples[i] ?? "").trim();
        if (!v) { errors.bodyExamples = `Give an example value for {{${i + 1}}}. Meta shows it to reviewers`; break; }
        if (v.length > TEMPLATE_LIMITS.example) { errors.bodyExamples = `Example for {{${i + 1}}} is too long`; break; }
      }
      if (/^\s*\{\{/.test(bodyText)) warnings.push("The body starts with a variable. Meta often rejects this; start with a word.");
      if (/\}\}\s*$/.test(bodyText)) warnings.push("The body ends with a variable. Meta often rejects this; end with a word or punctuation.");
      const words = bodyText.replace(VAR_ANY, " ").split(/\s+/).filter(Boolean).length;
      if (bodyVars > 0 && words < bodyVars * 3) warnings.push("There are many variables for the amount of text. Meta may reject templates that are mostly variables.");
    }
  }

  // Footer
  if (d.footer) {
    if (String(d.footer).length > TEMPLATE_LIMITS.footer) errors.footer = `Footer is limited to ${TEMPLATE_LIMITS.footer} characters`;
    else if (/\{\{|\}\}/.test(d.footer)) errors.footer = "The footer cannot contain variables";
  }

  // Buttons
  const buttons = Array.isArray(d.buttons) ? d.buttons : [];
  if (buttons.length > TEMPLATE_LIMITS.buttons) errors.buttons = `At most ${TEMPLATE_LIMITS.buttons} buttons`;
  const count = (t) => buttons.filter((b) => b.type === t).length;
  if (count("URL") > TEMPLATE_LIMITS.urlButtons) errors.buttons = `At most ${TEMPLATE_LIMITS.urlButtons} URL buttons`;
  if (count("PHONE_NUMBER") > TEMPLATE_LIMITS.phoneButtons) errors.buttons = "Only one phone number button is allowed";
  if (count("COPY_CODE") > TEMPLATE_LIMITS.copyButtons) errors.buttons = "Only one copy-code button is allowed";
  const quick = buttons.map((b, i) => (b.type === "QUICK_REPLY" ? i : -1)).filter((i) => i >= 0);
  if (quick.length && quick[quick.length - 1] - quick[0] + 1 !== quick.length) errors.buttons = "Quick-reply buttons must be placed together, not mixed between other buttons";
  const seen = new Set();
  buttons.forEach((b, i) => {
    const key = (field) => `button.${i}.${field}`;
    if (!BUTTON_TYPES.includes(b.type)) return void (errors[key("type")] = "Choose a button type");
    if (b.type !== "COPY_CODE") {
      const text = String(b.text || "").trim();
      if (!text) errors[key("text")] = "Button text is required";
      else if (text.length > TEMPLATE_LIMITS.buttonText) errors[key("text")] = `Max ${TEMPLATE_LIMITS.buttonText} characters`;
      else if (seen.has(text.toLowerCase())) errors[key("text")] = "Two buttons have the same text";
      seen.add(text.toLowerCase());
    }
    if (b.type === "URL") {
      const url = String(b.url || "").trim();
      const dynamic = /\{\{1\}\}$/.test(url);
      const base = dynamic ? url.slice(0, -5) : url;
      let ok = /^https:\/\//i.test(url) && url.length <= TEMPLATE_LIMITS.url;
      if (ok) { try { new URL(base); } catch { ok = false; } }
      if (!ok) errors[key("url")] = "Enter a full https:// link (max 2000 characters)";
      else if (/\{\{/.test(base)) errors[key("url")] = "Only one variable is allowed, and only at the very end: https://example.com/{{1}}";
      else if (dynamic) {
        const ex = String(b.example || "").trim();
        if (!ex.startsWith(base) || ex.length <= base.length) errors[key("example")] = "Give a full example link that starts with the same address";
      }
    }
    if (b.type === "PHONE_NUMBER" && !/^\+[1-9]\d{7,14}$/.test(String(b.phoneNumber || "").trim())) errors[key("phoneNumber")] = "Use international format like +919876543210";
    if (b.type === "COPY_CODE" && !/^[A-Za-z0-9]{1,15}$/.test(String(b.example || "").trim())) errors[key("example")] = "Example code: 1 to 15 letters or numbers";
  });

  if (d.category === "MARKETING" && !buttons.some((b) => b.type === "QUICK_REPLY") ) warnings.push("Tip: add a quick-reply button such as \"Stop promotions\" so people can opt out easily.");
  return { errors, warnings, valid: Object.keys(errors).length === 0, variableCount: bodyVars };
}

/** Meta's `components` array for a draft. `headerHandle` is Meta's id for the uploaded example media (media headers only). */
export function toMetaComponents(draft, { headerHandle } = {}) {
  const components = [];
  const h = draft.header || { type: "NONE" };
  if (h.type === "TEXT") {
    const hasVar = placeholders(h.text).numbers.length > 0;
    components.push({ type: "HEADER", format: "TEXT", text: h.text.trim(), ...(hasVar ? { example: { header_text: [String(h.example).trim()] } } : {}) });
  } else if (MEDIA_HEADER_KIND[h.type]) {
    components.push({ type: "HEADER", format: h.type, ...(headerHandle ? { example: { header_handle: [headerHandle] } } : {}) });
  }
  const bodyVars = [...new Set(placeholders(draft.body.text).numbers)].length;
  components.push({ type: "BODY", text: draft.body.text.trim(), ...(bodyVars ? { example: { body_text: [draft.body.examples.slice(0, bodyVars).map((v) => String(v).trim())] } } : {}) });
  if (draft.footer?.trim()) components.push({ type: "FOOTER", text: draft.footer.trim() });
  if (draft.buttons?.length) {
    components.push({
      type: "BUTTONS",
      buttons: draft.buttons.map((b) => {
        if (b.type === "QUICK_REPLY") return { type: "QUICK_REPLY", text: b.text.trim() };
        if (b.type === "URL") return { type: "URL", text: b.text.trim(), url: b.url.trim(), ...(/\{\{1\}\}$/.test(b.url.trim()) ? { example: [b.example.trim()] } : {}) };
        if (b.type === "PHONE_NUMBER") return { type: "PHONE_NUMBER", text: b.text.trim(), phone_number: b.phoneNumber.trim() };
        return { type: "COPY_CODE", example: b.example.trim() };
      }),
    });
  }
  return components;
}

/** Keeps only known fields so unexpected input never reaches the database. */
export function cleanDraft(input = {}) {
  const s = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
  const h = input.header || {};
  return {
    name: s(input.name, 120).trim(),
    metaTemplateName: s(input.metaTemplateName, TEMPLATE_LIMITS.name + 1).trim(),
    category: s(input.category, 20),
    language: s(input.language, 10),
    header: { type: s(h.type, 10) || "NONE", text: s(h.text, 200), example: s(h.example, 200), mediaId: s(h.mediaId, 40) },
    body: { text: s(input.body?.text, 2000), examples: (Array.isArray(input.body?.examples) ? input.body.examples : []).slice(0, 20).map((v) => s(String(v ?? ""), 300)) },
    footer: s(input.footer, 200),
    buttons: (Array.isArray(input.buttons) ? input.buttons : []).slice(0, 12).map((b) => ({ type: s(b?.type, 20), text: s(b?.text, 100), url: s(b?.url, 2100), example: s(b?.example, 2100), phoneNumber: s(b?.phoneNumber, 30) })),
  };
}
