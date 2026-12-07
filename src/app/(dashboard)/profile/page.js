import PageHeader from "@/components/common/PageHeader";
import ProfileCard from "@/components/auth/ProfileCard";
import ChangePasswordForm from "@/components/auth/ChangePasswordForm";
import LogoutButton from "@/components/auth/LogoutButton";
import { requireAdmin, serializeAdmin } from "@/lib/auth/dal";
import "@/components/auth/Profile.css";

export const metadata = { title: "My Profile" };

export default async function ProfilePage() {
  const admin = serializeAdmin(await requireAdmin());
  return (
    <>
      <PageHeader title="My Profile" description="Manage your account and security." actions={<LogoutButton />} />
      <div className="profile__layout">
        <ProfileCard admin={admin} />
        <ChangePasswordForm />
      </div>
    </>
  );
}
