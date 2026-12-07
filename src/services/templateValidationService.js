import mongoose from "mongoose";
import { connectDB } from "../lib/db/connect.js";
import { badRequest } from "../lib/errors.js";
import { validateTemplateMapping, templateParameters } from "../lib/personalization.js";
import { Media, MessageTemplate } from "../models/index.js";
import { listCustomFieldKeys, variableCoverage } from "./personalizationService.js";
import { validateForWhatsApp } from "./whatsapp/uploadMedia.js";

/** Button types the sender can fill in today. Anything else is refused instead of failing at send time. */
const SUPPORTED_BUTTONS = ["QUICK_REPLY", "URL", "PHONE_NUMBER", "COPY_CODE"];
const HEADER_KIND = { IMAGE: "image", VIDEO: "video", DOCUMENT: "document" };

/**
 * Everything that must be true before a campaign can use a template:
 *  - language is valid (and matches the one asked for)
 *  - status is APPROVED right now (Meta can pause a template at any time)
 *  - the number of variables matches and every variable is mapped to real contact data
 *  - header parameters: text variable, or an image/video/document of the right type and size
 *  - button parameters: URL variables, copy-code value, no unsupported button types
 * Problems block the campaign. Warnings (for example contacts missing a city) are shown but allowed.
 */
export async function validateTemplateUsage({ templateId, mapping = {}, headerMediaId, couponCode, groupIds = [], language } = {}) {
  await connectDB();
  const problems = [];
  const warnings = [];
  if (!mongoose.isValidObjectId(templateId)) throw badRequest("Choose a template", { templateId: "Choose a template" });
  const template = await MessageTemplate.findById(templateId).lean();
  if (!template) throw badRequest("The template does not exist", { templateId: "Template not found" });

  // status
  if (template.status !== "approved") problems.push(`Template "${template.metaTemplateName}" is ${template.status}. Only approved templates can be used in campaigns`);

  // language
  if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(template.language || "")) problems.push("The template has an invalid language code. Sync templates and try again");
  if (language && language !== template.language) problems.push(`The template is in language "${template.language}", not "${language}"`);
  const siblings = await MessageTemplate.find({ metaTemplateName: template.metaTemplateName, language: { $ne: template.language }, status: "approved" }).select("language").lean();
  const otherLanguages = siblings.map((t) => t.language);

  const components = template.components || [];
  const required = templateParameters(components);

  // variables
  const customKeys = (await listCustomFieldKeys()).map((k) => k.key);
  const bodyMapped = Object.keys(mapping.body || {}).length;
  if (required.body.length !== bodyMapped) problems.push(`The template body needs ${required.body.length} variable${required.body.length === 1 ? "" : "s"} but ${bodyMapped} ${bodyMapped === 1 ? "is" : "are"} mapped`);
  const mappingCheck = validateTemplateMapping(components, mapping, { customFieldKeys: customKeys });
  for (const e of mappingCheck.errors) if (!/^Body mapping has parameters/.test(e) || bodyMapped === required.body.length) problems.push(e);

  // header
  const header = components.find((c) => String(c.type).toUpperCase() === "HEADER");
  const format = header ? String(header.format || "TEXT").toUpperCase() : null;
  if (format === "LOCATION") problems.push("Templates with a location header are not supported yet");
  if (HEADER_KIND[format]) {
    if (!headerMediaId) problems.push(`The template has a ${HEADER_KIND[format]} header. Choose a ${HEADER_KIND[format]} from the Media Library`);
    else if (!mongoose.isValidObjectId(headerMediaId)) problems.push("The header media is invalid");
    else {
      const media = await Media.findOne({ _id: headerMediaId, status: "active" }).lean();
      if (!media) problems.push("The header media does not exist or is being deleted");
      else if (media.kind !== HEADER_KIND[format]) problems.push(`The template header needs a ${HEADER_KIND[format]}, but "${media.displayName || media.originalName}" is a ${media.kind}`);
      else {
        try {
          const rule = validateForWhatsApp({ mimeType: media.mimeType, bytes: media.bytes });
          if (rule.type === "sticker") problems.push("WebP images cannot be used as a header. Use JPEG or PNG");
        } catch (error) {
          problems.push(`Header media: ${error.message}`);
        }
      }
    }
  } else if (headerMediaId) {
    warnings.push("This template has no media header, so the chosen header media will be ignored");
  }

  // buttons
  const buttons = (components.find((c) => String(c.type).toUpperCase() === "BUTTONS") || {}).buttons || [];
  buttons.forEach((button, index) => {
    const type = String(button.type).toUpperCase();
    if (!SUPPORTED_BUTTONS.includes(type)) problems.push(`Button ${index + 1} is of type ${type}, which is not supported yet`);
    if (type === "COPY_CODE" && !(typeof couponCode === "string" && /^[A-Za-z0-9]{1,15}$/.test(couponCode))) problems.push(`Button ${index + 1} is a copy-code button. Provide the code (1 to 15 letters or numbers)`);
  });
  if (couponCode && !buttons.some((b) => String(b.type).toUpperCase() === "COPY_CODE")) warnings.push("This template has no copy-code button, so the code will be ignored");

  // audience data coverage
  let coverage = null;
  if (groupIds.length) {
    const used = [mapping.header, mapping.body, ...Object.values(mapping.buttons || {})].flatMap((m) => Object.values(m || {})).filter((v) => typeof v === "string");
    coverage = await variableCoverage({ groupIds, variables: used.filter((v) => ["name", "phoneNumber", "email", "city"].includes(v) || customKeys.includes(v)) });
    if (coverage.audience === 0) warnings.push("No opted-in contacts are in the selected groups yet");
    for (const v of coverage.variables) if (v.missing > 0) warnings.push(`${v.missing} of ${coverage.audience} contacts have no ${v.variable}. They will be skipped unless you map a fixed value`);
  }

  return {
    valid: problems.length === 0,
    problems,
    warnings,
    required,
    coverage,
    otherLanguages,
    template: { id: String(template._id), name: template.name, metaTemplateName: template.metaTemplateName, language: template.language, status: template.status, category: template.category },
  };
}

/** Throws a 400 with every problem when a campaign's template setup is not usable. */
export async function assertTemplateUsable(args) {
  const result = await validateTemplateUsage(args);
  if (!result.valid) throw badRequest(result.problems.join(". "), { problems: result.problems, warnings: result.warnings });
  return result;
}
