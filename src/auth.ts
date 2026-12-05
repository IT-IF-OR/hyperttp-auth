import { FormParams } from "hformen";
import type { SendRequest } from "@hyperttp/types";
import type { AuthCredentials, AuthPluginOptions, ValueProvider } from "./types.js";

/**
 * @ru Ключ состояния для несекретной идентичности учётных данных, используемой плагинами кэша и незавершённых запросов.
 * @en State key for the non-secret credential identity used by cache and in-flight plugins.
 */
export const AUTH_IDENTITY_STATE_KEY = "@hyperttp/auth.identity";

/**
 * @ru Результат выбора встроенных учётных данных и несекретного поставщика идентичности.
 * @en Result of selecting built-in credentials and a non-secret identity provider.
 */
export interface ResolvedAuthOptions {
  /**
   * @ru Выбранные встроенные учётные данные.
   * @en Selected built-in credentials.
   */
  readonly credentials?: AuthCredentials;
  /**
   * @ru Поставщик несекретной идентичности для кэша или незавершённых запросов.
   * @en Provider of the non-secret identity for cache or in-flight requests.
   */
  readonly identityProvider?: ValueProvider;
}

/**
 * @ru Выбирает учётные данные и поставщик идентичности с учётом псевдонимов параметров.
 * @en Selects credentials and an identity provider while honoring option aliases.
 */
export function resolveAuthOptions(options: AuthPluginOptions): ResolvedAuthOptions {
  const credentials = options.rest ?? options.credentials ?? options.bearer;
  return {
    credentials,
    identityProvider: options.getCacheKey ?? credentials?.getCacheKey,
  };
}

/**
 * @ru Проверяет, что конфигурация аутентификации совместима со встроенными ограничениями.
 * @en Verifies that authentication configuration is compatible with built-in constraints.
 * @throws {TypeError} When no adapter is configured, built-in credentials target a non-REST protocol, or their origin allow-list is empty.
 */
export function assertAuthConfiguration(options: AuthPluginOptions): void {
  const { credentials } = resolveAuthOptions(options);
  if (!credentials && !options.apply) {
    throw new TypeError("withAuth requires credentials, rest, bearer, or apply");
  }
  if (credentials && options.protocol && options.protocol !== "rest") {
    throw new TypeError("Built-in credentials support REST only; use apply for other protocols");
  }
  if (credentials && !options.allowedOrigins?.length) {
    throw new TypeError("Built-in credentials require a non-empty allowedOrigins list");
  }
}

/**
 * @ru Асинхронно применяет встроенные учётные данные к REST-запросу.
 * @en Asynchronously applies built-in credentials to a REST request.
 * @returns A promise for the original or credential-bearing request, including when providers are synchronous.
 */
export function applyCredentials(
  request: SendRequest,
  credentials: AuthCredentials,
): Promise<SendRequest> {
  try {
    return Promise.resolve(applyCredentialsMaybe(request, credentials));
  } catch (error) {
    return Promise.reject(error);
  }
}

/**
 * @ru Применяет встроенные учётные данные, сохраняя синхронный результат до первого thenable-поставщика.
 * @en Applies built-in credentials while preserving a synchronous result until the first thenable provider.
 * @internal Used by the plugin to avoid creating promises for synchronous providers.
 */
export function applyCredentialsMaybe(
  request: SendRequest,
  credentials: AuthCredentials,
): SendRequest | Promise<SendRequest> {
  switch (credentials.type) {
    case "basic": {
      const username = resolveValue(credentials.username);
      if (isThenable(username)) {
        return Promise.resolve(username).then((value) =>
          applyBasicCredentials(request, credentials, value),
        );
      }
      return applyBasicCredentials(request, credentials, username);
    }
    case "api-key": {
      const value = credentials.getValue();
      if (isThenable(value)) {
        return Promise.resolve(value).then((resolved) =>
          applyApiKeyCredentials(request, credentials, resolved),
        );
      }
      return applyApiKeyCredentials(request, credentials, value);
    }
    case "bearer":
    default: {
      const token = credentials.getToken();
      if (isThenable(token)) {
        return Promise.resolve(token).then((resolved) =>
          resolved ? withHeader(request, "authorization", `Bearer ${resolved}`) : request,
        );
      }
      return token ? withHeader(request, "authorization", `Bearer ${token}`) : request;
    }
  }
}

/**
 * @ru Завершает применение учётных данных Basic после разрешения имени пользователя.
 * @en Completes Basic-credential application after resolving the username.
 */
function applyBasicCredentials(
  request: SendRequest,
  credentials: Extract<AuthCredentials, { type: "basic" }>,
  username: string | null | undefined,
): SendRequest | Promise<SendRequest> {
  const password = credentials.getPassword();
  if (isThenable(password)) {
    return Promise.resolve(password).then((resolved) =>
      username && resolved != null
        ? withHeader(request, "authorization", `Basic ${encodeBase64(`${username}:${resolved}`)}`)
        : request,
    );
  }
  return username && password != null
    ? withHeader(request, "authorization", `Basic ${encodeBase64(`${username}:${password}`)}`)
    : request;
}

/**
 * @ru Применяет API-ключ как заголовок или параметр строки запроса.
 * @en Applies an API key as a header or query-string parameter.
 */
function applyApiKeyCredentials(
  request: SendRequest,
  credentials: Extract<AuthCredentials, { type: "api-key" }>,
  value: string | null | undefined,
): SendRequest {
  if (!value) return request;
  if ("location" in credentials && credentials.location === "query") {
    return withQueryParameter(request, credentials.name, value);
  }
  return withHeader(request, credentials.name, value);
}

/**
 * @ru Получает строковое значение из литерала или поставщика без принудительного ожидания.
 * @en Obtains a string value from a literal or provider without forcing an await.
 */
function resolveValue(
  value: string | ValueProvider,
): string | null | undefined | PromiseLike<string | null | undefined> {
  return typeof value === "function" ? value() : value;
}

/**
 * @ru Определяет, поддерживает ли значение структурный контракт thenable.
 * @en Determines whether a value satisfies the structural thenable contract.
 */
function isThenable<T>(value: unknown): value is PromiseLike<T> {
  return (
    ((typeof value === "object" && value !== null) || typeof value === "function") &&
    typeof (value as PromiseLike<T>).then === "function"
  );
}

/**
 * @ru Возвращает копию REST-запроса с заменённым без учёта регистра заголовком.
 * @en Returns a REST-request copy with a case-insensitively replaced header.
 */
function withHeader(request: SendRequest, name: string, value: string): SendRequest {
  if (!isRecord(request.input)) return request;

  const headers = cloneHeaders(request.input.headers, name.toLowerCase());
  headers[name] = value;

  return {
    ...request,
    input: { ...request.input, headers },
  };
}

/**
 * @ru Возвращает копию REST-запроса с заменённым параметром запроса и сохранённым фрагментом URL.
 * @en Returns a REST-request copy with a replaced query parameter and preserved URL fragment.
 */
function withQueryParameter(request: SendRequest, name: string, value: string): SendRequest {
  if (!isRecord(request.input) || typeof request.input.url !== "string") return request;

  const url = request.input.url;
  const hashIndex = url.indexOf("#");
  const fragment = hashIndex < 0 ? "" : url.slice(hashIndex);
  const target = hashIndex < 0 ? url : url.slice(0, hashIndex);
  const queryIndex = target.indexOf("?");
  const path = queryIndex < 0 ? target : target.slice(0, queryIndex);
  const query = new FormParams(queryIndex < 0 ? "" : target.slice(queryIndex + 1));
  query.set(name, value);

  return {
    ...request,
    input: {
      ...request.input,
      url: `${path}?${query}${fragment}`,
    },
  };
}

/**
 * @ru Нормализует поддерживаемые контейнеры заголовков, исключая указанное имя заголовка.
 * @en Normalizes supported header containers while omitting the specified header name.
 */
function cloneHeaders(value: unknown, excludedName: string): Record<string, string> {
  const headers: Record<string, string> = {};

  if (typeof Headers !== "undefined" && value instanceof Headers) {
    value.forEach((headerValue, name) => {
      if (name.toLowerCase() !== excludedName) headers[name] = headerValue;
    });
    return headers;
  }

  if (Array.isArray(value)) {
    for (const header of value) {
      if (Array.isArray(header) && typeof header[0] === "string" && typeof header[1] === "string") {
        if (header[0].toLowerCase() !== excludedName) headers[header[0]] = header[1];
      }
    }
    return headers;
  }

  if (!isRecord(value)) return headers;

  for (const name in value) {
    if (!Object.hasOwn(value, name)) continue;
    const headerValue = value[name];
    if (headerValue != null) {
      const text = String(headerValue);
      if (name.toLowerCase() !== excludedName) headers[name] = text;
    }
  }
  return headers;
}

/**
 * @ru Нормализует список доверенных HTTP(S)-источников для последующего сопоставления.
 * @en Normalizes a list of trusted HTTP(S) origins for later matching.
 * @throws {TypeError} When an origin is not a bare HTTP(S) origin.
 */
export function normalizeOrigins(
  origins: readonly string[] | undefined,
): ReadonlySet<string> | undefined {
  if (!origins) return undefined;

  const normalized = new Set<string>();
  for (const origin of origins) {
    try {
      const parsed = new URL(origin);
      if (
        !["http:", "https:"].includes(parsed.protocol) ||
        parsed.username ||
        parsed.password ||
        parsed.pathname !== "/" ||
        parsed.search ||
        parsed.hash
      ) {
        throw new TypeError("Expected an HTTP(S) origin");
      }
      normalized.add(parsed.origin);
    } catch {
      throw new TypeError(`Invalid allowed origin: ${origin}`);
    }
  }
  return normalized;
}

/**
 * @ru Проверяет, разрешён ли URL REST-запроса нормализованным списком источников.
 * @en Checks whether a REST request URL is permitted by a normalized origin allow-list.
 */
export function isAllowedOrigin(
  request: SendRequest,
  allowedOrigins: ReadonlySet<string> | undefined,
): boolean {
  if (!allowedOrigins) return true;
  if (!isRecord(request.input) || typeof request.input.url !== "string") return false;

  const url = request.input.url;
  const authorityStart = url.startsWith("https://") ? 8 : url.startsWith("http://") ? 7 : -1;
  if (authorityStart !== -1) {
    let end = authorityStart;
    while (end < url.length) {
      const code = url.charCodeAt(end);
      if (code === 47 || code === 63 || code === 35) break;
      // Backslashes and stripped ASCII whitespace affect WHATWG authority parsing.
      if (code === 92 || code <= 32) {
        end = -1;
        break;
      }
      end++;
    }
    // Only accept an exact canonical HTTP(S) origin. All other forms still go
    // through URL, preserving normalization, opaque origins and invalid inputs.
    if (end !== -1 && allowedOrigins.has(url.slice(0, end))) return true;
  }

  try {
    return allowedOrigins.has(new URL(url).origin);
  } catch {
    return false;
  }
}

/**
 * @ru Проверяет, является ли значение не-массивным объектом записей.
 * @en Checks whether a value is a non-array record object.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @ru Кодирует строку UTF-8 в Base64 через доступный Node или Web API.
 * @en Encodes a UTF-8 string as Base64 through an available Node or Web API.
 * @throws {Error} When the runtime exposes neither supported encoder.
 */
function encodeBase64(value: string): string {
  const nodeBuffer = (
    globalThis as {
      Buffer?: { from(value: string, encoding: string): { toString(encoding: string): string } };
    }
  ).Buffer;
  if (nodeBuffer) return nodeBuffer.from(value, "utf8").toString("base64");

  if (typeof btoa === "function") {
    const binary = Array.from(new TextEncoder().encode(value), (byte) =>
      String.fromCharCode(byte),
    ).join("");
    return btoa(binary);
  }
  throw new Error("Basic authentication requires a base64 encoder in this runtime");
}
