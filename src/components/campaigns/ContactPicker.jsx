"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { useDebounce } from "@/hooks/useDebounce";
import { apiFetch, qs } from "@/lib/api/client";
import "./ContactPicker.css";

/** Search contacts and pick several. value: [{ id, name, phoneNumber }] */
export default function ContactPicker({ id, label, hint, value, onChange }) {
  const [search, setSearch] = useState("");
  const q = useDebounce(search);
  const [results, setResults] = useState([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (q.trim().length < 2) { setResults([]); return; }
    let live = true;
    setBusy(true);
    apiFetch(`/api/contacts${qs({ search: q.trim(), limit: 8 })}`).then((r) => live && setResults(r.items)).catch(() => live && setResults([])).finally(() => live && setBusy(false));
    return () => { live = false; };
  }, [q]);
  const picked = new Set(value.map((c) => c.id));
  const add = (c) => { if (!picked.has(c._id)) onChange([...value, { id: c._id, name: c.name, phoneNumber: c.phoneNumber }]); setSearch(""); };
  return (
    <div className="cpick">
      <label className="form-field__label" htmlFor={id}>{label}</label>
      <input id={id} className="form-control" type="search" placeholder="Search by name or number (2+ characters)" value={search} onChange={(e) => setSearch(e.target.value)} autoComplete="off" />
      {hint && <p className="form-field__hint">{hint}</p>}
      {search.trim().length >= 2 && (
        <ul className="cpick__results" role="listbox" aria-label="Matching contacts">
          {busy && <li className="cpick__empty">Searching...</li>}
          {!busy && results.length === 0 && <li className="cpick__empty">No contacts found</li>}
          {results.map((c) => (
            <li key={c._id}><button type="button" className="cpick__option" disabled={picked.has(c._id)} onClick={() => add(c)}><strong>{c.name}</strong> <span>{c.phoneNumber}</span>{picked.has(c._id) && <em> added</em>}</button></li>
          ))}
        </ul>
      )}
      {value.length > 0 && (
        <div className="chips cpick__chips">
          {value.map((c) => <span key={c.id} className="chip chip--removable">{c.name} ({c.phoneNumber})<button type="button" aria-label={`Remove ${c.name}`} onClick={() => onChange(value.filter((x) => x.id !== c.id))}><X size={12} aria-hidden="true" /></button></span>)}
        </div>
      )}
    </div>
  );
}
