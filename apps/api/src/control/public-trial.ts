import { randomUUID } from "node:crypto";
import { sql } from "@km/foundation";
import type { Management } from "../identity/management.js";
import type { Sessions } from "../identity/sessions.js";
import {
  digest,
  email,
  hashPassword,
  IdentityError,
  parseToken,
  password,
  seal,
  string,
  token,
  unseal,
} from "../identity/security.js";

function configuredUrl(value: string | undefined) {
  if (!value) return undefined;
  const url = URL.parse(value);
  if (url?.protocol !== "https:" || url.username || url.password || url.hash)
    return undefined;
  return url;
}

export function publicTrialConfig() {
  const endpoint = configuredUrl(process.env.KM_PUBLIC_TRIAL_EMAIL_URL);
  const site = configuredUrl(process.env.KM_PUBLIC_TRIAL_ORIGIN);
  const key = process.env.KM_PUBLIC_TRIAL_EMAIL_KEY;
  return endpoint && site && key ? { endpoint, site, key } : null;
}

type TrialDraft = { company: string; owner: string; recipient: string };

export async function requestPublicTrial(
  sessions: Sessions,
  input: Record<string, unknown>,
  address: string,
  fetcher: typeof fetch = fetch,
) {
  const config = publicTrialConfig();
  if (!config) throw new IdentityError(503);
  const draft: TrialDraft = {
    company: string(input.company, 160),
    owner: string(input.owner, 160),
    recipient: email(input.email),
  };
  const tenant = randomUUID();
  const proof = token(tenant, "i");
  const identityKey = process.env.KM_IDENTITY_KEY ?? config.key;
  const recipientHash = digest(identityKey + ":recipient:" + draft.recipient);
  const addressHash = digest(identityKey + ":address:" + address);
  const encrypted = await seal(JSON.stringify(draft), "public-trial:" + tenant);
  const created = await sessions.dependencies.inTenant(tenant, async (tx) => {
    const { rows } = await sql<{ allowed: boolean }>`
      select km.issue_public_trial(${tenant}::uuid,${digest(proof)},
        ${recipientHash},${addressHash},${encrypted}) allowed`.execute(tx);
    return rows[0]?.allowed === true;
  });
  if (created) {
    const link = new URL("/", config.site);
    link.hash = new URLSearchParams({ confirmarTrial: proof }).toString();
    try {
      const response = await fetcher(config.endpoint, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + config.key,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          to: draft.recipient,
          subject: "Confirme seu e-mail para iniciar o Knowledge Manager",
          text: "Confirme em até 30 minutos: " + link.href,
        }),
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new IdentityError(503);
      await response.body?.cancel();
    } catch {
      await sessions.dependencies.inTenant(tenant, (tx) =>
        sql`update km.public_trial_requests set expires_at=clock_timestamp()
          where tenant_id=${tenant} and confirmed_at is null`.execute(tx),
      );
      throw new IdentityError(503);
    }
  }
  return { accepted: true };
}

export async function confirmPublicTrial(
  sessions: Sessions,
  management: Management,
  input: Record<string, unknown>,
) {
  if (!publicTrialConfig()) throw new IdentityError(503);
  if (input.termsRevision !== "v1") throw new IdentityError(400);
  const proof = parseToken(input.proof, ["i"]);
  const checked = password(input.password);
  const valid = await sessions.dependencies.inTenant(
    proof.tenant,
    async (tx) =>
      (
        await sql`select tenant_id from km.public_trial_requests
        where tenant_id=${proof.tenant} and proof_digest=${proof.digest}
        and confirmed_at is null and expires_at>clock_timestamp()`.execute(tx)
      ).rows.length === 1,
  );
  if (!valid) throw new IdentityError(401);
  const encoded = await hashPassword(checked);
  return sessions.dependencies.inTenant(proof.tenant, async (tx) => {
    await sql`select pg_advisory_xact_lock(71189042)`.execute(tx);
    const { rows } = await sql<{ draft: string; recipient_digest: string }>`
      select draft,recipient_digest from km.public_trial_requests
      where tenant_id=${proof.tenant} and proof_digest=${proof.digest}
      and confirmed_at is null and expires_at>clock_timestamp()
      for update`.execute(tx);
    const request = rows[0];
    if (!request) throw new IdentityError(401);
    const draft = JSON.parse(
      await unseal(request.draft, "public-trial:" + proof.tenant),
    ) as TrialDraft;
    const invitation = token(proof.tenant, "i");
    const principal = "public-trial:" + request.recipient_digest;
    const encryptedInvitation = await seal(
      invitation,
      "control-provision:" + principal + ":" + proof.tenant,
    );
    const { rows: provisioned } = await sql<{ result: unknown }>`
      select km.control_provision(${principal},
        ${proof.tenant}::uuid,${proof.digest},${proof.tenant}::uuid,
        ${draft.company},${draft.recipient},${draft.owner},'trial','v1',
        ${digest(invitation)},${encryptedInvitation}) result`.execute(tx);
    if (!provisioned[0]?.result) throw new IdentityError(409);
    const owner = await management.acceptInTransaction(
      tx,
      parseToken(invitation, ["i"]),
      encoded,
      input.termsRevision,
    );
    await sql`update km.public_trial_requests set confirmed_at=clock_timestamp(),draft=''
      where tenant_id=${proof.tenant}`.execute(tx);
    return { tenant: proof.tenant, member: owner.id };
  });
}
