import { notFound } from "next/navigation";
import TemplateBuilder from "@/components/whatsapp/TemplateBuilder";

export const metadata = { title: "Edit template" };
export default async function EditTemplatePage({ params }) {
  const { id } = await params;
  if (!/^[a-f0-9]{24}$/i.test(id)) notFound();
  return <TemplateBuilder id={id} />;
}
