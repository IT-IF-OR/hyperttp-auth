import type { SendRequest } from "@hyperttp/types";
import type { AuthCredentials, AuthPluginOptions, ValueProvider } from "./types.js";
/**
 * @ru Ключ состояния для несекретной идентичности учётных данных, используемой плагинами кэша и незавершённых запросов.
 * @en State key for the non-secret credential identity used by cache and in-flight plugins.
 */
export declare const AUTH_IDENTITY_STATE_KEY = "@hyperttp/auth.identity";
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
export declare function resolveAuthOptions(options: AuthPluginOptions): ResolvedAuthOptions;
/**
 * @ru Проверяет, что конфигурация аутентификации совместима со встроенными ограничениями.
 * @en Verifies that authentication configuration is compatible with built-in constraints.
 * @throws {TypeError} When no adapter is configured, built-in credentials target a non-REST protocol, or their origin allow-list is empty.
 */
export declare function assertAuthConfiguration(options: AuthPluginOptions): void;
/**
 * @ru Асинхронно применяет встроенные учётные данные к REST-запросу.
 * @en Asynchronously applies built-in credentials to a REST request.
 * @returns A promise for the original or credential-bearing request, including when providers are synchronous.
 */
export declare function applyCredentials(request: SendRequest, credentials: AuthCredentials): Promise<SendRequest>;
/**
 * @ru Применяет встроенные учётные данные, сохраняя синхронный результат до первого thenable-поставщика.
 * @en Applies built-in credentials while preserving a synchronous result until the first thenable provider.
 * @internal Used by the plugin to avoid creating promises for synchronous providers.
 */
export declare function applyCredentialsMaybe(request: SendRequest, credentials: AuthCredentials): SendRequest | Promise<SendRequest>;
/**
 * @ru Нормализует список доверенных HTTP(S)-источников для последующего сопоставления.
 * @en Normalizes a list of trusted HTTP(S) origins for later matching.
 * @throws {TypeError} When an origin is not a bare HTTP(S) origin.
 */
export declare function normalizeOrigins(origins: readonly string[] | undefined): ReadonlySet<string> | undefined;
/**
 * @ru Проверяет, разрешён ли URL REST-запроса нормализованным списком источников.
 * @en Checks whether a REST request URL is permitted by a normalized origin allow-list.
 */
export declare function isAllowedOrigin(request: SendRequest, allowedOrigins: ReadonlySet<string> | undefined): boolean;
//# sourceMappingURL=auth.d.ts.map