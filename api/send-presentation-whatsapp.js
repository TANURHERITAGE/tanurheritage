/**
 * Vercel Serverless Function - send-presentation-whatsapp
 * Automated WhatsApp Native Document Delivery via:
 *   1. ECHO WA Messaging Gateway (https://waengine.getecho.co.in/api/v1/send.php) when ECHO_WA_API_KEY is configured.
 *   2. Meta WhatsApp Business Cloud API when WHATSAPP_CLOUD_API_TOKEN & WHATSAPP_PHONE_NUMBER_ID are configured.
 *
 * Delivers the actual proposal file (PDF, DOC, DOCX) directly into the admin WhatsApp chat
 * as a downloadable native document attachment with complete applicant details.
 * ZERO DOWNLOAD LINKS IN CHAT. NO WA.ME LINKS.
 */

const DEFAULT_ADMIN_WHATSAPP = "919605057688";
const META_GRAPH_VERSION = "v18.0";
const DEFAULT_ECHO_API_URL = "https://waengine.getecho.co.in/api/v1/send.php";
const ECHO_BASE64_SAFE_LIMIT = 1400 * 1024; // ~1.4 MB raw -> ~1.87 MB base64 (safely under Echo 2 MB cap)

export default async function handler(req, res) {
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
      echo_api_key,
      whatsapp_token,
      phone_number_id,
      admin_number
    } = req.body || {};

    if (!application_id || !full_name) {
      return res.status(400).json({ error: "Missing required fields: application_id, full_name" });
    }

    const echoApiKey = process.env.ECHO_WA_API_KEY || process.env.WHATSAPP_GATEWAY_API_KEY || echo_api_key;
    const echoApiUrl = process.env.ECHO_WA_API_URL || DEFAULT_ECHO_API_URL;
    const token = process.env.WHATSAPP_CLOUD_API_TOKEN || process.env.META_WHATSAPP_TOKEN || whatsapp_token;
    const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID || phone_number_id;

    let targetAdminNumber = process.env.ADMIN_WHATSAPP_NUMBER || admin_number || DEFAULT_ADMIN_WHATSAPP;
    targetAdminNumber = String(targetAdminNumber).replace(/\D/g, "");
    if (targetAdminNumber.length === 10) {
      targetAdminNumber = "91" + targetAdminNumber;
    }

    const supabaseUrl = process.env.SUPABASE_URL || "https://njsyqosawayoqsftcfpk.supabase.co";
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || "sb_publishable_yQv--nQGzo76VwHFkw2rww_CNcU_TQl";

    const fileName = proposal_filename || "proposal_document.pdf";
    const fileType = normalizeMimeType(fileName, proposal_mimetype);
    let fileBuffer = null;

    // 1. Retrieve proposal file bytes (base64 or private Supabase Storage)
    if (proposal_base64) {
      fileBuffer = Buffer.from(proposal_base64, "base64");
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
          fileBuffer = Buffer.from(await storageRes.arrayBuffer());
        }
      } catch (storageErr) {
        console.warn("Storage retrieval notice:", storageErr);
      }
    }

    if (!fileBuffer || fileBuffer.length === 0) {
      return res.status(400).json({
        success: false,
        delivery_status: "failed",
        application_id,
        error: "No proposal file bytes found. The actual proposal document is required for native WhatsApp attachment delivery."
      });
    }

    const caption =
`NEW PRESENTATION PROPOSAL
Application ID: ${application_id}
Applicant: ${full_name}
Phone: ${phone || "N/A"}
Email: ${email || "N/A"}
Institution: ${institution || "N/A"}${department && department.trim() ? `\nDepartment: ${department.trim()}` : ""}
Presentation Title: ${presentation_title || "N/A"}
Status: PENDING REVIEW`;

    // 2A. Route 1: ECHO WA Messaging Gateway (preferred when ECHO_WA_API_KEY is configured)
    if (echoApiKey) {
      return await deliverViaEcho({
        res,
        echoApiKey,
        echoApiUrl,
        supabaseUrl,
        supabaseKey,
        application_id,
        targetAdminNumber,
        fileBuffer,
        fileName,
        fileType,
        proposal_path,
        signed_url,
        caption
      });
    }

    // 2B. Route 2: Meta WhatsApp Business Cloud API
    if (token && phoneId) {
      return await deliverViaMeta({
        res,
        token,
        phoneId,
        supabaseUrl,
        supabaseKey,
        application_id,
        full_name,
        phone,
        email,
        institution,
        department,
        presentation_title,
        targetAdminNumber,
        fileBuffer,
        fileName,
        fileType,
        caption
      });
    }

    // 2C. Neither gateway configured
    await logWhatsAppActivity({
      supabaseUrl,
      supabaseKey,
      application_id,
      direction: "outbound",
      recipient: targetAdminNumber,
      delivery_status: "failed",
      error_message: "Neither ECHO_WA_API_KEY nor Meta WhatsApp Cloud API credentials are configured in Vercel settings."
    });

    return res.status(503).json({
      success: false,
      error: "WhatsApp delivery credentials (ECHO_WA_API_KEY or Meta Cloud API credentials) are not configured on the server. Application and file are saved securely in Supabase.",
      application_id,
      delivery_status: "pending_configuration"
    });

  } catch (err) {
    console.error("send-presentation-whatsapp exception:", err);
    return res.status(500).json({ error: err.message || "Internal server error" });
  }
}

function normalizeMimeType(fileName, providedMime) {
  if (providedMime && providedMime.trim()) return providedMime.trim();
  const ext = String(fileName || "").split(".").pop().toLowerCase();
  if (ext === "docx") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (ext === "doc") return "application/msword";
  return "application/pdf";
}

/**
 * Generates a short-lived signed URL from private Supabase Storage for large files (>1.4 MB)
 * so Echo Gateway can download the file bytes and send an actual native WhatsApp attachment.
 */
async function createPrivateSignedUrl(supabaseUrl, supabaseKey, proposalPath) {
  if (!proposalPath) return null;
  try {
    const signEndpoint = `${supabaseUrl}/storage/v1/object/sign/presentation-proposals/${encodeURIComponent(proposalPath).replace(/%2F/g, "/")}`;
    const signRes = await fetch(signEndpoint, {
      method: "POST",
      headers: {
        "apikey": supabaseKey,
        "Authorization": `Bearer ${supabaseKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ expiresIn: 3600 })
    });
    if (!signRes.ok) return null;
    const data = await signRes.json();
    return data.signedURL ? `${supabaseUrl}/storage/v1${data.signedURL}` : null;
  } catch (e) {
    return null;
  }
}

async function deliverViaEcho({
  res,
  echoApiKey,
  echoApiUrl,
  supabaseUrl,
  supabaseKey,
  application_id,
  targetAdminNumber,
  fileBuffer,
  fileName,
  fileType,
  proposal_path,
  signed_url,
  caption
}) {
  let echoPayload;
  if (fileBuffer.length <= ECHO_BASE64_SAFE_LIMIT) {
    echoPayload = {
      phone: targetAdminNumber,
      type: "document",
      base64: fileBuffer.toString("base64"),
      mimetype: fileType,
      filename: fileName,
      message: caption
    };
  } else {
    const fetchableUrl = signed_url || (await createPrivateSignedUrl(supabaseUrl, supabaseKey, proposal_path));
    if (!fetchableUrl) {
      const msg = "Proposal file exceeds Echo 2 MB direct upload limit and no storage signed URL could be generated.";
      await logWhatsAppActivity({
        supabaseUrl,
        supabaseKey,
        application_id,
        direction: "outbound",
        recipient: targetAdminNumber,
        delivery_status: "failed",
        error_message: msg
      });
      return res.status(413).json({ success: false, error: msg, application_id, delivery_status: "failed" });
    }
    echoPayload = {
      phone: targetAdminNumber,
      type: "document",
      url: fetchableUrl,
      filename: fileName,
      message: caption
    };
  }

  const sendRes = await fetch(echoApiUrl, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${echoApiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(echoPayload)
  });

  const rawText = await sendRes.text();
  let sendJson = {};
  try {
    sendJson = JSON.parse(rawText);
  } catch (e) {
    sendJson = { raw: rawText };
  }

  const echoFailed = !sendRes.ok || sendJson.error || sendJson.success === false;
  if (echoFailed) {
    const errMsg = sendJson.error || sendJson.message || (`Echo API returned HTTP ${sendRes.status}`);
    await logWhatsAppActivity({
      supabaseUrl,
      supabaseKey,
      application_id,
      direction: "outbound",
      recipient: targetAdminNumber,
      delivery_status: "failed",
      error_message: `Echo delivery failed: ${errMsg}`,
      payload: { provider: "echo", filename: fileName, phone: targetAdminNumber }
    });
    return res.status(502).json({
      success: false,
      provider: "echo",
      error: `WhatsApp Gateway delivery failed: ${errMsg}`,
      application_id,
      delivery_status: "failed"
    });
  }

  const messageId = String(sendJson.queue_id || sendJson.message_id || sendJson.id || ("echo-" + Date.now()));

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

  await logWhatsAppActivity({
    supabaseUrl,
    supabaseKey,
    application_id,
    direction: "outbound",
    recipient: targetAdminNumber,
    message_type: "document",
    message_id: messageId,
    delivery_status: "delivered",
    payload: { provider: "echo", queue_id: sendJson.queue_id || null, filename: fileName }
  });

  return res.status(200).json({
    success: true,
    provider: "echo",
    message_id: messageId,
    queue_id: sendJson.queue_id || messageId,
    delivery_status: "delivered",
    application_id,
    recipient: targetAdminNumber,
    filename: fileName
  });
}

async function deliverViaMeta({
  res,
  token,
  phoneId,
  supabaseUrl,
  supabaseKey,
  application_id,
  full_name,
  phone,
  email,
  institution,
  department,
  presentation_title,
  targetAdminNumber,
  fileBuffer,
  fileName,
  fileType,
  caption
}) {
  const mediaUploadUrl = `https://graph.facebook.com/${META_GRAPH_VERSION}/${phoneId}/media`;
  const blob = new Blob([fileBuffer], { type: fileType });
  const formData = new FormData();
  formData.append("file", blob, fileName);
  formData.append("messaging_product", "whatsapp");
  formData.append("type", fileType);

  const mediaRes = await fetch(mediaUploadUrl, {
    method: "POST",
    headers: { "Authorization": `Bearer ${token}` },
    body: formData
  });

  const mediaJson = await mediaRes.json();
  if (!mediaRes.ok || !mediaJson.id) {
    const mediaUploadError = (mediaJson.error && mediaJson.error.message) || ("Media upload failed with status " + mediaRes.status);
    await logWhatsAppActivity({
      supabaseUrl,
      supabaseKey,
      application_id,
      direction: "outbound",
      recipient: targetAdminNumber,
      delivery_status: "failed",
      error_message: "Meta media upload failed: " + mediaUploadError
    });
    return res.status(502).json({
      success: false,
      provider: "meta",
      error: "Failed to upload document attachment to Meta WhatsApp Cloud API: " + mediaUploadError,
      application_id,
      delivery_status: "failed"
    });
  }

  const mediaId = mediaJson.id;
  const messagesUrl = `https://graph.facebook.com/${META_GRAPH_VERSION}/${phoneId}/messages`;
  const templateName = process.env.WHATSAPP_DOCUMENT_TEMPLATE_NAME;

  const messagePayload = templateName
    ? {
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
              parameters: [{ type: "document", document: { id: mediaId, filename: fileName } }]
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
      }
    : {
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
      provider: "meta",
      error: "Meta WhatsApp delivery failed: " + errMsg,
      application_id,
      delivery_status: "failed"
    });
  }

  const messageId = (sendJson.messages && sendJson.messages[0] && sendJson.messages[0].id) || ("wa-" + Date.now());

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

  await logWhatsAppActivity({
    supabaseUrl,
    supabaseKey,
    application_id,
    direction: "outbound",
    recipient: targetAdminNumber,
    message_type: "document",
    media_id: mediaId,
    message_id: messageId,
    delivery_status: "delivered",
    payload: messagePayload
  });

  return res.status(200).json({
    success: true,
    provider: "meta",
    message_id: messageId,
    media_id: mediaId,
    delivery_status: "delivered",
    application_id,
    recipient: targetAdminNumber,
    filename: fileName
  });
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
