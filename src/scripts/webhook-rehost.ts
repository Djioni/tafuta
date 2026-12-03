/**
 * Pure planning step for the webhook re-host script: which Shopify webhook
 * subscriptions still point at the old API host and where they must go.
 */
export interface WebhookSubscription {
  id: string;
  topic: string;
  callbackUrl: string;
}

export interface RehostChange {
  id: string;
  topic: string;
  from: string;
  to: string;
}

export function planRehost(
  subscriptions: WebhookSubscription[],
  oldHost: string,
  newHost: string,
): RehostChange[] {
  const changes: RehostChange[] = [];
  for (const sub of subscriptions) {
    let url: URL;
    try {
      url = new URL(sub.callbackUrl);
    } catch {
      continue;
    }
    if (url.host !== oldHost) continue;
    url.host = newHost;
    changes.push({ id: sub.id, topic: sub.topic, from: sub.callbackUrl, to: url.toString() });
  }
  return changes;
}
