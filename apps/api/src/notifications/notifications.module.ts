import { SESv2Client } from '@aws-sdk/client-sesv2';
import { Logger, Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';

import { DEFAULT_SHOP_NAME } from '../config/config.js';
import type { AppConfig } from '../config/config.js';
import { BackInStockModule } from '../catalog/back-in-stock.module.js';
import { OrdersJobsModule } from '../orders/orders.module.js';
import { awsTimeouts } from '../platform/aws-timeouts.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { TokenSealer } from '../platform/sealed-token.js';
import { SupportJobsModule } from '../support/support.module.js';
import { UsersJobsModule } from '../users/users-jobs.module.js';
import { BackInStockEmailJob } from './back-in-stock-email.job.js';
import { EmailRetentionJob } from './email-retention.job.js';
import { EmailVerificationJob } from './email-verification.job.js';
import { EMAIL_JOBS, LateEmailsJob } from './late-emails.job.js';
import { JobFailedAlertJob } from './job-failed-alert.job.js';
import { PayoutMismatchAlertJob } from './payout-mismatch-alert.job.js';
import { PasswordChangedEmailJob } from './password-changed-email.job.js';
import { PasswordResetEmailJob } from './password-reset-email.job.js';
import { SecondFactorLimitAlertJob } from './second-factor-alert.job.js';
import { StaffPasswordAlertJob } from './staff-password-alert.job.js';
import { SecondFactorEmailJob } from './second-factor-email.job.js';
import { EMAIL_SENDER } from './email-sender.js';
import type { EmailSender } from './email-sender.js';
import { EMAIL_SETTINGS, EmailService } from './email.service.js';
import type { EmailSettings } from './email.service.js';
import { GUEST_TOKEN_OPENER, OrderEmails } from './order-emails.service.js';
import { OrderPlacedEmailJob } from './order-placed-email.job.js';
import {
  ExcessPaymentEmailJob,
  OrderCancelledEmailJob,
  OrderPaidEmailJob,
  OrderRefundedEmailJob,
  OrderRefundPendingEmailJob,
  OrderShippedEmailJob,
  OrderSwitchedToCodEmailJob,
} from './order-update-emails.job.js';
import { ParcelLostAlertJob, TrackingStoppedAlertJob } from './parcel-alerts.job.js';
import { MailpitEmailSender } from './senders/mailpit-email-sender.js';
import {
  ExcessPaymentAlertJob,
  FiscalReceiptFailedAlertJob,
  FiscalReceiptsOverdueAlertJob,
  ManualRefundAlertJob,
  PartlyRefundedAlertJob,
  RefundFailedAlertJob,
  ReturnedToCardAlertJob,
  RefundWaitingAlertJob,
  ShipmentFailedAlertJob,
  ShipmentNeedsCheckAlertJob,
} from './staff-alerts.job.js';
import {
  ADMIN_URL,
  StaffGroup,
  SupportReminderAlertJob,
  SupportReminderEmailJob,
  SupportRequestAlertJob,
} from './support-alerts.job.js';
import { SupportMessageEmailJob } from './support-message-email.job.js';
import { STAFF_MESSENGER } from './staff-messenger.js';
import type { StaffMessenger } from './staff-messenger.js';
import { TelegramMessenger } from './telegram/telegram-messenger.js';
import { StaffAlerts } from './staff-alerts.service.js';
import { SesEmailSender } from './senders/ses-email-sender.js';

/** The configured sender, or undefined when email is off (tests). */
export function emailSender(config: AppConfig): EmailSender | undefined {
  if (config.EMAIL_SENDER === 'mailpit') return new MailpitEmailSender(config.MAILPIT_URL);
  if (config.EMAIL_SENDER === 'ses') {
    // One attempt per job run: BullMQ retries with backoff (ADR 0018), so the SDK does not too.
    // Bounded, so a send always ends well inside the email's claim (`SEND_LEASE_MS`).
    const client = new SESv2Client({
      region: config.SES_REGION,
      maxAttempts: 1,
      requestHandler: awsTimeouts(10_000),
    });
    return new SesEmailSender(client, config.SES_CONFIGURATION_SET);
  }
  return undefined;
}

/** The staff's Telegram group (ADR 0057), or undefined while it is not set up. */
export function staffMessenger(config: AppConfig): StaffMessenger | undefined {
  const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_STAFF_CHAT_ID: chatId } = config;
  if (token === undefined) return undefined;
  if (chatId === undefined) {
    // Not an error: the token is needed first, to find the group (docs/runbooks/telegram-alerts.md).
    new Logger(TelegramMessenger.name).warn(
      'Telegram alerts are off: TELEGRAM_STAFF_CHAT_ID is not set',
    );
    return undefined;
  }
  return new TelegramMessenger({ baseUrl: config.TELEGRAM_API_URL, token }, chatId);
}

export function emailSettings(config: AppConfig): EmailSettings | undefined {
  const { EMAIL_FROM, SUPPORT_EMAIL, STOREFRONT_URL } = config;
  if (EMAIL_FROM === undefined || SUPPORT_EMAIL === undefined || STOREFRONT_URL === undefined) {
    return undefined;
  }
  return {
    from: { address: EMAIL_FROM, name: config.EMAIL_FROM_NAME ?? config.SHOP_NAME_UK ?? null },
    shopName: config.SHOP_NAME_UK ?? DEFAULT_SHOP_NAME,
    replyTo: SUPPORT_EMAIL,
    storefrontUrl: STOREFRONT_URL,
    staffAlertEmail: config.STAFF_ALERT_EMAIL ?? null,
  };
}

/**
 * Every job that sends an email because of an event. The hourly job finds here how to build a
 * late email again (#476 U2), and only what is listed is exported, so none can be forgotten.
 */
const EVENT_EMAIL_JOBS = [
  OrderPlacedEmailJob,
  OrderPaidEmailJob,
  OrderSwitchedToCodEmailJob,
  OrderShippedEmailJob,
  OrderCancelledEmailJob,
  OrderRefundPendingEmailJob,
  OrderRefundedEmailJob,
  ExcessPaymentEmailJob,
  FiscalReceiptsOverdueAlertJob,
  ParcelLostAlertJob,
  TrackingStoppedAlertJob,
  ExcessPaymentAlertJob,
  ManualRefundAlertJob,
  PartlyRefundedAlertJob,
  RefundFailedAlertJob,
  ReturnedToCardAlertJob,
  RefundWaitingAlertJob,
  FiscalReceiptFailedAlertJob,
  ShipmentFailedAlertJob,
  ShipmentNeedsCheckAlertJob,
  EmailVerificationJob,
  JobFailedAlertJob,
  PayoutMismatchAlertJob,
  PasswordChangedEmailJob,
  PasswordResetEmailJob,
  SecondFactorEmailJob,
  SecondFactorLimitAlertJob,
  StaffPasswordAlertJob,
  SupportMessageEmailJob,
  SupportReminderEmailJob,
  BackInStockEmailJob,
];

/** Email for the worker process (ADR 0023), and alerts to the staff's group (ADR 0057). */
@Module({})
export class NotificationsJobsModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: NotificationsJobsModule,
      imports: [BackInStockModule, OrdersJobsModule, SupportJobsModule, UsersJobsModule],
      providers: [
        ...EVENT_EMAIL_JOBS,
        EmailService,
        OrderEmails,
        StaffAlerts,
        LateEmailsJob,
        EmailRetentionJob,
        StaffGroup,
        SupportRequestAlertJob,
        SupportReminderAlertJob,
        { provide: STAFF_MESSENGER, useFactory: () => staffMessenger(config) },
        { provide: ADMIN_URL, useValue: config.ADMIN_URL },
        {
          provide: EMAIL_JOBS,
          inject: [...EVENT_EMAIL_JOBS],
          useFactory: (...jobs: JobHandler[]): JobHandler[] => jobs,
        },
        { provide: EMAIL_SENDER, useValue: emailSender(config) },
        { provide: EMAIL_SETTINGS, useValue: emailSettings(config) },
        {
          provide: GUEST_TOKEN_OPENER,
          useValue: TokenSealer.fromBase64(config.ORDER_TOKEN_KEY, config.ORDER_TOKEN_KEY_PREVIOUS),
        },
      ],
      exports: [
        ...EVENT_EMAIL_JOBS,
        LateEmailsJob,
        EmailRetentionJob,
        SupportRequestAlertJob,
        SupportReminderAlertJob,
      ],
    };
  }
}
