import { notFound } from "next/navigation";
import ContactDetailView from "@/components/contacts/ContactDetailView";

export const metadata = { title: "Contact" };
export default async function ContactPage({ params }) {
  const { id } = await params;
  if (!/^[a-f0-9]{24}$/i.test(id)) notFound();
  return <ContactDetailView id={id} />;
}
