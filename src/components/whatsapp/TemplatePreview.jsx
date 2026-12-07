"use client";

import { FileText, Image as ImageIcon, Phone, ExternalLink, Copy, Reply, Video } from "lucide-react";
import { cn } from "@/lib/utils/classNames";
import "./TemplatePreview.css";

const TOKEN = /(\{\{\s*[A-Za-z0-9_]+\s*\}\})/g;

/** Text with {{variables}} replaced by sample values. Variables without a sample are highlighted. */
function Filled({ text = "", samples = {} }) {
  return String(text).split(TOKEN).map((part, i) => {
    const m = /^\{\{\s*([A-Za-z0-9_]+)\s*\}\}$/.exec(part);
    if (!m) return <span key={i}>{part}</span>;
    const value = samples[m[1]];
    return value ? <strong key={i} className="tp__filled">{value}</strong> : <span key={i} className="tp__var">{`{{${m[1]}}}`}</span>;
  });
}

const BUTTON_ICON = { QUICK_REPLY: Reply, URL: ExternalLink, PHONE_NUMBER: Phone, COPY_CODE: Copy };

/**
 * WhatsApp-style preview of a template.
 * @param components  Meta components array
 * @param samples     { header: {1: "Asha"}, body: {1: "Asha", 2: "20%"} } sample values for the variable preview
 * @param headerMediaUrl  optional https URL shown for image/video headers (for example the chosen library file)
 */
export default function TemplatePreview({ components = [], samples = {}, headerMediaUrl, className }) {
  const header = components.find((c) => String(c.type).toUpperCase() === "HEADER");
  const body = components.find((c) => String(c.type).toUpperCase() === "BODY");
  const footer = components.find((c) => String(c.type).toUpperCase() === "FOOTER");
  const buttons = components.find((c) => String(c.type).toUpperCase() === "BUTTONS")?.buttons || [];
  const format = header ? String(header.format || "TEXT").toUpperCase() : null;
  const example = header?.example?.header_handle?.[0];
  const mediaUrl = headerMediaUrl || (typeof example === "string" && /^https:\/\//.test(example) ? example : null);

  return (
    <div className={cn("tp", className)} role="img" aria-label="Template preview">
      <div className="tp__bubble">
        {format === "TEXT" && header.text && <p className="tp__header"><Filled text={header.text} samples={samples.header} /></p>}
        {format === "IMAGE" && (mediaUrl ? <img className="tp__media" src={mediaUrl} alt="Header image preview" /> : <div className="tp__media tp__media--empty"><ImageIcon size={36} aria-hidden="true" /><span>Image header</span></div>)}
        {format === "VIDEO" && (mediaUrl && /\.(jpg|jpeg|png|webp)(\?|$)/i.test(mediaUrl) ? <img className="tp__media" src={mediaUrl} alt="Video header preview" /> : <div className="tp__media tp__media--empty"><Video size={36} aria-hidden="true" /><span>Video header</span></div>)}
        {format === "DOCUMENT" && <div className="tp__doc"><FileText size={28} aria-hidden="true" /><span>Document header (PDF)</span></div>}
        {format === "LOCATION" && <div className="tp__media tp__media--empty"><span>Location header</span></div>}
        {body?.text ? <p className="tp__body"><Filled text={body.text} samples={samples.body} /></p> : <p className="tp__body tp__body--empty">The message text appears here</p>}
        {footer?.text && <p className="tp__footer">{footer.text}</p>}
        <span className="tp__time">10:30</span>
      </div>
      {buttons.length > 0 && (
        <div className="tp__buttons">
          {buttons.map((b, i) => {
            const Icon = BUTTON_ICON[String(b.type).toUpperCase()] || ExternalLink;
            return <div className="tp__button" key={i}><Icon size={15} aria-hidden="true" />{b.text || (String(b.type).toUpperCase() === "COPY_CODE" ? "Copy offer code" : "Button")}</div>;
          })}
        </div>
      )}
    </div>
  );
}
