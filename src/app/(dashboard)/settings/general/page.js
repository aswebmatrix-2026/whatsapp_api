import PageHeader from "@/components/common/PageHeader";
import { Card, CardBody, CardHeader } from "@/components/common/Card";
import StatusBadge from "@/components/common/StatusBadge";
import Input from "@/components/forms/Input";
import Select from "@/components/forms/Select";
import Textarea from "@/components/forms/Textarea";
import "../settings.css";

export const metadata = { title: "General Settings" };

const TIMEZONES = [{ value: "", label: "Select a timezone" }];

/** Disabled preview. Settings are stored in the database, which arrives in Phase 3. */
export default function GeneralSettingsPage() {
  return (
    <>
      <PageHeader title="General Settings" description="Workspace name, timezone and defaults." />
      <Card aria-labelledby="general-settings-title">
        <CardHeader titleId="general-settings-title" title="Workspace" action={<StatusBadge tone="neutral">Preview only</StatusBadge>} />
        <CardBody>
          <p className="settings-preview__note">These fields are a preview and cannot be edited yet. Saving settings needs the database from Phase 3.</p>
          <fieldset className="settings-preview" disabled>
            <legend className="sr-only">Workspace settings (disabled preview)</legend>
            <Input id="gs-name" label="Business name" placeholder="Your business name" />
            <Select id="gs-timezone" label="Timezone" options={TIMEZONES} />
            <Textarea id="gs-description" label="Description" placeholder="Short description of your business" />
          </fieldset>
        </CardBody>
      </Card>
    </>
  );
}
