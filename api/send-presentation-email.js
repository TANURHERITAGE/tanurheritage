/**
 * Vercel Serverless Function - send-presentation-email
 * Sends Call for Presentation application details & attached proposal file to tanurheritage@gmail.com via Resend.
 * Node.js Serverless runtime for Vercel.
 */

const RESEND_API_URL = "https://api.resend.com/emails";
const MAX_ATTACHMENT_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB
const RECIPIENT_EMAIL = "tanurheritage@gmail.com";

export default async function handler(req, res) {
  // CORS support
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "authorization, x-client-info, apikey, content-type");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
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
      signed_url,
      resend_api_key
    } = req.body || {};

    if (!application_id || !full_name || !email) {
      return res.status(400).json({ error: "Missing required fields (application_id, full_name, email)" });
    }

    const resendApiKey = process.env.RESEND_API_KEY || resend_api_key;
    if (!resendApiKey) {
      return res.status(500).json({
        error: "Resend API key is not configured. Please set RESEND_API_KEY in environment variables.",
        delivery_status: "failed",
        application_id
      });
    }

    let fileBuffer = null;
    let fileName = proposal_filename || "proposal_document.pdf";
    let fileType = proposal_mimetype || "application/pdf";
    let fileSize = proposal_filesize || 0;

    // 1. Process base64 file passed from frontend
    if (proposal_base64) {
      fileBuffer = Buffer.from(proposal_base64, 'base64');
      fileSize = fileBuffer.length;
    }
    // 2. Or retrieve from Supabase Storage using service role / anon key
    else if (proposal_path) {
      const supabaseUrl = process.env.SUPABASE_URL || "https://njsyqosawayoqsftcfpk.supabase.co";
      const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || "sb_publishable_yQv--nQGzo76VwHFkw2rww_CNcU_TQl";
      try {
        const downloadUrl = `${supabaseUrl}/storage/v1/object/presentation-proposals/${proposal_path}`;
        const fileRes = await fetch(downloadUrl, {
          headers: {
            "apikey": supabaseKey,
            "Authorization": `Bearer ${supabaseKey}`
          }
        });
        if (fileRes.ok) {
          const ab = await fileRes.arrayBuffer();
          fileBuffer = Buffer.from(ab);
          fileSize = fileBuffer.length;
        }
      } catch (storageErr) {
        console.warn("Storage fetch notice:", storageErr);
      }
    }

    const isExceedingSize = fileSize > MAX_ATTACHMENT_SIZE_BYTES;
    const finalSignedUrl = signed_url || "";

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

    const attachments = [];

    if (isExceedingSize) {
      emailBody += `\n\nATTACHMENT NOTE:
The attached proposal file '${fileName}' (${(fileSize / (1024 * 1024)).toFixed(2)} MB) exceeds the direct 25 MB email attachment limit.
A secure time-limited download link has been generated to download the document directly from private cloud storage:
${finalSignedUrl}`;
    } else if (fileBuffer && fileBuffer.length > 0) {
      attachments.push({
        filename: fileName,
        content: fileBuffer.toString('base64'),
        content_type: fileType
      });
    } else if (finalSignedUrl) {
      emailBody += `\n\nSECURE PROPOSAL DOWNLOAD LINK:
${finalSignedUrl}`;
    }

    const fromAddress = process.env.RESEND_FROM_EMAIL || "The Tanur Heritage <onboarding@resend.dev>";

    const resendPayload = {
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

    // Fallback to onboarding@resend.dev if custom domain is unverified
    if (!resendRes.ok) {
      const errText = await resendRes.text();
      console.warn("Resend attempt 1 response:", errText);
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
      return res.status(502).json({
        error: errorJson.message || "Failed to send email via Resend",
        delivery_status: "failed",
        application_id,
        signed_url: finalSignedUrl
      });
    }

    const resendData = await resendRes.json();
    const messageId = resendData.id || "resend-" + Date.now();
    const deliveryStatus = isExceedingSize ? "fallback_link" : "delivered";

    // Attempt to update Supabase records and log email delivery
    try {
      const supabaseUrl = process.env.SUPABASE_URL || "https://njsyqosawayoqsftcfpk.supabase.co";
      const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || "sb_publishable_yQv--nQGzo76VwHFkw2rww_CNcU_TQl";

      // 1. Log in email_logs table
      fetch(`${supabaseUrl}/rest/v1/email_logs`, {
        method: "POST",
        headers: {
          "apikey": supabaseKey,
          "Authorization": `Bearer ${supabaseKey}`,
          "Content-Type": "application/json",
          "Prefer": "return=minimal"
        },
        body: JSON.stringify({
          application_id,
          recipient: RECIPIENT_EMAIL,
          subject: emailSubject,
          has_attachment: attachments.length > 0,
          attachment_filename: fileName,
          attachment_size: fileSize,
          provider: "resend",
          provider_message_id: messageId,
          delivery_status: deliveryStatus
        })
      }).catch(() => {});

      // 2. Update presentations table
      fetch(`${supabaseUrl}/rest/v1/presentations?application_id=eq.${encodeURIComponent(application_id)}`, {
        method: "PATCH",
        headers: {
          "apikey": supabaseKey,
          "Authorization": `Bearer ${supabaseKey}`,
          "Content-Type": "application/json",
          "Prefer": "return=minimal"
        },
        body: JSON.stringify({
          email_delivery_status: deliveryStatus,
          email_message_id: messageId,
          submission_channel: "gmail",
          updated_at: new Date().toISOString()
        })
      }).catch(() => {});

      // 3. Update carnival_registrations table for admin panel compatibility
      fetch(`${supabaseUrl}/rest/v1/carnival_registrations?application_id=eq.${encodeURIComponent(application_id)}`, {
        method: "PATCH",
        headers: {
          "apikey": supabaseKey,
          "Authorization": `Bearer ${supabaseKey}`,
          "Content-Type": "application/json",
          "Prefer": "return=minimal"
        },
        body: JSON.stringify({
          email_delivery_status: deliveryStatus,
          email_message_id: messageId,
          submission_channel: "gmail"
        })
      }).catch(() => {});

    } catch (dbErr) {
      console.warn("DB update notice:", dbErr);
    }

    return res.status(200).json({
      success: true,
      message_id: messageId,
      delivery_status: deliveryStatus,
      application_id,
      recipient: RECIPIENT_EMAIL,
      has_attachment: attachments.length > 0,
      is_exceeding_size: isExceedingSize,
      signed_url: finalSignedUrl
    });

  } catch (err) {
    console.error("send-presentation-email exception:", err);
    return res.status(500).json({ error: err.message || "Internal server error" });
  }
}
