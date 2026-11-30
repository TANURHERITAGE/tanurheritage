import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.38.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const DEFAULT_ADMIN_WHATSAPP = "919605057688";
const DEFAULT_VERIFY_TOKEN = "tanur_heritage_secret_2026";
const META_GRAPH_VERSION = "v18.0";

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const url = new URL(req.url);

  // 1. GET: Handshake verification from Meta
  if (req.method === "GET") {
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");

    const expectedToken = Deno.env.get("WHATSAPP_WEBHOOK_VERIFY_TOKEN") || DEFAULT_VERIFY_TOKEN;

    if (mode === "subscribe" && token === expectedToken && challenge) {
      return new Response(challenge, { status: 200 });
    }
    return new Response(JSON.stringify({ error: "Verification token mismatch" }), { status: 403 });
  }

  // 2. POST: Process incoming admin command
  if (req.method === "POST") {
    try {
      const body = await req.json();
      const message = body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0];

      if (!message) {
        return new Response(JSON.stringify({ status: "acknowledged" }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      }

      const rawSender = message.from || "";
      const cleanSender = String(rawSender).replace(/\D/g, "");

      let configuredAdmin = Deno.env.get("ADMIN_WHATSAPP_NUMBER") || DEFAULT_ADMIN_WHATSAPP;
      configuredAdmin = String(configuredAdmin).replace(/\D/g, "");
      if (configuredAdmin.length === 10) configuredAdmin = "91" + configuredAdmin;

      const messageText = (message.text?.body || "").trim();

      const supabaseUrl = Deno.env.get("SUPABASE_URL") || "https://njsyqosawayoqsftcfpk.supabase.co";
      const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_ANON_KEY") || "sb_publishable_yQv--nQGzo76VwHFkw2rww_CNcU_TQl";
      const supabase = createClient(supabaseUrl, supabaseServiceKey);

      const isAuthorizedAdmin = (cleanSender === configuredAdmin) || 
                                (cleanSender.endsWith(configuredAdmin.slice(-10))) ||
                                (configuredAdmin.endsWith(cleanSender.slice(-10)));

      const commandRegex = /^(APPROVE|REJECT|REVISION)\s+([A-Z0-9-]+)/i;
      const match = messageText.match(commandRegex);

      if (!isAuthorizedAdmin) {
        await supabase.from("approval_logs").insert([{
          application_id: match ? match[2].toUpperCase() : "UNKNOWN",
          action: "UNAUTHORIZED_ATTEMPT",
          actioned_by: cleanSender,
          note: `Attempted command: "${messageText}". Unauthorized sender.`
        }]);
        return new Response(JSON.stringify({ status: "ignored", reason: "Unauthorized" }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      }

      if (!match) {
        return new Response(JSON.stringify({ status: "ignored", reason: "Non-command" }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      }

      const rawAction = match[1].toUpperCase();
      const applicationId = match[2].toUpperCase();

      let newStatus = "PENDING REVIEW";
      if (rawAction === "APPROVE") newStatus = "APPROVED";
      else if (rawAction === "REJECT") newStatus = "REJECTED";
      else if (rawAction === "REVISION") newStatus = "REVISION REQUESTED";

      // Update tables
      await supabase.from("presentations").update({
        status: newStatus,
        updated_at: new Date().toISOString()
      }).eq("application_id", applicationId);

      await supabase.from("carnival_registrations").update({
        status: newStatus
      }).eq("application_id", applicationId);

      await supabase.from("presentation_applications").update({
        status: newStatus
      }).eq("application_id", applicationId);

      // Audit log
      await supabase.from("approval_logs").insert([{
        application_id: applicationId,
        action: rawAction,
        actioned_by: cleanSender,
        actioned_at: new Date().toISOString(),
        new_status: newStatus,
        note: `Updated via WhatsApp incoming webhook command: "${messageText}"`
      }]);

      // Reply back to Admin
      const token = Deno.env.get("WHATSAPP_CLOUD_API_TOKEN") || Deno.env.get("META_WHATSAPP_TOKEN");
      const phoneId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID");

      if (token && phoneId) {
        const replyText = 
`✅ *Tanur Heritage Application Review Updated*
━━━━━━━━━━━━━━━━━━━━
*Application ID:* ${applicationId}
*Review Action:* ${rawAction}
*New Status:* ${newStatus}
*Timestamp:* ${new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST
━━━━━━━━━━━━━━━━━━━━
Status updated in Supabase cloud database.`;

        await fetch(`https://graph.facebook.com/${META_GRAPH_VERSION}/${phoneId}/messages`, {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${token}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to: cleanSender,
            type: "text",
            text: { body: replyText }
          })
        }).catch(() => {});
      }

      return new Response(JSON.stringify({
        success: true,
        application_id: applicationId,
        action: rawAction,
        new_status: newStatus
      }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });

    } catch (err: any) {
      return new Response(JSON.stringify({ error: err.message }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }
  }

  return new Response("Method not allowed", { status: 405 });
});
