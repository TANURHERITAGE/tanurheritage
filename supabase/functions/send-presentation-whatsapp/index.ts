import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.38.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const DEFAULT_ADMIN_WHATSAPP = "919605057688";
const META_GRAPH_VERSION = "v18.0";
const DEFAULT_ECHO_API_URL = "https://waengine.getecho.co.in/api/v1/send.php";
const ECHO_BASE64_SAFE_LIMIT = 1400 * 1024;

function normalizeMimeType(fileName: string, providedMime?: string): string {
  if (providedMime && providedMime.trim()) return providedMime.trim();
  const ext = String(fileName || "").split(".").pop()?.toLowerCase() || "";
  if (ext === "docx") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (ext === "doc") return "application/msword";
  return "application/pdf";
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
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
      proposal_mimetype,
      proposal_base64,
      signed_url,
      echo_api_key,
      whatsapp_token,
      phone_number_id,
      admin_number
    } = await req.json();

    if (!application_id || !full_name) {
      return new Response(
        JSON.stringify({ error: "Missing required fields: application_id, full_name" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const echoApiKey = Deno.env.get("ECHO_WA_API_KEY") || Deno.env.get("WHATSAPP_GATEWAY_API_KEY") || echo_api_key;
    const echoApiUrl = Deno.env.get("ECHO_WA_API_URL") || DEFAULT_ECHO_API_URL;
    const token = Deno.env.get("WHATSAPP_CLOUD_API_TOKEN") || Deno.env.get("META_WHATSAPP_TOKEN") || whatsapp_token;
    const phoneId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") || phone_number_id;

    let targetAdminNumber = Deno.env.get("ADMIN_WHATSAPP_NUMBER") || admin_number || DEFAULT_ADMIN_WHATSAPP;
    targetAdminNumber = String(targetAdminNumber).replace(/\D/g, "");
    if (targetAdminNumber.length === 10) targetAdminNumber = "91" + targetAdminNumber;

    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "https://njsyqosawayoqsftcfpk.supabase.co";
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_ANON_KEY") || "sb_publishable_yQv--nQGzo76VwHFkw2rww_CNcU_TQl";
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    let fileBuffer: Uint8Array | null = null;
    const fileName = proposal_filename || "proposal_document.pdf";
    const fileType = normalizeMimeType(fileName, proposal_mimetype);

    if (proposal_base64) {
      const binaryString = atob(proposal_base64);
      fileBuffer = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        fileBuffer[i] = binaryString.charCodeAt(i);
      }
    } else if (proposal_path) {
      const { data: fileData, error: dlErr } = await supabase.storage
        .from("presentation-proposals")
        .download(proposal_path);
      if (!dlErr && fileData) {
        fileBuffer = new Uint8Array(await fileData.arrayBuffer());
      }
    }

    if (!fileBuffer || fileBuffer.length === 0) {
      return new Response(
        JSON.stringify({
          success: false,
          delivery_status: "failed",
          application_id,
          error: "No proposal file bytes found. The actual proposal document is required for native WhatsApp attachment delivery."
        }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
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

    // Route 1: ECHO WA Messaging Gateway
    if (echoApiKey) {
      let echoPayload: any;
      if (fileBuffer.length <= ECHO_BASE64_SAFE_LIMIT) {
        echoPayload = {
          phone: targetAdminNumber,
          type: "document",
          base64: proposal_base64 || uint8ToBase64(fileBuffer),
          mimetype: fileType,
          filename: fileName,
          message: caption
        };
      } else {
        let fetchableUrl = signed_url || null;
        if (!fetchableUrl && proposal_path) {
          const { data: signData } = await supabase.storage
            .from("presentation-proposals")
            .createSignedUrl(proposal_path, 3600);
          fetchableUrl = signData?.signedUrl || null;
        }
        if (!fetchableUrl) {
          const msg = "Proposal file exceeds Echo 2 MB direct upload limit and no storage signed URL could be generated.";
          await supabase.from("whatsapp_logs").insert({
            application_id,
            direction: "outbound",
            recipient: targetAdminNumber,
            delivery_status: "failed",
            error_message: msg
          });
          return new Response(
            JSON.stringify({ success: false, error: msg, application_id, delivery_status: "failed" }),
            { status: 413, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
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
      let sendJson: any = {};
      try {
        sendJson = JSON.parse(rawText);
      } catch {
        sendJson = { raw: rawText };
      }

      if (!sendRes.ok || sendJson.error || sendJson.success === false) {
        const errMsg = sendJson.error || sendJson.message || (`Echo API returned HTTP ${sendRes.status}`);
        await supabase.from("whatsapp_logs").insert({
          application_id,
          direction: "outbound",
          recipient: targetAdminNumber,
          delivery_status: "failed",
          error_message: `Echo delivery failed: ${errMsg}`,
          payload: { provider: "echo", filename: fileName, phone: targetAdminNumber }
        });
        return new Response(
          JSON.stringify({
            success: false,
            provider: "echo",
            error: `WhatsApp Gateway delivery failed: ${errMsg}`,
            application_id,
            delivery_status: "failed"
          }),
          { status: 502, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      const messageId = String(sendJson.queue_id || sendJson.message_id || sendJson.id || ("echo-" + Date.now()));

      await supabase.from("presentations").update({
        whatsapp_status: "delivered",
        whatsapp_message_id: messageId,
        updated_at: new Date().toISOString()
      }).eq("application_id", application_id);

      await supabase.from("carnival_registrations").update({
        whatsapp_status: "delivered",
        whatsapp_message_id: messageId
      }).eq("application_id", application_id);

      await supabase.from("whatsapp_logs").insert({
        application_id,
        direction: "outbound",
        recipient: targetAdminNumber,
        message_type: "document",
        message_id: messageId,
        delivery_status: "delivered",
        payload: { provider: "echo", queue_id: sendJson.queue_id || null, filename: fileName }
      });

      return new Response(
        JSON.stringify({
          success: true,
          provider: "echo",
          message_id: messageId,
          queue_id: sendJson.queue_id || messageId,
          delivery_status: "delivered",
          application_id,
          recipient: targetAdminNumber,
          filename: fileName
        }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Route 2: Meta WhatsApp Cloud API
    if (!token || !phoneId) {
      await supabase.from("whatsapp_logs").insert({
        application_id,
        direction: "outbound",
        recipient: targetAdminNumber,
        delivery_status: "failed",
        error_message: "Neither ECHO_WA_API_KEY nor Meta Cloud API credentials configured."
      });

      return new Response(
        JSON.stringify({
          success: false,
          error: "WhatsApp delivery credentials (ECHO_WA_API_KEY or Meta Cloud API credentials) not configured.",
          application_id,
          delivery_status: "pending_configuration"
        }),
        { status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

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
      const mediaUploadError = (mediaJson.error && mediaJson.error.message) || ("Media upload failed with HTTP " + mediaRes.status);
      await supabase.from("whatsapp_logs").insert({
        application_id,
        direction: "outbound",
        recipient: targetAdminNumber,
        delivery_status: "failed",
        error_message: "Meta media upload failed: " + mediaUploadError
      });

      return new Response(
        JSON.stringify({
          success: false,
          error: "Failed to upload document attachment to Meta WhatsApp Cloud API: " + mediaUploadError,
          application_id,
          delivery_status: "failed"
        }),
        { status: 502, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const mediaId = mediaJson.id;
    const messagesUrl = `https://graph.facebook.com/${META_GRAPH_VERSION}/${phoneId}/messages`;
    const templateName = Deno.env.get("WHATSAPP_DOCUMENT_TEMPLATE_NAME");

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
      await supabase.from("whatsapp_logs").insert({
        application_id,
        direction: "outbound",
        recipient: targetAdminNumber,
        delivery_status: "failed",
        error_message: errMsg,
        payload: messagePayload
      });

      return new Response(
        JSON.stringify({
          success: false,
          error: "Meta WhatsApp delivery failed: " + errMsg,
          application_id,
          delivery_status: "failed"
        }),
        { status: 502, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const messageId = (sendJson.messages && sendJson.messages[0] && sendJson.messages[0].id) || ("wa-" + Date.now());

    await supabase.from("presentations").update({
      whatsapp_status: "delivered",
      whatsapp_message_id: messageId,
      updated_at: new Date().toISOString()
    }).eq("application_id", application_id);

    await supabase.from("carnival_registrations").update({
      whatsapp_status: "delivered",
      whatsapp_message_id: messageId
    }).eq("application_id", application_id);

    await supabase.from("whatsapp_logs").insert({
      application_id,
      direction: "outbound",
      recipient: targetAdminNumber,
      message_type: "document",
      media_id: mediaId,
      message_id: messageId,
      delivery_status: "delivered",
      payload: messagePayload
    });

    return new Response(
      JSON.stringify({
        success: true,
        provider: "meta",
        message_id: messageId,
        media_id: mediaId,
        delivery_status: "delivered",
        application_id,
        recipient: targetAdminNumber,
        filename: fileName
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );

  } catch (err: any) {
    return new Response(
      JSON.stringify({ error: err.message || "Internal server error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
