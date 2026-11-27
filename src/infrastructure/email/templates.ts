import type { EmailMessage } from './types';

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildAdminInviteEmail(input: {
  to: string;
  fullName: string;
  roleLabel: string;
  inviteUrl: string;
  expiresAt: Date;
  invitedByName: string;
}): EmailMessage {
  const expires = input.expiresAt.toUTCString();
  const text = [
    `Hi ${input.fullName},`,
    '',
    `${input.invitedByName} invited you to the FLYT Admin panel as ${input.roleLabel}.`,
    '',
    `Accept your invitation and set a password: ${input.inviteUrl}`,
    '',
    `This link expires on ${expires}. If you were not expecting this, you can ignore this email.`,
  ].join('\n');
  const html = `<p>Hi ${escapeHtml(input.fullName)},</p>
<p>${escapeHtml(input.invitedByName)} invited you to the FLYT Admin panel as <strong>${escapeHtml(input.roleLabel)}</strong>.</p>
<p><a href="${escapeHtml(input.inviteUrl)}">Accept invitation and set your password</a></p>
<p>This link expires on ${escapeHtml(expires)}. If you were not expecting this, you can ignore this email.</p>`;
  return {
    to: input.to,
    subject: 'You have been invited to FLYT Admin',
    text,
    html,
    devPreviewUrl: input.inviteUrl,
  };
}
