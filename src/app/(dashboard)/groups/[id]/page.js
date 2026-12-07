import { notFound } from "next/navigation";
import GroupDetailView from "@/components/groups/GroupDetailView";

export const metadata = { title: "Group" };
export default async function GroupPage({ params }) {
  const { id } = await params;
  if (!/^[a-f0-9]{24}$/i.test(id)) notFound();
  return <GroupDetailView id={id} />;
}
