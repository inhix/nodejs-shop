import { Inject, Injectable, Logger } from '@nestjs/common';
import type { OnApplicationBootstrap } from '@nestjs/common';

import { PAYMENT_PROVIDERS } from './payment-provider.js';
import type { PaymentProviders } from './payment-provider.js';

/**
 * Loads what webhook checks need (monobank's public key) when the API starts, so the first
 * webhook needs no call out (#171, decision 2). Never blocks startup: a failure only logs, and
 * the key is fetched on the first webhook instead.
 */
@Injectable()
export class PaymentKeysWarmer implements OnApplicationBootstrap {
  private readonly logger = new Logger(PaymentKeysWarmer.name);

  constructor(@Inject(PAYMENT_PROVIDERS) private readonly providers: PaymentProviders) {}

  onApplicationBootstrap(): void {
    for (const provider of this.providers.values()) {
      void provider.warmUp?.().catch((error: unknown) => {
        this.logger.warn(
          { err: error, provider: provider.name },
          'Webhook key not loaded at startup',
        );
      });
    }
  }
}
