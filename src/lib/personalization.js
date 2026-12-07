/**
 * Message variables such as {{name}} or {{city|there}} (fallback after the pipe).
 * Pure functions: no database access, safe to use in the browser and on the server.
 *
 * Built-in variables come from the contact record. Any other variable must be the key of a
 * custom field that really exists. Unknown variables are rejected instead of being sent as text.
 */
export const BUILTIN_VARIABLES = ["name", "phoneNumber", "email", "city"];
export const CUSTOM_KEY_REGEX = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

const VARIABLE_REGEX = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*(?:\|([^{}]{0,60}))?\}\}/g;
const PARAM_REGEX = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

export function extractVariables(text = "") {
  const found = [];
  for (const match of String(text).matchAll(VARIABLE_REGEX)) {
    found.push({ name: match[1], fallback: match[2] !== undefined ? match[2].trim() : undefined, raw: match[0] });
  }
  return found;
}

export const isKnownVariable = (name, customFieldKeys = []) => BUILTIN_VARIABLES.includes(name) || customFieldKeys.includes(name);

/** Checks free text (for example a text-message body) against the variables that actually exist. */
export function validateMessageVariables(text, { customFieldKeys = [] } = {}) {
  const variables = extractVariables(text);
  const unknown = [...new Set(variables.filter((v) => !isKnownVariable(v.name, customFieldKeys)).map((v) => v.name))];
  const stray = (String(text).match(/\{\{|\}\}/g) || []).length !== variables.length * 2;
  const errors = [];
  if (unknown.length) errors.push(`Unknown variable${unknown.length > 1 ? "s" : ""}: ${unknown.map((n) => `{{${n}}}`).join(", ")}`);
  if (stray && !unknown.length) errors.push("Some {{ }} placeholders are malformed");
  return { valid: errors.length === 0, variables: [...new Set(variables.map((v) => v.name))], unknown, errors };
}

/** Reads a variable's value from a contact (plain object or Mongoose lean doc). Empty string counts as missing. */
export function resolveVariable(contact, name) {
  if (!contact) return undefined;
  let value;
  if (BUILTIN_VARIABLES.includes(name)) value = contact[name];
  else if (contact.customFields) value = contact.customFields instanceof Map ? contact.customFields.get(name) : contact.customFields[name];
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text === "" ? undefined : text;
}

/**
 * Fills {{variables}} for one contact. Missing values use the fallback after "|" when present.
 * Returns the text plus the variables that had neither a value nor a fallback.
 */
export function renderMessage(text, contact, { customFieldKeys } = {}) {
  const missing = new Set();
  const rendered = String(text).replace(VARIABLE_REGEX, (_all, name, fallback) => {
    const known = customFieldKeys ? isKnownVariable(name, customFieldKeys) : true;
    const value = known ? resolveVariable(contact, name) : undefined;
    if (value !== undefined) return value;
    if (fallback !== undefined && fallback.trim() !== "") return fallback.trim();
    missing.add(name);
    return "";
  });
  return { text: rendered, missing: [...missing] };
}

// ---------------------------------------------------------------------------
// Meta template parameters. Templates use {{1}}, {{2}} (positional) or {{first_name}} (named).
// ---------------------------------------------------------------------------

function paramNames(text = "") {
  return [...new Set([...String(text).matchAll(PARAM_REGEX)].map((m) => m[1]))];
}

/** Lists every parameter a template needs: { header: [...], body: [...], buttons: [{ index, params }] } */
export function templateParameters(components = []) {
  const out = { header: [], body: [], buttons: [] };
  for (const component of components) {
    const type = String(component.type || "").toUpperCase();
    if (type === "HEADER" && String(component.format || "TEXT").toUpperCase() === "TEXT") out.header = paramNames(component.text);
    if (type === "BODY") out.body = paramNames(component.text);
    if (type === "BUTTONS") {
      (component.buttons || []).forEach((button, index) => {
        if (String(button.type).toUpperCase() === "URL") {
          const params = paramNames(button.url);
          if (params.length) out.buttons.push({ index, params });
        }
      });
    }
  }
  return out;
}

/**
 * Mapping connects each template parameter to a contact variable or a fixed value:
 *   { body: { "1": "name", "2": { static: "Diwali" } }, header: { "1": "city" }, buttons: { "0": { "1": "name" } } }
 * Returns every problem so the UI can show them all at once.
 */
export function validateTemplateMapping(components, mapping = {}, { customFieldKeys = [] } = {}) {
  const required = templateParameters(components);
  const errors = [];
  const check = (section, names, map, label) => {
    for (const name of names) {
      const entry = map?.[name];
      if (entry === undefined || entry === null || entry === "") {
        errors.push(`${label} parameter {{${name}}} is not mapped`);
      } else if (typeof entry === "string") {
        if (!isKnownVariable(entry, customFieldKeys)) errors.push(`${label} parameter {{${name}}} uses unknown variable "${entry}"`);
      } else if (typeof entry === "object" && typeof entry.static === "string") {
        if (!entry.static.trim() || entry.static.length > 1024) errors.push(`${label} parameter {{${name}}} needs a fixed value of 1 to 1024 characters`);
      } else {
        errors.push(`${label} parameter {{${name}}} has an invalid mapping`);
      }
    }
    const extra = Object.keys(map || {}).filter((key) => !names.includes(key));
    if (extra.length) errors.push(`${label} mapping has parameters the template does not use: ${extra.join(", ")}`);
  };
  check("header", required.header, mapping.header, "Header");
  check("body", required.body, mapping.body, "Body");
  for (const button of required.buttons) check("button", button.params, mapping.buttons?.[button.index], `Button ${button.index + 1}`);
  return { valid: errors.length === 0, errors, required };
}

/** Resolves a validated mapping for one contact. `missing` lists contact data the template needs but the contact lacks. */
export function resolveTemplateValues(components, mapping, contact) {
  const required = templateParameters(components);
  const missing = new Set();
  const resolve = (entry) => {
    if (typeof entry === "object" && entry?.static) return entry.static;
    const value = resolveVariable(contact, entry);
    if (value === undefined) missing.add(entry);
    return value;
  };
  const values = {
    header: required.header.map((name) => ({ name, value: resolve(mapping.header?.[name]) })),
    body: required.body.map((name) => ({ name, value: resolve(mapping.body?.[name]) })),
    buttons: required.buttons.map((button) => ({ index: button.index, params: button.params.map((name) => ({ name, value: resolve(mapping.buttons?.[button.index]?.[name]) })) })),
  };
  return { values, missing: [...missing] };
}
