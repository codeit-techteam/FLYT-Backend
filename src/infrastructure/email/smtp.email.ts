import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import type { EmailMessage, EmailProvider, EmailSendResult } from './types';

/** SMTP provider (nodemailer). Requires SMTP_URL, e.g. smtps://user:pass@smtp.example.com:465 */
export class SmtpEmailProvider implements EmailProvider {
  readonly name = 'smtp';
  private transporter: Transporter | null = null;

  private getTransporter(): Transporter {
    if (!this.transporter) {
      this.transporter = nodemailer.createTransport(env().SMTP_URL);
    }
    return this.transporter;
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    if (!env().SMTP_URL) {
      return { sent: false, provider: this.name, error: 'SMTP_URL is not configured' };
    }
    try {
      const info = await this.getTransporter().sendMail({
        from: env().EMAIL_FROM,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
      });
      return { sent: true, provider: this.name, messageId: info.messageId };
    } catch (err) {
      // Log without the SMTP URL (contains credentials) or message body (contains invite token).
      logger.error(
        { provider: this.name, to: message.to, code: (err as { code?: string }).code },
        'SMTP email send failed',
      );
      return { sent: false, provider: this.name, error: 'SMTP delivery failed' };
    }
  }
}
