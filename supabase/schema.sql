-- ========================================================
-- TANUR HERITAGE - SUPABASE DATABASE & STORAGE SCHEMA
-- ========================================================
-- Run this script in your Supabase project's SQL Editor:
-- https://supabase.com/dashboard/project/_/sql

-- 1. Create / Update table for Carnival & Programme Registrations
CREATE TABLE IF NOT EXISTS public.carnival_registrations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    application_id TEXT,
    created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL,
    type TEXT NOT NULL, -- 'participant' or 'presentation'
    programme TEXT NOT NULL,
    name TEXT NOT NULL,
    whatsapp TEXT NOT NULL,
    email TEXT NOT NULL,
    institution TEXT NOT NULL,
    department TEXT, -- Department of applicant
    course TEXT,     -- Course / Designation
    topic TEXT,      -- Presentation title / research topic
    abstract TEXT,   -- Presentation abstract / summary
    proposal_files JSONB DEFAULT '[]'::jsonb, -- Array of { name, size, url, path, signedUrl }
    proposal_path TEXT, -- Storage path
    signed_url TEXT,    -- Secure time-limited signed URL
    signed_url_expires_at TIMESTAMPTZ,
    submission_channel TEXT DEFAULT 'whatsapp', -- 'whatsapp' or 'gmail'
    email_delivery_status TEXT DEFAULT 'pending', -- 'pending', 'delivered', 'failed', 'fallback_link'
    email_message_id TEXT,
    status TEXT DEFAULT 'PENDING REVIEW' -- 'PENDING REVIEW', 'approved', 'rejected', 'revision'
);

-- Ensure all columns exist if table was already created earlier
DO $$ 
BEGIN
    BEGIN
        ALTER TABLE public.carnival_registrations ADD COLUMN IF NOT EXISTS application_id TEXT;
        ALTER TABLE public.carnival_registrations ADD COLUMN IF NOT EXISTS department TEXT;
        ALTER TABLE public.carnival_registrations ADD COLUMN IF NOT EXISTS course TEXT;
        ALTER TABLE public.carnival_registrations ADD COLUMN IF NOT EXISTS abstract TEXT;
        ALTER TABLE public.carnival_registrations ADD COLUMN IF NOT EXISTS proposal_path TEXT;
        ALTER TABLE public.carnival_registrations ADD COLUMN IF NOT EXISTS signed_url TEXT;
        ALTER TABLE public.carnival_registrations ADD COLUMN IF NOT EXISTS signed_url_expires_at TIMESTAMPTZ;
        ALTER TABLE public.carnival_registrations ADD COLUMN IF NOT EXISTS submission_channel TEXT DEFAULT 'whatsapp';
        ALTER TABLE public.carnival_registrations ADD COLUMN IF NOT EXISTS email_delivery_status TEXT DEFAULT 'pending';
        ALTER TABLE public.carnival_registrations ADD COLUMN IF NOT EXISTS email_message_id TEXT;
    EXCEPTION
        WHEN duplicate_column THEN RAISE NOTICE 'column already exists';
    END;
END $$;

-- 2. Create Dedicated Presentation Applications Table
CREATE TABLE IF NOT EXISTS public.presentation_applications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    application_id TEXT UNIQUE NOT NULL, -- e.g. CFP-2026-001
    created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL,
    programme TEXT NOT NULL DEFAULT 'RESEARCH CONCLAVE',
    full_name TEXT NOT NULL,
    phone TEXT NOT NULL,
    email TEXT NOT NULL,
    institution TEXT NOT NULL,
    department TEXT NOT NULL,
    course TEXT NOT NULL,
    presentation_title TEXT NOT NULL,
    abstract TEXT NOT NULL,
    proposal_path TEXT,
    proposal_filename TEXT,
    proposal_filesize BIGINT,
    proposal_mimetype TEXT,
    signed_url TEXT,
    signed_url_expires_at TIMESTAMPTZ,
    submission_channel TEXT DEFAULT 'whatsapp', -- 'whatsapp' or 'gmail'
    email_delivery_status TEXT DEFAULT 'pending',
    email_message_id TEXT,
    status TEXT DEFAULT 'PENDING REVIEW' -- 'PENDING REVIEW', 'APPROVED', 'REJECTED', 'REVISION'
);

-- 3. Create Approval Logs Table (for Audit & Review Tracking)
CREATE TABLE IF NOT EXISTS public.approval_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    application_id TEXT NOT NULL,
    action TEXT NOT NULL, -- APPROVE, REJECT, REVISION
    actioned_by TEXT NOT NULL,
    actioned_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL,
    note TEXT
);

-- Indexes for fast queries
CREATE INDEX IF NOT EXISTS idx_carnival_reg_created_at ON public.carnival_registrations (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_carnival_reg_type ON public.carnival_registrations (type);
CREATE INDEX IF NOT EXISTS idx_carnival_reg_programme ON public.carnival_registrations (programme);
CREATE INDEX IF NOT EXISTS idx_carnival_reg_app_id ON public.carnival_registrations (application_id);
CREATE INDEX IF NOT EXISTS idx_pres_app_id ON public.presentation_applications (application_id);
CREATE INDEX IF NOT EXISTS idx_pres_created_at ON public.presentation_applications (created_at DESC);

-- Enable Row Level Security (RLS)
ALTER TABLE public.carnival_registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.presentation_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.approval_logs ENABLE ROW LEVEL SECURITY;

-- RLS Policies: carnival_registrations
DROP POLICY IF EXISTS "Allow public registration insert" ON public.carnival_registrations;
CREATE POLICY "Allow public registration insert"
ON public.carnival_registrations
FOR INSERT
TO anon, authenticated
WITH CHECK (true);

DROP POLICY IF EXISTS "Allow admin and public select" ON public.carnival_registrations;
CREATE POLICY "Allow admin and public select"
ON public.carnival_registrations
FOR SELECT
TO anon, authenticated
USING (true);

DROP POLICY IF EXISTS "Allow public registration update" ON public.carnival_registrations;
CREATE POLICY "Allow public registration update"
ON public.carnival_registrations
FOR UPDATE
TO anon, authenticated
USING (true);

-- RLS Policies: presentation_applications
DROP POLICY IF EXISTS "Allow public insert presentation applications" ON public.presentation_applications;
CREATE POLICY "Allow public insert presentation applications"
ON public.presentation_applications
FOR INSERT
TO anon, authenticated
WITH CHECK (true);

DROP POLICY IF EXISTS "Allow read presentation applications" ON public.presentation_applications;
CREATE POLICY "Allow read presentation applications"
ON public.presentation_applications
FOR SELECT
TO anon, authenticated
USING (true);

DROP POLICY IF EXISTS "Allow update presentation applications" ON public.presentation_applications;
CREATE POLICY "Allow update presentation applications"
ON public.presentation_applications
FOR UPDATE
TO anon, authenticated
USING (true);

-- 4. Storage Buckets Setup
-- A) Private Storage Bucket: 'presentation-proposals' (Strictly Private for secure download links)
INSERT INTO storage.buckets (id, name, public)
VALUES ('presentation-proposals', 'presentation-proposals', false)
ON CONFLICT (id) DO UPDATE SET public = false;

-- Allow public / anon users to upload proposals into private 'presentation-proposals' bucket
DROP POLICY IF EXISTS "Allow public proposal uploads to presentation-proposals" ON storage.objects;
CREATE POLICY "Allow public proposal uploads to presentation-proposals"
ON storage.objects
FOR INSERT
TO anon, authenticated
WITH CHECK (bucket_id = 'presentation-proposals');

-- Allow reading / signing objects in 'presentation-proposals' bucket
DROP POLICY IF EXISTS "Allow select on presentation-proposals" ON storage.objects;
CREATE POLICY "Allow select on presentation-proposals"
ON storage.objects
FOR SELECT
TO anon, authenticated
USING (bucket_id = 'presentation-proposals');

-- B) Legacy Bucket: 'proposals' (backward compatibility)
INSERT INTO storage.buckets (id, name, public)
VALUES ('proposals', 'proposals', true)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Allow public proposal uploads" ON storage.objects;
CREATE POLICY "Allow public proposal uploads"
ON storage.objects
FOR INSERT
TO anon, authenticated
WITH CHECK (bucket_id = 'proposals');

DROP POLICY IF EXISTS "Allow public proposal downloads" ON storage.objects;
CREATE POLICY "Allow public proposal downloads"
ON storage.objects
FOR SELECT
TO anon, authenticated
USING (bucket_id = 'proposals');
