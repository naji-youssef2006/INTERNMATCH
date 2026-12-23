-- PFE Match : schéma (section 12 de la spécification)
create extension if not exists pgcrypto;

-- Utilisateurs
create table if not exists profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('student','company','admin')),
  full_name text not null,
  email text not null,
  phone text,
  city text,
  created_at timestamptz not null default now()
);

create table if not exists consents (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references profiles(id) on delete cascade,
  purpose text not null,
  policy_version text not null,
  accepted_at timestamptz not null default now()
);

-- Référentiels
create table if not exists institutions (
  etablissement_id text primary key,
  nom text not null, nom_ar text, abreviation text,
  type text not null, secteur text, ville text, region text, province text,
  universite_tutelle text, effectif_2023_2024 int, domaine text,
  pertinence_it text check (pertinence_it in ('core','related','')),
  pertinence_finance_gestion text,
  reconnaissance_etat text, site_web text, adresse text, telephone text,
  fiabilite text, source text, notes text
);

create table if not exists categories (
  category_id text primary key,
  label_fr text not null, label_en text not null, legacy_group text
);

create table if not exists skills (
  skill_id text primary key,
  label text not null,
  esco_uri text,
  category_id text references categories(category_id),
  kind text, source text not null check (source in ('esco','custom','user_proposed')),
  tier text,
  description text,
  review_status text not null default 'validated' check (review_status in ('validated','pending_review'))
);
create table if not exists skill_aliases (
  id uuid primary key default gen_random_uuid(),
  skill_id text not null references skills(skill_id) on delete cascade,
  alias text not null, lang text default 'fr',
  unique (skill_id, alias)
);
create table if not exists skill_evidence_rules (
  id uuid primary key default gen_random_uuid(),
  skill_id text not null references skills(skill_id),
  signal_type text not null check (signal_type in ('language','dependency','file','folder','readme_keyword')),
  pattern text not null,
  strength numeric not null default 1.0,
  unique (skill_id, signal_type, pattern)          -- ajout : import idempotent
);

-- Certifications
create table if not exists certification_issuers (
  issuer_id text primary key, name text not null, issuer_type text,
  country text, website text,
  top_for_categories text[] default '{}',
  verification_method text
);
create table if not exists certification_catalog (
  cert_id text primary key,
  issuer_id text not null references certification_issuers(issuer_id),
  name text not null, code text,
  category_id text not null references categories(category_id),
  subcategory text,
  level text check (level in ('fondamental','associate','professionnel','expert','specialite')),
  exam_type text check (exam_type in ('proctored_exam','lab_practical','course_with_assessment','course_only')),
  default_tier int not null default 3 check (default_tier in (1,2,3)),
  status text not null default 'actif' check (status in ('actif','en_retrait','retire','a_venir','a_verifier')),
  review_status text not null default 'validated' check (review_status in ('validated','pending_review')),
  notes text
);
create table if not exists certification_aliases (
  id uuid primary key default gen_random_uuid(),
  cert_id text not null references certification_catalog(cert_id) on delete cascade,
  alias text not null, unique (cert_id, alias)
);
create table if not exists certification_skills (
  cert_id text references certification_catalog(cert_id) on delete cascade,
  skill_id text references skills(skill_id) on delete cascade,
  primary key (cert_id, skill_id)
);

-- Étudiants
create table if not exists student_profiles (
  profile_id uuid primary key references profiles(id) on delete cascade,
  institution_id text references institutions(etablissement_id),
  institution_free_text text,
  study_level text, field text, graduation_year int,
  github_username text, linkedin_url text, completeness int default 0
);
create table if not exists student_certifications (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references profiles(id) on delete cascade,
  cert_id text references certification_catalog(cert_id),
  raw_name text not null, raw_issuer text,
  obtained_at date, expires_at date,
  verification_url text,
  verification_status text not null default 'declared'
    check (verification_status in ('declared','link_provided','auto_verified','failed')),
  review_status text not null default 'validated'
    check (review_status in ('validated','pending_review')),
  proposed_category_id text references categories(category_id),
  created_at timestamptz not null default now()
);
create table if not exists student_projects (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references profiles(id) on delete cascade,
  name text not null,
  kind text,
  description text,
  role_text text, is_team_project boolean default false,
  source_url text,
  source_type text check (source_type in ('github','gitlab','demo','archive','other')),
  repo_meta jsonb default '{}'::jsonb,
  repo_status text default 'unchecked' check (repo_status in ('unchecked','ok','unreachable','private')),
  declared_skills text[] default '{}',
  declared_tasks text[] default '{}',
  last_analyzed_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists project_evidence (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references student_projects(id) on delete cascade,
  skill_id text not null references skills(skill_id),
  signal_type text not null, signal_detail text,
  strength numeric not null default 1.0
);
create table if not exists mission_taxonomy (mission_id text primary key, label_fr text not null);
create table if not exists task_taxonomy (task_id text primary key, label_fr text not null);
create table if not exists student_experiences (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references profiles(id) on delete cascade,
  company_name text not null, company_id uuid,
  sector text, position text,
  position_type text check (position_type in ('stage','cdd','cdi','freelance','projet_academique','associatif')),
  start_date date, end_date date,
  missions text[] default '{}'
);

-- Entreprises et offres
create table if not exists companies (
  id uuid primary key default gen_random_uuid(),
  name text not null, city text, sector text, raw_domain text,
  phone text, website text,
  it_probable text, source text,
  claimed_by uuid references profiles(id),
  verified_by_admin boolean not null default false
);
-- ajout : empêche les doublons d'import (même source, même nom, même ville)
create unique index if not exists companies_source_name_city_uniq
  on companies (source, lower(name), coalesce(lower(city), '')) where source is not null;

create table if not exists company_members (
  company_id uuid references companies(id) on delete cascade,
  profile_id uuid references profiles(id) on delete cascade,
  member_role text default 'recruiter',
  primary key (company_id, profile_id)
);
create table if not exists pfe_offers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id),
  created_by uuid not null references profiles(id),
  slug text unique not null,
  title text not null, description text, city text,
  duration_months int, start_date date, positions int default 1,
  domain_category_id text references categories(category_id),
  status text not null default 'draft' check (status in ('draft','published','closed')),
  published_at timestamptz, created_at timestamptz not null default now()
);
create table if not exists offer_weights (
  offer_id uuid primary key references pfe_offers(id) on delete cascade,
  w_projects numeric not null, w_certifications numeric not null, w_experiences numeric not null,
  check (w_projects + w_certifications + w_experiences = 100)
);
create table if not exists offer_cert_settings (
  offer_id uuid primary key references pfe_offers(id) on delete cascade,
  cap_points numeric not null default 10,
  max_certs_per_category int not null default 2,
  expired_factor numeric not null default 0.5
);
create table if not exists offer_cert_rules (
  id uuid primary key default gen_random_uuid(),
  offer_id uuid not null references pfe_offers(id) on delete cascade,
  category_id text not null references categories(category_id),
  tier int not null check (tier in (1,2,3)),
  points numeric not null,
  issuer_id text references certification_issuers(issuer_id),
  cert_id text references certification_catalog(cert_id)
);
create table if not exists offer_experience_rules (
  id uuid primary key default gen_random_uuid(),
  offer_id uuid not null references pfe_offers(id) on delete cascade,
  criterion text not null check (criterion in ('duration','position_type','sector','mission')),
  value text not null,
  points numeric not null
);
create table if not exists offer_project_rules (
  id uuid primary key default gen_random_uuid(),
  offer_id uuid not null references pfe_offers(id) on delete cascade,
  criterion text not null check (criterion in ('required_tool','desired_tool','task','reliability_signal')),
  skill_id text references skills(skill_id),
  value text,
  points numeric not null
);

-- Candidatures et scores
create table if not exists applications (
  id uuid primary key default gen_random_uuid(),
  offer_id uuid not null references pfe_offers(id) on delete cascade,
  student_id uuid not null references profiles(id) on delete cascade,
  status text not null default 'submitted'
    check (status in ('submitted','shortlisted','interview','rejected','accepted')),
  created_at timestamptz not null default now(),
  unique (offer_id, student_id)
);
create table if not exists score_results (
  id uuid primary key default gen_random_uuid(),
  application_id uuid references applications(id) on delete cascade,
  offer_id uuid not null references pfe_offers(id) on delete cascade,
  student_id uuid not null references profiles(id) on delete cascade,
  engine_version text not null,
  total numeric not null, s_projects numeric, s_certifications numeric, s_experiences numeric,
  breakdown jsonb not null,
  computed_at timestamptz not null default now()
);
create table if not exists human_decisions (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references applications(id) on delete cascade,
  decided_by uuid not null references profiles(id),
  decision text not null, reason text,
  created_at timestamptz not null default now()
);

-- Technique
create table if not exists audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid, action text not null, entity text, entity_id text,
  payload jsonb, created_at timestamptz not null default now()
);
create table if not exists llm_cache (
  cache_key text primary key, function_name text not null,
  output jsonb not null, created_at timestamptz not null default now()
);
create table if not exists app_config (key text primary key, value jsonb not null);

-- Index utiles aux politiques RLS et à l'autocomplétion
create index if not exists idx_consents_profile on consents(profile_id);
create index if not exists idx_student_certs_student on student_certifications(student_id);
create index if not exists idx_student_projects_student on student_projects(student_id);
create index if not exists idx_student_exp_student on student_experiences(student_id);
create index if not exists idx_project_evidence_project on project_evidence(project_id);
create index if not exists idx_company_members_profile on company_members(profile_id);
create index if not exists idx_offers_company on pfe_offers(company_id);
create index if not exists idx_applications_student on applications(student_id);
create index if not exists idx_applications_offer on applications(offer_id);
create index if not exists idx_score_results_offer on score_results(offer_id);
create index if not exists idx_skill_aliases_alias on skill_aliases(lower(alias));
create index if not exists idx_companies_name on companies(lower(name));
