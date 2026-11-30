/**
 * Supabase Client Integration for The Tanur Heritage
 * Handles cloud database storage for registrations and private storage bucket for presentation proposals.
 */

window.TANUR_SUPABASE_CONFIG = window.TANUR_SUPABASE_CONFIG || {
  url: 'https://njsyqosawayoqsftcfpk.supabase.co',
  anonKey: 'sb_publishable_yQv--nQGzo76VwHFkw2rww_CNcU_TQl',
  bucketName: 'presentation-proposals', // Private bucket
  legacyBucketName: 'proposals',
  tableName: 'carnival_registrations',
  presTableName: 'presentation_applications'
};

var _supabaseClientInstance = null;

function getSupabaseClient() {
  if (_supabaseClientInstance) return _supabaseClientInstance;
  var cfg = window.TANUR_SUPABASE_CONFIG || {};
  if (!cfg.url || !cfg.anonKey) {
    return null;
  }
  if (typeof window.supabase !== 'undefined' && typeof window.supabase.createClient === 'function') {
    _supabaseClientInstance = window.supabase.createClient(cfg.url, cfg.anonKey);
    return _supabaseClientInstance;
  }
  return null;
}

/**
 * Generate sequential Application ID (e.g. CFP-2026-001)
 * Queries Supabase database for count or generates timestamp-based sequential ID.
 * @returns {Promise<string>}
 */
async function generatePresentationApplicationId() {
  var client = getSupabaseClient();
  var defaultPrefix = 'CFP-2026-';
  try {
    if (client) {
      var res = await client
        .from('carnival_registrations')
        .select('id, application_id', { count: 'exact' })
        .eq('type', 'presentation');

      var count = (res && res.count != null) ? res.count + 1 : 1;
      var numStr = ('000' + count).slice(-3);
      return defaultPrefix + numStr;
    }
  } catch (err) {
    console.warn('Count query notice:', err);
  }
  // Fallback generation based on current time
  var seed = (Date.now() % 1000);
  return defaultPrefix + ('000' + seed).slice(-3);
}

/**
 * Upload proposal file to private Supabase Storage Bucket ('presentation-proposals')
 * and generate a secure time-limited signed download URL.
 * @param {File} file
 * @param {string} prefix
 * @param {number} expirySeconds Defaults to 7 days (604800s)
 * @returns {Promise<{name: string, size: number, path: string, signedUrl: string, url: string, expiresAt: string}|null>}
 */
async function uploadProposalFileToSupabase(file, prefix, expirySeconds) {
  var client = getSupabaseClient();
  if (!client || !file) return null;

  try {
    var bucket = (window.TANUR_SUPABASE_CONFIG && window.TANUR_SUPABASE_CONFIG.bucketName) || 'presentation-proposals';
    var cleanPrefix = (prefix || 'proposal').replace(/[^a-zA-Z0-9_-]/g, '_');
    var timestamp = Date.now();
    var safeFileName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    var filePath = cleanPrefix + '/' + timestamp + '_' + safeFileName;
    var expiresIn = expirySeconds || (7 * 24 * 60 * 60); // 7 days in seconds

    // 1. Upload to private bucket
    var uploadRes = await client.storage
      .from(bucket)
      .upload(filePath, file, {
        cacheControl: '3600',
        upsert: false
      });

    // Fallback to legacy bucket if private bucket creation policy is not applied yet
    if (uploadRes.error) {
      console.warn('Upload to primary bucket (' + bucket + ') failed: ' + uploadRes.error.message + ', trying fallback...');
      var legacyBucket = (window.TANUR_SUPABASE_CONFIG && window.TANUR_SUPABASE_CONFIG.legacyBucketName) || 'proposals';
      uploadRes = await client.storage
        .from(legacyBucket)
        .upload(filePath, file, {
          cacheControl: '3600',
          upsert: false
        });
      if (!uploadRes.error) {
        bucket = legacyBucket;
      }
    }

    if (uploadRes.error) {
      console.warn('Supabase file upload error:', uploadRes.error.message);
      return null;
    }

    // 2. Generate secure signed URL from Supabase Storage
    var signedUrl = '';
    var expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();

    try {
      var signedRes = await client.storage
        .from(bucket)
        .createSignedUrl(filePath, expiresIn);

      if (signedRes && signedRes.data && signedRes.data.signedUrl) {
        signedUrl = signedRes.data.signedUrl;
      }
    } catch (signErr) {
      console.warn('Signed URL generation exception:', signErr);
    }

    // Fallback to public URL if signed URL could not be generated
    if (!signedUrl) {
      var pub = client.storage.from(bucket).getPublicUrl(filePath);
      signedUrl = (pub && pub.data && pub.data.publicUrl) || '';
    }

    return {
      name: file.name,
      size: file.size,
      path: filePath,
      bucket: bucket,
      signedUrl: signedUrl,
      url: signedUrl,
      expiresAt: expiresAt
    };
  } catch (err) {
    console.warn('Supabase storage exception:', err);
    return null;
  }
}

/**
 * Generate a fresh secure signed download URL for an existing storage path
 * @param {string} filePath
 * @param {string} bucketName
 * @param {number} expirySeconds
 * @returns {Promise<string|null>}
 */
async function generateFreshSignedUrl(filePath, bucketName, expirySeconds) {
  var client = getSupabaseClient();
  if (!client || !filePath) return null;
  var bucket = bucketName || (window.TANUR_SUPABASE_CONFIG && window.TANUR_SUPABASE_CONFIG.bucketName) || 'presentation-proposals';
  var expiresIn = expirySeconds || (7 * 24 * 60 * 60);

  try {
    var res = await client.storage.from(bucket).createSignedUrl(filePath, expiresIn);
    if (res && res.data && res.data.signedUrl) {
      return res.data.signedUrl;
    }
  } catch (e) {
    console.warn('Fresh signed URL exception:', e);
  }
  return null;
}

/**
 * Save registration record to Supabase Database
 * @param {Object} regData
 * @returns {Promise<Object|null>}
 */
async function saveRegistrationToSupabase(regData) {
  var client = getSupabaseClient();
  if (!client) return null;

  try {
    var table = (window.TANUR_SUPABASE_CONFIG && window.TANUR_SUPABASE_CONFIG.tableName) || 'carnival_registrations';
    var payload = {
      application_id: regData.application_id || regData.applicationId || null,
      type: regData.type || 'participant',
      programme: regData.programme || 'RESEARCH CONCLAVE',
      name: regData.name || regData.full_name || '',
      whatsapp: regData.whatsapp || regData.phone || '',
      email: regData.email || '',
      institution: regData.institution || '',
      department: regData.department || null,
      course: regData.course || null,
      topic: regData.topic || regData.presentation_title || null,
      abstract: regData.abstract || null,
      proposal_files: regData.proposal_files || (regData.files ? regData.files : []),
      proposal_path: regData.proposal_path || (regData.proposal_files && regData.proposal_files[0] ? regData.proposal_files[0].path : null),
      signed_url: regData.signed_url || regData.signedUrl || null,
      signed_url_expires_at: regData.signed_url_expires_at || regData.expiresAt || null,
      submission_channel: regData.submission_channel || regData.channel || 'whatsapp',
      email_delivery_status: regData.email_delivery_status || 'pending',
      email_message_id: regData.email_message_id || null,
      status: regData.status || 'PENDING REVIEW'
    };

    var res = await client.from(table).insert([payload]).select();
    if (res.error) {
      console.warn('Supabase insert error (' + table + '):', res.error.message);
      // If error might be due to missing columns, retry with minimal core fields
      var fallbackPayload = {
        type: payload.type,
        programme: payload.programme,
        name: payload.name,
        whatsapp: payload.whatsapp,
        email: payload.email,
        institution: payload.institution,
        topic: payload.topic,
        proposal_files: payload.proposal_files,
        status: payload.status
      };
      var retryRes = await client.from(table).insert([fallbackPayload]).select();
      if (!retryRes.error) {
        return retryRes.data && retryRes.data[0] ? retryRes.data[0] : true;
      }
      return null;
    }

    // Also attempt to save into dedicated presentation_applications table if it's a presentation
    if (payload.type === 'presentation') {
      try {
        var presPayload = {
          application_id: payload.application_id || ('CFP-2026-' + Date.now().toString().slice(-3)),
          programme: payload.programme,
          full_name: payload.name,
          phone: payload.whatsapp,
          email: payload.email,
          institution: payload.institution,
          department: payload.department || '',
          course: payload.course || '',
          presentation_title: payload.topic || '',
          abstract: payload.abstract || '',
          proposal_path: payload.proposal_path,
          signed_url: payload.signed_url,
          signed_url_expires_at: payload.signed_url_expires_at,
          submission_channel: payload.submission_channel,
          email_delivery_status: payload.email_delivery_status,
          email_message_id: payload.email_message_id,
          status: payload.status
        };
        await client.from('presentation_applications').insert([presPayload]);
        // Also insert into presentations table
        await client.from('presentations').insert([{
          application_id: presPayload.application_id,
          programme: presPayload.programme,
          full_name: presPayload.full_name,
          phone: presPayload.phone,
          email: presPayload.email,
          institution: presPayload.institution,
          department: presPayload.department,
          presentation_title: presPayload.presentation_title,
          proposal_path: presPayload.proposal_path,
          signed_url: presPayload.signed_url,
          signed_url_expires_at: presPayload.signed_url_expires_at,
          submission_channel: presPayload.submission_channel,
          email_delivery_status: presPayload.email_delivery_status,
          status: presPayload.status
        }]);
      } catch (presErr) {
        // Ignored if table not created yet
      }
    }

    return res.data && res.data[0] ? res.data[0] : true;
  } catch (err) {
    console.warn('Supabase DB exception:', err);
    return null;
  }
}

/**
 * Fetch registrations from Supabase (for Admin Dashboard)
 * @returns {Promise<Array>}
 */
async function fetchSupabaseRegistrations() {
  var client = getSupabaseClient();
  if (!client) return [];

  try {
    var table = (window.TANUR_SUPABASE_CONFIG && window.TANUR_SUPABASE_CONFIG.tableName) || 'carnival_registrations';
    var res = await client
      .from(table)
      .select('*')
      .order('created_at', { ascending: false });

    if (res.error) {
      console.warn('Supabase fetch error:', res.error.message);
      return [];
    }
    return res.data || [];
  } catch (err) {
    console.warn('Supabase fetch exception:', err);
    return [];
  }
}
