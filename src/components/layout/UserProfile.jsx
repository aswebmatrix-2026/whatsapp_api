"use client";

import { useCallback, useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown, UserRound } from "lucide-react";
import LogoutButton from "@/components/auth/LogoutButton";
import { useClickOutside } from "@/hooks/useClickOutside";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import "./UserProfile.css";

const initialsOf = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join("") || "A";

/** Signed-in admin with a small account menu (profile, sign out). */
export default function UserProfile({ admin }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const close = useCallback(() => setOpen(false), []);
  useClickOutside(ref, close, open);
  useEscapeKey(close, open);

  return (
    <div className="user-profile" ref={ref}>
      <button type="button" className="user-profile__trigger" onClick={() => setOpen((v) => !v)} aria-haspopup="true" aria-expanded={open} aria-label="Account menu">
        <span className="user-profile__avatar" aria-hidden="true">{initialsOf(admin.name)}</span>
        <span className="user-profile__text">
          <span className="user-profile__name">{admin.name}</span>
          <span className="user-profile__role">{admin.role}</span>
        </span>
        <ChevronDown size={16} aria-hidden="true" className="user-profile__chevron" />
      </button>

      {open && (
        <div className="user-profile__menu" role="menu">
          <p className="user-profile__email">{admin.email}</p>
          <Link href="/profile" className="user-profile__item" role="menuitem" onClick={close}>
            <UserRound size={16} aria-hidden="true" /> My profile
          </Link>
          <LogoutButton variant="ghost" className="user-profile__logout">Sign out</LogoutButton>
        </div>
      )}
    </div>
  );
}
