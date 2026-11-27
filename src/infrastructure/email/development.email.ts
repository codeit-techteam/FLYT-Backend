import { randomUUID } from 'crypto';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import type { EmailMessage, EmailProvider, EmailSendResult } from './types';

/**
 * Development email provider — logs the recipient and (outside production) the invite link so a
 * developer can copy it. It never delivers real email, so in production it reports `sent: false`.
 */
export class DevelopmentEmailProvider implements EmailProvider {
  readonly name = 'development';

  async send(message: EmailMessage): Promise<EmailSendResult> {
    if (env().NODE_ENV === 'production') {
      return {
        sent: false,
        provider: this.name,
        error: 'Email delivery is not configured (EMAIL_PROVIDER=development cannot send in production)',
      };
    }
    const messageId = `dev-email-${randomUUID()}`;
    logger.info(
      {
        provider: this.name,
        messageId,
        to: message.to,
        subject: message.subject,
        ...(message.devPreviewUrl ? { inviteUrl: message.devPreviewUrl } : {}),
      },
      'Development email dispatched (not delivered)',
    );
    return { sent: true, provider: this.name, messageId };
  }
}
