export type SignInOption = { id: string; name: string };

export function signInOptions(input: unknown): SignInOption[] {
  if (!input || typeof input !== "object" || Array.isArray(input)) return [];
  const options: SignInOption[] = [];
  for (const [key, value] of Object.entries(input)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const { id, name, type } = value as Record<string, unknown>;
    if (typeof id !== "string" || !id.trim() || id !== key || id === "credentials") continue;
    if (typeof name !== "string" || !name.trim() || type !== "oauth") continue;
    options.push({ id, name: name.trim() });
  }
  return options;
}

export function accountMode(input: unknown): boolean | "unavailable" {
  if (!input || typeof input !== "object" || Array.isArray(input)) return "unavailable";
  const { ok, authRequired } = input as Record<string, unknown>;
  return ok !== false && typeof authRequired === "boolean" ? authRequired : "unavailable";
}

export function signInIssue(result: { ok?: boolean; error?: string | null } | null | undefined) {
  if (result?.ok === true && !result.error) return "";
  if (result?.error === "RATE_LIMITED") return "Too many attempts. Try again later.";
  if (result?.error === "EMAIL_NOT_VERIFIED") return "Verify your email address before signing in.";
  if (result?.error === "CredentialsSignin") return "Check your email and password and try again.";
  return "We could not confirm sign-in. Please try again.";
}
