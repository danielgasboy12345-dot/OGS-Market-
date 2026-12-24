import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDurableFirestoreReady, loadDurableStoreSnapshot, registerDurableHydrator, scheduleDurableStoreSave } from "./firebaseDurable.ts";
import { isEphemeralTmpAllowed } from "./durableCoordinator.ts";

export type EmailTemplateType =
  | "purchase_confirmation"
  | "digital_access_ready"
  | "product_update"
  | "refund_access_revoked"
  | "subscription_order_confirmed"
  | "subscription_activated"
  | "subscription_pending"
  | "subscription_failed"
  | "subscription_expiring_soon"
  | "subscription_renewed"
  | "subscription_renewal_failed"
  | "subscription_cancelled"
  | "subscription_expired"
  | "physical_order_confirmed"
  | "physical_supplier_accepted"
  | "physical_order_dispatched"
  | "physical_tracking_updated"
  | "physical_delivery_delayed"
  | "physical_delivery_failed"
  | "physical_order_delivered"
  | "physical_order_cancelled"
  | "physical_return_updated"
  | "physical_refund_updated"
  | "marketing_welcome"
  | "marketing_abandoned_cart"
  | "marketing_newsletter"
  | "marketing_retention";

export type EmailDispatchStatus = "sent" | "failed" | "not_configured";

export interface EmailDispatchLog {
  id: string;
  timestamp: string;
  template: EmailTemplateType;
  recipientEmail: string;
  subject: string;
  orderRef?: string;
  productId?: string;
  deliveryId?: string;
  provider: "resend" | "webhook_relay" | "unconfigured";
  status: EmailDispatchStatus;
  providerMessageId?: string;
  detail: string;
}

const EMAIL_LOG_FILE = path.join(os.tmpdir(), "ogs-market-email-log-v1.json");

function loadEmailLogs(): EmailDispatchLog[] {
  try {
    if (fs.existsSync(EMAIL_LOG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(EMAIL_LOG_FILE, "utf8")) as unknown;
      if (Array.isArray(parsed)) return parsed as EmailDispatchLog[];
    }
  } catch {
    // Initialize empty log on corrupted cache
  }
  return [];
}

const emailLogs: EmailDispatchLog[] = loadEmailLogs();

registerDurableHydrator(async () => {
  const snap = await loadDurableStoreSnapshot<EmailDispatchLog[]>("email_logs");
  if (!Array.isArray(snap)) return;
  emailLogs.splice(0, emailLogs.length, ...snap);
});

function saveEmailLogs() {
  try {
    if (emailLogs.length > 300) emailLogs.length = 300;
    if (isDurableFirestoreReady()) {
      scheduleDurableStoreSave("email_logs", emailLogs);
      return;
    }
    if (!isEphemeralTmpAllowed()) {
      console.error("[email] Refusing ephemeral /tmp write in production because durable Firestore is not ready.");
      return;
    }
    fs.writeFileSync(EMAIL_LOG_FILE, JSON.stringify(emailLogs, null, 2), "utf8");
  } catch {
    // Best-effort tmp persistence only when FIREBASE_SERVICE_ACCOUNT_JSON is missing
  }
}

function getResendApiKey(): string {
  const val = (process.env.RESEND_API_KEY || "").trim();
  if (!val || val.startsWith("MY_")) return "";
  return val;
}

function getEmailFrom(): string {
  const raw = (process.env.EMAIL_FROM || "").trim();
  return raw || "OGS Market <onboarding@resend.dev>";
}

function isBlockedRelayHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (
    h === "localhost" ||
    h === "127.0.0.1" ||
    h === "0.0.0.0" ||
    h === "::1" ||
    h === "metadata.google.internal" ||
    h.endsWith(".local") ||
    h.endsWith(".internal")
  ) {
    return true;
  }
  if (/^10\.\d+\.\d+\.\d+$/.test(h)) return true;
  if (/^192\.168\.\d+\.\d+$/.test(h)) return true;
  if (/^169\.254\.\d+\.\d+$/.test(h)) return true;
  const m172 = h.match(/^172\.(\d+)\.\d+\.\d+$/);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  return false;
}

function getWebhookRelayUrl(): string {
  const raw = (process.env.EMAIL_RELAY_WEBHOOK_URL || "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:") return "";
    if (isBlockedRelayHost(parsed.hostname)) return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

export function isEmailServiceConfigured(): boolean {
  return Boolean(getResendApiKey() || getWebhookRelayUrl());
}

export function getEmailServiceStatus(): {
  configured: boolean;
  provider: "resend" | "webhook_relay" | "unconfigured";
  fromAddress: string;
  totalAttempted: number;
  sentCount: number;
  failedCount: number;
  unconfiguredCount: number;
  detail: string;
} {
  const resend = Boolean(getResendApiKey());
  const relay = Boolean(getWebhookRelayUrl());
  const provider = resend ? "resend" : relay ? "webhook_relay" : "unconfigured";
  const sentCount = emailLogs.filter((l) => l.status === "sent").length;
  const failedCount = emailLogs.filter((l) => l.status === "failed").length;
  const unconfiguredCount = emailLogs.filter((l) => l.status === "not_configured").length;
  return {
    configured: resend || relay,
    provider,
    fromAddress: getEmailFrom(),
    totalAttempted: emailLogs.length,
    sentCount,
    failedCount,
    unconfiguredCount,
    detail: resend
      ? "Resend transactional email API configured on server"
      : relay
        ? "HTTPS email relay webhook configured on server"
        : "No transactional email API key configured (add RESEND_API_KEY in Secrets to enable live sending)",
  };
}

export function getEmailLogs(limitCount = 50): EmailDispatchLog[] {
  return emailLogs.slice(0, Math.max(1, Math.min(200, limitCount)));
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function dispatchEmail(params: {
  template: EmailTemplateType;
  to: string;
  subject: string;
  text: string;
  html: string;
  orderRef?: string;
  productId?: string;
  deliveryId?: string;
}): Promise<EmailDispatchLog> {
  const recipientEmail = params.to.trim().slice(0, 160);
  const now = new Date().toISOString();
  const id = `EML-${Date.now()}-${Math.floor(Math.random() * 9999)}`;

  if (!recipientEmail || !recipientEmail.includes("@")) {
    const entry: EmailDispatchLog = {
      id,
      timestamp: now,
      template: params.template,
      recipientEmail: recipientEmail || "missing",
      subject: params.subject,
      orderRef: params.orderRef,
      productId: params.productId,
      deliveryId: params.deliveryId,
      provider: "unconfigured",
      status: "failed",
      detail: "Invalid or missing customer recipient email address.",
    };
    emailLogs.unshift(entry);
    saveEmailLogs();
    return entry;
  }

  const resendKey = getResendApiKey();
  const relayUrl = getWebhookRelayUrl();

  if (!resendKey && !relayUrl) {
    const entry: EmailDispatchLog = {
      id,
      timestamp: now,
      template: params.template,
      recipientEmail,
      subject: params.subject,
      orderRef: params.orderRef,
      productId: params.productId,
      deliveryId: params.deliveryId,
      provider: "unconfigured",
      status: "not_configured",
      detail:
        "Email notification queued in audit log only: RESEND_API_KEY is not configured on the server, so no external email was transmitted.",
    };
    emailLogs.unshift(entry);
    saveEmailLogs();
    return entry;
  }

  if (resendKey) {
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: getEmailFrom(),
          to: [recipientEmail],
          subject: params.subject,
          text: params.text,
          html: params.html,
        }),
      });
      const json = (await response.json()) as { id?: string; message?: string; name?: string };
      if (response.ok && json.id) {
        const entry: EmailDispatchLog = {
          id,
          timestamp: now,
          template: params.template,
          recipientEmail,
          subject: params.subject,
          orderRef: params.orderRef,
          productId: params.productId,
          deliveryId: params.deliveryId,
          provider: "resend",
          status: "sent",
          providerMessageId: json.id,
          detail: `Delivered to Resend API (message id: ${json.id}).`,
        };
        emailLogs.unshift(entry);
        saveEmailLogs();
        return entry;
      }
      const entry: EmailDispatchLog = {
        id,
        timestamp: now,
        template: params.template,
        recipientEmail,
        subject: params.subject,
        orderRef: params.orderRef,
        productId: params.productId,
        deliveryId: params.deliveryId,
        provider: "resend",
        status: "failed",
        detail: `Resend API rejected email (HTTP ${response.status}): ${json.message || json.name || "unknown error"}.`,
      };
      emailLogs.unshift(entry);
      saveEmailLogs();
      return entry;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Network error reaching Resend API.";
      const entry: EmailDispatchLog = {
        id,
        timestamp: now,
        template: params.template,
        recipientEmail,
        subject: params.subject,
        orderRef: params.orderRef,
        productId: params.productId,
        deliveryId: params.deliveryId,
        provider: "resend",
        status: "failed",
        detail: `Resend delivery error: ${msg}`,
      };
      emailLogs.unshift(entry);
      saveEmailLogs();
      return entry;
    }
  }

  // Optional custom HTTPS webhook email relay
  try {
    const response = await fetch(relayUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        from: getEmailFrom(),
        to: recipientEmail,
        subject: params.subject,
        text: params.text,
        html: params.html,
        template: params.template,
        orderRef: params.orderRef,
      }),
    });
    const entry: EmailDispatchLog = {
      id,
      timestamp: now,
      template: params.template,
      recipientEmail,
      subject: params.subject,
      orderRef: params.orderRef,
      productId: params.productId,
      deliveryId: params.deliveryId,
      provider: "webhook_relay",
      status: response.ok ? "sent" : "failed",
      detail: response.ok
        ? `Accepted by HTTPS email relay (HTTP ${response.status}).`
        : `Email relay returned HTTP ${response.status}.`,
    };
    emailLogs.unshift(entry);
    saveEmailLogs();
    return entry;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Relay error";
    const entry: EmailDispatchLog = {
      id,
      timestamp: now,
      template: params.template,
      recipientEmail,
      subject: params.subject,
      orderRef: params.orderRef,
      productId: params.productId,
      deliveryId: params.deliveryId,
      provider: "webhook_relay",
      status: "failed",
      detail: `Email relay failed: ${msg}`,
    };
    emailLogs.unshift(entry);
    saveEmailLogs();
    return entry;
  }
}

export async function sendDigitalPurchaseAndAccessEmail(params: {
  customerEmail: string;
  customerName: string;
  orderRef: string;
  txRef: string;
  productTitles: string[];
  maxDownloads: number;
  linkTtlMinutes: number;
  deliveryId?: string;
}): Promise<EmailDispatchLog> {
  const listText = params.productTitles.map((t) => `- ${t}`).join("\n");
  const listHtml = params.productTitles.map((t) => `<li>${escapeHtml(t)}</li>`).join("");
  const libraryUrl = `${(process.env.APP_URL || "https://ogsmarket.com").replace(/\/$/, "")}/#/account`;

  const subject = `OGS Market Order ${params.orderRef} Confirmed — Digital Access Ready`;
  const text = [
    `Hello ${params.customerName},`,
    "",
    `Your payment (Ref: ${params.txRef}) for order ${params.orderRef} has been verified.`,
    "",
    "Digital Products Unlocked in Your Library:",
    listText,
    "",
    "Download Instructions:",
    "1. Sign in to your OGS Market account at " + libraryUrl,
    "2. Open My Account > Digital Library.",
    `3. Generate a private expiring download link (valid for ${params.linkTtlMinutes} minutes per link, up to ${params.maxDownloads} downloads per license).`,
    "",
    "For your account security, permanent public download links are never emailed.",
    "",
    "OGS Market Support",
  ].join("\n");

  const html = `
    <div style="font-family:Inter,Arial,sans-serif;color:#1b1f27;max-width:580px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:10px;">
      <h2 style="color:#0052ff;margin-top:0;">Payment Verified &amp; Digital Library Unlocked</h2>
      <p>Hello ${escapeHtml(params.customerName)},</p>
      <p>Your payment (<strong>${escapeHtml(params.txRef)}</strong>) for order <strong>${escapeHtml(params.orderRef)}</strong> is confirmed.</p>
      <p><strong>Unlocked Digital Products:</strong></p>
      <ul>${listHtml}</ul>
      <div style="background:#f4f7fb;padding:14px;border-radius:8px;margin:16px 0;">
        <p style="margin:0 0 8px 0;"><strong>Download Instructions:</strong></p>
        <ol style="margin:0;padding-left:18px;">
          <li>Sign in to your verified OGS Market customer account.</li>
          <li>Open <strong>My Account &rarr; Digital Library</strong>.</li>
          <li>Click <strong>Download File</strong> to issue a short-lived signed download link (expires in ${params.linkTtlMinutes} minutes; ${params.maxDownloads} downloads included).</li>
        </ol>
      </div>
      <p style="font-size:13px;color:#526074;">For security, OGS Market never exposes permanent public download URLs in emails.</p>
    </div>
  `;

  return dispatchEmail({
    template: "digital_access_ready",
    to: params.customerEmail,
    subject,
    text,
    html,
    orderRef: params.orderRef,
    deliveryId: params.deliveryId,
  });
}

export async function sendDigitalProductUpdateEmail(params: {
  customerEmail: string;
  customerName: string;
  orderRef: string;
  productId: string;
  productTitle: string;
  newVersion: string;
  releaseNotes?: string;
  deliveryId: string;
}): Promise<EmailDispatchLog> {
  const subject = `Product Update Available: ${params.productTitle} (v${params.newVersion})`;
  const notes = (params.releaseNotes || "Updated files and revisions are now live in your library.").trim();
  const text = [
    `Hello ${params.customerName},`,
    "",
    `A new version (v${params.newVersion}) of "${params.productTitle}" from order ${params.orderRef} is available.`,
    `Update Notes: ${notes}`,
    "",
    "Open My Account > Digital Library in OGS Market to generate a secure expiring link for the updated version.",
  ].join("\n");

  const html = `
    <div style="font-family:Inter,Arial,sans-serif;color:#1b1f27;max-width:580px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:10px;">
      <h2 style="color:#0052ff;margin-top:0;">Digital Product Update: v${escapeHtml(params.newVersion)}</h2>
      <p>Hello ${escapeHtml(params.customerName)},</p>
      <p><strong>${escapeHtml(params.productTitle)}</strong> (Order ${escapeHtml(params.orderRef)}) has been updated to version <strong>v${escapeHtml(params.newVersion)}</strong>.</p>
      <p><strong>Release Notes:</strong> ${escapeHtml(notes)}</p>
      <p>Sign in and visit <strong>My Account &rarr; Digital Library</strong> to download the latest version.</p>
    </div>
  `;

  return dispatchEmail({
    template: "product_update",
    to: params.customerEmail,
    subject,
    text,
    html,
    orderRef: params.orderRef,
    productId: params.productId,
    deliveryId: params.deliveryId,
  });
}

export async function sendDigitalAccessRevokedEmail(params: {
  customerEmail: string;
  customerName: string;
  orderRef: string;
  productId: string;
  productTitle: string;
  reason: string;
  deliveryId: string;
}): Promise<EmailDispatchLog> {
  const subject = `OGS Market Access Update for Order ${params.orderRef}`;
  const text = [
    `Hello ${params.customerName},`,
    "",
    `Digital download access for "${params.productTitle}" (Order ${params.orderRef}) has been revoked.`,
    `Reason: ${params.reason}`,
    "",
    "If you have questions regarding a refund or access change, please open a Support Ticket in your OGS Market account.",
  ].join("\n");

  const html = `
    <div style="font-family:Inter,Arial,sans-serif;color:#1b1f27;max-width:580px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:10px;">
      <h2 style="color:#b3261e;margin-top:0;">Digital License Access Revoked</h2>
      <p>Hello ${escapeHtml(params.customerName)},</p>
      <p>Download access for <strong>${escapeHtml(params.productTitle)}</strong> (Order <strong>${escapeHtml(params.orderRef)}</strong>) has been revoked.</p>
      <p><strong>Details:</strong> ${escapeHtml(params.reason)}</p>
      <p>Need assistance? Visit Support Centre in your OGS Market account.</p>
    </div>
  `;

  return dispatchEmail({
    template: "refund_access_revoked",
    to: params.customerEmail,
    subject,
    text,
    html,
    orderRef: params.orderRef,
    productId: params.productId,
    deliveryId: params.deliveryId,
  });
}

export type SubscriptionNotificationEvent =
  | "subscription_order_confirmed"
  | "subscription_activated"
  | "subscription_pending"
  | "subscription_failed"
  | "subscription_expiring_soon"
  | "subscription_renewed"
  | "subscription_renewal_failed"
  | "subscription_cancelled"
  | "subscription_expired";

export async function sendSubscriptionLifecycleEmail(params: {
  event: SubscriptionNotificationEvent;
  customerEmail: string;
  customerName: string;
  orderRef: string;
  productId: string;
  productTitle: string;
  subscriptionId: string;
  supplierName?: string;
  supplierTxRef?: string;
  startDate?: string;
  expirationDate?: string;
  detailNote?: string;
}): Promise<EmailDispatchLog> {
  const accountUrl = `${(process.env.APP_URL || "https://ogsmarket.com").replace(/\/$/, "")}/#/account`;
  const titles: Record<SubscriptionNotificationEvent, { subject: string; heading: string; toneColor: string; lead: string }> = {
    subscription_order_confirmed: {
      subject: `OGS Market: Subscription Order Confirmed (${params.orderRef})`,
      heading: "Subscription Order Confirmed",
      toneColor: "#0052ff",
      lead: `Your payment for "${params.productTitle}" has been verified on our server and your subscription order has been submitted for authorised fulfilment.`,
    },
    subscription_activated: {
      subject: `OGS Market: ${params.productTitle} Activated (Order ${params.orderRef})`,
      heading: "Authorised Subscription Activated",
      toneColor: "#146c2e",
      lead: `Your authorised subscription for "${params.productTitle}" has been confirmed by our supplier partner and is now active.`,
    },
    subscription_pending: {
      subject: `OGS Market: ${params.productTitle} Activation Queued (Order ${params.orderRef})`,
      heading: "Subscription Activation In Progress",
      toneColor: "#0052ff",
      lead: `Your payment for "${params.productTitle}" is verified. Activation is currently processing with the authorised supplier and is NOT yet active.`,
    },
    subscription_failed: {
      subject: `OGS Market Action Required: Activation Issue for ${params.productTitle}`,
      heading: "Subscription Activation Unsuccessful",
      toneColor: "#b3261e",
      lead: `We could not complete activation for "${params.productTitle}" with our authorised supplier. Our support team has been alerted.`,
    },
    subscription_expiring_soon: {
      subject: `OGS Market Reminder: ${params.productTitle} Expiring Soon`,
      heading: "Upcoming Subscription Expiration",
      toneColor: "#8a5300",
      lead: `Your subscription "${params.productTitle}" is approaching its expiration date. You can review renewal options anytime in your account.`,
    },
    subscription_renewed: {
      subject: `OGS Market: ${params.productTitle} Renewed Successfully`,
      heading: "Subscription Renewed",
      toneColor: "#146c2e",
      lead: `Your verified renewal payment succeeded and "${params.productTitle}" has been extended.`,
    },
    subscription_renewal_failed: {
      subject: `OGS Market Notice: Renewal Failed for ${params.productTitle}`,
      heading: "Subscription Renewal Unsuccessful",
      toneColor: "#b3261e",
      lead: `We could not complete the renewal for "${params.productTitle}". Your subscription has not been silently billed or extended.`,
    },
    subscription_cancelled: {
      subject: `OGS Market: ${params.productTitle} Cancelled`,
      heading: "Subscription Cancelled",
      toneColor: "#526074",
      lead: `Your subscription "${params.productTitle}" (Ref: ${params.subscriptionId}) has been cancelled and future renewals are halted.`,
    },
    subscription_expired: {
      subject: `OGS Market: ${params.productTitle} Has Expired`,
      heading: "Subscription Expired",
      toneColor: "#526074",
      lead: `Your billing period for "${params.productTitle}" has reached its expiration date.`,
    },
  };

  const meta = titles[params.event];
  const text = [
    `Hello ${params.customerName},`,
    "",
    meta.lead,
    "",
    `Subscription Ref: ${params.subscriptionId}`,
    `Order Ref: ${params.orderRef}`,
    params.supplierName ? `Authorised Supplier: ${params.supplierName}` : "",
    params.supplierTxRef ? `Supplier Ref: ${params.supplierTxRef}` : "",
    params.startDate ? `Start Date: ${params.startDate.slice(0, 10)}` : "",
    params.expirationDate ? `Expiration Date: ${params.expirationDate.slice(0, 10)}` : "",
    params.detailNote ? `Details: ${params.detailNote}` : "",
    "",
    `Manage your subscriptions anytime at: ${accountUrl}`,
  ]
    .filter(Boolean)
    .join("\n");

  const html = `
    <div style="font-family:Inter,Arial,sans-serif;color:#1b1f27;max-width:580px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:10px;">
      <h2 style="color:${meta.toneColor};margin-top:0;">${escapeHtml(meta.heading)}</h2>
      <p>Hello ${escapeHtml(params.customerName)},</p>
      <p>${escapeHtml(meta.lead)}</p>
      <div style="background:#f4f7fb;padding:14px;border-radius:8px;margin:16px 0;font-size:14px;">
        <p style="margin:4px 0;"><strong>Product:</strong> ${escapeHtml(params.productTitle)}</p>
        <p style="margin:4px 0;"><strong>Subscription Ref:</strong> ${escapeHtml(params.subscriptionId)}</p>
        <p style="margin:4px 0;"><strong>Order Ref:</strong> ${escapeHtml(params.orderRef)}</p>
        ${params.supplierTxRef ? `<p style="margin:4px 0;"><strong>Supplier Ref:</strong> ${escapeHtml(params.supplierTxRef)}</p>` : ""}
        ${params.startDate ? `<p style="margin:4px 0;"><strong>Start Date:</strong> ${escapeHtml(params.startDate.slice(0, 10))}</p>` : ""}
        ${params.expirationDate ? `<p style="margin:4px 0;"><strong>Expiration Date:</strong> ${escapeHtml(params.expirationDate.slice(0, 10))}</p>` : ""}
        ${params.detailNote ? `<p style="margin:4px 0;"><strong>Note:</strong> ${escapeHtml(params.detailNote)}</p>` : ""}
      </div>
      <p style="font-size:13px;color:#526074;">Sign in to your OGS Market account &rarr; Subscriptions to manage renewals or request support.</p>
    </div>
  `;

  return dispatchEmail({
    template: params.event,
    to: params.customerEmail,
    subject: meta.subject,
    text,
    html,
    orderRef: params.orderRef,
    productId: params.productId,
    deliveryId: params.subscriptionId,
  });
}

export type PhysicalOrderNotificationEvent =
  | "physical_order_confirmed"
  | "physical_supplier_accepted"
  | "physical_order_dispatched"
  | "physical_tracking_updated"
  | "physical_delivery_delayed"
  | "physical_delivery_failed"
  | "physical_order_delivered"
  | "physical_order_cancelled"
  | "physical_return_updated"
  | "physical_refund_updated";

export async function sendPhysicalOrderLifecycleEmail(params: {
  event: PhysicalOrderNotificationEvent;
  customerEmail: string;
  orderRef: string;
  stageLabel: string;
  carrierName?: string;
  trackingNumber?: string;
  trackingUrl?: string;
  estimatedDeliveryWindow?: string;
  detailNote?: string;
}): Promise<EmailDispatchLog> {
  const safeTrackingUrl =
    params.trackingUrl && /^https:\/\//i.test(params.trackingUrl.trim())
      ? params.trackingUrl.trim()
      : undefined;

  const titles: Record<PhysicalOrderNotificationEvent, { subject: string; heading: string; toneColor: string; lead: string }> = {
    physical_order_confirmed: {
      subject: `OGS Market: Payment Confirmed for Order ${params.orderRef}`,
      heading: "Physical Order Confirmed",
      toneColor: "#0052ff",
      lead: "Your payment has been verified and your physical order is queued for fulfilment with our supplier partner.",
    },
    physical_supplier_accepted: {
      subject: `OGS Market: Supplier Accepted Order ${params.orderRef}`,
      heading: "Order Accepted by Supplier",
      toneColor: "#0052ff",
      lead: "Our fulfilment supplier has accepted your order and begun warehouse processing.",
    },
    physical_order_dispatched: {
      subject: `OGS Market: Order ${params.orderRef} Has Been Dispatched`,
      heading: "Your Package Is On the Way",
      toneColor: "#0052ff",
      lead: "Your order has left the fulfilment warehouse and been handed over to the courier.",
    },
    physical_tracking_updated: {
      subject: `OGS Market: Tracking Update for Order ${params.orderRef}`,
      heading: `Tracking Update: ${params.stageLabel}`,
      toneColor: "#0052ff",
      lead: "There is a new carrier or customs tracking update on your shipment.",
    },
    physical_delivery_delayed: {
      subject: `OGS Market Notice: Delay on Order ${params.orderRef}`,
      heading: "Shipment Processing Delayed",
      toneColor: "#8a5300",
      lead: "Your order is experiencing a temporary processing or carrier delay. We are monitoring it closely.",
    },
    physical_delivery_failed: {
      subject: `OGS Market Action Required: Delivery Attempt Failed (${params.orderRef})`,
      heading: "Delivery Attempt Unsuccessful",
      toneColor: "#b3261e",
      lead: "The courier reported an unsuccessful delivery attempt. Please check your tracking details or contact support.",
    },
    physical_order_delivered: {
      subject: `OGS Market: Order ${params.orderRef} Delivered`,
      heading: "Order Delivered",
      toneColor: "#146c2e",
      lead: "The courier confirmed delivery of your shipment. Thank you for shopping with OGS Market.",
    },
    physical_order_cancelled: {
      subject: `OGS Market: Order ${params.orderRef} Cancelled`,
      heading: "Order Cancelled",
      toneColor: "#526074",
      lead: "Your physical order has been cancelled as confirmed by OGS Market.",
    },
    physical_return_updated: {
      subject: `OGS Market: Return / Dispute Update for Order ${params.orderRef}`,
      heading: "Return or Cancellation Request Updated",
      toneColor: "#0052ff",
      lead: "There is an update regarding your return, cancellation, or delivery issue request.",
    },
    physical_refund_updated: {
      subject: `OGS Market: Refund Progress for Order ${params.orderRef}`,
      heading: "Refund Status Update",
      toneColor: "#146c2e",
      lead: "Your refund status for this physical order has been updated.",
    },
  };

  const meta = titles[params.event];
  const text = [
    "Hello,",
    "",
    meta.lead,
    "",
    `Order Ref: ${params.orderRef}`,
    `Current Status: ${params.stageLabel}`,
    params.carrierName ? `Carrier: ${params.carrierName}` : "",
    params.trackingNumber ? `Tracking Number: ${params.trackingNumber}` : "",
    safeTrackingUrl ? `Carrier Tracking Link: ${safeTrackingUrl}` : "",
    params.estimatedDeliveryWindow ? `Estimated Delivery: ${params.estimatedDeliveryWindow}` : "",
    params.detailNote ? `Details: ${params.detailNote}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const html = `
    <div style="font-family:Inter,Arial,sans-serif;color:#1b1f27;max-width:580px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:10px;">
      <h2 style="color:${meta.toneColor};margin-top:0;">${escapeHtml(meta.heading)}</h2>
      <p>${escapeHtml(meta.lead)}</p>
      <div style="background:#f4f7fb;padding:14px;border-radius:8px;margin:16px 0;font-size:14px;">
        <p style="margin:4px 0;"><strong>Order Ref:</strong> ${escapeHtml(params.orderRef)}</p>
        <p style="margin:4px 0;"><strong>Status:</strong> ${escapeHtml(params.stageLabel)}</p>
        ${params.carrierName ? `<p style="margin:4px 0;"><strong>Carrier:</strong> ${escapeHtml(params.carrierName)}</p>` : ""}
        ${params.trackingNumber ? `<p style="margin:4px 0;"><strong>Tracking Number:</strong> ${escapeHtml(params.trackingNumber)}</p>` : ""}
        ${params.estimatedDeliveryWindow ? `<p style="margin:4px 0;"><strong>Estimated Delivery:</strong> ${escapeHtml(params.estimatedDeliveryWindow)}</p>` : ""}
        ${params.detailNote ? `<p style="margin:4px 0;"><strong>Details:</strong> ${escapeHtml(params.detailNote)}</p>` : ""}
        ${safeTrackingUrl ? `<p style="margin:10px 0 0;"><a href="${escapeHtml(safeTrackingUrl)}" style="color:#0052ff;font-weight:600;">Track package with carrier &rarr;</a></p>` : ""}
      </div>
      <p style="font-size:13px;color:#526074;">You can also track your order anytime using your Order Ref and email on OGS Market.</p>
    </div>
  `;

  return dispatchEmail({
    template: params.event,
    to: params.customerEmail,
    subject: meta.subject,
    text,
    html,
    orderRef: params.orderRef,
  });
}

export async function sendMarketingEmail(params: {
  template: "marketing_welcome" | "marketing_abandoned_cart" | "marketing_newsletter" | "marketing_retention";
  recipientEmail: string;
  recipientName?: string;
  subject: string;
  heading: string;
  bodyText: string;
  ctaLabel?: string;
  ctaUrl?: string;
  unsubscribeUrl: string;
  campaignId?: string;
}): Promise<EmailDispatchLog> {
  const safeCtaUrl =
    params.ctaUrl && /^https?:\/\//i.test(params.ctaUrl) ? params.ctaUrl : undefined;
  const safeUnsubUrl =
    params.unsubscribeUrl && /^https?:\/\//i.test(params.unsubscribeUrl)
      ? params.unsubscribeUrl
      : "https://ogsmarket.example/unsubscribe";
  const greeting = params.recipientName?.trim()
    ? `Hi ${params.recipientName.trim()},`
    : "Hello,";

  const text = [
    greeting,
    "",
    params.heading,
    params.bodyText,
    safeCtaUrl ? `\n${params.ctaLabel || "Explore OGS Market"}: ${safeCtaUrl}` : "",
    "",
    "---",
    "You received this message because you opted in to OGS Market updates.",
    `Unsubscribe anytime: ${safeUnsubUrl}`,
  ]
    .filter((line) => line !== undefined)
    .join("\n");

  const html = `
    <div style="font-family:Inter,Arial,sans-serif;color:#1b1f27;max-width:580px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:10px;">
      <p style="font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:#0052ff;font-weight:600;margin:0 0 8px;">OGS Market</p>
      <h2 style="margin:0 0 12px;color:#0f172a;">${escapeHtml(params.heading)}</h2>
      <p style="font-size:14px;line-height:1.6;margin:0 0 12px;">${escapeHtml(greeting)}</p>
      <p style="font-size:14px;line-height:1.6;margin:0 0 16px;white-space:pre-line;">${escapeHtml(params.bodyText)}</p>
      ${
        safeCtaUrl
          ? `<p style="margin:18px 0;"><a href="${escapeHtml(safeCtaUrl)}" style="display:inline-block;padding:10px 18px;background:#0052ff;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;font-size:14px;">${escapeHtml(params.ctaLabel || "Visit OGS Market")}</a></p>`
          : ""
      }
      <hr style="border:none;border-top:1px solid #e2e8f0;margin:20px 0 12px;" />
      <p style="font-size:12px;color:#64748b;margin:0;">
        You are receiving this email because you opted in to OGS Market marketing communications.
        <a href="${escapeHtml(safeUnsubUrl)}" style="color:#475569;text-decoration:underline;">Unsubscribe</a>
      </p>
    </div>
  `;

  return dispatchEmail({
    template: params.template,
    to: params.recipientEmail,
    subject: params.subject.slice(0, 140),
    text,
    html,
    orderRef: params.campaignId,
  });
}

