// Shared by every edge function in this project (the Supabase CLI bundles
// files under functions/_shared into each function that imports them).

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/**
 * A 500 that says nothing about the database. The detail goes to the
 * function's log (Supabase dashboard -> Edge Functions -> Logs), not to the
 * caller. Devices treat any 5xx as "try again later" and keep the payload.
 */
export function serverError(context: string, detail: unknown): Response {
  const message = detail instanceof Error
    ? detail.message
    : typeof detail === "object" && detail !== null && "message" in detail
      ? String((detail as { message: unknown }).message)
      : String(detail);
  console.error(`${context}: ${message}`);
  return json({ error: "Internal error" }, 500);
}
