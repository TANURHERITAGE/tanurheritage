/**
 * Vercel Serverless Function - whatsapp-approval-webhook
 * Incoming WhatsApp Webhook Handler for Authorized Admin Approval Commands:
 * - APPROVE CFP-2026-001
 * - REJECT CFP-2026-001
 * - REVISION CFP-2026-001
 *
 * Implements:
 * 1. Webhook Handshake Verification (GET)
 * 2. Admin Sender Authorization Validation
 * 3. Status Updates in presentations & carnival_registrations
 * 4. Audit Logging in approval_logs
 * 5. Instant Confirmation Message to Admin via WhatsApp
 */

const DEFAULT_ADMIN_WHATSAPP = "919605057688";
const DEFAULT_VERIFY_TOKEN = "tanur_heritage_secret_2026";
const META_GRAPH_VERSION = "v18.0";

export default async function handler(req, res) {
  // 1. Webhook Handshake Verification (GET Request from Meta)
  if (req.method === "GET") {
    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];

    const expectedToken = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || DEFAULT_VERIFY_TOKEN;

    if (mode === "subscribe" && token === expectedToken) {
      console.log("Meta WhatsApp Webhook successfully verified!");
      return res.status(200).send(challenge);
    } else {
      console.warn("Webhook handshake token verification failed.");
      return res.status(403).json({ error: "Verification token mismatch" });
    }
  }

  // 2. Incoming Event Processing (POST Request from Meta)
  if (req.method === "POST") {
    try {
      const body = req.body;
      const entry = body?.entry?.[0];
      const changes = entry?.changes?.[0]?.value;
      const messages = changes?.messages;

      if (!messages || messages.length === 0) {
        // Return 200 for status updates or non-message events
        return res.status(200).json({ status: "acknowledged", info: "No message payload" });
      }

      const message = messages[0];
      const rawSender = message.from || "";
      const cleanSender = String(rawSender).replace(/\D/g, "");
      
      let configuredAdmin = process.env.ADMIN_WHATSAPP_NUMBER || DEFAULT_ADMIN_WHATSAPP;
      configuredAdmin = String(configuredAdmin).replace(/\D/g, "");
      if (configuredAdmin.length === 10) configuredAdmin = "91" + configuredAdmin;

      const messageText = (message.text?.body || "").trim();
      console.log(`Incoming WhatsApp message from ${cleanSender}: "${messageText}"`);

      const supabaseUrl = process.env.SUPABASE_URL || "https://njsyqosawayoqsftcfpk.supabase.co";
      const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || "sb_publishable_yQv--nQGzo76VwHFkw2rww_CNcU_TQl";

      // 3. Sender Validation: Check if sender is the authorized admin number
      const isAuthorizedAdmin = (cleanSender === configuredAdmin) || 
                                (cleanSender.endsWith(configuredAdmin.slice(-10))) ||
                                (configuredAdmin.endsWith(cleanSender.slice(-10)));

      // 4. Parse Approval Commands: APPROVE, REJECT, REVISION
      const commandRegex = /^(APPROVE|REJECT|REVISION)\s+([A-Z0-9-]+)/i;
      const match = messageText.match(commandRegex);

      if (!isAuthorizedAdmin) {
        console.warn(`Unauthorized approval attempt from phone number: ${cleanSender}`);
        
        // Log unauthorized attempt in approval_logs
        await recordApprovalLog({
          supabaseUrl,
          supabaseKey,
          application_id: match ? match[2].toUpperCase() : "UNKNOWN",
          action: "UNAUTHORIZED_ATTEMPT",
          actioned_by: cleanSender,
          note: `Attempted message: "${messageText}". Unauthorized sender.`
        });

        // Respond with 200 OK to acknowledge receipt to Meta
        return res.status(200).json({ status: "ignored", reason: "Unauthorized admin sender" });
      }

      if (!match) {
        console.log("Message is from admin, but does not match command pattern (APPROVE/REJECT/REVISION APP-ID)");
        return res.status(200).json({ status: "ignored", reason: "Non-command message" });
      }

      const rawAction = match[1].toUpperCase();
      const applicationId = match[2].toUpperCase();

      let newStatus = "PENDING REVIEW";
      if (rawAction === "APPROVE") newStatus = "APPROVED";
      else if (rawAction === "REJECT") newStatus = "REJECTED";
      else if (rawAction === "REVISION") newStatus = "REVISION REQUESTED";

      // 5. Update application status in Supabase Database
      let updateCount = 0;
      let prevStatus = "PENDING REVIEW";

      try {
        // Query current status
        const getRes = await fetch(`${supabaseUrl}/rest/v1/presentations?application_id=eq.${encodeURIComponent(applicationId)}&select=status`, {
          headers: {
            "apikey": supabaseKey,
            "Authorization": `Bearer ${supabaseKey}`
          }
        });
        if (getRes.ok) {
          const recs = await getRes.json();
          if (recs && recs.length > 0) {
            prevStatus = recs[0].status || "PENDING REVIEW";
          }
        }

        // Update presentations table
        const updatePres = await fetch(`${supabaseUrl}/rest/v1/presentations?application_id=eq.${encodeURIComponent(applicationId)}`, {
          method: "PATCH",
          headers: {
            "apikey": supabaseKey,
            "Authorization": `Bearer ${supabaseKey}`,
            "Content-Type": "application/json",
            "Prefer": "return=minimal"
          },
          body: JSON.stringify({
            status: newStatus,
            updated_at: new Date().toISOString()
          })
        });
        if (updatePres.ok) updateCount++;

        // Update carnival_registrations table (for admin panel sync)
        await fetch(`${supabaseUrl}/rest/v1/carnival_registrations?application_id=eq.${encodeURIComponent(applicationId)}`, {
          method: "PATCH",
          headers: {
            "apikey": supabaseKey,
            "Authorization": `Bearer ${supabaseKey}`,
            "Content-Type": "application/json",
            "Prefer": "return=minimal"
          },
          body: JSON.stringify({ status: newStatus })
        });

        // Update presentation_applications table
        await fetch(`${supabaseUrl}/rest/v1/presentation_applications?application_id=eq.${encodeURIComponent(applicationId)}`, {
          method: "PATCH",
          headers: {
            "apikey": supabaseKey,
            "Authorization": `Bearer ${supabaseKey}`,
            "Content-Type": "application/json",
            "Prefer": "return=minimal"
          },
          body: JSON.stringify({ status: newStatus })
        });

      } catch (dbErr) {
        console.error("Database update error:", dbErr);
      }

      // 6. Record action in approval_logs
      await recordApprovalLog({
        supabaseUrl,
        supabaseKey,
        application_id: applicationId,
        action: rawAction,
        actioned_by: cleanSender,
        previous_status: prevStatus,
        new_status: newStatus,
        note: `Updated via WhatsApp incoming webhook command: "${messageText}"`
      });

      // 7. Send confirmation message back to Admin on WhatsApp
      const confirmationText = 
`✅ *Tanur Heritage Application Review Updated*
━━━━━━━━━━━━━━━━━━━━
*Application ID:* ${applicationId}
*Review Action:* ${rawAction}
*New Status:* ${newStatus}
*Reviewed By:* +${cleanSender}
*Timestamp:* ${new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST
━━━━━━━━━━━━━━━━━━━━
The record has been updated in Supabase cloud database.`;

      await sendAdminWhatsAppReply({
        to: cleanSender,
        text: confirmationText
      });

      return res.status(200).json({
        success: true,
        application_id: applicationId,
        action: rawAction,
        new_status: newStatus
      });

    } catch (err) {
      console.error("Webhook POST exception:", err);
      return res.status(200).json({ error: err.message }); // Always 200 for Meta webhook
    }
  }

  return res.status(405).json({ error: "Method not allowed. Use GET or POST." });
}

async function recordApprovalLog({ supabaseUrl, supabaseKey, application_id, action, actioned_by, previous_status, new_status, note }) {
  try {
    await fetch(`${supabaseUrl}/rest/v1/approval_logs`, {
      method: "POST",
      headers: {
        "apikey": supabaseKey,
        "Authorization": `Bearer ${supabaseKey}`,
        "Content-Type": "application/json",
        "Prefer": "return=minimal"
      },
      body: JSON.stringify({
        application_id,
        action,
        actioned_by,
        actioned_at: new Date().toISOString(),
        previous_status: previous_status || null,
        new_status: new_status || null,
        note: note || null
      })
    });
  } catch (e) {
    console.warn("recordApprovalLog error:", e);
  }
}

async function sendAdminWhatsAppReply({ to, text }) {
  const token = process.env.WHATSAPP_CLOUD_API_TOKEN || process.env.META_WHATSAPP_TOKEN;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;

  if (!token || !phoneId) return;

  try {
    const url = `https://graph.facebook.com/${META_GRAPH_VERSION}/${phoneId}/messages`;
    await fetch(url, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "text",
        text: { body: text }
      })
    });
  } catch (e) {
    console.warn("sendAdminWhatsAppReply warning:", e);
  }
}
