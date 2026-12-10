const { PUBLIC_BASE_URL } = require("./config");

const emailConfigured = () =>
  Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
const verificationEnabled = () =>
  emailConfigured() ||
  (process.env.EMAIL_DELIVERY === "console" &&
    process.env.NODE_ENV !== "production");

async function sendEmail(to, subject, text) {
  if (
    process.env.EMAIL_DELIVERY === "console" &&
    process.env.NODE_ENV !== "production"
  ) {
    console.log(`[email-preview] To: ${to}\nSubject: ${subject}\n\n${text}`);
    return "sent";
  }
  if (!emailConfigured()) return "not_configured";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM,
        to: [to],
        subject,
        text,
      }),
      signal: controller.signal,
    });
    return response.ok ? "sent" : "failed";
  } catch {
    return "failed";
  } finally {
    clearTimeout(timeout);
  }
}

const sendConfirmationEmail = (event, participant, registrationId) =>
  sendEmail(
    participant.email,
    `Registration confirmed: ${event.name}`,
    `Hi ${participant.name},\n\nYour registration for ${event.name} is confirmed.\nRegistration ID: ${registrationId}\n\nWe look forward to seeing you.`,
  );

const sendVerificationEmail = (email, token) =>
  sendEmail(
    email,
    "Verify your Gather account",
    `Verify your email address by opening this link within 24 hours:\n${PUBLIC_BASE_URL}/verify?token=${encodeURIComponent(token)}\n\nIf you did not create this account, you can ignore this message.`,
  );

const sendPasswordResetEmail = (email, token) =>
  sendEmail(
    email,
    "Reset your Gather password",
    `Reset your password by opening this link within 1 hour:\n${PUBLIC_BASE_URL}/reset?token=${encodeURIComponent(token)}\n\nIf you did not request a reset, you can ignore this message.`,
  );

module.exports = {
  emailConfigured,
  verificationEnabled,
  sendEmail,
  sendConfirmationEmail,
  sendVerificationEmail,
  sendPasswordResetEmail,
};
