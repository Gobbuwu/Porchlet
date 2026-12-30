import { useId, type ReactNode } from "react";

export function EmailField({ defaultValue }: { defaultValue?: string }) {
  return (
    <label>
      Email
      <input name="email" type="email" autoComplete="email" required maxLength={254} defaultValue={defaultValue} />
    </label>
  );
}

// 12 is the minimum set in supabase/config.toml (design doc threat model row 11). Supabase Auth
// accepts at most 72 UTF-8 bytes (bcrypt). These attributes are hints only: browsers count them
// in UTF-16 units or graphemes, not bytes, so the server enforces both limits (ADR 0021).
export function PasswordField({
  label,
  autoComplete,
  name = "password",
  aside,
}: {
  label: string;
  autoComplete: "current-password" | "new-password";
  name?: "password" | "current_password";
  /** A link shown on the label's line. It comes after the field in the tab order. */
  aside?: ReactNode;
}) {
  const id = useId();
  const input = (
    <input
      id={aside ? id : undefined}
      name={name}
      type="password"
      autoComplete={autoComplete}
      required
      minLength={autoComplete === "new-password" ? 12 : undefined}
      maxLength={72}
    />
  );
  if (!aside) {
    return (
      <label>
        {label}
        {input}
      </label>
    );
  }
  return (
    <div className="field-aside">
      <label htmlFor={id}>{label}</label>
      {input}
      {aside}
    </div>
  );
}
