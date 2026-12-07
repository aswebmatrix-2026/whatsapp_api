"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { LogIn, TriangleAlert, Clock } from "lucide-react";
import Input from "@/components/forms/Input";
import PasswordInput from "@/components/forms/PasswordInput";
import Checkbox from "@/components/forms/Checkbox";
import Button from "@/components/common/Button";
import { apiFetch, ApiError } from "@/lib/api/client";
import { notify } from "@/lib/utils/notify";
import "./LoginForm.css";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function validate({ email, password }) {
  const errors = {};
  if (!email.trim()) errors.email = "Enter your email address";
  else if (!EMAIL.test(email.trim())) errors.email = "Enter a valid email address";
  if (!password) errors.password = "Enter your password";
  return errors;
}

export default function LoginForm({ next = "/dashboard", reason }) {
  const router = useRouter();
  const [values, setValues] = useState({ email: "", password: "", remember: false });
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState("");
  const [loading, setLoading] = useState(false);

  const set = (name) => (event) => {
    const value = event.target.type === "checkbox" ? event.target.checked : event.target.value;
    setValues((current) => ({ ...current, [name]: value }));
    if (errors[name]) setErrors((current) => ({ ...current, [name]: undefined }));
  };

  async function onSubmit(event) {
    event.preventDefault();
    if (loading) return;
    setFormError("");

    const found = validate(values);
    setErrors(found);
    if (Object.keys(found).length) return;

    setLoading(true);
    try {
      await apiFetch("/api/auth/login", { method: "POST", body: { email: values.email.trim(), password: values.password, remember: values.remember } });
      notify.success("Signed in successfully");
      router.replace(next);
      router.refresh();
    } catch (error) {
      if (error instanceof ApiError && error.fields) setErrors(error.fields);
      setFormError(error instanceof ApiError ? error.message : "Something went wrong. Please try again.");
      setValues((current) => ({ ...current, password: "" }));
      setLoading(false);
    }
  }

  return (
    <form className="login-form" onSubmit={onSubmit} noValidate>
      {reason === "expired" && !formError && (
        <div className="login-form__alert login-form__alert--info" role="status">
          <Clock size={18} aria-hidden="true" />
          <p>Your session has ended. Please sign in again.</p>
        </div>
      )}
      {formError && (
        <div className="login-form__alert login-form__alert--error" role="alert">
          <TriangleAlert size={18} aria-hidden="true" />
          <p>{formError}</p>
        </div>
      )}

      <Input id="login-email" name="email" type="email" label="Email address" placeholder="you@company.com" autoComplete="username" autoFocus value={values.email} onChange={set("email")} error={errors.email} disabled={loading} required />
      <PasswordInput id="login-password" name="password" label="Password" placeholder="Enter your password" autoComplete="current-password" value={values.password} onChange={set("password")} error={errors.password} disabled={loading} required />
      <Checkbox id="login-remember" label="Keep me signed in" hint="Stays signed in on this device for 30 days. Do not use on shared computers." checked={values.remember} onChange={set("remember")} disabled={loading} />

      <Button type="submit" size="lg" icon={LogIn} loading={loading} className="login-form__submit">
        {loading ? "Signing in..." : "Sign in"}
      </Button>
    </form>
  );
}
