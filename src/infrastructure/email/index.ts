import { env } from '../../config/env';
import { DevelopmentEmailProvider } from './development.email';
import { SmtpEmailProvider } from './smtp.email';
import type { EmailProvider } from './types';

let provider: EmailProvider | null = null;

export function getEmailProvider(): EmailProvider {
  if (!provider) {
    provider = env().EMAIL_PROVIDER === 'smtp' ? new SmtpEmailProvider() : new DevelopmentEmailProvider();
  }
  return provider;
}

/** Test hook. */
export function setEmailProviderForTests(p: EmailProvider | null): void {
  provider = p;
}

export type { EmailMessage, EmailProvider, EmailSendResult } from './types';
