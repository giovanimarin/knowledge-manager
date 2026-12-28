const organization = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// The operator lists each organization. Any malformed entry empties the list.
export function listedTenants(value: string | undefined) {
  const entries = (value ?? "").split(",").filter((entry) => entry !== "");
  return new Set(
    entries.every((entry) => organization.test(entry)) ? entries : [],
  );
}
