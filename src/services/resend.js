import { env } from "../config/env.js";

const RESEND_EMAILS_URL = "https://api.resend.com/emails";

export async function sendEmail({ to, subject, text, html }) {
  if (!env.resend.configured) {
    throw new Error("Resend email delivery is not configured.");
  }

  let response;
  try {
    response = await fetch(RESEND_EMAILS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.resend.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: env.resend.fromEmail,
        to: [to],
        subject,
        text,
        html,
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new Error("Could not reach Resend to send email.");
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("Resend returned an unreadable response.");
  }

  if (!response.ok) {
    const message = typeof result?.message === "string"
      ? result.message
      : "Resend rejected the email request.";
    throw new Error(message);
  }

  if (typeof result?.id !== "string" || !result.id) {
    throw new Error("Resend did not confirm the email request.");
  }
}

export function sendPasswordResetEmail(email, resetUrl) {
  return sendEmail({
    to: email,
    subject: "Reset your EduBridge password",
    text: `Use this one-time link to reset your EduBridge password. The link expires in one hour:\n\n${resetUrl}\n\nIf you did not request this, you can ignore this email.`,
    html: `<p>Use this one-time link to reset your EduBridge password. The link expires in one hour.</p><p><a href="${resetUrl}">Reset your password</a></p><p>If you did not request this, you can ignore this email.</p>`,
  });
}
