/**
 * Vercel Serverless Function - send-presentation-whatsapp
 * Automated WhatsApp Document Delivery via Meta WhatsApp Business Cloud API.
 * Uploads proposal file bytes to Meta Media API and delivers the actual document attachment
 * to the configured admin WhatsApp number with complete applicant details.
 */

const DEFAULT_ADMIN_WHATSAPP = "919605057688";
const META_GRAPH_VERSION = "v18.0";

export default async function handler(req, res) {
  // CORS configuration
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "authorization, x-client-info, apikey, content-type");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed. Use POST." });
  }

  try {
    const {
      application_id,
      full_name,
      phone,
      email,
      institution,
      department,
      presentation_title,
      proposal_path,
      proposal_filename,
      proposal_filesize,
      proposal_mimetype,
      proposal_base64,
      signed_url,
      whatsapp_token,
      phone_number_id,
      admin_number
    } = req.body || {};

    if (!application_id || !full_name) {
      return res.status(400).json({ error: "Missing required fields: application_id, full_name" });
    }

    const token = process.env.WHATSAPP_CLOUD_API_TOKEN || process.env.META_WHATSAPP_TOKEN || whatsapp_token;
    const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID || phone_number_id;
    let targetAdminNumber = process.env.ADMIN_WHATSAPP_NUMBER || admin_number || DEFAULT_ADMIN_WHATSAPP;
    // Clean target number: keep only digits
    targetAdminNumber = String(targetAdminNumber).replace(/\D/g, "");
    if (targetAdminNumber.length === 10) {
      targetAdminNumber = "91" + targetAdminNumber;
    }

    const supabaseUrl = process.env.SUPABASE_URL || "https://njsyqosawayoqsftcfpk.supabase.co";
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || "sb_publishable_yQv--nQGzo76VwHFkw2rww_CNcU_TQl";

    let fileBuffer = null;
    let fileName = proposal_filename || "proposal_document.pdf";
    let fileType = proposal_mimetype || "application/pdf";
    let fileSize = proposal_filesize || 0;

    // 1. Process proposal file bytes
    if (proposal_base64) {
      fileBuffer = Buffer.from(proposal_base64, "base64");
      fileSize = fileBuffer.length;
    } else if (proposal_path) {
      try {
        const downloadUrl = `${supabaseUrl}/storage/v1/object/presentation-proposals/${encodeURIComponent(proposal_path)}`;
        const storageRes = await fetch(downloadUrl, {
          headers: {
            "apikey": supabaseKey,
            "Authorization": `Bearer ${supabaseKey}`
          }
        });
        if (storageRes.ok) {
          const ab = await storageRes.arrayBuffer();
          fileBuffer = Buffer.from(ab);
          fileSize = fileBuffer.length;
        }
      } catch (storageErr) {
        console.warn("Storage retrieval notice:", storageErr);
      }
    }

    // Message Caption / Body Format matching exact requirement
    const caption = 
`NEW PRESENTATION PROPOSAL
Application ID: ${application_id}
Applicant: ${full_name}
Phone: ${phone || "N/A"}
Email: ${email || "N/A"}
Institution: ${institution || "N/A"}${department && department.trim() ? `\nDepartment: ${department.trim()}` : ""}
Presentation Title: ${presentation_title || "N/A"}
Status: PENDING REVIEW`;

    // 2. Check if Meta WhatsApp Cloud API credentials are provided
    if (!token || !phoneId) {
      console.warn("Meta WhatsApp Cloud API credentials not configured (WHATSAPP_CLOUD_API_TOKEN or WHATSAPP_PHONE_NUMBER_ID missing).");
      
      // Log missing credentials in whatsapp_logs
      await logWhatsAppActivity({
        supabaseUrl,
        supabaseKey,
        application_id,
        direction: "outbound",
        recipient: targetAdminNumber,
        delivery_status: "failed",
        error_message: "WHATSAPP_CLOUD_API_TOKEN or WHATSAPP_PHONE_NUMBER_ID environment variables are not configured in Vercel/Supabase settings."
      });

      return res.status(200).json({
        success: false,
        warning: "Meta WhatsApp credentials not configured on server",
        application_id,
        delivery_status: "pending_configuration",
        signed_url: signed_url || null,
        message: "Application was securely saved to database. Automated WhatsApp delivery requires WHATSAPP_CLOUD_API_TOKEN and WHATSAPP_PHONE_NUMBER_ID."
      });
    }

    // 3. Step A: Upload file bytes to Meta WhatsApp Media Endpoint
    let mediaId = null;
    let mediaUploadError = null;

    if (fileBuffer && fileBuffer.length > 0) {
      try {
        const mediaUploadUrl = `https://graph.facebook.com/${META_GRAPH_VERSION}/${phoneId}/media`;
        const blob = new Blob([fileBuffer], { type: fileType });
        const formData = new FormData();
        formData.append("file", blob, fileName);
        formData.append("messaging_product", "whatsapp");
        formData.append("type", fileType);

        const mediaRes = await fetch(mediaUploadUrl, {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${token}`
          },
          body: formData
        });

        const mediaJson = await mediaRes.json();
        if (mediaRes.ok && mediaJson.id) {
          mediaId = mediaJson.id;
        } else {
          mediaUploadError = mediaJson.error ? mediaJson.error.message : "Media upload returned status " + mediaRes.status;
          console.warn("Meta media upload warning:", mediaUploadError);
        }
      } catch (mErr) {
        mediaUploadError = mErr.message || "Failed to upload media to Meta";
        console.warn("Media upload exception:", mErr);
      }
    }

    // 4. Step B: Send WhatsApp Message to Admin
    const messagesUrl = `https://graph.facebook.com/${META_GRAPH_VERSION}/${phoneId}/messages`;
    let messagePayload = null;
    const templateName = process.env.WHATSAPP_DOCUMENT_TEMPLATE_NAME;

    // Option 1: Template message with document header (if approved template is configured)
    if (templateName && mediaId) {
      messagePayload = {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: targetAdminNumber,
        type: "template",
        template: {
          name: templateName,
          language: { code: "en" },
          components: [
            {
              type: "header",
              parameters: [
                {
                  type: "document",
                  document: {
                    id: mediaId,
                    filename: fileName
                  }
                }
              ]
            },
            {
              type: "body",
              parameters: [
                { type: "text", text: application_id },
                { type: "text", text: full_name },
                { type: "text", text: phone || "N/A" },
                { type: "text", text: email || "N/A" },
                { type: "text", text: institution || "N/A" },
                { type: "text", text: department || "N/A" },
                { type: "text", text: presentation_title || "N/A" }
              ]
            }
          ]
        }
      };
    }
    // Option 2: Direct Document message with media ID
    else if (mediaId) {
      messagePayload = {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: targetAdminNumber,
        type: "document",
        document: {
          id: mediaId,
          filename: fileName,
          caption: caption
        }
      };
    }
    // Option 3: Document message with secure link fallback
    else if (signed_url) {
      messagePayload = {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: targetAdminNumber,
        type: "document",
        document: {
          link: signed_url,
          filename: fileName,
          caption: caption
        }
      };
    }
    // Option 4: Text message fallback if document attachment could not be constructed
    else {
      messagePayload = {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: targetAdminNumber,
        type: "text",
        text: {
          body: caption
        }
      };
    }

    const sendRes = await fetch(messagesUrl, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(messagePayload)
    });

    const sendJson = await sendRes.json();

    if (!sendRes.ok) {
      const errMsg = (sendJson.error && sendJson.error.message) || ("Meta API returned HTTP " + sendRes.status);
      console.error("Meta WhatsApp send failed:", errMsg);

      // Log failure in whatsapp_logs
      await logWhatsAppActivity({
        supabaseUrl,
        supabaseKey,
        application_id,
        direction: "outbound",
        recipient: targetAdminNumber,
        delivery_status: "failed",
        error_message: errMsg,
        payload: messagePayload
      });

      return res.status(502).json({
        success: false,
        error: errMsg,
        application_id,
        delivery_status: "failed",
        signed_url: signed_url || null
      });
    }

    const messageId = (sendJson.messages && sendJson.messages[0] && sendJson.messages[0].id) || ("wa-" + Date.now());

    // 5. Update presentations and carnival_registrations in Supabase
    try {
      await updatePresentationWhatsAppStatus({
        supabaseUrl,
        supabaseKey,
        application_id,
        whatsapp_status: "delivered",
        whatsapp_message_id: messageId
      });
    } catch (dbErr) {
      console.warn("DB WhatsApp status update warning:", dbErr);
    }

    // 6. Log success in whatsapp_logs
    await logWhatsAppActivity({
      supabaseUrl,
      supabaseKey,
      application_id,
      direction: "outbound",
      recipient: targetAdminNumber,
      message_type: mediaId ? "document" : "text",
      media_id: mediaId,
      message_id: messageId,
      delivery_status: "delivered",
      payload: messagePayload
    });

    return res.status(200).json({
      success: true,
      message_id: messageId,
      media_id: mediaId,
      delivery_status: "delivered",
      application_id,
      recipient: targetAdminNumber,
      filename: fileName
    });

  } catch (err) {
    console.error("send-presentation-whatsapp exception:", err);
    return res.status(500).json({ error: err.message || "Internal server error" });
  }
}

async function logWhatsAppActivity({ supabaseUrl, supabaseKey, application_id, direction, recipient, sender, message_type, media_id, message_id, delivery_status, error_message, payload }) {
  try {
    await fetch(`${supabaseUrl}/rest/v1/whatsapp_logs`, {
      method: "POST",
      headers: {
        "apikey": supabaseKey,
        "Authorization": `Bearer ${supabaseKey}`,
        "Content-Type": "application/json",
        "Prefer": "return=minimal"
      },
      body: JSON.stringify({
        application_id,
        direction: direction || "outbound",
        recipient: recipient || null,
        sender: sender || null,
        message_type: message_type || "document",
        media_id: media_id || null,
        message_id: message_id || null,
        delivery_status: delivery_status || "delivered",
        error_message: error_message || null,
        payload: payload || {}
      })
    });
  } catch (e) {
    console.warn("logWhatsAppActivity error:", e);
  }
}

async function updatePresentationWhatsAppStatus({ supabaseUrl, supabaseKey, application_id, whatsapp_status, whatsapp_message_id }) {
  // Update presentations
  fetch(`${supabaseUrl}/rest/v1/presentations?application_id=eq.${encodeURIComponent(application_id)}`, {
    method: "PATCH",
    headers: {
      "apikey": supabaseKey,
      "Authorization": `Bearer ${supabaseKey}`,
      "Content-Type": "application/json",
      "Prefer": "return=minimal"
    },
    body: JSON.stringify({
      whatsapp_status,
      whatsapp_message_id,
      updated_at: new Date().toISOString()
    })
  }).catch(() => {});

  // Update carnival_registrations for backward compatibility with admin panel
  fetch(`${supabaseUrl}/rest/v1/carnival_registrations?application_id=eq.${encodeURIComponent(application_id)}`, {
    method: "PATCH",
    headers: {
      "apikey": supabaseKey,
      "Authorization": `Bearer ${supabaseKey}`,
      "Content-Type": "application/json",
      "Prefer": "return=minimal"
    },
    body: JSON.stringify({
      whatsapp_status,
      whatsapp_message_id
    })
  }).catch(() => {});
}
