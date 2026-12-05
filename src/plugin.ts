import type { HyperPlugin, RequestContext, SendRequest } from "@hyperttp/types";
import {
  AUTH_IDENTITY_STATE_KEY,
  applyCredentialsMaybe,
  assertAuthConfiguration,
  isAllowedOrigin,
  normalizeOrigins,
  resolveAuthOptions,
} from "./auth.js";
import type { AuthPluginOptions } from "./types.js";

declare module "@hyperttp/types" {
  interface HyperClientOptions {
    /**
     * @ru Настройки аутентификации, используемые `withAuth()` без явных параметров.
     * @en Authentication settings used by `withAuth()` when explicit options are absent.
     */
    auth?: AuthPluginOptions;
  }
}

/**
 * @ru Подготовленная конфигурация аутентификации для одного зарегистрированного ядра.
 * @en Prepared authentication configuration for one registered core.
 */
interface AuthConfiguration {
  /**
   * @ru Исходные параметры подключаемого модуля.
   * @en Original plugin options.
   */
  readonly options: AuthPluginOptions;
  /**
   * @ru Выбранные встроенные учётные данные и поставщик идентичности.
   * @en Selected built-in credentials and identity provider.
   */
  readonly resolved: ReturnType<typeof resolveAuthOptions>;
  /**
   * @ru Нормализованный список доверенных источников.
   * @en Normalized trusted-origin allow-list.
   */
  readonly allowedOrigins: ReturnType<typeof normalizeOrigins>;
  /**
   * @ru Протокол, на котором разрешена аутентификация.
   * @en Protocol on which authentication is permitted.
   */
  readonly protocol: AuthPluginOptions["protocol"];
}

/**
 * @ru Состояние, передаваемое между этапами применения аутентификации.
 * @en State passed between authentication-application stages.
 */
interface AuthApplyState {
  /**
   * @ru Контекст запроса, если он предоставлен ядром.
   * @en Request context when supplied by the core.
   */
  readonly requestContext?: RequestContext;
  /**
   * @ru Подготовленная конфигурация аутентификации.
   * @en Prepared authentication configuration.
   */
  readonly configuration: AuthConfiguration;
}

/**
 * @ru Создаёт блокирующий START-плагин для исходящей аутентификации.
 * @en Creates a blocking START-phase plugin for outgoing authentication.
 */
export function withAuth(options?: AuthPluginOptions): HyperPlugin {
  /**
   * @ru Проверяет и нормализует конфигурацию для последующего применения.
   * @en Validates and normalizes configuration for later application.
   */
  function configure(config: AuthPluginOptions): AuthConfiguration {
    assertAuthConfiguration(config);
    const resolved = resolveAuthOptions(config);
    return {
      options: config,
      resolved,
      allowedOrigins: normalizeOrigins(config.allowedOrigins),
      protocol: resolved.credentials ? "rest" : config.protocol,
    };
  }

  let configuration = options ? configure(options) : undefined;

  return {
    name: "hyperttp-auth",
    phase: "START",
    mode: "blocking",
    setup(context) {
      // Resolve per core registration, so a reused plugin cannot retain another
      // core's fallback config when this core has no auth configuration.
      const config = options ?? context.config.auth;
      configuration = config ? configure(config) : undefined;
    },
    onRequest: (request, _pluginContext, requestContext) => {
      try {
        return authenticateRequest(request, requestContext, configuration);
      } catch (error) {
        return Promise.reject(error);
      }
    },
  };
}

/**
 * @ru Очищает прежнее состояние и запускает проверку допустимости аутентификации запроса.
 * @en Clears prior state and starts authentication eligibility evaluation for a request.
 */
function authenticateRequest(
  request: SendRequest,
  requestContext: RequestContext | undefined,
  configuration: AuthConfiguration | undefined,
): SendRequest | void | Promise<SendRequest | void> {
  if (!configuration) return;
  const { options, protocol, allowedOrigins } = configuration;

  if (requestContext) {
    delete requestContext.state[AUTH_IDENTITY_STATE_KEY];
    delete requestContext.state["@hyperttp/auth.applied"];
  }
  if (protocol && request.protocol !== protocol) return;
  if (!isAllowedOrigin(request, allowedOrigins)) return;

  const state = { requestContext, configuration };
  if (!options.shouldAuthenticate) return authenticateAllowedRequest(request, state);

  const shouldAuthenticate = options.shouldAuthenticate(request, requestContext);
  if (isThenable<boolean>(shouldAuthenticate)) {
    return Promise.resolve(shouldAuthenticate).then((allowed) =>
      allowed ? authenticateAllowedRequest(request, state) : undefined,
    );
  }
  return shouldAuthenticate ? authenticateAllowedRequest(request, state) : undefined;
}

/**
 * @ru Получает идентичность и применяет аутентификацию к уже разрешённому запросу.
 * @en Resolves identity and applies authentication to an already eligible request.
 */
function authenticateAllowedRequest(
  request: SendRequest,
  state: AuthApplyState,
): SendRequest | Promise<SendRequest> {
  const { identityProvider } = state.configuration.resolved;
  if (!identityProvider || !state.requestContext) return applyAuthentication(request, state);

  const identity = identityProvider();
  if (isThenable<string | null | undefined>(identity)) {
    return Promise.resolve(identity).then((resolved) => {
      if (resolved) state.requestContext!.state[AUTH_IDENTITY_STATE_KEY] = resolved;
      return applyAuthentication(request, state);
    });
  }
  if (identity) state.requestContext.state[AUTH_IDENTITY_STATE_KEY] = identity;
  return applyAuthentication(request, state);
}

/**
 * @ru Помечает запрос аутентифицированным и применяет встроенные либо пользовательские учётные данные.
 * @en Marks the request as authenticated and applies built-in or custom credentials.
 */
function applyAuthentication(
  request: SendRequest,
  state: AuthApplyState,
): SendRequest | Promise<SendRequest> {
  const { resolved } = state.configuration;
  // Mark even custom adapters conservatively; no secret is stored in state.
  if (state.requestContext) state.requestContext.state["@hyperttp/auth.applied"] = true;

  if (!resolved.credentials) return applyCustomCredentials(request, state);
  const authenticatedRequest = applyCredentialsMaybe(request, resolved.credentials);
  if (isThenable<SendRequest>(authenticatedRequest)) {
    return Promise.resolve(authenticatedRequest).then((current) =>
      applyCustomCredentials(current, state),
    );
  }
  return applyCustomCredentials(authenticatedRequest, state);
}

/**
 * @ru Вызывает пользовательский адаптер и сохраняет исходный запрос, если адаптер ничего не вернул.
 * @en Invokes the custom adapter and preserves the original request when it returns nothing.
 */
function applyCustomCredentials(
  request: SendRequest,
  state: AuthApplyState,
): SendRequest | Promise<SendRequest> {
  const apply = state.configuration.options.apply;
  if (!apply) return request;
  const result = apply(request, { requestContext: state.requestContext });
  if (isThenable<SendRequest | void>(result)) {
    return Promise.resolve(result).then((resolved) => resolved ?? request);
  }
  return result ?? request;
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
