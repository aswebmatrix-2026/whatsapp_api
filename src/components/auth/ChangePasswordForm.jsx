"use client";

import { useState } from "react";
import { KeyRound } from "lucide-react";
import { Card, CardBody, CardHeader } from "@/components/common/Card";
import Button from "@/components/common/Button";
import PasswordInput from "@/components/forms/PasswordInput";
import { apiFetch, ApiError } from "@/lib/api/client";
import { notify } from "@/lib/utils/notify";
import "./Profile.css";

const EMPTY = { currentPassword: "", newPassword: "", confirmPassword: "" };

export default function ChangePasswordForm() {
  const [values, setValues] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState("");
  const [loading, setLoading] = useState(false);

  const set = (name) => (event) => {
    setValues((v) => ({ ...v, [name]: event.target.value }));
    setErrors((e) => ({ ...e, [name]: undefined }));
  };

  async function onSubmit(event) {
    event.preventDefault();
    setFormError("");
    const found = {};
    if (!values.currentPassword) found.currentPassword = "Enter your current password";
    if (values.newPassword.length < 10) found.newPassword = "Use at least 10 characters with upper case, lower case and a number";
    if (values.newPassword !== values.confirmPassword) found.confirmPassword = "Passwords do not match";
    setErrors(found);
    if (Object.keys(found).length) return;

    setLoading(true);
    try {
      const result = await apiFetch("/api/auth/change-password", { method: "POST", body: values });
      notify.success(result.message || "Password updated");
      setValues(EMPTY);
    } catch (error) {
      if (error instanceof ApiError && error.fields) setErrors(error.fields);
      else setFormError(error.message || "Could not change password");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card aria-labelledby="password-title">
      <CardHeader titleId="password-title" title="Change password" subtitle="Other devices are signed out when you change it" />
      <CardBody>
        <form className="profile__form" onSubmit={onSubmit} noValidate>
          {formError && <p className="profile__error" role="alert">{formError}</p>}
          <PasswordInput id="cp-current" label="Current password" autoComplete="current-password" value={values.currentPassword} onChange={set("currentPassword")} error={errors.currentPassword} disabled={loading} />
          <PasswordInput id="cp-new" label="New password" autoComplete="new-password" hint="At least 10 characters, with upper case, lower case and a number." value={values.newPassword} onChange={set("newPassword")} error={errors.newPassword} disabled={loading} />
          <PasswordInput id="cp-confirm" label="Confirm new password" autoComplete="new-password" value={values.confirmPassword} onChange={set("confirmPassword")} error={errors.confirmPassword} disabled={loading} />
          <Button type="submit" icon={KeyRound} loading={loading}>Update password</Button>
        </form>
      </CardBody>
    </Card>
  );
}
