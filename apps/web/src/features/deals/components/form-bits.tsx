"use client";

/** The deal-work forms' error line (their plain helpers are in form-rows.ts). */

export function ErrorText({ error, id }: { error?: string[] | string; id?: string }) {
  const message = Array.isArray(error) ? error[0] : error;
  if (!message) return null;
  return (
    <p id={id} className="text-xs text-bad">
      {message}
    </p>
  );
}
