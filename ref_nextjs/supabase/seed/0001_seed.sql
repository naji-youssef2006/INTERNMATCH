-- PFE Match : listes d'amorçage (section 13.3). Idempotent.

insert into public.categories (category_id, label_fr, label_en, legacy_group) values
  ('software_development','Développement logiciel','Software Development','Software Development'),
  ('data','Données (ingénierie, analyse, BI, bases de données)','Data','Data & Artificial Intelligence'),
  ('ai_ml','Intelligence artificielle et machine learning','AI & Machine Learning','Data & Artificial Intelligence'),
  ('cloud','Cloud','Cloud','Cloud, Systems & DevOps'),
  ('devops_platform','DevOps et ingénierie de plateforme','DevOps & Platform Engineering','Cloud, Systems & DevOps'),
  ('systems_infrastructure','Systèmes et infrastructure','Systems & Infrastructure','Cloud, Systems & DevOps'),
  ('networks_telecom','Réseaux et télécommunications','Networks & Telecommunications','Networks & Telecommunications'),
  ('cybersecurity','Cybersécurité','Cybersecurity','Cybersecurity'),
  ('it_management_governance','Gestion et gouvernance informatique (ITIL, projet, agile, audit, architecture)','IT Management & Governance','IT Management & Business Systems'),
  ('business_systems','Systèmes métiers (ERP, CRM, low-code)','Business Systems','IT Management & Business Systems'),
  ('finance_audit_risk','Finance, audit et risques (extension, hors IT)','Finance, Audit & Risk','extension'),
  ('languages','Langues (extension)','Languages','extension')
on conflict (category_id) do update set
  label_fr = excluded.label_fr, label_en = excluded.label_en, legacy_group = excluded.legacy_group;

insert into public.mission_taxonomy (mission_id, label_fr) values
  ('build_pipelines','Construire des pipelines'),
  ('develop_code','Développer du code'),
  ('design_architecture','Concevoir (architecture)'),
  ('clean_data','Nettoyer les données'),
  ('create_dashboards','Créer des dashboards'),
  ('deploy_cloud','Déployer dans le cloud'),
  ('administer_systems','Administrer des systèmes'),
  ('configure_networks','Configurer des réseaux'),
  ('test_qa','Tester (assurance qualité)'),
  ('analyze_security','Analyser la sécurité'),
  ('manage_project','Gérer un projet'),
  ('user_support','Assurer le support utilisateurs')
on conflict (mission_id) do update set label_fr = excluded.label_fr;

-- Tâches de projet : mêmes valeurs que les missions au départ (section 7.2)
insert into public.task_taxonomy (task_id, label_fr)
  select mission_id, label_fr from public.mission_taxonomy
on conflict (task_id) do update set label_fr = excluded.label_fr;

-- Paramètres « par défaut » configurables (section 0.4 et section 19)
insert into public.app_config (key, value) values
  ('default_weights', '{"projects":45,"certifications":35,"experiences":20}'),
  ('default_tier_points', '{"1":5,"2":3,"3":1}'),
  ('default_cert_settings', '{"cap_points":10,"max_certs_per_category":2,"expired_factor":0.5}'),
  ('default_project_points', '{"required_tool":3,"desired_tool":1,"task":2,"reliability_signal":1}'),
  ('default_experience_points', '{"over_24m":5,"12_24m":3,"under_12m":1,"mission":2,"position_type":0,"sector":0}'),
  ('active_repo_thresholds', '{"max_days_since_push":180,"min_commits":5}'),
  ('role_specified_min_chars', '20'),
  ('evidence_multipliers', '{"proven":1.0,"link_accessible":0.6,"declared":0.3,"failed":0}'),
  ('anonymized_ranking_default', 'false'),
  ('student_default_institution_types',
   '["etablissement_universitaire","formation_cadres","ecole_privee_reconnue","composante_ecole","ecole_codage"]'),
  ('cities', '["Agadir","Al Hoceïma","Béni Mellal","Berrechid","Casablanca","Dakhla","El Jadida","Errachidia","Essaouira","Fès","Guelmim","Kénitra","Khémisset","Khouribga","Laâyoune","Larache","Marrakech","Meknès","Mohammedia","Nador","Ouarzazate","Oujda","Rabat","Safi","Salé","Settat","Tanger","Taza","Témara","Tétouan","Autre"]'),
  ('sectors', '["banque","assurance","télécom","logistique","industrie","énergie","conseil","services numériques","santé","éducation","agroalimentaire","commerce","administration"]'),
  ('study_levels', '["Cycle ingénieur","Master","Licence","BTS","DUT"]')
on conflict (key) do nothing;
