import type { InputHTMLAttributes } from "react";

type FieldProps = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  error?: string;
  hint?: string;
};

/** A labelled input with its error message underneath, wired up for screen readers. */
export default function Field({ label, error, hint, id, name, ...input }: FieldProps) {
  const fieldId = id ?? name;
  const messageId = `${fieldId}-message`;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={fieldId} className="text-sm font-medium text-navy">
        {label}
      </label>
      <input
        id={fieldId}
        name={name}
        aria-invalid={error ? true : undefined}
        aria-describedby={error || hint ? messageId : undefined}
        className={
          "rounded-md border px-3 py-2 text-foreground focus:outline-2 focus:outline-brand " +
          (error ? "border-give" : "border-gray-300")
        }
        {...input}
      />
      {(error || hint) && (
        <p id={messageId} className={"text-sm " + (error ? "text-give" : "text-gray-500")}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
}
