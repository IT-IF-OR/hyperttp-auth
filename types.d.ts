import type { HyperProtocolName, RequestContext, SendRequest } from "@hyperttp/types";
/**
 * @ru Значение, которое может быть доступно сразу или после асинхронного вычисления.
 * @en A value that is available immediately or after asynchronous evaluation.
 */
export type MaybePromise<T> = T | PromiseLike<T>;
/**
 * @ru Функция, предоставляющая необязательное строковое значение учётных данных или их идентичности.
 * @en A function that provides an optional string credential value or credential identity.
 */
export type ValueProvider = () => MaybePromise<string | null | undefined>;
/**
 * @ru Настройки подключаемого модуля исходящей аутентификации.
 * @en Configuration for the outgoing-authentication plugin.
 */
export interface AuthPluginOptions {
    /**
     * @ru Ограничивает пользовательский адаптер одним протоколом; встроенные учётные данные поддерживают только REST.
     * @en Restricts a custom adapter to one protocol; built-in credentials support REST only.
     */
    protocol?: HyperProtocolName;
    /**
     * @ru Доверенные HTTP(S)-источники; обязательны и не должны быть пустыми для встроенных учётных данных.
     * @en Trusted HTTP(S) origins; required and non-empty for built-in credentials.
     */
    allowedOrigins?: readonly string[];
    /**
     * @ru Стабильный несекретный идентификатор для разделения ключей кэша или незавершённых запросов.
     * @en Stable non-secret identity for partitioning cache or in-flight keys.
     */
    getCacheKey?: ValueProvider;
    /**
     * @ru Дополнительное условие, позволяющее пропустить аутентификацию отдельного запроса.
     * @en Additional predicate that can skip authentication for an individual request.
     */
    shouldAuthenticate?: (request: SendRequest, context?: RequestContext) => MaybePromise<boolean>;
    /**
     * @ru Применяет учётные данные для протокола, не обслуживаемого встроенными вариантами.
     * @en Applies credentials for a protocol not handled by the built-in variants.
     */
    apply?: AuthApply;
    /**
     * @ru Конфигурация встроенных учётных данных REST.
     * @en Built-in REST credential configuration.
     */
    credentials?: AuthCredentials;
    /**
     * @ru Псевдоним встроенных учётных данных для REST-входов с `url` и `headers`.
     * @en Alias for built-in credentials on REST inputs with `url` and `headers`.
     */
    rest?: RestCredentials;
    /**
     * @ru Сокращённая конфигурация учётных данных Bearer.
     * @en Shorthand Bearer credential configuration.
     */
    bearer?: BearerCredentials;
}
/**
 * @ru Контекст, передаваемый пользовательскому адаптеру аутентификации.
 * @en Context supplied to a custom authentication adapter.
 */
export interface AuthApplyContext {
    /**
     * @ru Контекст текущего запроса, если его предоставило ядро.
     * @en Context for the current request when supplied by the core.
     */
    readonly requestContext?: RequestContext;
}
/**
 * @ru Пользовательский адаптер, который может заменить запрос или оставить его без изменений.
 * @en Custom adapter that can replace the request or leave it unchanged.
 */
export type AuthApply = (request: SendRequest, context: AuthApplyContext) => MaybePromise<SendRequest | void>;
/**
 * @ru Учётные данные Bearer, получающие токен для каждого подходящего запроса.
 * @en Bearer credentials that obtain a token for each eligible request.
 */
export interface BearerCredentials {
    /**
     * @ru Необязательный дискриминатор для явного выбора Bearer.
     * @en Optional discriminator for explicitly selecting Bearer credentials.
     */
    readonly type?: "bearer";
    /**
     * @ru Возвращает токен Bearer или отсутствие токена.
     * @en Returns a Bearer token or no token.
     */
    readonly getToken: ValueProvider;
    /**
     * @ru Возвращает несекретную идентичность, используемую вместо общего `getCacheKey`.
     * @en Returns a non-secret identity used instead of the shared `getCacheKey`.
     */
    readonly getCacheKey?: ValueProvider;
}
/**
 * @ru Учётные данные HTTP Basic с отдельными поставщиками имени пользователя и пароля.
 * @en HTTP Basic credentials with separate username and password providers.
 */
export interface BasicCredentials {
    /**
     * @ru Дискриминатор учётных данных Basic.
     * @en Discriminator for Basic credentials.
     */
    readonly type: "basic";
    /**
     * @ru Имя пользователя или поставщик имени пользователя.
     * @en Username or username provider.
     */
    readonly username: string | ValueProvider;
    /**
     * @ru Возвращает пароль для каждого подходящего запроса.
     * @en Returns the password for each eligible request.
     */
    readonly getPassword: ValueProvider;
    /**
     * @ru Возвращает несекретную идентичность для ключей кэша или незавершённых запросов.
     * @en Returns a non-secret identity for cache or in-flight keys.
     */
    readonly getCacheKey?: ValueProvider;
}
/**
 * @ru Учётные данные API-ключа, передаваемого в заголовке или, для REST, в строке запроса.
 * @en API-key credentials sent in a header or, for REST, in the query string.
 */
export interface ApiKeyCredentials {
    /**
     * @ru Дискриминатор учётных данных API-ключа.
     * @en Discriminator for API-key credentials.
     */
    readonly type: "api-key";
    /**
     * @ru Имя заголовка или параметра запроса для ключа.
     * @en Header or query-parameter name for the key.
     */
    readonly name: string;
    /**
     * @ru Возвращает значение API-ключа для каждого подходящего запроса.
     * @en Returns the API-key value for each eligible request.
     */
    readonly getValue: ValueProvider;
    /**
     * @ru Возвращает несекретную идентичность для ключей кэша или незавершённых запросов.
     * @en Returns a non-secret identity for cache or in-flight keys.
     */
    readonly getCacheKey?: ValueProvider;
}
/**
 * @ru Объединение встроенных типов учётных данных.
 * @en Union of built-in credential types.
 */
export type AuthCredentials = BearerCredentials | BasicCredentials | ApiKeyCredentials;
/**
 * @ru Встроенные учётные данные, допустимые для REST-входов.
 * @en Built-in credentials permitted for REST inputs.
 */
export type RestCredentials = BearerCredentials | BasicCredentials | (ApiKeyCredentials & {
    readonly location: "header" | "query";
});
//# sourceMappingURL=types.d.ts.map