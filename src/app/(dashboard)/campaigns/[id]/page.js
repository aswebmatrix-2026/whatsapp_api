import CampaignDetail from "@/components/campaigns/CampaignDetail";

export const metadata = { title: "Campaign" };
export default async function CampaignPage({ params }) {
  return <CampaignDetail id={(await params).id} />;
}
