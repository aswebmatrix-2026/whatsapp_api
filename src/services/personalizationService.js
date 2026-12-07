import { connectDB } from "../lib/db/connect.js";
import { badRequest } from "../lib/errors.js";
import { BUILTIN_VARIABLES, CUSTOM_KEY_REGEX, validateMessageVariables, validateTemplateMapping } from "../lib/personalization.js";
import { Contact, MessageTemplate } from "../models/index.js";
import { marketingEligibleFilter } from "./eligibility.js";
import mongoose from "mongoose";

/** Keys of custom fields that exist on at least one contact. Used to validate {{variables}}. */
export async function listCustomFieldKeys() {
  await connectDB();
  const rows = await Contact.aggregate([
    { $match: { customFields: { $exists: true, $ne: {} } } },
    { $limit: 20000 },
    { $project: { kv: { $objectToArray: "$customFields" } } },
    { $unwind: "$kv" },
    { $group: { _id: "$kv.k", contacts: { $sum: 1 } } },
    { $sort: { contacts: -1, _id: 1 } },
    { $limit: 100 },
  ]);
  return rows.filter((r) => CUSTOM_KEY_REGEX.test(r._id)).map((r) => ({ key: r._id, contacts: r.contacts }));
}

/**
 * For the people who would really receive the message (eligible contacts in the groups),
 * counts how many lack the data each variable needs.
 */
export async function variableCoverage({ groupIds = [], variables = [] }) {
  await connectDB();
  groupIds.forEach((id) => {
    if (!mongoose.isValidObjectId(id)) throw badRequest("Invalid group ID");
  });
  const base = marketingEligibleFilter(groupIds.length ? { groups: { $in: groupIds } } : {});
  const audience = await Contact.countDocuments(base);
  const result = [];
  for (const name of [...new Set(variables)]) {
    const path = BUILTIN_VARIABLES.includes(name) ? name : `customFields.${name}`;
    const missing = await Contact.countDocuments({ ...base, $or: [{ [path]: null }, { [path]: "" }, { [path]: { $exists: false } }] });
    result.push({ variable: name, missing, available: audience - missing });
  }
  return { audience, variables: result };
}

/**
 * Validates message variables or a template mapping against real data.
 *  - text: free-form body with {{variables}}
 *  - templateId + mapping: Meta template parameters mapped to contact variables
 */
export async function validatePersonalization({ text, templateId, mapping, groupIds = [] } = {}) {
  await connectDB();
  const customFieldKeys = (await listCustomFieldKeys()).map((k) => k.key);
  const problems = [];
  let variables = [];

  if (typeof text === "string") {
    const check = validateMessageVariables(text, { customFieldKeys });
    problems.push(...check.errors);
    variables.push(...check.variables);
  }

  let template = null;
  if (templateId) {
    if (!mongoose.isValidObjectId(templateId)) throw badRequest("Invalid template ID");
    template = await MessageTemplate.findById(templateId).lean();
    if (!template) throw badRequest("Template does not exist");
    if (template.status !== "approved") problems.push(`Template is ${template.status}. Only approved templates can be sent`);
    const check = validateTemplateMapping(template.components, mapping || {}, { customFieldKeys });
    problems.push(...check.errors);
    const used = [mapping?.header, mapping?.body, ...Object.values(mapping?.buttons || {})].flatMap((m) => Object.values(m || {})).filter((v) => typeof v === "string");
    variables.push(...used);
  }
  variables = [...new Set(variables)].filter((v) => BUILTIN_VARIABLES.includes(v) || customFieldKeys.includes(v));
  const coverage = await variableCoverage({ groupIds, variables });
  return { valid: problems.length === 0, problems, customFieldKeys, builtin: BUILTIN_VARIABLES, coverage, template: template ? { id: String(template._id), name: template.name, status: template.status } : null };
}
