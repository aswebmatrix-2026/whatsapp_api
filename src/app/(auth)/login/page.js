import { redirect } from "next/navigation";
import { MessageCircle, ShieldCheck, BarChart3, Send } from "lucide-react";
import LoginForm from "@/components/auth/LoginForm";
import { getCurrentAdmin } from "@/lib/auth/dal";
import { safeNextPath } from "@/lib/auth/token";
import { APP_NAME } from "@/constants/app";
import "./login.css";

export const metadata = { title: "Sign in" };

const HIGHLIGHTS = [
  { icon: Send, text: "Plan and send WhatsApp campaigns to opted-in contacts" },
  { icon: BarChart3, text: "Track delivery, reads and failures in one dashboard" },
  { icon: ShieldCheck, text: "Private, single-owner admin access" },
];

export default async function LoginPage({ searchParams }) {
  const params = await searchParams;
  const next = safeNextPath(typeof params?.next === "string" ? params.next : undefined);

  // Already signed in (verified against the database): skip the form.
  let admin = null;
  try {
    admin = await getCurrentAdmin();
  } catch {
    admin = null; // database unreachable: still show the form
  }
  if (admin) redirect(next);

  return (
    <main className="login">
      <aside className="login__brand-panel" aria-hidden="true">
        <div className="login__brand">
          <span className="login__logo"><MessageCircle size={26} /></span>
          <span className="login__app-name">{APP_NAME}</span>
        </div>
        <h2 className="login__headline">Your WhatsApp messaging, under control.</h2>
        <ul className="login__highlights">
          {HIGHLIGHTS.map(({ icon: Icon, text }) => (
            <li key={text}><Icon size={18} /><span>{text}</span></li>
          ))}
        </ul>
      </aside>

      <section className="login__card" aria-labelledby="login-title">
        <div className="login__mobile-brand">
          <span className="login__logo"><MessageCircle size={22} /></span>
          <span className="login__app-name login__app-name--dark">{APP_NAME}</span>
        </div>
        <h1 className="login__title" id="login-title">Admin sign in</h1>
        <p className="login__subtitle">Enter your credentials to open the dashboard.</p>
        <LoginForm next={next} reason={typeof params?.reason === "string" ? params.reason : undefined} />
      </section>
    </main>
  );
}
