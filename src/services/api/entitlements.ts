import type { AxiosInstance } from 'axios';
import { debugLog } from '../../cli/debug';

const STRING_CLASSIFIER_ENTITLEMENT_ENDPOINT =
  'api/v1/cli/entitlements/string-classifier';

export type EntitlementCheck = {
  entitled: boolean;
  /**
   * One of:
   *   - 'ok'              entitled
   *   - 'not-pro'         server says not entitled (free plan, etc.)
   *   - 'auth'            401 — caller has no valid session
   *   - 'unsupported'     404 — server doesn't expose the endpoint yet
   *   - 'network'         no response / DNS / timeout
   *   - 'unknown'         any other failure
   *
   * The CLI fails closed: anything other than 'ok' means "don't offer the
   * feature." 'unsupported' specifically lets the CLI degrade gracefully
   * during the rollout window where the endpoint may not yet exist.
   */
  reason: 'ok' | 'not-pro' | 'auth' | 'unsupported' | 'network' | 'unknown';
};

/**
 * Probe the server for whether the current user is entitled to call the
 * string-classifier endpoint (Pro plan or higher). Fails closed.
 *
 * Server contract:
 *   GET /api/v1/cli/entitlements/string-classifier
 *   Auth: same as other CLI endpoints (Bearer or X-API-Key).
 *   200 → { entitled: true }   user is Pro/active/trialing
 *   200 → { entitled: false }  user is on a plan that doesn't include this feature
 *   401 → caller's token is invalid
 *   403 → caller doesn't have the right scope (rare — endpoint should be
 *         readable to any authenticated user)
 *   404 → endpoint not yet deployed; CLI degrades to no-offer
 */
export async function checkStringClassifierEntitlement(
  client: AxiosInstance,
): Promise<EntitlementCheck> {
  debugLog('entitlement', 'GET request', { endpoint: STRING_CLASSIFIER_ENTITLEMENT_ENDPOINT });
  try {
    const response = await client.get<{ entitled?: boolean }>(
      STRING_CLASSIFIER_ENTITLEMENT_ENDPOINT,
    );
    const entitled = Boolean(response.data?.entitled);
    debugLog('entitlement', 'response 200', {
      status: response.status,
      entitled,
      raw: response.data,
    });
    return { entitled, reason: entitled ? 'ok' : 'not-pro' };
  } catch (err) {
    const status = (err as { response?: { status?: number } } | null)?.response?.status;
    const message = err instanceof Error ? err.message : String(err);
    debugLog('entitlement', 'request failed', { status, message });
    if (status === 401) return { entitled: false, reason: 'auth' };
    if (status === 403) return { entitled: false, reason: 'not-pro' };
    if (status === 404) return { entitled: false, reason: 'unsupported' };
    if (!status) return { entitled: false, reason: 'network' };
    return { entitled: false, reason: 'unknown' };
  }
}
