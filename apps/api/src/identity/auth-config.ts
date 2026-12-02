export const localAuth =
  process.env.KM_AUTH_LOCAL_DEVELOPMENT === "true" &&
  process.env.NODE_ENV === "development";

export const localMfaOptional =
  localAuth && process.env.KM_AUTH_MFA_REQUIRED === "false";

export function requiresMfa(member: { admin: boolean; require_mfa: boolean }) {
  return (
    (member.admin || member.require_mfa) &&
    !localMfaOptional
  );
}

export function rememberedDays() {
  if (!localAuth) return 0;
  const configured = process.env.KM_AUTH_SESSION_DAYS ?? "30";
  return /^(?:[1-9]|[12][0-9]|30)$/.test(configured) ? Number(configured) : 30;
}
