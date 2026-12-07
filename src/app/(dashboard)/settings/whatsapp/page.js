import PageHeader from "@/components/common/PageHeader";
import WhatsAppSettingsPanel from "@/components/whatsapp/WhatsAppSettingsPanel";

export const metadata = { title: "WhatsApp Settings" };
export default function WhatsAppSettingsPage() {
  return (
    <>
      <PageHeader title="WhatsApp Settings" description="Connect the official WhatsApp Business Platform (Cloud API). Credentials are stored encrypted and never shown again." />
      <WhatsAppSettingsPanel />
    </>
  );
}
