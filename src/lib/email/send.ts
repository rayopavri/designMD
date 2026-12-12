/**
 * Send a transactional email through Resend. Never throws: email is a side
 * effect of an action that has already succeeded (a publish, a sign-up), so a
 * send failure is logged and reported as `false`, and a missing Resend
 * configuration is reported as 'not_configured'.
 */
import { resendClient, EMAIL_FROM } from './resend';
import type { RenderedEmail } from './templates';
import { safeDiagnosticErrorDetail, safeDiagnosticErrorDetailWithCode } from '@/lib/security/diagnostics';

export type SendResult = 'sent' | 'not_configured' | 'failed';

export async function sendEmail(to: string | string[], email: RenderedEmail, tag: string): Promise<SendResult> {
  const resend = resendClient();
  if (!resend) return 'not_configured';
  try {
    const { error } = await resend.emails.send({
      from: EMAIL_FROM,
      to,
      subject: email.subject,
      html: email.html,
      text: email.text,
    });
    if (error) {
      console.error(`[email:${tag}] send error:`, safeDiagnosticErrorDetailWithCode(error));
      return 'failed';
    }
    return 'sent';
  } catch (err) {
    console.error(`[email:${tag}] send threw:`, safeDiagnosticErrorDetail(err));
    return 'failed';
  }
}
