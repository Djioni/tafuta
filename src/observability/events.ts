import { Logger } from '@nestjs/common';

/**
 * Structured lifecycle events, one JSON object per line.
 *
 * The prose logs elsewhere are for a human reading a tail. These are for
 * answering questions across every merchant at once: how many installs
 * yesterday, which shops search and never subscribe, whether any shop's
 * results collapsed the way the UCP mapper silently collapsed them from 6 to 2
 * for a week. That bug produced no error and no warning, and nothing in the
 * logs could be counted, which is why it survived a submission and a review.
 *
 * Emitted through Nest's Logger so it keeps the timestamp and context prefix,
 * but the payload is strict JSON after the `EVENT ` marker so a log query can
 * parse it:
 *
 *   ContainerAppConsoleLogs_CL
 *   | where Log_s contains "EVENT "
 *   | extend e = parse_json(substring(Log_s, indexof(Log_s, "EVENT ") + 6))
 *   | where e.event == "search"
 *   | summarize avg(toreal(e.returned)) by tostring(e.shop)
 */

export type EventName =
  | 'install'
  | 'uninstall'
  | 'search'
  | 'theme_block_activated'
  | 'first_search'
  | 'trial_exhausted'
  | 'paid_active'
  | 'subscribe_started'
  | 'subscribe_settled'
  | 'demo_requested'
  | 'demo_request_rejected';

/** Values worth keeping in a log line — anything else is a mistake, not data. */
type Scalar = string | number | boolean | null | undefined;

export interface EventFields {
  shop?: string;
  tenantId?: string;
  [key: string]: Scalar;
}

// A shopper can type anything into a search box, including something long
// enough to make a log line unreadable or expensive.
const MAX_QUERY_CHARS = 120;

export function truncate(value: string, max = MAX_QUERY_CHARS): string {
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}

/**
 * Never throws. A logging failure must not fail an install, a search or a
 * charge — the whole point is to observe those, not to add a way to break them.
 */
export function logEvent(logger: Logger, event: EventName, fields: EventFields): void {
  try {
    const payload: Record<string, Scalar> = { event };
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined) payload[key] = value;
    }
    logger.log(`EVENT ${JSON.stringify(payload)}`);
  } catch {
    // Deliberately silent: a broken log line is not worth a broken request.
  }
}
