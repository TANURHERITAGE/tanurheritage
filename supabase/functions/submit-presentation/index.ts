import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.38.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const ALLOWED_EXTENSIONS = ["pdf", "doc", "docx"];

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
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
    } = await req.json();

    if (!full_name || !phone || !email || !institution || !presentation_title || !proposal_base64) {
      return new Response(
        JSON.stringify({ error: "Missing required fields." }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const fileName = proposal_filename || "proposal_document.pdf";
    const fileExt = fileName.split(".").pop()?.toLowerCase() || "pdf";
    if (!ALLOWED_EXTENSIONS.includes(fileExt)) {
      return new Response(
        JSON.stringify({ error: `Unsupported format (.${fileExt}). Please upload PDF, DOC, or DOCX.` }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "https://njsyqosawayoqsftcfpk.supabase.co";
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_ANON_KEY") || "sb_publishable_yQv--nQGzo76VwHFkw2rww_CNcU_TQl";
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Duplicate check
    const cleanPhone = String(phone).replace(/\D/g, "");
    const { data: recentRows } = await supabase
      .from("presentations")
      .select("application_id, created_at")
      .eq("phone", cleanPhone)
      .eq("presentation_title", presentation_title.trim())
      .order("created_at", { ascending: false })
      .limit(1);

    if (recentRows && recentRows.length > 0) {
      const elapsed = Date.now() - new Date(recentRows[0].created_at).getTime();
      if (elapsed < 3 * 60 * 1000) {
        return new Response(
          JSON.stringify({
            success: true,
            is_duplicate: true,
            application_id: recentRows[0].application_id,
            message: "Application already received."
          }),
          { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
    }

    // Generate Application ID (CFP-2026-XXX)
    let appId = "CFP-2026-001";
    const { data: lastRows } = await supabase
      .from("presentations")
      .select("application_id")
      .order("created_at", { ascending: false })
      .limit(1);

    if (lastRows && lastRows.length > 0 && lastRows[0].application_id) {
      const match = lastRows[0].application_id.match(/CFP-2026-(\d+)/i);
      if (match) {
        const nextSeq = parseInt(match[1], 10) + 1;
        appId = `CFP-2026-${String(nextSeq).padStart(3, "0")}`;
      }
    }

    // Process file upload
    const binaryString = atob(proposal_base64);
    const fileBytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      fileBytes[i] = binaryString.charCodeAt(i);
    }

    const safeBaseName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const storagePath = `proposals/${appId}/${Date.now()}_${safeBaseName}`;

    await supabase.storage.from("presentation-proposals").upload(storagePath, fileBytes, {
      contentType: proposal_mimetype || "application/pdf",
      upsert: true
    });

    const { data: signData } = await supabase.storage
      .from("presentation-proposals")
      .createSignedUrl(storagePath, 60 * 60 * 24 * 7);

    const signedUrl = signData?.signedUrl || "";

    // Save record
    await supabase.from("presentations").insert([{
      application_id: appId,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      programme: "RESEARCH CONCLAVE",
      full_name: full_name.trim(),
      phone: cleanPhone,
      email: email.trim(),
      institution: institution.trim(),
      department: department?.trim() || null,
      course: course?.trim() || null,
      presentation_title: presentation_title.trim(),
      abstract: abstract?.trim() || null,
      proposal_path: storagePath,
      proposal_filename: fileName,
      proposal_filesize: fileBytes.byteLength,
      proposal_mimetype: proposal_mimetype,
      signed_url: signedUrl,
      signed_url_expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      submission_channel: submission_channel,
      status: "PENDING REVIEW"
    }]);

    await supabase.from("carnival_registrations").insert([{
      application_id: appId,
      type: "presentation",
      programme: "RESEARCH CONCLAVE",
      name: full_name.trim(),
      whatsapp: cleanPhone,
      email: email.trim(),
      institution: institution.trim(),
      department: department?.trim() || null,
      course: course?.trim() || null,
      topic: presentation_title.trim(),
      proposal_files: [{ name: fileName, size: fileBytes.byteLength, signedUrl }],
      proposal_path: storagePath,
      signed_url: signedUrl,
      submission_channel: submission_channel,
      status: "PENDING REVIEW"
    }]);

    return new Response(
      JSON.stringify({
        success: true,
        application_id: appId,
        submission_channel: submission_channel,
        filename: fileName,
        signed_url: signedUrl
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
