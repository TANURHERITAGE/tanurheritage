// Supabase Edge Function: send-presentation-email
// Handles sending email with actual proposal file attachment via Resend API
// Deno runtime

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};

const RESEND_API_URL = "https://api.resend.com/emails";
const MAX_ATTACHMENT_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB Resend attachment limit
const RECIPIENT_EMAIL = "tanurheritage@gmail.com";

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    });
  }

  try {
    const body = await req.json();
    const {
      application_id,
      full_name,
      phone,
      email,
      institution,
      department,
      course,
      presentation_title,
      abstract,
      proposal_path,
      proposal_filename,
      proposal_filesize,
      proposal_mimetype,
      proposal_base64,
      signed_url
    } = body;

    if (!application_id || !full_name || !email) {
      return new Response(
        JSON.stringify({ error: "Missing required fields (application_id, full_name, email)" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const resendApiKey = Deno.env.get("RESEND_API_KEY");
    if (!resendApiKey) {
      return new Response(
        JSON.stringify({
          error: "Resend API key is not configured on the server. Please set RESEND_API_KEY.",
          delivery_status: "failed"
        }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Initialize Supabase Admin Client
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "https://njsyqosawayoqsftcfpk.supabase.co";
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_ANON_KEY") || "";
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Retrieve file bytes
    let fileBuffer: Uint8Array | null = null;
    let fileName = proposal_filename || "proposal_document.pdf";
    let fileType = proposal_mimetype || "application/pdf";
    let fileSize = proposal_filesize || 0;

    // 1. If base64 file passed directly from frontend payload
    if (proposal_base64) {
      const binaryStr = atob(proposal_base64);
      fileBuffer = new Uint8Array(binaryStr.length);
      for (let i = 0; i < binaryStr.length; i++) {
        fileBuffer[i] = binaryStr.charCodeAt(i);
      }
      fileSize = fileBuffer.byteLength;
    } 
    // 2. Or retrieve file from Supabase private storage bucket
    else if (proposal_path) {
      const bucketName = "presentation-proposals";
      const { data, error: downloadError } = await supabase.storage
        .from(bucketName)
        .download(proposal_path);

      if (!downloadError && data) {
        const arrayBuf = await data.arrayBuffer();
        fileBuffer = new Uint8Array(arrayBuf);
        fileSize = fileBuffer.byteLength;
        if (!fileName && proposal_path.includes("/")) {
          fileName = proposal_path.split("/").pop() || fileName;
        }
      } else {
        console.warn("Storage download notice:", downloadError?.message);
      }
    }

    // Generate fresh signed URL if needed as fallback or for record
    let finalSignedUrl = signed_url || "";
    if (!finalSignedUrl && proposal_path) {
      try {
        const { data: signData } = await supabase.storage
          .from("presentation-proposals")
          .createSignedUrl(proposal_path, 60 * 60 * 24 * 7);
        if (signData?.signedUrl) {
          finalSignedUrl = signData.signedUrl;
        }
      } catch (e) {
        console.warn("Signed URL generation warning:", e);
      }
    }

    // Check size limit: Resend attachment limit is 25 MB
    const isExceedingSize = fileSize > MAX_ATTACHMENT_SIZE_BYTES;

    // Email Subject
    const emailSubject = `New Presentation Proposal – ${application_id}`;

    // Email Body format
    let emailBody = 
`NEW PRESENTATION PROPOSAL
Application ID: ${application_id}
Applicant Name: ${full_name}
Phone: ${phone || "N/A"}
Email: ${email}
Institution: ${institution || "N/A"}`;

    if (department && department.trim()) emailBody += `\nDepartment: ${department}`;
    if (course && course.trim()) emailBody += `\nCourse: ${course}`;
    emailBody += `\nPresentation Title: ${presentation_title || "N/A"}`;
    if (abstract && abstract.trim()) emailBody += `\nAbstract: ${abstract}`;
    emailBody += `\nStatus: PENDING REVIEW`;

    const attachments: Array<{ filename: string; content: string; content_type?: string }> = [];

    if (isExceedingSize) {
      emailBody += `\n\nATTACHMENT NOTE:
The attached proposal file '${fileName}' (${(fileSize / (1024 * 1024)).toFixed(2)} MB) exceeds the direct 25 MB email attachment limit.
A secure time-limited download link has been generated to download the document directly from private cloud storage:
${finalSignedUrl}`;
    } else if (fileBuffer && fileBuffer.length > 0) {
      // Encode file bytes to Base64 for Resend attachment
      let binary = "";
      const len = fileBuffer.byteLength;
      for (let i = 0; i < len; i++) {
        binary += String.fromCharCode(fileBuffer[i]);
      }
      const base64Attachment = btoa(binary);

      attachments.push({
        filename: fileName,
        content: base64Attachment,
        content_type: fileType
      });
    } else if (finalSignedUrl) {
      emailBody += `\n\nSECURE PROPOSAL DOWNLOAD LINK:
${finalSignedUrl}`;
    }

    // Send email via Resend API
    const fromAddress = Deno.env.get("RESEND_FROM_EMAIL") || "The Tanur Heritage <proposals@tanurheritage.in>";
    
    // Prepare Resend payload
    const resendPayload: any = {
      from: fromAddress,
      to: [RECIPIENT_EMAIL],
      subject: emailSubject,
      text: emailBody
    };

    if (attachments.length > 0) {
      resendPayload.attachments = attachments;
    }

    let resendRes = await fetch(RESEND_API_URL, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${resendApiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(resendPayload)
    });

    // If custom domain unverified, fallback to onboarding@resend.dev
    if (!resendRes.ok) {
      const errText = await resendRes.text();
      console.warn("First Resend attempt warning:", errText);
      if (errText.includes("validation_error") || errText.includes("domain") || fromAddress !== "onboarding@resend.dev") {
        resendPayload.from = "onboarding@resend.dev";
        resendRes = await fetch(RESEND_API_URL, {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${resendApiKey}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify(resendPayload)
        });
      }
    }

    if (!resendRes.ok) {
      const errorJson = await resendRes.json().catch(() => ({}));
      const errorMessage = errorJson.message || "Failed to send email via Resend";

      // Log failure in Supabase without deleting application
      try {
        await supabase
          .from("carnival_registrations")
          .update({
            email_delivery_status: "failed",
            email_message_id: null
          })
          .eq("application_id", application_id);
      } catch (dbErr) {
        console.warn("DB update warning:", dbErr);
      }

      return new Response(
        JSON.stringify({
          error: errorMessage,
          delivery_status: "failed",
          application_id: application_id,
          signed_url: finalSignedUrl
        }),
        { status: 502, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const resendData = await resendRes.json();
    const messageId = resendData.id || "resend-" + Date.now();
    const deliveryStatus = isExceedingSize ? "fallback_link" : "delivered";

    // Update delivery status in Supabase
    try {
      await supabase
        .from("carnival_registrations")
        .update({
          email_delivery_status: deliveryStatus,
          email_message_id: messageId,
          submission_channel: "gmail"
        })
        .eq("application_id", application_id);

      await supabase
        .from("presentation_applications")
        .update({
          email_delivery_status: deliveryStatus,
          email_message_id: messageId,
          submission_channel: "gmail"
        })
        .eq("application_id", application_id);
    } catch (dbUpdateErr) {
      console.warn("Supabase record update notice:", dbUpdateErr);
    }

    return new Response(
      JSON.stringify({
        success: true,
        message_id: messageId,
        delivery_status: deliveryStatus,
        application_id: application_id,
        recipient: RECIPIENT_EMAIL,
        has_attachment: attachments.length > 0,
        is_exceeding_size: isExceedingSize,
        signed_url: finalSignedUrl
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );

  } catch (error: any) {
    console.error("send-presentation-email exception:", error);
    return new Response(
      JSON.stringify({
        error: error.message || "Internal server error",
        delivery_status: "failed"
      }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
