import { changesCompany, requestContext } from "./request-context.js";
import { Gaps } from "../gaps/gaps.js";
import { requiresMfa } from "./auth-config.js";
import {
  confirmPublicTrial,
  publicTrialConfig,
  requestPublicTrial,
} from "../control/public-trial.js";
import { demo } from "../control/demo.js";
import { recovery } from "../recovery/recovery.js";
import { sendBackup } from "../control/backup-files.js";
import { mayReadBilling } from "../billing/billing.js";
import { control } from "../control/control.js";
import { Teams } from "../channels/teams.js";
import { Channels } from "../channels/channels.js";
import { WhatsApp } from "../channels/whatsapp.js";
import { Federation } from "../federation/federation.js";
import { publicSso } from "../federation/http.js";
import { Chat } from "../conversation/chat.js";
import { modelBudget } from "../knowledge/admission.js";
import { evaluateKnowledge } from "../knowledge/evaluation.js";
import { configureKnowledge } from "../knowledge/config.js";
import { knowledge } from "../knowledge/retrieval.js";
import { ingest } from "../ingestion/api.js";
import { Sources } from "../sources/sources.js";
import { EditorStore } from "../editor/store.js";
import { Lifecycle } from "../editor/lifecycle.js";
import { All, Body, Controller, Inject, Req, Res } from "@nestjs/common";
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { sql } from "@km/foundation";
import {
  accessRequest,
  actions,
  assess,
  localMember,
  requireStepUp,
  requireEnrollment,
  requirePermission,
} from "./policy.js";
import {
  id,
  IdentityError,
  input,
  problem,
  string,
  token,
  digest,
  parseToken,
} from "./security.js";
import { audit, changeEpoch, Sessions } from "./sessions.js";
import { Wiki } from "../wiki/wiki.js";
import { Management } from "./management.js";

// These receive the bytes of a file, and not a structured request.
const isFile = (key: string) =>
  /^POST \/v1\/sources\/(?:files|uploads\/[^/]+\/parts)$/.test(key);

@Controller("v1")
export class IdentityController {
  private readonly management: Management;
  private readonly chat: Chat;
  private readonly channels: Channels;
  private readonly federation: Federation;
  private stopChannels: (() => void) | undefined;
  constructor(@Inject(Sessions) private readonly sessions: Sessions) {
    this.management = new Management(sessions);
    this.chat = new Chat(sessions);
    const approvedWhatsApp = new Set(
      (process.env.KM_WHATSAPP_G4_INSTALLATIONS ?? "")
        .split(/\s*,\s*/)
        .filter(Boolean),
    );
    const approvedTemplates = new Set(
      (process.env.KM_WHATSAPP_APPROVED_TEMPLATES ?? "")
        .split(/\s*,\s*/)
        .filter(Boolean),
    );
    const approvedTeams = new Set(
      (process.env.KM_TEAMS_G4_INSTALLATIONS ?? "")
        .split(/\s*,\s*/)
        .filter(Boolean),
    );
    this.channels = new Channels(
      sessions,
      { whatsapp: new WhatsApp(), teams: new Teams() },
      approvedWhatsApp,
      approvedTemplates,
      approvedTeams,
    );
    this.federation = new Federation(sessions);
  }

  onModuleInit() {
    this.stopChannels = this.channels.start();
  }

  onModuleDestroy() {
    this.stopChannels?.();
  }

  @All("*path")
  handle(
    @Req() req: IncomingMessage & { rawBody?: Buffer },
    @Res() res: ServerResponse,
    @Body() raw: unknown,
  ) {
    const { pathname } = new URL(req.url ?? "/", "http://localhost");
    return requestContext.run(
      { changes: changesCompany(req.method ?? "GET", pathname, raw) },
      () => this.respond(req, res, raw),
    );
  }

  private async respond(
    req: IncomingMessage & { rawBody?: Buffer },
    res: ServerResponse,
    raw: unknown,
  ) {
    const correlationId = randomUUID();
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    try {
      if (
        pathname.startsWith("/v1/sso/") &&
        (await publicSso(this.federation, req, res, pathname, raw))
      )
        return;
      const hook = /^\/v1\/channels\/hooks\/([^/]+)\/([^/]+)$/.exec(pathname);
      if (req.method === "GET" && hook) {
        const verification = await this.channels.challenge(
          hook[1]!,
          hook[2]!,
          new URL(req.url ?? "/", "http://localhost").searchParams,
        );
        res.writeHead(200, {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(verification);
        return;
      }
      if (req.method === "POST" && hook) {
        if (!req.rawBody) throw new IdentityError(400);
        const headers: Record<string, string> = {};
        for (const [key, value] of Object.entries(req.headers)) {
          if (typeof value === "string") headers[key] = value;
        }
        const receipt = await this.channels.receive(
          hook[1]!,
          hook[2]!,
          req.rawBody,
          headers,
        );
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        });
        res.end(JSON.stringify(receipt));
        return;
      }
      const eventRoute = /^\/v1\/turns\/([^/]+)\/events$/.exec(pathname);
      if (req.method === "GET" && eventRoute) {
        await this.chat.stream(
          req.headers.authorization,
          eventRoute[1]!,
          req.headers["last-event-id"],
          res,
        );
        return;
      }
      const ticket = /^\/v1\/backup-files\/([a-f0-9]{64})$/.exec(pathname);
      if (req.method === "GET" && ticket) {
        await sendBackup(this.sessions.dependencies, ticket[1]!, res);
        return;
      }
      const result = await this.dispatch(req, pathname, raw);
      if (
        pathname.startsWith("/v1/ingestion/hooks/") &&
        result &&
        typeof result === "object" &&
        "graphChallenge" in result &&
        typeof result.graphChallenge === "string"
      ) {
        res.writeHead(200, {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(result.graphChallenge);
        return;
      }
      res.writeHead(
        req.method === "POST" &&
          /\/(turns|exports)$/.test(pathname) &&
          pathname.startsWith("/v1/conversations/")
          ? 202
          : 200,
        {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          "X-Correlation-ID": correlationId,
        },
      );
      res.end(JSON.stringify(result));
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? error.code
          : undefined;
      const quota =
        typeof error === "object" &&
        error !== null &&
        "constraint" in error &&
        error.constraint === "control_member_limit";
      const status = quota
        ? 429
        : error instanceof IdentityError
          ? error.status
          : code === "23505" || code === "40P01"
            ? 409
            : code === "23503"
              ? 404
              : code === "23514"
                ? 400
                : 503;
      // Only what tells the cause apart. The message may quote content.
      if (status === 503)
        console.warn(
          JSON.stringify({
            service: "api",
            event: "request_failed",
            code: typeof code === "string" ? code : null,
            kind: error instanceof Error ? error.name : null,
            correlationId,
          }),
        );
      res.writeHead(status, {
        "Content-Type": "application/problem+json",
        "Cache-Control": "no-store",
        "X-Correlation-ID": correlationId,
        ...(status === 429 ? { "Retry-After": "60" } : {}),
      });
      res.end(
        JSON.stringify({
          type: "about:blank",
          title: status === 503 ? "Service Unavailable" : problem[status],
          status,
          correlationId,
          ...(quota
            ? { code: "member_limit" }
            : error instanceof IdentityError && error.reason
              ? { code: error.reason }
              : {}),
        }),
      );
    }
  }

  private async dispatch(
    req: IncomingMessage & { rawBody?: Buffer },
    pathname: string,
    raw: unknown,
  ) {
    const hook = /^\/v1\/ingestion\/hooks\/([^/]+)\/([^/]+)$/.exec(pathname);
    if (hook && req.method === "POST")
      return this.sessions.ingestionHook(
        id(hook[1]),
        id(hook[2]),
        req.headers,
        req.rawBody,
        new URL(req.url ?? "/", "http://localhost").searchParams.get(
          "validationToken",
        ),
      );
    const key = `${req.method} ${pathname}`;
    const markRead =
      req.method === "PATCH" && pathname.startsWith("/v1/notifications/");
    const body =
      (["POST", "PUT", "PATCH"].includes(req.method ?? "") &&
        !(markRead && raw === undefined)) ||
      (req.method === "DELETE" &&
        raw !== undefined &&
        pathname.startsWith("/v1/editor/"))
        ? // A file arrives as it is, and only its own route receives it.
          isFile(key)
          ? {}
          : input(raw)
        : {};
    const address = req.socket.remoteAddress ?? "unknown";
    const auth = req.headers.authorization;
    if (key === "GET /v1/public-trials")
      return { enabled: !!publicTrialConfig() };
    if (key === "POST /v1/public-trials")
      return requestPublicTrial(this.sessions, body, address);
    if (key === "POST /v1/public-trials/confirmation")
      return confirmPublicTrial(this.sessions, this.management, body);
    if (key === "GET /v1/demo")
      return demo(new URL(req.url ?? "/", "http://localhost").searchParams);
    if (
      pathname.startsWith("/v1/platform/") ||
      pathname === "/v1/organization/branding" ||
      pathname === "/v1/organization/billing" ||
      pathname === "/v1/organization/standing" ||
      pathname === "/v1/organization/entitlements" ||
      pathname === "/v1/organization/features" ||
      pathname === "/v1/trials" ||
      pathname === "/v1/tenant-provisioning"
    )
      return control(
        this.sessions,
        auth,
        req.method ?? "",
        pathname,
        body,
        new URL(req.url ?? "/", "http://localhost").searchParams,
      );

    const publicProof = {
      "POST /v1/sessions/refresh": ["r", body.refreshToken],
      "POST /v1/sessions/browser-logout": ["r", body.refreshToken],
      "POST /v1/mfa/challenge": ["m", body.challenge],
      "POST /v1/invitations/accept": ["i", body.proof],
      "POST /v1/invitations/preview": ["i", body.proof],
      "POST /v1/recovery/complete": ["p", body.proof],
    }[key];
    if (publicProof) {
      const [kind, proof] = publicProof;
      const parsed = parseToken(proof, [kind as string]);
      await this.sessions.limit(parsed.tenant, `proof-ip:${address}`, 60);
    }
    switch (key) {
      case "POST /v1/sessions":
        return this.sessions.login(body, address);
      case "POST /v1/sessions/refresh":
        return this.sessions.refresh(body.refreshToken);
      case "POST /v1/sessions/browser-logout":
        return this.sessions.revokeBrowserSession(body.refreshToken);
      case "POST /v1/mfa/challenge":
        return this.sessions.challenge(body);
      case "POST /v1/invitations/accept":
        return this.management.accept(body);
      case "POST /v1/invitations/preview":
        return this.management.preview(body);
      case "POST /v1/recovery/complete":
        return this.sessions.recover(body);
      case "POST /v1/oauth/token":
        return this.management.oauth(body, address);
    }
    // Rate-limit before locking the session so failed factor attempts consume quota.
    if (["POST /v1/mfa/confirm", "POST /v1/mfa/step-up"].includes(key)) {
      const principal = await this.sessions.withActor(
        auth,
        async (_tx, tenant, actor) => ({ tenant, id: localMember(actor).id }),
      );
      await this.sessions.limit(
        principal.tenant,
        `mfa-member:${principal.id}`,
        5,
      );
    }
    if (
      /^\/v1\/idp-connections(?:\/|$)/.test(pathname) ||
      pathname === "/v1/sso-policy"
    )
      return this.federation.administration(
        auth,
        req.method ?? "",
        pathname,
        body,
      );
    if (pathname === "/v1/sso-logout" && req.method === "POST")
      return this.federation.logout(auth);
    if (
      pathname === "/v1/external-identities/invitations" &&
      req.method === "POST"
    )
      return this.federation.invite(auth, body);
    const link = /^\/v1\/external-identities(?:\/([^/]+))?$/.exec(pathname);
    if (link)
      return this.federation.links(
        auth,
        req.method ?? "",
        link[1],
        new URL(req.url ?? "/", "http://localhost").searchParams.get("member"),
      );
    if (
      /^\/v1\/(installations|channel-links|notification-preferences|notifications|deliveries|channels\/turn-links)(?:\/|$)/.test(
        pathname,
      )
    )
      return this.channels.dispatch(auth, req.method ?? "", pathname, body);
    if (
      /^\/v1\/(conversations|turns|shares|conversation-exports)(?:\/|$)/.test(
        pathname,
      )
    )
      return this.chat.dispatch(
        auth,
        req.method ?? "",
        pathname,
        body,
        new URL(req.url ?? "/", "http://localhost").searchParams,
        req.headers["idempotency-key"],
      );
    if (/^\/v1\/backup-items(?:\/|$)/.test(pathname))
      return this.sessions.withActor(auth, (tx, tenant, actor) =>
        recovery(
          tx,
          tenant,
          actor,
          req.method ?? "",
          pathname,
          body,
          new URL(req.url ?? "/", "http://localhost").searchParams,
        ),
      );
    if (/^\/v1\/gaps(?:\/|$)/.test(pathname))
      return new Gaps(this.sessions).dispatch(
        auth,
        req.method ?? "",
        pathname,
        body,
        new URL(req.url ?? "/", "http://localhost").searchParams,
      );
    if (/^\/v1\/evaluation-runs(?:\/|$)/.test(pathname))
      return this.sessions.withActor(
        auth,
        (tx, tenant, actor, stillAuthenticated) =>
          evaluateKnowledge(
            new EditorStore(tx, tenant, actor),
            req.method ?? "",
            pathname,
            body,
            modelBudget(this.sessions.dependencies, tenant),
            stillAuthenticated,
          ),
        true,
        false,
        req.method === "POST" && pathname === "/v1/evaluation-runs",
      );
    if (
      /^\/v1\/(provider-profiles|instruction-revisions)(?:\/|$)/.test(pathname)
    )
      return this.sessions.withActor(
        auth,
        (tx, tenant, actor, stillAuthenticated) =>
          configureKnowledge(
            new EditorStore(tx, tenant, actor),
            req.method ?? "",
            pathname,
            body,
            modelBudget(this.sessions.dependencies, tenant),
            stillAuthenticated,
            new URL(req.url ?? "/", "http://localhost").searchParams,
          ),
        true,
        false,
        pathname.endsWith("/connection-tests"),
      );
    if (pathname === "/v1/search" || pathname.startsWith("/v1/knowledge/"))
      return this.sessions.withActor(
        auth,
        async (tx, tenant, actor, stillAuthenticated) => {
          const result: object = await knowledge(
            new EditorStore(tx, tenant, actor),
            req.method ?? "",
            pathname,
            body,
            new URL(req.url ?? "/", "http://localhost").searchParams,
            stillAuthenticated,
            modelBudget(this.sessions.dependencies, tenant),
          );
          // What the model read but did not cite stays on the server.
          return "sources" in result
            ? { ...result, sources: undefined }
            : result;
        },
        true,
        false,
        true,
      );
    if (pathname.startsWith("/v1/ingestion/"))
      return this.sessions.withActor(
        auth,
        (tx, tenant, actor) =>
          ingest(
            new EditorStore(tx, tenant, actor),
            req.method ?? "",
            pathname,
            body,
            new URL(req.url ?? "/", "http://localhost").searchParams,
          ),
        true,
        req.method !== "GET",
      );
    // A page asks for several things at once. Reading does not hold the session
    // row, which would queue them, and the session is checked again at the end.
    const reading = req.method === "GET";
    if (/^\/v1\/sources(?:\/|$)/.test(pathname)) {
      const holder: { sources?: Sources } = {};
      let committed = false;
      try {
        const result = await this.sessions.withActor(
          auth,
          (tx, tenant, actor) => {
            holder.sources = new Sources(new EditorStore(tx, tenant, actor));
            return holder.sources.dispatch(
              req.method ?? "",
              pathname,
              isFile(key) ? raw : body,
              new URL(req.url ?? "/", "http://localhost").searchParams,
            );
          },
          true,
          false,
          reading,
        );
        committed = true;
        return result;
      } finally {
        await holder.sources?.finish(committed);
      }
    }
    if (pathname.startsWith("/v1/editor/"))
      return this.sessions.withActor(
        auth,
        (tx, tenant, actor) =>
          new Lifecycle(new EditorStore(tx, tenant, actor)).dispatch(
            req.method ?? "",
            pathname,
            body,
          ),
        true,
        false,
        reading,
      );
    if (pathname.startsWith("/v1/wiki/")) {
      const holder: { wiki?: Wiki } = {};
      let committed = false;
      try {
        const result = await this.sessions.withActor(
          auth,
          async (tx, tenant, actor) => {
            const query = new URL(req.url ?? "/", "http://localhost")
              .searchParams;
            holder.wiki = new Wiki(tx, tenant, actor);
            return holder.wiki.dispatch(
              req.method ?? "",
              pathname,
              body,
              query,
            );
          },
          true,
          false,
          reading,
        );
        committed = true;
        return result;
      } finally {
        await holder.wiki?.finishObjects(committed);
      }
    }
    return this.sessions.withActor(auth, async (tx, tenant, actor) => {
      if (key === "GET /v1/me") {
        if (actor.kind === "service")
          return {
            tenant,
            id: actor.service.id,
            name: actor.service.name,
            kind: actor.kind,
          };
        const m = actor.member;
        return {
          tenant,
          id: m.id,
          ssoAdmin: m.admin,
          name: m.name,
          email: m.email,
          kind: actor.kind,
          language: m.language,
          mfaRequired: requiresMfa(m),
          mfaEnrolled: !!m.totp_secret,
          billing: await mayReadBilling(tx, tenant, m),
        };
      }
      if (key === "POST /v1/mfa/enroll")
        return this.sessions.enroll(tx, tenant, localMember(actor));
      if (key === "POST /v1/mfa/confirm")
        return this.sessions.confirm(tx, tenant, localMember(actor), body.code);
      if (key === "POST /v1/mfa/step-up")
        return this.sessions.step(tx, tenant, localMember(actor), body.code);
      if (
        key === "DELETE /v1/sessions" ||
        key.startsWith("DELETE /v1/sessions/")
      ) {
        const m = localMember(actor);
        const session =
          key === "DELETE /v1/sessions"
            ? null
            : id(pathname.slice("/v1/sessions/".length));
        const result =
          await sql`update km.session_families set revoked_at=now() where tenant_id=${tenant}
          and member_id=${m.id} and (${session}::uuid is null or id=${session}) and revoked_at is null returning id`.execute(
            tx,
          );
        if (session && !result.rows.length) throw new IdentityError(404);
        await audit(
          tx,
          tenant,
          m.id,
          "identity.sessions-revoked",
          "success",
          session,
        );
        return { ok: true };
      }
      requireEnrollment(actor);

      switch (key) {
        case "GET /v1/sessions": {
          const m = localMember(actor);
          return (
            await sql`select id,created_at,last_seen,expires_at from km.session_families
            where tenant_id=${tenant} and member_id=${m.id} and revoked_at is null and expires_at>now()
            order by created_at desc limit 50`.execute(tx)
          ).rows;
        }
        case "PATCH /v1/me": {
          const m = localMember(actor);
          const name = body.name === undefined ? m.name : string(body.name);
          const language =
            body.language === undefined ? m.language : body.language;
          if (language !== "en" && language !== "pt-BR")
            throw new IdentityError(400);
          await sql`update km.memberships set name=${name},language=${language} where tenant_id=${tenant} and id=${m.id}`.execute(
            tx,
          );
          return { id: m.id, name, language };
        }
        case "GET /v1/organization/security": {
          await requirePermission(tx, tenant, actor, "identity.policy.manage");
          return (
            await sql`select session_limit, require_mfa, policy_epoch from km.organizations where tenant_id=${tenant}`.execute(
              tx,
            )
          ).rows[0];
        }
        case "PATCH /v1/organization/security": {
          const m = await requirePermission(
            tx,
            tenant,
            actor,
            "identity.policy.manage",
            true,
          );
          const { sessionLimit, requireMfa } = body;
          if (
            typeof sessionLimit !== "number" ||
            !Number.isInteger(sessionLimit) ||
            sessionLimit < 1 ||
            sessionLimit > 50 ||
            typeof requireMfa !== "boolean"
          )
            throw new IdentityError(400);
          await sql`update km.organizations set session_limit=${sessionLimit},require_mfa=${requireMfa}
            where tenant_id=${tenant}`.execute(tx);
          await changeEpoch(tx, tenant);
          await audit(
            tx,
            tenant,
            m.id,
            "identity.organization-security-updated",
          );
          return { sessionLimit, requireMfa };
        }
        case "GET /v1/privacy-requests": {
          const m = localMember(actor);
          return (
            await sql`select id,kind,state,created_at from km.privacy_requests
            where tenant_id=${tenant} and member_id=${m.id} order by created_at desc limit 100`.execute(
              tx,
            )
          ).rows;
        }
        case "POST /v1/privacy-requests": {
          const m = localMember(actor);
          const kind = body.kind;
          if (kind !== "export" && kind !== "delete")
            throw new IdentityError(400);
          requireStepUp(m);
          const requestId = randomUUID();
          await sql`insert into km.privacy_requests (tenant_id,id,member_id,kind)
            values (${tenant},${requestId},${m.id},${kind})`.execute(tx);
          await audit(
            tx,
            tenant,
            m.id,
            "identity.privacy-requested",
            "success",
            requestId,
          );
          return { id: requestId, state: "requested" };
        }
        case "GET /v1/members":
          await requirePermission(tx, tenant, actor, "identity.members.manage");
          return (
            await sql`select id,name,email,state,admin,guest_until from km.memberships
            where tenant_id=${tenant} order by id limit 100`.execute(tx)
          ).rows;
        case "POST /v1/members":
          return this.management.invite(tx, tenant, actor, body);
        case "GET /v1/members/invitations":
          return this.management.invitations(tx, tenant, actor);
        case "POST /v1/members/invitations":
          return this.management.bulkInvite(tx, tenant, actor, body);
        case "POST /v1/recovery":
          return this.management.issueRecovery(tx, tenant, actor, body);
        case "POST /v1/groups":
          return this.management.group(tx, tenant, actor, body);
        case "POST /v1/roles":
          return this.management.role(tx, tenant, actor, body);
        case "POST /v1/grants/eligibility":
          return this.management.grantEligibility(tx, tenant, actor, body);
        case "POST /v1/grants":
          return this.management.grant(tx, tenant, actor, body);
        case "GET /v1/role-actions":
          await requirePermission(tx, tenant, actor, "identity.policy.manage");
          return actions;
        case "GET /v1/groups":
        case "GET /v1/roles":
        case "GET /v1/grants": {
          await requirePermission(tx, tenant, actor, "identity.policy.manage");
          const table = key.endsWith("/groups")
            ? "identity_groups"
            : key.endsWith("/roles")
              ? "identity_roles"
              : "identity_grants";
          return (
            await sql`select * from km.${sql.id(table)} where tenant_id=${tenant} order by id limit 100`.execute(
              tx,
            )
          ).rows;
        }
        case "POST /v1/access/check": {
          const req = accessRequest(body);
          let allowed = await assess(tx, tenant, actor, req);
          if (body.delegatedAccessToken !== undefined) {
            if (actor.kind !== "service") throw new IdentityError(400);
            // Evaluate the delegate in this transaction and tenant. No token from a different tenant is accepted.
            const delegate =
              typeof body.delegatedAccessToken === "string"
                ? body.delegatedAccessToken
                : "";
            const token = parseToken(delegate, ["a"]);
            if (token.tenant !== tenant) throw new IdentityError(401);
            const principal = (
              await sql<
                ReturnType<typeof localMember>
              >`select m.*,(o.require_mfa or km.member_requires_mfa(m.tenant_id,m.id)) require_mfa,s.id session_id,coalesce(s.step_until>now(),false) stepped_up
              from km.session_families s join km.memberships m on (s.tenant_id,s.member_id)=(m.tenant_id,m.id)
              join km.organizations o on o.tenant_id=m.tenant_id where m.tenant_id=${tenant} and s.access_digest=${token.digest}
              and s.revoked_at is null and s.access_until>now() and s.expires_at>now() and s.last_seen>now()-interval '30 minutes'
              and m.state='active' and o.state='active' and (m.guest_until is null or m.guest_until>now()) for share of m,s`.execute(
                tx,
              )
            ).rows[0];
            if (!principal) throw new IdentityError(401);
            allowed =
              allowed &&
              (await assess(
                tx,
                tenant,
                { kind: "member", member: principal },
                req,
              ));
          }
          const actorId =
            actor.kind === "member" ? actor.member.id : actor.service.id;
          await audit(
            tx,
            tenant,
            actorId,
            "identity.access-checked",
            allowed ? "success" : "denied",
            req.resource,
          );
          return { allowed };
        }
        case "POST /v1/service-clients":
          return this.management.service(tx, tenant, actor, body);
        case "GET /v1/service-clients":
          await requirePermission(tx, tenant, actor, "identity.service.manage");
          return (
            await sql`select id,name,expires_at,revoked_at from km.service_clients
            where tenant_id=${tenant} order by id limit 100`.execute(tx)
          ).rows;
        case "GET /v1/audit-events": {
          const m = localMember(actor);
          const all = await assess(tx, tenant, actor, {
            action: "identity.audit.read",
            channel: "web",
            purpose: "default",
            external: false,
            resource: null,
          });
          await audit(tx, tenant, m.id, "identity.audit-read");
          return (
            await sql`select id,actor_id,action,outcome,resource_id,correlation_id,occurred_at
            from km.identity_audit where tenant_id=${tenant} and (${all} or actor_id=${m.id})
            and (action not like 'platform.%' or resource_id=tenant_id)
            order by occurred_at desc,id limit 100`.execute(tx)
          ).rows;
        }
      }
      const invitation =
        /^\/v1\/members\/invitations\/([a-f0-9-]+)(\/resend)?$/i.exec(pathname);
      if (invitation && req.method === (invitation[2] ? "POST" : "DELETE"))
        return this.management.replaceInvitation(
          tx,
          tenant,
          actor,
          id(invitation[1]),
          !!invitation[2],
        );
      const groupPath = pathname.match(
        /^\/v1\/groups\/([a-f0-9-]+)\/members$/i,
      );
      if (req.method === "GET" && groupPath) {
        await requirePermission(tx, tenant, actor, "identity.policy.manage");
        const group = id(groupPath[1]);
        const { rows } = await sql<{ members: string[] }>`
          select array(select member_id from km.identity_group_members
          where tenant_id=${tenant} and group_id=${group} order by member_id)
          members from km.identity_groups where tenant_id=${tenant} and id=${group}
        `.execute(tx);
        if (!rows[0]) throw new IdentityError(404);
        return rows[0];
      }
      if (req.method === "PATCH" && groupPath)
        return this.management.replaceGroupMemberships(
          tx,
          tenant,
          actor,
          id(groupPath[1]),
          body,
        );
      const target = pathname.match(
        /^\/v1\/(members|service-clients|grants)\/([a-f0-9-]+)(\/rotate)?$/i,
      );
      if (!target) throw new IdentityError(404);
      const targetId = id(target[2]);
      if (req.method === "PATCH" && target[1] === "members" && !target[3])
        return this.management.changeMember(tx, tenant, actor, targetId, body);
      if (req.method === "DELETE" && target[1] === "grants" && !target[3]) {
        const m = await requirePermission(
          tx,
          tenant,
          actor,
          "identity.policy.manage",
          true,
        );
        const removed =
          await sql`delete from km.identity_grants where tenant_id=${tenant} and id=${targetId} returning id`.execute(
            tx,
          );
        if (!removed.rows.length) throw new IdentityError(404);
        await changeEpoch(tx, tenant);
        await audit(
          tx,
          tenant,
          m.id,
          "identity.grant-revoked",
          "success",
          targetId,
        );
        return { ok: true };
      }
      if (target[1] === "service-clients") {
        const m = await requirePermission(
          tx,
          tenant,
          actor,
          "identity.service.manage",
          true,
        );
        if (req.method === "POST" && target[3]) {
          const secret = token(tenant, "k");
          const changed =
            await sql`update km.service_clients set secret_digest=${digest(secret)} where tenant_id=${tenant} and id=${targetId}
            and revoked_at is null and expires_at>now() returning id`.execute(
              tx,
            );
          if (!changed.rows.length) throw new IdentityError(404);
          await sql`delete from km.service_tokens where tenant_id=${tenant} and client_id=${targetId}`.execute(
            tx,
          );
          await audit(
            tx,
            tenant,
            m.id,
            "identity.secret-rotated",
            "success",
            targetId,
          );
          return { id: targetId, key: secret };
        }
        if (req.method === "DELETE" && !target[3]) {
          const changed =
            await sql`update km.service_clients set revoked_at=now() where tenant_id=${tenant} and id=${targetId} and revoked_at is null returning id`.execute(
              tx,
            );
          if (!changed.rows.length) throw new IdentityError(404);
          await changeEpoch(tx, tenant);
          await audit(
            tx,
            tenant,
            m.id,
            "identity.service-revoked",
            "success",
            targetId,
          );
          return { ok: true };
        }
      }
      throw new IdentityError(404);
    });
  }
}
