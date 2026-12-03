import { SetMetadata } from '@nestjs/common';

export const ALLOW_API_KEY = 'allowApiKey';

/**
 * Permits the publishable widget API key to satisfy TenantGuard on this route.
 *
 * The key ships inside storefront JavaScript, so anyone who views a merchant's
 * page source has it. It must therefore only ever reach read-only search
 * routes — never catalog writes, tenant configuration, or Shopify sync, all of
 * which are guarded by the same TenantGuard and would otherwise be open to any
 * visitor who read the page source.
 */
export const AllowApiKey = () => SetMetadata(ALLOW_API_KEY, true);
