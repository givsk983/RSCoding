// “用 ChatGPT 登录”。流程按 OpenAI 官方文档：
// https://developers.openai.com/siwc/token-sharing-open-source/sign-in
import { createHash, createPublicKey, randomBytes, randomUUID, verify } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "./paths.ts";
import { ProviderError } from "./providers/types.ts";

const ISSUER = "https://auth.openai.com";
const AUTHORIZE_URL = `${ISSUER}/api/accounts/authorize`;
const TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`;
const RESOURCE = "https://api.openai.com/v1";
const PLAN_SCOPE = "chatgpt.tokens.use.direct";
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const FIRST_TIME_CLIENT = "dynamic_agent_client";
const ATTEMPT_LIFETIME_MS = 15 * 60_000;

interface Tokens {
  id_token: string;
  access_token: string;
  refresh_token: string;
  scopes: string[];
  expires_at: number;
}

interface Saved {
  host_id: string;
  account?: { client_id: string; subject: string; email: string };
  tokens?: Tokens;
}

interface Attempt {
  verifier: string;
  nonce: string;
  redirectUri: string;
  clientId: string | undefined;
  startedAt: number;
}

const file = join(dataDir, "chatgpt-auth.json");
const attempts = new Map<string, Attempt>();
let refreshing: Promise<string> | undefined;

function load(): Saved {
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  const fresh = { host_id: `urn:uuid:${randomUUID()}` };
  save(fresh);
  return fresh;
}

function save(value: Saved): void {
  const temp = `${file}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  renameSync(temp, file);
}

export function chatgptStatus(): { signedIn: boolean; planEnabled: boolean; email: string | null } {
  const { account, tokens } = load();
  return {
    signedIn: Boolean(tokens),
    planEnabled: Boolean(tokens?.scopes.includes(PLAN_SCOPE)),
    email: account?.email ?? null,
  };
}

/** 返回要在浏览器里打开的登录网址。网址可能带登录提示信息，不要写进日志。 */
export function startSignIn(redirectUri: string): string {
  for (const [state, attempt] of attempts) {
    if (Date.now() - attempt.startedAt > ATTEMPT_LIFETIME_MS) attempts.delete(state);
  }
  const { host_id, account, tokens } = load();
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const nonce = randomBytes(32).toString("base64url");
  attempts.set(state, { verifier, nonce, redirectUri, clientId: account?.client_id, startedAt: Date.now() });

  const url = new URL(AUTHORIZE_URL);
  const params: Record<string, string> = {
    client_id: account?.client_id ?? FIRST_TIME_CLIENT,
    ext_agent_host_id: host_id,
    response_type: "code",
    redirect_uri: redirectUri,
    scope: SCOPES,
    resource: RESOURCE,
    state,
    nonce,
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  };
  if (!account) params.agent_name_hint = "jianshi";
  if (account?.email) params.login_hint = account.email;
  if (tokens) params.id_token_hint = tokens.id_token;
  // 登录过但没同意使用套餐：再次请求授权。
  if (tokens && !tokens.scopes.includes(PLAN_SCOPE)) params.prompt = "consent";
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.href;
}

/** 处理登录后的回跳。返回 false 表示用户自己取消了。 */
export async function finishSignIn(query: URLSearchParams): Promise<boolean> {
  const state = query.get("state") ?? "";
  const attempt = attempts.get(state);
  attempts.delete(state);
  if (!attempt || Date.now() - attempt.startedAt > ATTEMPT_LIFETIME_MS) {
    throw new ProviderError("chatgpt_signin_failed", "登录请求已过期");
  }
  const error = query.get("error");
  if (error === "access_denied") return false;
  if (error) throw new ProviderError("chatgpt_signin_failed", error);

  const returnedClient = query.get("client_id") ?? undefined;
  if (attempt.clientId && returnedClient && returnedClient !== attempt.clientId) {
    throw new ProviderError("chatgpt_signin_failed", "client_id 不一致");
  }
  const clientId = attempt.clientId ?? returnedClient;
  const code = query.get("code");
  if (!clientId || clientId === FIRST_TIME_CLIENT || !code) {
    throw new ProviderError("chatgpt_signin_failed", "登录信息不完整");
  }

  const response = await requestTokens({
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    code_verifier: attempt.verifier,
    redirect_uri: attempt.redirectUri,
    resource: RESOURCE,
  });
  const claims = await verifyIdToken(response.id_token, clientId, attempt.nonce);
  const saved = load();
  if (saved.account && saved.account.subject !== claims.sub) {
    throw new ProviderError("chatgpt_signin_failed", "登录的账号和之前保存的不一致");
  }
  save({
    ...saved,
    account: { client_id: clientId, subject: claims.sub, email: claims.email ?? "" },
    tokens: toTokens(response),
  });
  return true;
}

/** 取可用的访问凭证，快过期时自动续期。 */
export async function getAccessToken(): Promise<string> {
  const { account, tokens } = load();
  if (!account || !tokens) throw new ProviderError("chatgpt_login");
  if (!tokens.scopes.includes(PLAN_SCOPE)) throw new ProviderError("chatgpt_plan_disabled");
  if (Date.now() < tokens.expires_at - 2 * 60_000) return tokens.access_token;
  // 续期凭证每次都会更换，同一时间只能续一次。
  refreshing ??= refresh(account.client_id, tokens).finally(() => { refreshing = undefined; });
  return refreshing;
}

async function refresh(clientId: string, old: Tokens): Promise<string> {
  let response;
  try {
    response = await requestTokens({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: old.refresh_token,
      resource: RESOURCE,
    });
  } catch (error) {
    const unusable = /^(invalid_grant|invalid_refresh_token|token_expired|refresh_token_\w+)$/;
    if (error instanceof ProviderError && unusable.test(error.message)) {
      const { tokens: _, ...rest } = load();
      save(rest);
      throw new ProviderError("chatgpt_login");
    }
    throw error;
  }
  const tokens = toTokens(response, old);
  save({ ...load(), tokens });
  return tokens.access_token;
}

function toTokens(response: any, old?: Tokens): Tokens {
  return {
    id_token: response.id_token ?? old?.id_token,
    access_token: response.access_token,
    refresh_token: response.refresh_token ?? old?.refresh_token,
    scopes: response.scope ? response.scope.split(" ") : (old?.scopes ?? []),
    expires_at: Date.now() + (response.expires_in ?? 3600) * 1000,
  };
}

async function requestTokens(form: Record<string, string>): Promise<any> {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { Accept: "application/json" },
    body: new URLSearchParams(form),
    signal: AbortSignal.timeout(30_000),
  });
  const body: any = await response.json().catch(() => ({}));
  if (!response.ok) {
    // 只保留错误代码，不带任何凭证内容。
    const code = typeof body.error === "string" ? body.error : body.error?.code;
    throw new ProviderError("chatgpt_signin_failed", code ?? `HTTP ${response.status}`);
  }
  return body;
}

async function verifyIdToken(token: string, clientId: string, nonce: string): Promise<{ sub: string; email?: string }> {
  const fail = (why: string) => new ProviderError("chatgpt_signin_failed", `身份校验失败：${why}`);
  const [head, payload, signature] = (token ?? "").split(".");
  if (!head || !payload || !signature) throw fail("格式");
  const header = JSON.parse(Buffer.from(head, "base64url").toString());
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString());

  const get = async (url: string): Promise<any> =>
    (await fetch(url, { signal: AbortSignal.timeout(30_000) })).json();
  const { jwks_uri } = await get(`${ISSUER}/.well-known/openid-configuration`);
  const { keys } = await get(jwks_uri);
  const jwk = keys.find((key: any) => key.kid === header.kid);
  if (header.alg !== "RS256" || !jwk) throw fail("签名密钥");
  const signed = verify(
    "RSA-SHA256",
    Buffer.from(`${head}.${payload}`),
    createPublicKey({ key: jwk, format: "jwk" }),
    Buffer.from(signature, "base64url"),
  );
  if (!signed) throw fail("签名");
  if (claims.iss !== ISSUER) throw fail("签发方");
  if (![claims.aud].flat().includes(clientId)) throw fail("接收方");
  if (!(claims.exp * 1000 > Date.now() - 60_000)) throw fail("已过期");
  if (claims.nonce !== nonce) throw fail("nonce");
  if (!claims.sub) throw fail("账号");
  return claims;
}

/** 退出登录：通知 OpenAI 作废凭证，并清掉本地保存的账号，下次可以换账号登录。 */
export async function signOut(): Promise<void> {
  const { host_id, account, tokens } = load();
  save({ host_id });
  if (!account || !tokens) return;
  await fetch(`${ISSUER}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(10_000) })
    .then((response) => response.json())
    .then(({ revocation_endpoint }: any) => fetch(revocation_endpoint, {
      method: "POST",
      body: new URLSearchParams({
        token: tokens.refresh_token,
        token_type_hint: "refresh_token",
        client_id: account.client_id,
      }),
      signal: AbortSignal.timeout(10_000),
    }))
    .catch(() => {}); // 本地已经退出；远端没作废成功时，用户仍可在 ChatGPT 设置里断开
}
