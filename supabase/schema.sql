-- ========================================================
-- TANUR HERITAGE - SUPABASE DATABASE & STORAGE SCHEMA
-- Automated WhatsApp & Gmail Submission System
-- ========================================================
-- Run this script in your Supabase project's SQL Editor:
-- https://supabase.com/dashboard/project/njsyqosawayoqsftcfpk/sql

-- 1. Table: presentations (Primary Presentation Applications Table)
CREATE TABLE IF NOT EXISTS public.presentations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    application_id TEXT UNIQUE NOT NULL, -- e.g. CFP-2026-001
    created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL,
    programme TEXT NOT NULL DEFAULT 'RESEARCH CONCLAVE',
    full_name TEXT NOT NULL,
    phone TEXT NOT NULL,
    email TEXT NOT NULL,
    institution TEXT NOT NULL,
    department TEXT,
    course TEXT,
    presentation_title TEXT NOT NULL,
    abstract TEXT,
    proposal_path TEXT,
    proposal_filename TEXT,
    proposal_filesize BIGINT,
    proposal_mimetype TEXT,
    signed_url TEXT,
    signed_url_expires_at TIMESTAMPTZ,
    submission_channel TEXT NOT NULL DEFAULT 'whatsapp', -- 'whatsapp' or 'gmail'
    whatsapp_status TEXT DEFAULT 'pending', -- 'pending', 'delivered', 'failed'
    whatsapp_message_id TEXT,
    email_delivery_status TEXT DEFAULT 'pending', -- 'pending', 'delivered', 'failed', 'fallback_link'
    email_message_id TEXT,
    status TEXT DEFAULT 'PENDING REVIEW' -- 'PENDING REVIEW', 'APPROVED', 'REJECTED', 'REVISION'
);

-- Ensure all columns exist in presentations if table was created previously
DO $$ 
BEGIN
    BEGIN
        ALTER TABLE public.presentations ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now());
        ALTER TABLE public.presentations ADD COLUMN IF NOT EXISTS department TEXT;
        ALTER TABLE public.presentations ADD COLUMN IF NOT EXISTS course TEXT;
        ALTER TABLE public.presentations ADD COLUMN IF NOT EXISTS abstract TEXT;
        ALTER TABLE public.presentations ADD COLUMN IF NOT EXISTS proposal_path TEXT;
        ALTER TABLE public.presentations ADD COLUMN IF NOT EXISTS proposal_filename TEXT;
        ALTER TABLE public.presentations ADD COLUMN IF NOT EXISTS proposal_filesize BIGINT;
        ALTER TABLE public.presentations ADD COLUMN IF NOT EXISTS proposal_mimetype TEXT;
        ALTER TABLE public.presentations ADD COLUMN IF NOT EXISTS signed_url TEXT;
        ALTER TABLE public.presentations ADD COLUMN IF NOT EXISTS signed_url_expires_at TIMESTAMPTZ;
        ALTER TABLE public.presentations ADD COLUMN IF NOT EXISTS submission_channel TEXT DEFAULT 'whatsapp';
        ALTER TABLE public.presentations ADD COLUMN IF NOT EXISTS whatsapp_status TEXT DEFAULT 'pending';
        ALTER TABLE public.presentations ADD COLUMN IF NOT EXISTS whatsapp_message_id TEXT;
        ALTER TABLE public.presentations ADD COLUMN IF NOT EXISTS email_delivery_status TEXT DEFAULT 'pending';
        ALTER TABLE public.presentations ADD COLUMN IF NOT EXISTS email_message_id TEXT;
        ALTER TABLE public.presentations ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'PENDING REVIEW';
    EXCEPTION
        WHEN duplicate_column THEN RAISE NOTICE 'column already exists';
    END;
END $$;

-- 2. Table: whatsapp_logs (Audit Trail for Outbound Deliveries & Inbound Webhooks)
CREATE TABLE IF NOT EXISTS public.whatsapp_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    application_id TEXT,
    direction TEXT NOT NULL DEFAULT 'outbound', -- 'outbound' or 'inbound'
    recipient TEXT,
    sender TEXT,
    message_type TEXT DEFAULT 'document', -- 'document', 'template', 'text'
    media_id TEXT,
    message_id TEXT,
    delivery_status TEXT DEFAULT 'pending', -- 'delivered', 'sent', 'failed'
    payload JSONB DEFAULT '{}'::jsonb,
    error_message TEXT,
    created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- 3. Table: email_logs (Audit Trail for Gmail / Resend Deliveries)
CREATE TABLE IF NOT EXISTS public.email_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    application_id TEXT NOT NULL,
    recipient TEXT NOT NULL DEFAULT 'tanurheritage@gmail.com',
    subject TEXT NOT NULL,
    has_attachment BOOLEAN DEFAULT true,
    attachment_filename TEXT,
    attachment_size BIGINT,
    provider TEXT DEFAULT 'resend',
    provider_message_id TEXT,
    delivery_status TEXT DEFAULT 'delivered', -- 'delivered', 'failed', 'fallback_link'
    error_message TEXT,
    created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- 4. Table: approval_logs (Review History for Admin APPROVE, REJECT, REVISION Commands)
CREATE TABLE IF NOT EXISTS public.approval_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    application_id TEXT NOT NULL,
    action TEXT NOT NULL, -- 'APPROVE', 'REJECT', 'REVISION', 'UNAUTHORIZED_ATTEMPT'
    actioned_by TEXT NOT NULL, -- Admin phone number or authorized identifier
    actioned_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL,
    previous_status TEXT,
    new_status TEXT,
    note TEXT
);

-- 5. Existing Tables: Backward Compatibility with Admin Panel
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
    department TEXT,
    course TEXT,
    topic TEXT,
    abstract TEXT,
    proposal_files JSONB DEFAULT '[]'::jsonb,
    proposal_path TEXT,
    signed_url TEXT,
    signed_url_expires_at TIMESTAMPTZ,
    submission_channel TEXT DEFAULT 'whatsapp',
    email_delivery_status TEXT DEFAULT 'pending',
    email_message_id TEXT,
    whatsapp_status TEXT DEFAULT 'pending',
    whatsapp_message_id TEXT,
    status TEXT DEFAULT 'PENDING REVIEW'
);

CREATE TABLE IF NOT EXISTS public.presentation_applications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    application_id TEXT UNIQUE NOT NULL,
    created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL,
    programme TEXT NOT NULL DEFAULT 'RESEARCH CONCLAVE',
    full_name TEXT NOT NULL,
    phone TEXT NOT NULL,
    email TEXT NOT NULL,
    institution TEXT NOT NULL,
    department TEXT,
    course TEXT,
    presentation_title TEXT NOT NULL,
    abstract TEXT,
    proposal_path TEXT,
    proposal_filename TEXT,
    proposal_filesize BIGINT,
    proposal_mimetype TEXT,
    signed_url TEXT,
    signed_url_expires_at TIMESTAMPTZ,
    submission_channel TEXT DEFAULT 'whatsapp',
    email_delivery_status TEXT DEFAULT 'pending',
    email_message_id TEXT,
    whatsapp_status TEXT DEFAULT 'pending',
    whatsapp_message_id TEXT,
    status TEXT DEFAULT 'PENDING REVIEW'
);

-- Indexes for optimal querying
CREATE INDEX IF NOT EXISTS idx_presentations_app_id ON public.presentations (application_id);
CREATE INDEX IF NOT EXISTS idx_presentations_created ON public.presentations (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_presentations_status ON public.presentations (status);
CREATE INDEX IF NOT EXISTS idx_whatsapp_logs_app_id ON public.whatsapp_logs (application_id);
CREATE INDEX IF NOT EXISTS idx_whatsapp_logs_msg_id ON public.whatsapp_logs (message_id);
CREATE INDEX IF NOT EXISTS idx_email_logs_app_id ON public.email_logs (application_id);
CREATE INDEX IF NOT EXISTS idx_approval_logs_app_id ON public.approval_logs (application_id);
CREATE INDEX IF NOT EXISTS idx_carnival_reg_created_at ON public.carnival_registrations (created_at DESC);

-- 6. Enable Row Level Security (RLS) on all tables
ALTER TABLE public.presentations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.approval_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.carnival_registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.presentation_applications ENABLE ROW LEVEL SECURITY;

-- 7. RLS Policies: presentations
DROP POLICY IF EXISTS "Allow public insert to presentations" ON public.presentations;
CREATE POLICY "Allow public insert to presentations"
ON public.presentations FOR INSERT TO anon, authenticated WITH CHECK (true);

DROP POLICY IF EXISTS "Allow select presentations" ON public.presentations;
CREATE POLICY "Allow select presentations"
ON public.presentations FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "Allow update presentations" ON public.presentations;
CREATE POLICY "Allow update presentations"
ON public.presentations FOR UPDATE TO anon, authenticated USING (true);

-- RLS Policies: whatsapp_logs
DROP POLICY IF EXISTS "Allow insert to whatsapp_logs" ON public.whatsapp_logs;
CREATE POLICY "Allow insert to whatsapp_logs"
ON public.whatsapp_logs FOR INSERT TO anon, authenticated WITH CHECK (true);

DROP POLICY IF EXISTS "Allow select whatsapp_logs" ON public.whatsapp_logs;
CREATE POLICY "Allow select whatsapp_logs"
ON public.whatsapp_logs FOR SELECT TO anon, authenticated USING (true);

-- RLS Policies: email_logs
DROP POLICY IF EXISTS "Allow insert to email_logs" ON public.email_logs;
CREATE POLICY "Allow insert to email_logs"
ON public.email_logs FOR INSERT TO anon, authenticated WITH CHECK (true);

DROP POLICY IF EXISTS "Allow select email_logs" ON public.email_logs;
CREATE POLICY "Allow select email_logs"
ON public.email_logs FOR SELECT TO anon, authenticated USING (true);

-- RLS Policies: approval_logs
DROP POLICY IF EXISTS "Allow insert to approval_logs" ON public.approval_logs;
CREATE POLICY "Allow insert to approval_logs"
ON public.approval_logs FOR INSERT TO anon, authenticated WITH CHECK (true);

DROP POLICY IF EXISTS "Allow select approval_logs" ON public.approval_logs;
CREATE POLICY "Allow select approval_logs"
ON public.approval_logs FOR SELECT TO anon, authenticated USING (true);

-- RLS Policies: carnival_registrations
DROP POLICY IF EXISTS "Allow public registration insert" ON public.carnival_registrations;
CREATE POLICY "Allow public registration insert"
ON public.carnival_registrations FOR INSERT TO anon, authenticated WITH CHECK (true);

DROP POLICY IF EXISTS "Allow admin and public select" ON public.carnival_registrations;
CREATE POLICY "Allow admin and public select"
ON public.carnival_registrations FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "Allow public registration update" ON public.carnival_registrations;
CREATE POLICY "Allow public registration update"
ON public.carnival_registrations FOR UPDATE TO anon, authenticated USING (true);

-- 8. Storage Buckets Setup
-- Private Storage Bucket: 'presentation-proposals' (Strictly Private)
INSERT INTO storage.buckets (id, name, public)
VALUES ('presentation-proposals', 'presentation-proposals', false)
ON CONFLICT (id) DO UPDATE SET public = false;

-- Allow public / anon users to upload proposals into private 'presentation-proposals' bucket
DROP POLICY IF EXISTS "Allow public proposal uploads to presentation-proposals" ON storage.objects;
CREATE POLICY "Allow public proposal uploads to presentation-proposals"
ON storage.objects FOR INSERT TO anon, authenticated
WITH CHECK (bucket_id = 'presentation-proposals');

-- Allow reading / signing objects in 'presentation-proposals' bucket
DROP POLICY IF EXISTS "Allow select on presentation-proposals" ON storage.objects;
CREATE POLICY "Allow select on presentation-proposals"
ON storage.objects FOR SELECT TO anon, authenticated
USING (bucket_id = 'presentation-proposals');
