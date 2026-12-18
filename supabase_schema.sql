-- =========================================================================
-- MAATRAM FOUNDATION - SUPABASE DATABASE SCHEMA
-- Execute this script in your Supabase Project -> SQL Editor
-- =========================================================================

-- 1. Enable UUID Extension if not already enabled
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 2. Create the Applications Table
-- Linked directly to Supabase Auth Users (auth.users.id)
CREATE TABLE IF NOT EXISTS public.applications (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE UNIQUE,
    application_number VARCHAR(50) UNIQUE,
    
    -- Status & Workflow
    status VARCHAR(50) DEFAULT 'draft', 
    -- Possible statuses: 'draft', 'submitted', 'televerification', 'physical_verification', 'video_interview', 'final_interview', 'selected', 'rejected'
    current_stage VARCHAR(50) DEFAULT 'Stage 01', -- 'Stage 01', 'Stage 02', 'Stage 03', 'Stage 04'
    stage_status VARCHAR(50) DEFAULT 'In Progress',
    
    -- Personal & Contact Information
    full_name VARCHAR(255),
    dob DATE,
    gender VARCHAR(20),
    blood_group VARCHAR(10),
    aadhaar_number VARCHAR(20),
    mobile_number VARCHAR(20),
    alt_mobile_number VARCHAR(20),
    whatsapp_number VARCHAR(20),
    email VARCHAR(255),
    community VARCHAR(50), -- 'General / OC', 'BC', 'BCM', 'MBC / DNC', 'SC', 'SCA', 'ST'
    nationality VARCHAR(50) DEFAULT 'Indian',

    -- Family Information
    father_name VARCHAR(255),
    father_occupation VARCHAR(255),
    father_income VARCHAR(50),
    father_employment_status VARCHAR(100),
    mother_name VARCHAR(255),
    mother_occupation VARCHAR(255),
    mother_income VARCHAR(50),
    mother_employment_status VARCHAR(100),
    guardian_name VARCHAR(255),
    guardian_relation VARCHAR(100),
    guardian_occupation VARCHAR(255),
    guardian_income VARCHAR(50),
    family_annual_income VARCHAR(50),
    family_members_count VARCHAR(20),
    family_type VARCHAR(50), -- 'Nuclear', 'Joint'
    family_situation VARCHAR(100), -- 'Both parents living together', 'Single parent (Mother)', 'Single parent (Father)', 'Orphan'
    housing_status VARCHAR(50), -- 'Own', 'Rented', 'Leased', 'Govt Housing'
    first_graduate BOOLEAN DEFAULT false,
    single_parent BOOLEAN DEFAULT false,
    orphan BOOLEAN DEFAULT false,
    differently_abled BOOLEAN DEFAULT false,
    seven_point_five_eligible BOOLEAN DEFAULT false,

    -- Siblings Information
    sibling_count VARCHAR(20),
    siblings_studying_count VARCHAR(20),
    siblings JSONB DEFAULT '[]'::jsonb, -- Array of { id, name, relationship, age, education, institution/occupation }

    -- Address Information
    permanent_address TEXT,
    current_address TEXT,
    address TEXT,
    village_town VARCHAR(255),
    district VARCHAR(100),
    state VARCHAR(100) DEFAULT 'Tamil Nadu',
    pincode VARCHAR(10),
    residence_type VARCHAR(50),
    rent_amount VARCHAR(50),
    college_distance VARCHAR(50),

    -- Academic Qualifications
    -- 10th Standard (SSLC)
    tenth_school_name VARCHAR(255),
    tenth_school_address TEXT,
    tenth_board VARCHAR(100),
    tenth_pass_year VARCHAR(10),
    tenth_subjects JSONB,
    tenth_marks_obtained NUMERIC(6, 2),
    tenth_max_marks NUMERIC(6, 2),
    tenth_percentage NUMERIC(5, 2),
    
    -- 11th Standard (HSC +1)
    eleventh_school_name VARCHAR(255),
    eleventh_school_address TEXT,
    eleventh_board VARCHAR(100),
    eleventh_pass_year VARCHAR(10),
    eleventh_subjects JSONB DEFAULT '[]'::jsonb, -- Array of { id, subjectName, maxMarks, marksObtained }
    eleventh_total_marks NUMERIC(6, 2),
    eleventh_max_marks NUMERIC(6, 2),
    eleventh_percentage NUMERIC(5, 2),
    
    -- 12th Standard (HSC +2)
    twelfth_school_name VARCHAR(255),
    twelfth_school_address TEXT,
    twelfth_board VARCHAR(100),
    twelfth_pass_year VARCHAR(10),
    twelfth_group VARCHAR(100), -- 'Bio-Maths', 'Computer Science', etc.
    twelfth_subjects JSONB DEFAULT '[]'::jsonb, -- Array of { id, subjectName, maxMarks, marksObtained }
    twelfth_total_marks NUMERIC(6, 2),
    twelfth_max_marks NUMERIC(6, 2),
    twelfth_percentage NUMERIC(5, 2),
    twelfth_cutoff NUMERIC(6, 2),
    engineering_cutoff NUMERIC(6, 2),
    paramedical_cutoff NUMERIC(6, 2),
    
    -- Higher Education Preferences
    preferred_degree VARCHAR(100), -- 'B.E / B.Tech', 'Arts & Science', etc.
    preferred_branch VARCHAR(255),
    second_branch VARCHAR(255),
    preferred_courses JSONB DEFAULT '[]'::jsonb,
    preferred_districts JSONB DEFAULT '[]'::jsonb,
    preferred_college_location VARCHAR(255),
    hostel_required BOOLEAN DEFAULT false,

    same_as_permanent BOOLEAN,
    eleventh_stream TEXT,
    medium_of_instruction TEXT,
    declaration_agreed BOOLEAN,
    career_goal TEXT,
    additional_remarks TEXT,
    
    -- Documents (AWS S3 Object Keys / URLs)
    student_photo TEXT,
    document_10th_marksheet TEXT,
    document_12th_marksheet TEXT,
    document_aadhaar_card TEXT,
    
    -- Timestamps
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    submitted_at TIMESTAMP WITH TIME ZONE
);

-- =========================================================================
-- Idempotent Migration: Add new columns if table already exists in Supabase
-- =========================================================================
DO $$
BEGIN
    -- Personal Information
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='whatsapp_number') THEN
        ALTER TABLE public.applications ADD COLUMN whatsapp_number VARCHAR(20);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='community') THEN
        ALTER TABLE public.applications ADD COLUMN community VARCHAR(50);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='nationality') THEN
        ALTER TABLE public.applications ADD COLUMN nationality VARCHAR(50) DEFAULT 'Indian';
    END IF;

    -- Family Information
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='father_employment_status') THEN
        ALTER TABLE public.applications ADD COLUMN father_employment_status VARCHAR(100);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='mother_employment_status') THEN
        ALTER TABLE public.applications ADD COLUMN mother_employment_status VARCHAR(100);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='guardian_relation') THEN
        ALTER TABLE public.applications ADD COLUMN guardian_relation VARCHAR(100);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='family_members_count') THEN
        ALTER TABLE public.applications ADD COLUMN family_members_count VARCHAR(20);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='family_type') THEN
        ALTER TABLE public.applications ADD COLUMN family_type VARCHAR(50);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='family_situation') THEN
        ALTER TABLE public.applications ADD COLUMN family_situation VARCHAR(100);
    END IF;

    -- Siblings Information
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='sibling_count') THEN
        ALTER TABLE public.applications ADD COLUMN sibling_count VARCHAR(20);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='siblings_studying_count') THEN
        ALTER TABLE public.applications ADD COLUMN siblings_studying_count VARCHAR(20);
    END IF;

    -- Address Information
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='permanent_address') THEN
        ALTER TABLE public.applications ADD COLUMN permanent_address TEXT;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='current_address') THEN
        ALTER TABLE public.applications ADD COLUMN current_address TEXT;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='village_town') THEN
        ALTER TABLE public.applications ADD COLUMN village_town VARCHAR(255);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='state') THEN
        ALTER TABLE public.applications ADD COLUMN state VARCHAR(100) DEFAULT 'Tamil Nadu';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='residence_type') THEN
        ALTER TABLE public.applications ADD COLUMN residence_type VARCHAR(50);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='rent_amount') THEN
        ALTER TABLE public.applications ADD COLUMN rent_amount VARCHAR(50);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='college_distance') THEN
        ALTER TABLE public.applications ADD COLUMN college_distance VARCHAR(50);
    END IF;

    -- Educational Preferences
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='preferred_branch') THEN
        ALTER TABLE public.applications ADD COLUMN preferred_branch VARCHAR(255);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='second_branch') THEN
        ALTER TABLE public.applications ADD COLUMN second_branch VARCHAR(255);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='preferred_college_location') THEN
        ALTER TABLE public.applications ADD COLUMN preferred_college_location VARCHAR(255);
    END IF;

    -- Financial Information (only annual income kept in Family)
    ALTER TABLE public.applications ADD COLUMN IF NOT EXISTS family_annual_income VARCHAR(50);

    -- Documents
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='applications' AND column_name='student_photo') THEN
        ALTER TABLE public.applications ADD COLUMN student_photo TEXT;
    END IF;
END $$;

-- Backfill annual income from legacy monthly amounts.
BEGIN;

ALTER TABLE public.applications ADD COLUMN IF NOT EXISTS family_annual_income VARCHAR(50);

CREATE FUNCTION pg_temp.annual_rupees(value text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN btrim(value) ~ '^₹?[[:space:]]*([0-9]+|[0-9]{1,3}(,[0-9]{3})+|[0-9]{1,2}(,[0-9]{2})*,[0-9]{3})([.][0-9]{1,2})?$'
    THEN trim_scale(regexp_replace(btrim(value), '[₹,[:space:]]', '', 'g')::numeric * 12)::text END;
$$;

CREATE FUNCTION pg_temp.income_remarks(value text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  RETURN value::jsonb;
EXCEPTION WHEN invalid_text_representation THEN
  RETURN NULL;
END;
$$;

-- Keep the legacy sources for audit, including free-text amounts that need review.
WITH candidates AS (
  SELECT id, coalesce(
    pg_temp.annual_rupees(pg_temp.income_remarks(additional_remarks::text)->>'monthlyFamilyIncome'),
    pg_temp.annual_rupees(to_jsonb(a)->>'monthly_family_income')
  ) AS annual_amount
  FROM public.applications a WHERE nullif(btrim(family_annual_income), '') IS NULL
)
UPDATE public.applications a SET family_annual_income = c.annual_amount
FROM candidates c WHERE a.id = c.id AND length(c.annual_amount) <= 50
  AND nullif(btrim(a.family_annual_income), '') IS NULL;

-- Application parent-income columns were entered through annual-labelled inputs.
COMMENT ON COLUMN public.applications.father_income IS 'Annual income in INR, as entered on the admission form.';
COMMENT ON COLUMN public.applications.mother_income IS 'Annual income in INR, as entered on the admission form.';
COMMENT ON COLUMN public.applications.guardian_income IS 'Annual income in INR, as entered on the admission form.';
COMMENT ON COLUMN public.applications.family_annual_income IS 'Total annual household income in INR.';

-- The editable scholar profile previously displayed its own overrides as monthly.
DO $$
DECLARE pair text[];
BEGIN
  FOREACH pair SLICE 1 IN ARRAY ARRAY[
    ['scholar_fatherMonthlyIncome','scholar_fatherAnnualIncome'],
    ['scholar_motherMonthlyIncome','scholar_motherAnnualIncome'],
    ['scholar_guardianMonthlyIncome','scholar_guardianAnnualIncome']
  ] LOOP
    UPDATE auth.users SET raw_user_meta_data = jsonb_set(raw_user_meta_data, ARRAY[pair[2]],
      to_jsonb(pg_temp.annual_rupees(raw_user_meta_data->>pair[1])))
    WHERE NOT (raw_user_meta_data ? pair[2]) AND pg_temp.annual_rupees(raw_user_meta_data->>pair[1]) IS NOT NULL;
  END LOOP;
  UPDATE auth.users u SET raw_user_meta_data = jsonb_set(raw_user_meta_data, '{scholar_annualIncome}',
    to_jsonb(pg_temp.annual_rupees(raw_user_meta_data->>'scholar_monthlyFamilyIncome')))
  WHERE NOT (raw_user_meta_data ? 'scholar_annualIncome')
    AND pg_temp.annual_rupees(raw_user_meta_data->>'scholar_monthlyFamilyIncome') IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.applications a WHERE a.user_id = u.id AND nullif(btrim(a.family_annual_income),'') IS NOT NULL);
END;
$$;

DROP FUNCTION pg_temp.annual_rupees(text), pg_temp.income_remarks(text);
COMMIT;

-- Remove the retired higher-education question from existing applications and profiles.
BEGIN;

-- Older applications can contain either JSON or a free-text remark.
CREATE FUNCTION pg_temp.without_education_reason(remarks text) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE
    fields jsonb;
BEGIN
    fields := remarks::jsonb;
    IF jsonb_typeof(fields) = 'object' AND fields ? 'higherEducationReason' THEN
        RETURN (fields - 'higherEducationReason')::text;
    END IF;
    RETURN remarks;
EXCEPTION WHEN invalid_text_representation THEN
    RETURN remarks;
END;
$$;

UPDATE public.applications
SET additional_remarks = pg_temp.without_education_reason(additional_remarks)
WHERE additional_remarks LIKE '%higherEducationReason%'
  AND additional_remarks IS DISTINCT FROM pg_temp.without_education_reason(additional_remarks);

UPDATE auth.users
SET raw_user_meta_data = raw_user_meta_data - 'scholar_higherEducationReason'
WHERE raw_user_meta_data ? 'scholar_higherEducationReason';

ALTER TABLE public.applications DROP COLUMN IF EXISTS higher_education_reason;
DROP FUNCTION pg_temp.without_education_reason(text);

COMMIT;

-- 3. Row Level Security (RLS) Policies
ALTER TABLE public.applications ENABLE ROW LEVEL SECURITY;

-- Allow users to view their own application
DROP POLICY IF EXISTS "Users can view their own application" ON public.applications;
CREATE POLICY "Users can view their own application"
    ON public.applications
    FOR SELECT
    USING (auth.uid() = user_id);

-- Allow users to insert their own application
DROP POLICY IF EXISTS "Users can create their own application" ON public.applications;
CREATE POLICY "Users can create their own application"
    ON public.applications
    FOR INSERT
    WITH CHECK (auth.uid() = user_id);

-- Allow users to update their own application
DROP POLICY IF EXISTS "Users can update their own application" ON public.applications;
CREATE POLICY "Users can update their own application"
    ON public.applications
    FOR UPDATE
    USING (auth.uid() = user_id);

-- 4. Automatic Application Number Generation Function
CREATE OR REPLACE FUNCTION generate_application_number()
RETURNS TRIGGER AS $$
DECLARE
    next_num INT;
BEGIN
    IF NEW.application_number IS NULL OR NEW.application_number = '' THEN
        -- Get count + 1 for sequential identifier
        SELECT COUNT(*) + 1 INTO next_num FROM public.applications;
        NEW.application_number := 'MF-2025-' || LPAD(next_num::TEXT, 3, '0');
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 5. Trigger for Application Number on Insertion
DROP TRIGGER IF EXISTS trigger_generate_app_number ON public.applications;
CREATE TRIGGER trigger_generate_app_number
    BEFORE INSERT ON public.applications
    FOR EACH ROW
    EXECUTE FUNCTION generate_application_number();

-- 6. Trigger for Updated At Timestamp
CREATE OR REPLACE FUNCTION update_timestamp()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trigger_update_timestamp ON public.applications;
CREATE TRIGGER trigger_update_timestamp
    BEFORE UPDATE ON public.applications
    FOR EACH ROW
    EXECUTE FUNCTION update_timestamp();

-- =========================================================================
-- 7. Administrators Table & Security Settings
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.administrators (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(255) NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(50) DEFAULT 'admin', -- 'super_admin', 'admin', 'reviewer'
    two_factor_enabled BOOLEAN DEFAULT false,
    two_factor_secret VARCHAR(255),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Trigger for Administrators Updated At Timestamp
DROP TRIGGER IF EXISTS trigger_update_admin_timestamp ON public.administrators;
CREATE TRIGGER trigger_update_admin_timestamp
    BEFORE UPDATE ON public.administrators
    FOR EACH ROW
    EXECUTE FUNCTION update_timestamp();

-- Seed Primary Administrator:
-- Email: admin@maatram.com
-- Initial password: admin@123 (sha256 hash: "d8e8fca2dc0f896fd7cb4cb0031ba249")
INSERT INTO public.administrators (
    name,
    email,
    password_hash,
    role,
    two_factor_enabled
)
VALUES (
    'Maatram Primary Administrator',
    'admin@maatram.com',
    'd8e8fca2dc0f896fd7cb4cb0031ba249',
    'super_admin',
    false
)
ON CONFLICT (email) DO UPDATE
SET role = 'super_admin';

-- =========================================================================
-- 8. Posts & Events Tables
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.posts (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    title VARCHAR(500) NOT NULL,
    content TEXT NOT NULL,
    category VARCHAR(100) DEFAULT 'Announcement',
    schedule_date VARCHAR(50),
    schedule_time VARCHAR(50),
    location VARCHAR(255),
    language VARCHAR(50) DEFAULT 'English',
    author_name VARCHAR(255) DEFAULT 'Foundation Admin',
    image_url TEXT,
    images JSONB DEFAULT '[]'::jsonb,
    video_url TEXT,
    video_file_name VARCHAR(255),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION update_posts_timestamp()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trigger_update_posts_timestamp ON public.posts;
CREATE TRIGGER trigger_update_posts_timestamp
    BEFORE UPDATE ON public.posts
    FOR EACH ROW
    EXECUTE FUNCTION update_posts_timestamp();

CREATE TABLE IF NOT EXISTS public.events (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    title VARCHAR(500) NOT NULL,
    description TEXT NOT NULL,
    event_date VARCHAR(50) NOT NULL,
    event_time VARCHAR(100),
    location VARCHAR(255) NOT NULL,
    category VARCHAR(100) DEFAULT 'Workshop',
    target_audience VARCHAR(255),
    volunteer_audience VARCHAR(50) DEFAULT 'all',
    image_url TEXT,
    status VARCHAR(50) DEFAULT 'upcoming',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION update_events_timestamp()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trigger_update_events_timestamp ON public.events;
CREATE TRIGGER trigger_update_events_timestamp
    BEFORE UPDATE ON public.events
    FOR EACH ROW
    EXECUTE FUNCTION update_events_timestamp();

ALTER TABLE public.posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can view posts" ON public.posts;
CREATE POLICY "Public can view posts" ON public.posts FOR SELECT USING (true);

DROP POLICY IF EXISTS "Public can view events" ON public.events;
CREATE POLICY "Public can view events" ON public.events FOR SELECT USING (true);

-- 9. Storage Bucket Configuration (maatram_bucket)
INSERT INTO storage.buckets (id, name, public) 
VALUES ('maatram_bucket', 'maatram_bucket', true)
ON CONFLICT (id) DO UPDATE SET public = true;

DROP POLICY IF EXISTS "Public Access to maatram_bucket" ON storage.objects;
CREATE POLICY "Public Access to maatram_bucket" ON storage.objects
FOR SELECT USING (bucket_id = 'maatram_bucket');

-- =========================================================================
-- Schema setup complete!
-- =========================================================================


-- Applicant email verification. Apply this block when upgrading an existing installation.
create extension if not exists pgcrypto with schema extensions;
create table if not exists public.applicant_signup_codes (
  email text primary key, challenge_id uuid unique not null, code_digest text not null,
  full_name text not null, mobile_number text not null, password_hash text not null,
  attempts_left integer not null default 5, sent_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '10 minutes'
);
alter table public.applicant_signup_codes enable row level security;
revoke all on public.applicant_signup_codes from public, anon, authenticated;
grant select, insert, update, delete on public.applicant_signup_codes to service_role;

create or replace function public.start_applicant_signup(address text, challenge uuid, digest text,
  applicant_name text, mobile text, secret_password text) returns boolean
language plpgsql set search_path = public, extensions as $$
begin
  delete from public.applicant_signup_codes where expires_at <= now();
  insert into public.applicant_signup_codes (email, challenge_id, code_digest, full_name, mobile_number, password_hash)
  values (address, challenge, digest, applicant_name, mobile, crypt(secret_password, gen_salt('bf', 10)))
  on conflict (email) do update set challenge_id = excluded.challenge_id, code_digest = excluded.code_digest,
    full_name = excluded.full_name, mobile_number = excluded.mobile_number, password_hash = excluded.password_hash,
    attempts_left = 5, sent_at = excluded.sent_at, expires_at = excluded.expires_at
  where applicant_signup_codes.sent_at <= now() - interval '30 seconds';
  return found;
end;
$$;

create or replace function public.consume_applicant_signup(challenge uuid, digest text)
returns setof public.applicant_signup_codes language plpgsql as $$
begin
  update public.applicant_signup_codes set attempts_left = attempts_left - 1
    where challenge_id = challenge and expires_at > now() and attempts_left > 0 and code_digest <> digest;
  if found then return; end if;
  return query delete from public.applicant_signup_codes
    where challenge_id = challenge and expires_at > now() and attempts_left > 0 and code_digest = digest
    returning *;
end;
$$;
revoke all on function public.start_applicant_signup(text,uuid,text,text,text,text),
  public.consume_applicant_signup(uuid,text) from public, anon, authenticated;
grant execute on function public.start_applicant_signup(text,uuid,text,text,text,text),
  public.consume_applicant_signup(uuid,text) to service_role;

-- Subject marks for existing applications installations.
ALTER TABLE public.applications ADD COLUMN IF NOT EXISTS tenth_subjects JSONB;

-- Admission form fields on existing installations.
ALTER TABLE public.applications
    ADD COLUMN IF NOT EXISTS same_as_permanent BOOLEAN,
    ADD COLUMN IF NOT EXISTS eleventh_stream TEXT,
    ADD COLUMN IF NOT EXISTS medium_of_instruction TEXT,
    ADD COLUMN IF NOT EXISTS declaration_agreed BOOLEAN,
    ADD COLUMN IF NOT EXISTS career_goal TEXT,
    ADD COLUMN IF NOT EXISTS engineering_cutoff NUMERIC(6, 2),
    ADD COLUMN IF NOT EXISTS paramedical_cutoff NUMERIC(6, 2);

-- Retire marital status and optional admission uploads from existing installations.
BEGIN;
CREATE FUNCTION pg_temp.retained_application_remarks(remarks text) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE
    original jsonb;
    retained jsonb;
BEGIN
    original := remarks::jsonb;
    IF jsonb_typeof(original) = 'object' THEN
        retained := original - ARRAY['maritalStatus', 'marital_status', 'document11thMarksheet', 'documentCommunityCertificate',
            'documentIncomeCertificate', 'documentParentIdProof', 'document_11th_marksheet',
            'document_community_certificate', 'document_income_certificate', 'document_parent_id_proof'];
        IF retained IS DISTINCT FROM original THEN RETURN retained::text; END IF;
    END IF;
    RETURN remarks;
EXCEPTION WHEN invalid_text_representation THEN RETURN remarks;
END;
$$;
UPDATE public.applications SET additional_remarks = pg_temp.retained_application_remarks(additional_remarks)
WHERE additional_remarks IS DISTINCT FROM pg_temp.retained_application_remarks(additional_remarks);
ALTER TABLE public.applications
    DROP COLUMN IF EXISTS marital_status,
    DROP COLUMN IF EXISTS document_11th_marksheet,
    DROP COLUMN IF EXISTS document_community_certificate,
    DROP COLUMN IF EXISTS document_income_certificate,
    DROP COLUMN IF EXISTS document_parent_id_proof;
UPDATE auth.users
SET raw_user_meta_data = raw_user_meta_data - ARRAY['scholar_maritalStatus', 'maritalStatus', 'marital_status']
WHERE raw_user_meta_data ?| ARRAY['scholar_maritalStatus', 'maritalStatus', 'marital_status'];
DROP FUNCTION pg_temp.retained_application_remarks(text);
COMMIT;

-- Recalculate cutoff scores from saved Class 12 marks.
BEGIN;
CREATE OR REPLACE FUNCTION public.application_cutoffs(subjects jsonb)
RETURNS TABLE(engineering numeric, paramedical numeric)
LANGUAGE sql IMMUTABLE AS $$
    WITH entries AS (
        SELECT lower(coalesce(s->>'subjectName', s->>'name', s->>'subject')) AS name,
               trim(coalesce(s->>'marksObtained', s->>'marks')) AS obtained,
               coalesce(nullif(trim(coalesce(s->>'maxMarks', s->>'max_marks')), ''), '100') AS maximum,
               ord
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(subjects) = 'array' THEN subjects ELSE '[]'::jsonb END)
             WITH ORDINALITY AS e(s, ord)
    ), scores AS (
        SELECT name, ord, CASE WHEN obtained ~ '^[0-9]{1,6}([.][0-9]{1,6})?$'
                                AND maximum ~ '^[0-9]{1,6}([.][0-9]{1,6})?$'
                               THEN CASE WHEN obtained::numeric <= maximum::numeric
                                         THEN obtained::numeric * 100 / nullif(maximum::numeric, 0) END
                          END AS score
        FROM entries
    ), core AS (
        SELECT (array_agg(score ORDER BY ord) FILTER (WHERE name LIKE '%math%'))[1] AS maths,
               (array_agg(score ORDER BY ord) FILTER (WHERE name LIKE '%phys%'))[1] AS physics,
               (array_agg(score ORDER BY ord) FILTER (WHERE name LIKE '%chem%'))[1] AS chemistry,
               (array_agg(score ORDER BY ord) FILTER (WHERE name LIKE '%bio%'))[1] AS biology,
               (array_agg(score ORDER BY ord) FILTER (WHERE name LIKE '%botan%'))[1] AS botany,
               (array_agg(score ORDER BY ord) FILTER (WHERE name LIKE '%zool%'))[1] AS zoology
        FROM scores
    )
    SELECT round(maths + (physics + chemistry) / 2, 2),
           round(coalesce(biology, (botany + zoology) / 2, botany, zoology) + (physics + chemistry) / 2, 2)
    FROM core;
$$;
CREATE OR REPLACE FUNCTION public.set_application_cutoffs() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    SELECT engineering, paramedical INTO NEW.engineering_cutoff, NEW.paramedical_cutoff
    FROM public.application_cutoffs(NEW.twelfth_subjects);
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS calculate_application_cutoffs ON public.applications;
CREATE TRIGGER calculate_application_cutoffs
BEFORE INSERT OR UPDATE OF twelfth_subjects, engineering_cutoff, paramedical_cutoff ON public.applications
FOR EACH ROW EXECUTE FUNCTION public.set_application_cutoffs();

WITH calculated AS (
    SELECT a.id, c.* FROM public.applications a
    CROSS JOIN LATERAL public.application_cutoffs(a.twelfth_subjects) c
    WHERE jsonb_typeof(a.twelfth_subjects) = 'array' AND a.twelfth_subjects <> '[]'::jsonb
)
UPDATE public.applications a SET engineering_cutoff = c.engineering, paramedical_cutoff = c.paramedical
FROM calculated c WHERE c.id = a.id AND (a.engineering_cutoff, a.paramedical_cutoff)
    IS DISTINCT FROM (c.engineering, c.paramedical);
COMMIT;

-- Retire Financial and Background tab fields from existing installations.
ALTER TABLE public.applications
    DROP COLUMN IF EXISTS income_sources,
    DROP COLUMN IF EXISTS family_debts,
    DROP COLUMN IF EXISTS education_loans,
    DROP COLUMN IF EXISTS financial_difficulties,
    DROP COLUMN IF EXISTS why_need_support,
    DROP COLUMN IF EXISTS affordability_without_support,
    DROP COLUMN IF EXISTS first_generation_learner,
    DROP COLUMN IF EXISTS special_circumstances,
    DROP COLUMN IF EXISTS career_ambition,
    DROP COLUMN IF EXISTS willing_to_relocate_tn,
    DROP COLUMN IF EXISTS future_goals,
    DROP COLUMN IF EXISTS single_parent_status;

-- Retire Financial and Background tab fields from existing installations.
BEGIN;
CREATE FUNCTION pg_temp.without_financial_background(remarks text) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE
    original jsonb;
    retained jsonb;
BEGIN
    original := remarks::jsonb;
    IF jsonb_typeof(original) = 'object' THEN
        retained := original - ARRAY[
            'incomeSources', 'income_sources',
            'familyDebts', 'family_debts',
            'educationLoans', 'education_loans',
            'financialDifficulties', 'financial_difficulties',
            'whyNeedSupport', 'why_need_support',
            'affordabilityWithoutSupport', 'affordability_without_support',
            'orphan',
            'singleParent', 'single_parent', 'single_parent_status',
            'firstGenerationLearner', 'first_generation_learner',
            'specialCircumstances', 'special_circumstances',
            'careerAmbition', 'career_ambition',
            'willingToRelocateTN', 'willing_to_relocate_tn',
            'futureGoals', 'future_goals'
        ];
        IF retained IS DISTINCT FROM original THEN RETURN retained::text; END IF;
    END IF;
    RETURN remarks;
EXCEPTION WHEN invalid_text_representation THEN RETURN remarks;
END;
$$;
UPDATE public.applications SET additional_remarks = pg_temp.without_financial_background(additional_remarks)
WHERE additional_remarks IS DISTINCT FROM pg_temp.without_financial_background(additional_remarks);
ALTER TABLE public.applications
    DROP COLUMN IF EXISTS income_sources,
    DROP COLUMN IF EXISTS family_debts,
    DROP COLUMN IF EXISTS education_loans,
    DROP COLUMN IF EXISTS financial_difficulties,
    DROP COLUMN IF EXISTS why_need_support,
    DROP COLUMN IF EXISTS affordability_without_support,
    DROP COLUMN IF EXISTS first_generation_learner,
    DROP COLUMN IF EXISTS special_circumstances,
    DROP COLUMN IF EXISTS career_ambition,
    DROP COLUMN IF EXISTS willing_to_relocate_tn,
    DROP COLUMN IF EXISTS future_goals,
    DROP COLUMN IF EXISTS single_parent_status;
DROP FUNCTION pg_temp.without_financial_background(text);
COMMIT;

-- =========================================================================
-- 10. Event Volunteer Audience & Phase 3 Panelists Schema Updates
-- =========================================================================
ALTER TABLE public.events
    ADD COLUMN IF NOT EXISTS volunteer_audience VARCHAR(50) DEFAULT 'all';

ALTER TABLE public.applications
    ADD COLUMN IF NOT EXISTS panel_subadmin_id UUID,
    ADD COLUMN IF NOT EXISTS panel_subadmin_name VARCHAR(255),
    ADD COLUMN IF NOT EXISTS panel_subadmin_email VARCHAR(255),
    ADD COLUMN IF NOT EXISTS panel_subadmin_suggestion TEXT,
    ADD COLUMN IF NOT EXISTS panel_subadmin_submitted_at TIMESTAMP WITH TIME ZONE,
    ADD COLUMN IF NOT EXISTS panel_alumni_1_name VARCHAR(255),
    ADD COLUMN IF NOT EXISTS panel_alumni_1_email VARCHAR(255),
    ADD COLUMN IF NOT EXISTS panel_alumni_1_suggestion TEXT,
    ADD COLUMN IF NOT EXISTS panel_alumni_1_submitted_at TIMESTAMP WITH TIME ZONE,
    ADD COLUMN IF NOT EXISTS panel_alumni_2_name VARCHAR(255),
    ADD COLUMN IF NOT EXISTS panel_alumni_2_email VARCHAR(255),
    ADD COLUMN IF NOT EXISTS panel_alumni_2_suggestion TEXT,
    ADD COLUMN IF NOT EXISTS panel_alumni_2_submitted_at TIMESTAMP WITH TIME ZONE,
    ADD COLUMN IF NOT EXISTS panel_event_id UUID,
    ADD COLUMN IF NOT EXISTS panel_assigned_at TIMESTAMP WITH TIME ZONE,
    ADD COLUMN IF NOT EXISTS orientation_meet_link TEXT,
    ADD COLUMN IF NOT EXISTS orientation_start_at TIMESTAMP WITH TIME ZONE,
    ADD COLUMN IF NOT EXISTS orientation_end_at TIMESTAMP WITH TIME ZONE,
    ADD COLUMN IF NOT EXISTS orientation_completed_at TIMESTAMP WITH TIME ZONE,
    ADD COLUMN IF NOT EXISTS seven_point_five_eligible BOOLEAN DEFAULT false;

-- =========================================================================
-- Alumni Anchor & College Mentorship Tables
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.anchor_requests (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    alumni_user_id UUID,
    alumni_name VARCHAR(255) NOT NULL,
    alumni_email VARCHAR(255) NOT NULL UNIQUE,
    alumni_phone VARCHAR(50),
    alumni_batch VARCHAR(50),
    alumni_company VARCHAR(255),
    preferred_college VARCHAR(255),
    motivation TEXT,
    status VARCHAR(50) DEFAULT 'pending', -- 'pending', 'assigned', 'rejected'
    assigned_college VARCHAR(255),
    assigned_year VARCHAR(50),
    assigned_by VARCHAR(255),
    assigned_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.anchor_groups (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    anchor_email VARCHAR(255) NOT NULL,
    anchor_name VARCHAR(255) NOT NULL,
    college_name VARCHAR(255) NOT NULL,
    assigned_year VARCHAR(50),
    group_name VARCHAR(255) NOT NULL,
    includes_admin BOOLEAN DEFAULT true,
    students JSONB DEFAULT '[]'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.anchor_meets (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    group_id UUID NOT NULL REFERENCES public.anchor_groups(id) ON DELETE CASCADE,
    anchor_email VARCHAR(255) NOT NULL,
    anchor_name VARCHAR(255) NOT NULL,
    college_name VARCHAR(255) NOT NULL,
    assigned_year VARCHAR(50),
    title VARCHAR(255) NOT NULL,
    meet_month VARCHAR(50),
    meet_link TEXT NOT NULL,
    event_id VARCHAR(255),
    start_at TIMESTAMP WITH TIME ZONE NOT NULL,
    end_at TIMESTAMP WITH TIME ZONE NOT NULL,
    discussion_notes TEXT,
    discussion_submitted_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

ALTER TABLE public.anchor_requests ADD COLUMN IF NOT EXISTS assigned_year VARCHAR(50);
ALTER TABLE public.anchor_groups ADD COLUMN IF NOT EXISTS assigned_year VARCHAR(50);
ALTER TABLE public.anchor_meets ADD COLUMN IF NOT EXISTS assigned_year VARCHAR(50);
