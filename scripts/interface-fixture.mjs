// Signs in to each organization of the disposable installation with password
// and authenticator, and publishes one document in it.
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { client, publish } from "./continuity.mjs";

const { URI } = createRequire(
  new URL("../apps/api/package.json", import.meta.url),
)("otpauth");
const base = process.env.KM_BASE_URL;
const people = await Promise.all(
  process.argv.slice(2).map(async (text, index) => {
    const { tenant, member, email, password } = JSON.parse(text);
    const { accessToken: token } = await client(base)("POST", "/sessions", {
      orgHint: tenant,
      email,
      password,
    });
    const call = client(base, token);
    const { uri } = await call("POST", "/mfa/enroll", {});
    await call("POST", "/mfa/confirm", { code: URI.parse(uri).generate() });
    const { id: space } = await call("POST", "/wiki/spaces", {
      title: "Ensaio",
    });
    const fact = `O portao ${["norte", "leste", "oeste"][index]} abre as ${index + 6} horas.`;
    return {
      tenant,
      member,
      email,
      password,
      uri,
      token,
      space,
      fact,
      question: "Quando abre o portao?",
      page: await publish(call, space, "Portaria", fact),
    };
  }),
);
const [operator, a, b] = people;
writeFileSync(
  process.env.KM_FIXTURE,
  JSON.stringify({ base, operator, a, b }),
  { mode: 0o600 },
);
