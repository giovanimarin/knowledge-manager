import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const api = createRequire(
  new URL("../../apps/api/package.json", import.meta.url),
);
const { SignedXml } = createRequire(api.resolve("@node-saml/node-saml"))(
  "xml-crypto",
);
export function certificate() {
  const folder = mkdtempSync(join(tmpdir(), "km-saml-fixture-"));
  try {
    const key = join(folder, "key");
    const cert = join(folder, "cert");
    execFileSync(
      "openssl",
      [
        "req",
        "-new",
        "-x509",
        "-nodes",
        "-newkey",
        "rsa:2048",
        "-keyout",
        key,
        "-out",
        cert,
        "-days",
        "1",
        "-subj",
        "/CN=KM disposable IdP",
      ],
      { stdio: "ignore" },
    );
    return { key: readFileSync(key, "utf8"), cert: readFileSync(cert, "utf8") };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const xml = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll('"', "&quot;");
const instant = (offset) => new Date(Date.now() + offset).toISOString();
export function signedResponse({
  key,
  cert,
  issuer,
  audience,
  acs,
  request,
  subject = "stable-person",
  address = "federated@example.test",
  groups = ["readers"],
  session = "fixture-session",
}) {
  const issue = instant(0),
    expires = instant(90000);
  const assertion =
    '<s:Assertion xmlns:s="urn:oasis:names:tc:SAML:2.0:assertion" ID="_' +
    randomUUID() +
    '" IssueInstant="' +
    issue +
    '" Version="2.0">' +
    "<s:Issuer>" +
    xml(issuer) +
    '</s:Issuer><s:Subject><s:NameID Format="urn:oasis:names:tc:SAML:2.0:nameid-format:persistent">' +
    xml(subject) +
    "</s:NameID>" +
    '<s:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><s:SubjectConfirmationData Recipient="' +
    xml(acs) +
    '" InResponseTo="' +
    xml(request) +
    '" NotOnOrAfter="' +
    expires +
    '"/></s:SubjectConfirmation></s:Subject>' +
    '<s:Conditions NotBefore="' +
    instant(-3000) +
    '" NotOnOrAfter="' +
    expires +
    '"><s:AudienceRestriction><s:Audience>' +
    xml(audience) +
    "</s:Audience></s:AudienceRestriction></s:Conditions>" +
    '<s:AuthnStatement AuthnInstant="' +
    issue +
    '" SessionIndex="' +
    xml(session) +
    '"><s:AuthnContext><s:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</s:AuthnContextClassRef></s:AuthnContext></s:AuthnStatement>' +
    '<s:AttributeStatement><s:Attribute Name="email"><s:AttributeValue>' +
    xml(address) +
    '</s:AttributeValue></s:Attribute><s:Attribute Name="groups">' +
    groups
      .map((g) => "<s:AttributeValue>" + xml(g) + "</s:AttributeValue>")
      .join("") +
    "</s:Attribute></s:AttributeStatement></s:Assertion>";
  const signed = sign(assertion, "Assertion", key, cert);
  return Buffer.from(
    '<p:Response xmlns:p="urn:oasis:names:tc:SAML:2.0:protocol" ID="_' +
      randomUUID() +
      '" Version="2.0" IssueInstant="' +
      issue +
      '" Destination="' +
      xml(acs) +
      '" InResponseTo="' +
      xml(request) +
      '">' +
      '<p:Status><p:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></p:Status>' +
      signed +
      "</p:Response>",
  ).toString("base64");
}
export function signedLogout({
  key,
  cert,
  issuer,
  url,
  subject = "stable-person",
  session = "fixture-session",
}) {
  return Buffer.from(
    sign(
      '<p:LogoutRequest xmlns:p="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:s="urn:oasis:names:tc:SAML:2.0:assertion" ID="_' +
        randomUUID() +
        '" Version="2.0" IssueInstant="' +
        instant(0) +
        '" Destination="' +
        xml(url) +
        '"><s:Issuer>' +
        xml(issuer) +
        "</s:Issuer><s:NameID>" +
        xml(subject) +
        "</s:NameID><p:SessionIndex>" +
        xml(session) +
        "</p:SessionIndex></p:LogoutRequest>",
      "LogoutRequest",
      key,
      cert,
    ),
  ).toString("base64");
}
function sign(source, root, key, cert) {
  const signed = new SignedXml({
    privateKey: key,
    publicCert: cert,
    signatureAlgorithm: "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
    canonicalizationAlgorithm: "http://www.w3.org/2001/10/xml-exc-c14n#",
  });
  const xpath = "/*[local-name()='" + root + "']";
  signed.addReference({
    xpath,
    transforms: [
      "http://www.w3.org/2000/09/xmldsig#enveloped-signature",
      "http://www.w3.org/2001/10/xml-exc-c14n#",
    ],
    digestAlgorithm: "http://www.w3.org/2001/04/xmlenc#sha256",
  });
  signed.computeSignature(source, {
    location: { reference: xpath, action: "append" },
  });
  return signed.getSignedXml();
}
