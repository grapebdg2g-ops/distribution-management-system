import { config } from "zod/v4/core";

/**
 * Runs in the browser before anything else of the application. Zod would first try whether it may build code from
 * text (eval) and, refused by the Content-Security-Policy, use its ordinary checks. It is told not to try.
 */
config({ jitless: true });
