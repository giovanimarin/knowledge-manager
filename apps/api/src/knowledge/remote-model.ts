import { IdentityError } from "../identity/security.js";

export const providers = [
  "ollama",
  "openai",
  "anthropic",
  "gemini",
  "azure-openai",
  "bedrock",
  "openai-compatible",
] as const;
export type Provider = (typeof providers)[number];
export type ExternalClass = "public" | "internal" | "confidential";
export type ModelSettings = {
  maxOutputTokens: number;
  maxContextBytes: number;
  dailyBudgetUnits: number;
  allowExtractiveFallback: boolean;
  allowGeneralComplement: boolean;
  allowOverride: boolean;
  temperature: number;
  timeoutMs: number;
  allowedClassifications: ExternalClass[];
};
export type ModelProfile = {
  id: string;
  model: string;
  provider: Provider;
  endpoint_alias: string | null;
  credential_ciphertext: string | null;
  settings: Partial<ModelSettings>;
};
export const modelDefaults: ModelSettings = {
  maxOutputTokens: 128,
  maxContextBytes: 8192,
  dailyBudgetUnits: 1_000_000,
  allowExtractiveFallback: false,
  allowGeneralComplement: false,
  allowOverride: false,
  temperature: 0,
  timeoutMs: 12000,
  allowedClassifications: [],
};

function endpoint(profile: ModelProfile) {
  const model = encodeURIComponent(profile.model);
  const alias = profile.endpoint_alias ?? "";
  switch (profile.provider) {
    case "openai":
      return "https://api.openai.com/v1/chat/completions";
    case "anthropic":
      return "https://api.anthropic.com/v1/messages";
    case "gemini":
      return (
        "https://generativelanguage.googleapis.com/v1beta/models/" +
        model +
        ":generateContent"
      );
    case "azure-openai":
      if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(alias)) break;
      return (
        "https://" +
        alias +
        ".openai.azure.com/openai/deployments/" +
        model +
        "/chat/completions?api-version=2024-10-21"
      );
    case "bedrock":
      if (!/^[a-z]{2}(-[a-z]+)+-[0-9]$/.test(alias)) break;
      return (
        "https://bedrock-runtime." +
        alias +
        ".amazonaws.com/model/" +
        model +
        "/converse"
      );
    case "openai-compatible": {
      const entries: unknown = JSON.parse(
        process.env.KM_RAG_COMPATIBLE_ENDPOINTS || "{}",
      );
      if (
        !entries ||
        typeof entries !== "object" ||
        !Object.hasOwn(entries, alias)
      )
        break;
      const value = (entries as Record<string, unknown>)[alias];
      if (typeof value !== "string") break;
      const url = new URL(value);
      if (
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        !url.hash &&
        !url.search
      )
        return url.href;
      break;
    }
  }
  throw new IdentityError(400);
}

export function validateEndpoint(profile: ModelProfile) {
  if (
    profile.provider === "ollama" ||
    profile.provider === "openai" ||
    profile.provider === "anthropic" ||
    profile.provider === "gemini"
  ) {
    if (profile.endpoint_alias) throw new IdentityError(400);
  } else endpoint(profile);
}

type ProviderPayload = {
  choices?: { message?: { content?: string } }[];
  content?: { text?: string }[];
  candidates?: { content?: { parts?: { text?: string }[] } }[];
  output?: { message?: { content?: { text?: string }[] } };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  usage?: Record<string, number>;
};

export async function requestRemoteSelection(
  profile: ModelProfile,
  secret: string,
  system: string,
  prompt: string,
  signal: AbortSignal,
  send: typeof fetch = fetch,
) {
  const settings = { ...modelDefaults, ...profile.settings };
  const provider = profile.provider;
  const messages = [
    { role: "system", content: system },
    { role: "user", content: prompt },
  ];
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  let body: unknown;
  switch (provider) {
    case "anthropic":
      headers["x-api-key"] = secret;
      headers["anthropic-version"] = "2023-06-01";
      body = {
        model: profile.model,
        system,
        messages: messages.slice(1),
        max_tokens: settings.maxOutputTokens,
        temperature: settings.temperature,
      };
      break;
    case "gemini":
      headers["x-goog-api-key"] = secret;
      body = {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          maxOutputTokens: settings.maxOutputTokens,
          temperature: settings.temperature,
          responseMimeType: "application/json",
        },
      };
      break;
    case "bedrock":
      headers.Authorization = "Bearer " + secret;
      body = {
        system: [{ text: system }],
        messages: [{ role: "user", content: [{ text: prompt }] }],
        inferenceConfig: {
          maxTokens: settings.maxOutputTokens,
          temperature: settings.temperature,
        },
      };
      break;
    default:
      if (provider === "azure-openai") headers["api-key"] = secret;
      else headers.Authorization = "Bearer " + secret;
      body = {
        model: profile.model,
        messages,
        ...(provider === "openai"
          ? { max_completion_tokens: settings.maxOutputTokens }
          : { max_tokens: settings.maxOutputTokens }),
        ...(provider === "openai" && /^(o[134]|gpt-5)(-|$)/.test(profile.model)
          ? {}
          : { temperature: settings.temperature }),
        stream: false,
      };
  }
  const response = await send(endpoint(profile), {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(settings.timeoutMs)]),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new IdentityError(response.status === 429 ? 429 : 502);
  }
  const reader = response.body.getReader();
  let size = 0;
  const decoder = new TextDecoder();
  let encoded = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 65536) throw new IdentityError(502);
      encoded += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel();
  }
  const payload = JSON.parse(encoded + decoder.decode()) as ProviderPayload;
  const usage = payload.usage ?? {};
  switch (provider) {
    case "anthropic":
      return {
        text: payload.content?.map((part) => part.text ?? "").join(""),
        input: usage.input_tokens,
        output: usage.output_tokens,
      };
    case "gemini":
      return {
        text: payload.candidates?.[0]?.content?.parts
          ?.map((part) => part.text ?? "")
          .join(""),
        input: payload.usageMetadata?.promptTokenCount,
        output: payload.usageMetadata?.candidatesTokenCount,
      };
    case "bedrock":
      return {
        text: payload.output?.message?.content
          ?.map((part) => part.text ?? "")
          .join(""),
        input: usage.inputTokens,
        output: usage.outputTokens,
      };
    default:
      return {
        text: payload.choices?.[0]?.message?.content,
        input: usage.prompt_tokens,
        output: usage.completion_tokens,
      };
  }
}
