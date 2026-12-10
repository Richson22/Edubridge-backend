import { env } from "../config/env.js";
import User from "../models/User.js";
import { sendEmail } from "./resend.js";

function formatNaira(amountKobo) {
  return `₦${(amountKobo / 100).toLocaleString("en-NG")}`;
}

async function deliverAdminServiceEmail(serviceRequest) {
  const admins = await User.find({ role: "admin", active: true })
    .select("_id email")
    .lean();

  if (admins.length === 0) {
    console.warn("Service order email notification skipped: no active admin accounts were found.");
    return;
  }

  const dashboardUrl = new URL("/admin", env.clientOrigins[0]).toString();
  const subject = `New paid service request ${serviceRequest.publicId}`;
  const text = [
    "A student has paid for an EduBridge service.",
    "",
    `Service: ${serviceRequest.service}`,
    `Request reference: ${serviceRequest.publicId}`,
    `Amount paid: ${formatNaira(serviceRequest.amountKobo)}`,
    `Payment method: ${serviceRequest.paymentMethod}`,
    "",
    `Review this request in the admin dashboard: ${dashboardUrl}`,
  ].join("\n");
  const html = [
    "<p>A student has paid for an EduBridge service.</p>",
    `<p><strong>Service:</strong> ${serviceRequest.service}<br>`,
    `<strong>Request reference:</strong> ${serviceRequest.publicId}<br>`,
    `<strong>Amount paid:</strong> ${formatNaira(serviceRequest.amountKobo)}<br>`,
    `<strong>Payment method:</strong> ${serviceRequest.paymentMethod}</p>`,
    `<p><a href="${dashboardUrl}">Review this request in the admin dashboard</a></p>`,
  ].join("");

  const results = await Promise.allSettled(admins.map((admin) => sendEmail({
    to: admin.email,
    subject,
    text,
    html,
  })));

  results.forEach((result, index) => {
    if (result.status === "rejected") {
      const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
      console.error(`Service order email failed for admin account ${admins[index]._id}:`, message);
    }
  });
}

export function notifyAdminsOfPaidServiceRequest(serviceRequest) {
  void deliverAdminServiceEmail(serviceRequest).catch((error) => {
    console.error("Could not send admin service order emails:", error.message);
  });
}
