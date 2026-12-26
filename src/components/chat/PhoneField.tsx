"use client";

import { useId, useState } from "react";
import { COUNTRIES, joinPhone, phonePattern, splitPhone, type CountryCode } from "@/lib/phone";
import { inputBase } from "../ui";
import { Icon } from "../icons";

// A country code picker beside the number. `value` is the whole number (+442079460000); check it with phoneError on save.
export function PhoneField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const id = useId();
  const [parts, setParts] = useState(() => splitPhone(value));
  const [seen, setSeen] = useState(value);
  // Changed from outside (another admin's save): take it in. Our own edits set `seen` first, so typing isn't reformatted.
  if (value !== seen) {
    setSeen(value);
    setParts(splitPhone(value));
  }
  const edit = (country: CountryCode | "", text: string) => {
    const next = joinPhone(country, text);
    setParts({ country, text });
    setSeen(next);
    onChange(next);
  };
  const dial = COUNTRIES.find((c) => c.code === parts.country)?.dial;

  return (
    <div className="text-sm">
      <label htmlFor={id} className="block text-zinc-500">{label}</label>
      <div className="flex gap-2">
        {/* The list shows full country names; closed, only the short code shows (the select lies invisibly on top) */}
        <div className={`${inputBase} relative flex shrink-0 items-center gap-1.5 focus-within:border-tm-blue/50 focus-within:ring-4 focus-within:ring-tm-blue/10`}>
          <span>{dial ? `${parts.country} ${dial}` : "Code"}</span>
          <Icon name="chevronDown" size={14} />
          <select
            aria-label={`${label} country code`}
            className="absolute inset-0 w-full cursor-pointer bg-tm-card opacity-0"
            value={parts.country}
            onChange={(e) => {
              const country = e.target.value as CountryCode;
              // A number typed with another country's code keeps only its local part
              edit(country, parts.text.trim().startsWith("+") ? splitPhone(parts.text).text.replace(/^\+/, "") : parts.text);
            }}
          >
            {!parts.country && <option value="" disabled>Choose a country</option>}
            {COUNTRIES.map((c) => <option key={c.code} value={c.code}>{`${c.name} (${c.dial})`}</option>)}
          </select>
        </div>
        <input
          id={id}
          className={`${inputBase} min-w-0 flex-1`}
          type="tel"
          autoComplete="tel"
          value={parts.text}
          onChange={(e) => edit(parts.country, e.target.value.replace(/[^\d\s()+.-]/g, ""))}
          // A whole number pasted or autofilled with its +code moves the code into the picker
          onBlur={() => {
            const tidy = splitPhone(seen);
            // Countries sharing a code (GB/GG): keep the one that was picked
            const shared = COUNTRIES.find((c) => c.code === tidy.country)?.dial === dial;
            if (seen && tidy.country) setParts(shared ? { ...tidy, country: parts.country } : tidy);
          }}
          placeholder={phonePattern(parts.country)}
        />
      </div>
    </div>
  );
}
