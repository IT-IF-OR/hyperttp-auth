import type { HyperPlugin } from "@hyperttp/types";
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
 * @ru Создаёт блокирующий START-плагин для исходящей аутентификации.
 * @en Creates a blocking START-phase plugin for outgoing authentication.
 */
export declare function withAuth(options?: AuthPluginOptions): HyperPlugin;
//# sourceMappingURL=plugin.d.ts.map