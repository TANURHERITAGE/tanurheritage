/**
 * Vercel Serverless Function - submit-presentation
 * Unified Backend Presentation Submission Endpoint:
 * 1. Validates all form inputs and proposal file
 * 2. Enforces duplicate submission protection
 * 3. Generates sequential Application ID (CFP-2026-XXX)
 * 4. Uploads file to private Supabase Storage (presentation-proposals)
 * 5. Saves record to presentations and carnival_registrations
 * 6. Dispatches to automated WhatsApp or Gmail delivery
 */

import sendWhatsAppHandler from "./send-presentation-whatsapp.js";
import sendEmailHandler from "./send-presentation-email.js";

const DEFAULT_MAX_MB = 500;
const ALLOWED_EXTENSIONS = ["pdf", "doc", "docx"];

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
      full_name,
      phone,
      email,
      institution,
      department,
      course,
      presentation_title,
      abstract,
      proposal_filename,
      proposal_filesize,
      proposal_mimetype,
      proposal_base64,
      submission_channel = "whatsapp"
    } = req.body || {};

    // 1. Validation
    if (!full_name || !full_name.trim()) {
      return res.status(400).json({ error: "Please enter your full name." });
    }
    if (!phone || !phone.trim()) {
      return res.status(400).json({ error: "Please enter your WhatsApp / phone number." });
    }
    if (!email || !/\S+@\S+\.\S+/.test(email)) {
      return res.status(400).json({ error: "Please enter a valid email address." });
    }
    if (!institution || !institution.trim()) {
      return res.status(400).json({ error: "Please enter your institution name." });
    }
    if (!presentation_title || !presentation_title.trim()) {
      return res.status(400).json({ error: "Please enter your presentation title / topic." });
    }
    if (!proposal_base64) {
      return res.status(400).json({ error: "Please attach your proposal document (PDF, DOC, or DOCX)." });
    }

    const fileName = proposal_filename || "proposal_document.pdf";
    const fileExt = fileName.split(".").pop().toLowerCase();
    if (!ALLOWED_EXTENSIONS.includes(fileExt)) {
      return res.status(400).json({ error: `Unsupported file format (.${fileExt}). Please upload PDF, DOC, or DOCX.` });
    }

    const fileBuffer = Buffer.from(proposal_base64, "base64");
    const fileSize = proposal_filesize || fileBuffer.length;
    if (fileSize > DEFAULT_MAX_MB * 1024 * 1024) {
      return res.status(400).json({ error: `File size exceeds the ${DEFAULT_MAX_MB} MB limit.` });
    }

    const supabaseUrl = process.env.SUPABASE_URL || "https://njsyqosawayoqsftcfpk.supabase.co";
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || "sb_publishable_yQv--nQGzo76VwHFkw2rww_CNcU_TQl";

    // 2. Duplicate submission protection (prevent double-clicks within 3 minutes)
    try {
      const cleanPhone = String(phone).replace(/\D/g, "");
      const recentCheckUrl = `${supabaseUrl}/rest/v1/presentations?phone=eq.${encodeURIComponent(cleanPhone)}&presentation_title=eq.${encodeURIComponent(presentation_title.trim())}&select=application_id,created_at&order=created_at.desc&limit=1`;
      const recentRes = await fetch(recentCheckUrl, {
        headers: {
          "apikey": supabaseKey,
          "Authorization": `Bearer ${supabaseKey}`
        }
      });
      if (recentRes.ok) {
        const recentRows = await recentRes.json();
        if (recentRows && recentRows.length > 0) {
          const prevTime = new Date(recentRows[0].created_at).getTime();
          const elapsedMs = Date.now() - prevTime;
          if (elapsedMs < 3 * 60 * 1000) { // Submitted within last 3 minutes
            console.log(`Duplicate submission detected for ${cleanPhone}. Returning existing application ${recentRows[0].application_id}`);
            return res.status(200).json({
              success: true,
              is_duplicate: true,
              application_id: recentRows[0].application_id,
              message: `Application already received (ID: ${recentRows[0].application_id}). Duplicate submission avoided.`
            });
          }
        }
      }
    } catch (dupErr) {
      console.warn("Duplicate check notice:", dupErr);
    }

    // 3. Generate sequential Application ID (CFP-2026-XXX)
    let appId = "CFP-2026-001";
    try {
      const countRes = await fetch(`${supabaseUrl}/rest/v1/presentations?select=application_id&order=created_at.desc&limit=1`, {
        headers: {
          "apikey": supabaseKey,
          "Authorization": `Bearer ${supabaseKey}`
        }
      });
      if (countRes.ok) {
        const rows = await countRes.json();
        if (rows && rows.length > 0 && rows[0].application_id) {
          const match = rows[0].application_id.match(/CFP-2026-(\d+)/i);
          if (match) {
            const nextSeq = parseInt(match[1], 10) + 1;
            appId = `CFP-2026-${String(nextSeq).padStart(3, "0")}`;
          }
        }
      }
    } catch (countErr) {
      appId = `CFP-2026-${Date.now().toString().slice(-3)}`;
    }

    // 4. Upload file to private Supabase Storage bucket 'presentation-proposals'
    const safeBaseName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const storagePath = `proposals/${appId}/${Date.now()}_${safeBaseName}`;

    let uploadOk = false;
    let signedUrl = "";

    try {
      const uploadUrl = `${supabaseUrl}/storage/v1/object/presentation-proposals/${storagePath}`;
      const uploadRes = await fetch(uploadUrl, {
        method: "POST",
        headers: {
          "apikey": supabaseKey,
          "Authorization": `Bearer ${supabaseKey}`,
          "Content-Type": proposal_mimetype || (fileExt === "docx" ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : "application/pdf")
        },
        body: fileBuffer
      });
      if (uploadRes.ok) {
        uploadOk = true;

        // Generate 7-day secure signed URL
        const signUrl = `${supabaseUrl}/storage/v1/object/sign/presentation-proposals/${storagePath}`;
        const signRes = await fetch(signUrl, {
          method: "POST",
          headers: {
            "apikey": supabaseKey,
            "Authorization": `Bearer ${supabaseKey}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ expiresIn: 60 * 60 * 24 * 7 })
        });
        if (signRes.ok) {
          const signData = await signRes.json();
          signedUrl = `${supabaseUrl}/storage/v1${signData.signedURL}`;
        }
      }
    } catch (upErr) {
      console.warn("Storage upload notice:", upErr);
    }

    // 5. Save application in Supabase Database
    const presRecord = {
      application_id: appId,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      programme: "RESEARCH CONCLAVE",
      full_name: full_name.trim(),
      phone: phone.trim(),
      email: email.trim(),
      institution: institution.trim(),
      department: department ? department.trim() : null,
      course: course ? course.trim() : null,
      presentation_title: presentation_title.trim(),
      abstract: abstract ? abstract.trim() : null,
      proposal_path: uploadOk ? storagePath : null,
      proposal_filename: fileName,
      proposal_filesize: fileSize,
      proposal_mimetype: proposal_mimetype,
      signed_url: signedUrl || null,
      signed_url_expires_at: signedUrl ? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString() : null,
      submission_channel: submission_channel,
      status: "PENDING REVIEW"
    };

    try {
      await fetch(`${supabaseUrl}/rest/v1/presentations`, {
        method: "POST",
        headers: {
          "apikey": supabaseKey,
          "Authorization": `Bearer ${supabaseKey}`,
          "Content-Type": "application/json",
          "Prefer": "return=minimal"
        },
        body: JSON.stringify(presRecord)
      });

      // Backward compatibility: sync to carnival_registrations & presentation_applications
      await fetch(`${supabaseUrl}/rest/v1/carnival_registrations`, {
        method: "POST",
        headers: {
          "apikey": supabaseKey,
          "Authorization": `Bearer ${supabaseKey}`,
          "Content-Type": "application/json",
          "Prefer": "return=minimal"
        },
        body: JSON.stringify({
          application_id: appId,
          type: "presentation",
          programme: "RESEARCH CONCLAVE",
          name: full_name.trim(),
          whatsapp: phone.trim(),
          email: email.trim(),
          institution: institution.trim(),
          department: department ? department.trim() : null,
          course: course ? course.trim() : null,
          topic: presentation_title.trim(),
          abstract: abstract ? abstract.trim() : null,
          proposal_files: [{ name: fileName, size: fileSize, signedUrl }],
          proposal_path: storagePath,
          signed_url: signedUrl,
          submission_channel: submission_channel,
          status: "PENDING REVIEW"
        })
      });
    } catch (saveErr) {
      console.warn("Database insert notice:", saveErr);
    }

    // 6. Channel Dispatch
    const dispatchPayload = {
      application_id: appId,
      full_name: full_name.trim(),
      phone: phone.trim(),
      email: email.trim(),
      institution: institution.trim(),
      department: department ? department.trim() : null,
      course: course ? course.trim() : null,
      presentation_title: presentation_title.trim(),
      abstract: abstract ? abstract.trim() : null,
      proposal_path: storagePath,
      proposal_filename: fileName,
      proposal_filesize: fileSize,
      proposal_mimetype: proposal_mimetype,
      proposal_base64: proposal_base64,
      signed_url: signedUrl
    };

    let dispatchResult = null;

    if (submission_channel === "gmail") {
      // Dispatch via Gmail / Resend
      const mockReq = { method: "POST", body: dispatchPayload };
      let emailStatus = 200;
      let emailBodyRes = null;
      const mockRes = {
        setHeader: () => {},
        status: (s) => { emailStatus = s; return mockRes; },
        json: (d) => { emailBodyRes = d; return mockRes; }
      };
      await sendEmailHandler(mockReq, mockRes);
      dispatchResult = emailBodyRes;
    } else {
      // Dispatch via WhatsApp Meta Business Cloud API
      const mockReq = { method: "POST", body: dispatchPayload };
      let waStatus = 200;
      let waBodyRes = null;
      const mockRes = {
        setHeader: () => {},
        status: (s) => { waStatus = s; return mockRes; },
        json: (d) => { waBodyRes = d; return mockRes; }
      };
      await sendWhatsAppHandler(mockReq, mockRes);
      dispatchResult = waBodyRes;
    }

    return res.status(200).json({
      success: true,
      application_id: appId,
      submission_channel: submission_channel,
      filename: fileName,
      filesize: fileSize,
      signed_url: signedUrl,
      delivery: dispatchResult
    });

  } catch (err) {
    console.error("submit-presentation exception:", err);
    return res.status(500).json({ error: err.message || "Internal server error" });
  }
}
