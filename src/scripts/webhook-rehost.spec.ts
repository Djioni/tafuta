import { planRehost } from './webhook-rehost';

const OLD = 'old-host.example.net';
const NEW = 'new-host.example.net';

describe('planRehost', () => {
  it('rewrites only subscriptions on the old host and keeps the path', () => {
    const changes = planRehost(
      [
        { id: 'gid://1', topic: 'APP_UNINSTALLED', callbackUrl: `https://${OLD}/shopify/webhooks/app/uninstalled` },
        { id: 'gid://2', topic: 'APP_SUBSCRIPTIONS_UPDATE', callbackUrl: `https://${NEW}/shopify/webhooks/app_subscriptions/update` },
        { id: 'gid://3', topic: 'ORDERS_CREATE', callbackUrl: 'https://someone-else.example.com/hook' },
      ],
      OLD,
      NEW,
    );
    expect(changes).toEqual([
      {
        id: 'gid://1',
        topic: 'APP_UNINSTALLED',
        from: `https://${OLD}/shopify/webhooks/app/uninstalled`,
        to: `https://${NEW}/shopify/webhooks/app/uninstalled`,
      },
    ]);
  });

  it('ignores subscriptions whose callback is not a URL (e.g. Pub/Sub or EventBridge)', () => {
    expect(planRehost([{ id: 'x', topic: 'T', callbackUrl: 'pubsub://project:topic' }], OLD, NEW)).toEqual([]);
  });
});
