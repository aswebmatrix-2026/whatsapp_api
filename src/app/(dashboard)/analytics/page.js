import PageHeader from "@/components/common/PageHeader";
import ModulePlaceholder from "@/components/common/ModulePlaceholder";
import { MODULES } from "@/constants/modules";

const module = MODULES.analytics;

export const metadata = { title: module.title };

export default function Page() {
  return (
    <>
      <PageHeader title={module.title} description={module.description} />
      <ModulePlaceholder module={module} />
    </>
  );
}
