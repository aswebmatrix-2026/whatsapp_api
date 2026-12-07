"use client";

import { useState } from "react";
import { Save } from "lucide-react";
import { Card, CardBody, CardHeader } from "@/components/common/Card";
import Button from "@/components/common/Button";
import Input from "@/components/forms/Input";
import { apiFetch, ApiError } from "@/lib/api/client";
import { formatDateTime } from "@/lib/utils/format";
import { notify } from "@/lib/utils/notify";
import "./Profile.css";

export default function ProfileCard({ admin }) {
  const [name, setName] = useState(admin.name);
  const [saved, setSaved] = useState(admin.name);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function onSubmit(event) {
    event.preventDefault();
    setError("");
    if (name.trim().length < 2) return setError("Name must be at least 2 characters");
    setLoading(true);
    try {
      const { admin: updated } = await apiFetch("/api/auth/me", { method: "PATCH", body: { name: name.trim() } });
      setSaved(updated.name);
      setName(updated.name);
      notify.success("Profile updated");
    } catch (e) {
      setError(e instanceof ApiError ? e.fields?.name || e.message : "Could not update profile");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card aria-labelledby="profile-title">
      <CardHeader titleId="profile-title" title="Admin profile" subtitle="Your account details" />
      <CardBody>
        <dl className="profile__facts">
          <div><dt>Email</dt><dd>{admin.email}</dd></div>
          <div><dt>Role</dt><dd className="profile__role">{admin.role}</dd></div>
          <div><dt>Last sign-in</dt><dd>{formatDateTime(admin.lastLoginAt)}</dd></div>
          <div><dt>Account created</dt><dd>{formatDateTime(admin.createdAt)}</dd></div>
        </dl>
        <form className="profile__form" onSubmit={onSubmit} noValidate>
          <Input id="profile-name" label="Display name" value={name} onChange={(e) => setName(e.target.value)} error={error} maxLength={80} disabled={loading} />
          <Button type="submit" icon={Save} loading={loading} disabled={name.trim() === saved}>Save name</Button>
        </form>
      </CardBody>
    </Card>
  );
}
