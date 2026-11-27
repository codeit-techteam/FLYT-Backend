export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Used only by the development provider for local preview logging; never persisted or returned by APIs. */
  devPreviewUrl?: string;
}

export interface EmailSendResult {
  sent: boolean;
  provider: string;
  messageId?: string;
  /** Safe, human-readable failure reason (never contains credentials). */
  error?: string;
}

export interface EmailProvider {
  readonly name: string;
  send(message: EmailMessage): Promise<EmailSendResult>;
}
